"""Testes de observabilidade sem PII, instrumentação de tokens e endpoints de auditoria (#11)."""

from __future__ import annotations

import logging
import sys
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.audit_routes import router as audit_router
from app.llm.client import GeminiClient
from app.main import app
from app.observability import (
    ObservabilityMiddleware,
    get_audit_store,
    reset_audit_store,
    sanitize_for_log,
)


@pytest.fixture(autouse=True)
def _clean_audit_store() -> None:
    reset_audit_store()
    yield
    reset_audit_store()


def test_sanitize_for_log_redige_imagens_e_dados_pessoais() -> None:
    payload = {
        "image": "bytes-da-webcam",
        "nested": {
            "frame": [1, 2, 3],
            "email": "paciente@exemplo.com",
            "cpf": "123.456.789-00",
            "question": "Tenho dor lombar, qual remédio tomar?",
            "authorization": "Bearer secret-token",
            "ip": "192.168.0.10",
            "note": (
                "Foto data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA "
                "enviada por maria@teste.org (CPF 111.222.333-44)"
            ),
            "raw_blob": "A" * 96,
        },
        "mode": "rag_extractive",
        "latency_ms": 12.4,
    }

    cleaned = sanitize_for_log(payload)
    assert cleaned["image"] == "[REDACTED]"
    assert cleaned["nested"]["frame"] == "[REDACTED]"
    assert cleaned["nested"]["email"] == "[REDACTED]"
    assert cleaned["nested"]["cpf"] == "[REDACTED]"
    assert cleaned["nested"]["question"] == "[REDACTED]"
    assert cleaned["nested"]["authorization"] == "[REDACTED]"
    assert cleaned["nested"]["ip"] == "[REDACTED]"
    assert "iVBORw0KGgo" not in cleaned["nested"]["note"]
    assert "maria@teste.org" not in cleaned["nested"]["note"]
    assert "111.222.333-44" not in cleaned["nested"]["note"]
    assert "A" * 80 not in cleaned["nested"]["raw_blob"]
    assert cleaned["mode"] == "rag_extractive"
    assert cleaned["latency_ms"] == 12.4


def test_middleware_registra_rotas_e_consulta_audit_nao_autopoluir() -> None:
    client = TestClient(app)
    assert client.get("/health").status_code == 200
    assert client.get("/api/v1/knowledge/status").status_code == 200
    assert (
        client.post(
            "/api/v1/feedback",
            json={"event_id": str(uuid4()), "feedback_type": "helpful"},
        ).status_code
        == 200
    )

    audit_resp = client.get("/api/v1/audit")
    assert audit_resp.status_code == 200
    body = audit_resp.json()
    assert body["total"] == 3
    endpoints = [item["endpoint"] for item in body["items"]]
    assert endpoints == ["/api/v1/feedback", "/api/v1/knowledge/status", "/health"]
    assert all(not ep.startswith("/api/v1/audit") for ep in endpoints)

    # Consultar novamente /api/v1/audit não deve gerar novos eventos
    audit_resp_2 = client.get("/api/v1/audit")
    assert audit_resp_2.json()["total"] == 3


def test_middleware_captura_evidencias_safety_e_nao_loga_pii(
    caplog: pytest.LogCaptureFixture,
) -> None:
    mini_app = FastAPI()
    mini_app.add_middleware(ObservabilityMiddleware)
    mini_app.include_router(audit_router)

    @mini_app.post("/api/v1/recommendations")
    def fake_rec(payload: dict) -> dict:
        return {
            "recommendation_id": str(uuid4()),
            "recommendation": "Ajuste o monitor.",
            "category": "FORWARD_HEAD",
            "confidence": 0.85,
            "evidence": [
                {
                    "document_id": "nr17",
                    "source": "NR-17",
                    "section": "17.6",
                    "page": 8,
                    "exact_quote": "O mobiliário deve permitir regulagem.",
                }
            ],
            "safety": {
                "approved": True,
                "scope": "ergonomic_guidance",
                "evidence_verified": True,
                "requires_professional": False,
                "reason": "Evidência verificada.",
            },
            "mode": "rag_extractive",
            "local_alerts_independent": True,
        }

    @mini_app.post("/api/v1/chat")
    def fake_chat(payload: dict) -> dict:
        return {
            "answer": "Não posso diagnosticar.",
            "grounded": False,
            "confidence": 1.0,
            "mode": "refused_out_of_scope",
            "evidence": [],
            "safety": {
                "approved": False,
                "scope": "medical_diagnosis",
                "evidence_verified": False,
                "requires_professional": True,
                "reason": "Pedido clínico fora de escopo.",
            },
        }

    @mini_app.get("/boom")
    def boom() -> dict:
        raise RuntimeError("falha simulada")

    caplog.set_level(logging.INFO, logger="ergoai.observability")
    client = TestClient(mini_app, raise_server_exceptions=False)

    client.post(
        "/api/v1/recommendations",
        json={"image": "data:image/png;base64,SEGREDOWEB", "email": "joao@uf.br"},
    )
    client.post(
        "/api/v1/chat",
        json={"question": "PERGUNTA_SECRETA_COM_CPF_123.456.789-00"},
    )
    assert client.get("/api/v1/nao_existe").status_code == 404
    assert client.get("/boom").status_code == 500

    # Verifica logs sem PII ou imagens
    joined_logs = "\n".join(rec.message for rec in caplog.records)
    assert "SEGREDOWEB" not in joined_logs
    assert "joao@uf.br" not in joined_logs
    assert "PERGUNTA_SECRETA" not in joined_logs
    assert "123.456.789-00" not in joined_logs

    # Verifica filtros da rota GET /api/v1/audit
    only_ev = client.get("/api/v1/audit", params={"only_with_evidence": "true"}).json()
    assert only_ev["total"] == 1
    assert only_ev["items"][0]["event_type"] == "recommendation"
    assert only_ev["items"][0]["evidence"][0]["document_id"] == "nr17"
    assert only_ev["items"][0]["safety"]["approved"] is True

    only_errors = client.get("/api/v1/audit", params={"event_type": "error"}).json()
    assert only_errors["total"] == 2
    assert {item["error_type"] for item in only_errors["items"]} == {"RuntimeError", "HTTP_404"}

    limited = client.get("/api/v1/audit", params={"limit": 2}).json()
    assert limited["total"] == 2

    summary = client.get("/api/v1/audit/summary").json()
    assert summary["total_requests"] == 4
    assert summary["total_errors"] == 2
    assert summary["safety_approved_count"] == 1
    assert summary["safety_refused_count"] == 1
    assert summary["rag_evidence_events_count"] == 1


def test_gemini_client_registra_latencia_tokens_e_falha(monkeypatch: pytest.MonkeyPatch) -> None:
    class FakeModelsOK:
        def generate_content(self, *, model: str, contents: str):
            return SimpleNamespace(
                text="Resposta fundamentada [nr17].",
                usage_metadata=SimpleNamespace(
                    prompt_token_count=120,
                    candidates_token_count=45,
                    total_token_count=165,
                ),
            )

    class FakeGenaiOK:
        def Client(self, api_key: str):
            return SimpleNamespace(models=FakeModelsOK())

    fake_google_mod = SimpleNamespace(genai=FakeGenaiOK())
    monkeypatch.setitem(sys.modules, "google", fake_google_mod)
    monkeypatch.setitem(sys.modules, "google.genai", fake_google_mod.genai)

    llm = GeminiClient(api_key="fake-key", model="gemini-2.5-flash")
    answer = llm.generate_grounded_answer(
        "Altura do monitor?",
        [{"document_id": "nr17", "section": "17.6", "page": 8, "text": "Regulagem."}],
    )
    assert answer == "Resposta fundamentada [nr17]."

    # Simula erro do SDK
    class FakeModelsErr:
        def generate_content(self, *, model: str, contents: str):
            raise TimeoutError("SDK timeout")

    class FakeGenaiErr:
        def Client(self, api_key: str):
            return SimpleNamespace(models=FakeModelsErr())

    fake_google_err = SimpleNamespace(genai=FakeGenaiErr())
    monkeypatch.setitem(sys.modules, "google", fake_google_err)
    monkeypatch.setitem(sys.modules, "google.genai", fake_google_err.genai)

    failed_answer = llm.generate_grounded_answer(
        "Altura do monitor?",
        [{"document_id": "nr17", "section": "17.6", "page": 8, "text": "Regulagem."}],
    )
    assert failed_answer is None

    summary = get_audit_store().summarize()
    assert summary.total_model_calls == 2
    assert summary.total_prompt_tokens == 120
    assert summary.total_completion_tokens == 45
    assert summary.total_tokens == 165
    assert summary.total_errors == 1


def test_audit_summary_carrega_experimentos_reais_e_delete_limpa_historico() -> None:
    client = TestClient(app)
    client.get("/health")

    summary_resp = client.get("/api/v1/audit/summary")
    assert summary_resp.status_code == 200
    summary = summary_resp.json()
    assert summary["total_requests"] == 1
    assert "Zero PII" in summary["pii_policy"] or "sem imagens" in summary["pii_policy"]

    exp_ids = {exp["experiment_id"] for exp in summary["experiments"]}
    assert {
        "EXP-01-LLM-VS-RAG",
        "EXP-13-POSTURE-HEURISTICS-AND-PROFILES",
        "EXP-04-VISION-CHECKLIST-CONCORDANCE",
    }.issubset(exp_ids)

    cleared = client.delete("/api/v1/audit")
    assert cleared.status_code == 200
    assert cleared.json() == {"status": "cleared", "removed": 1}
    assert client.get("/api/v1/audit").json()["total"] == 0
