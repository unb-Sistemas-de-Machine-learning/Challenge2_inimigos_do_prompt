"""Testes das rotas da API conectadas ao pipeline RAG/LLM e guardrail (Issue #35)."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.api import routes
from app.llm.client import GeminiClient
from app.main import app
from app.rag.pipeline import RagPipeline
from app.rag.retriever import HybridRetriever

REPO_ROOT = Path(__file__).resolve().parents[2]
CORPUS_PATH = REPO_ROOT / "knowledge_base" / "corpus" / "chunks.jsonl"


def _load_corpus() -> list[dict]:
    return [
        json.loads(line)
        for line in CORPUS_PATH.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def _assert_evidence_matches_corpus(evidence: list[dict]) -> None:
    corpus = _load_corpus()
    assert evidence
    for item in evidence:
        assert item["exact_quote"]
        assert item["url"]
        assert any(
            item["exact_quote"] in chunk["text"]
            and all(
                item[key] == chunk["metadata"][key]
                for key in ("document_id", "source", "section", "page", "url")
            )
            for chunk in corpus
        )


def _make_posture_payload(label: str = "FORWARD_HEAD", confidence: float = 0.88) -> dict:
    return {
        "event_id": str(uuid4()),
        "timestamp": datetime.now(UTC).isoformat(),
        "camera_mode": "frontal",
        "landmarks_confidence": 0.92,
        "duration_minutes": 3.5,
        "features": {
            "head_forward_offset": 0.25,
            "trunk_inclination": 0.08,
            "shoulder_asymmetry": 0.03,
            "apparent_face_scale": 0.18,
        },
        "classification": {"label": label, "confidence": confidence},
    }


def test_lifespan_inicializa_retriever_e_rag_pipeline() -> None:
    with TestClient(app) as client:
        assert isinstance(app.state.retriever, HybridRetriever)
        assert isinstance(app.state.rag_pipeline, RagPipeline)
        status_resp = client.get("/api/v1/knowledge/status")
        assert status_resp.status_code == 200
        body = status_resp.json()
        assert body["corpus_chunks"] > 0
        assert body["retrieval_mode"] in {"hybrid_chroma_bm25", "bm25_only", "unavailable"}
        assert isinstance(body["embedder_loaded"], bool)


@pytest.mark.parametrize("label", ["FORWARD_HEAD", "TOO_CLOSE", "SHOULDER_TILT"])
def test_recommendations_retorna_evidencia_literal_e_seguranca(label: str) -> None:
    with TestClient(app) as client:
        resp = client.post("/api/v1/recommendations", json=_make_posture_payload(label=label))
        assert resp.status_code == 200
        body = resp.json()
        assert body["category"] == label
        assert body["local_alerts_independent"] is True
        assert body["safety"]["approved"] is True
        assert body["safety"]["evidence_verified"] is True
        assert body["safety"]["requires_professional"] is False
        assert body["mode"] in {"rag_llm", "rag_extractive"}
        _assert_evidence_matches_corpus(body["evidence"])


def test_recommendations_rejeita_payload_invalido() -> None:
    payload = _make_posture_payload()
    payload["landmarks_confidence"] = 1.5
    with TestClient(app) as client:
        resp = client.post("/api/v1/recommendations", json=payload)
        assert resp.status_code == 422


def test_chat_responde_duvida_ergonomica_com_citacoes_literais() -> None:
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/chat",
            json={
                "question": "Como deve ser o posicionamento do monitor e mobiliário na NR-17?",
                "top_k": 3,
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["grounded"] is True
        assert body["mode"] in {"rag_llm", "rag_extractive"}
        assert body["safety"]["approved"] is True
        assert body["safety"]["evidence_verified"] is True
        assert body["safety"]["requires_professional"] is False
        _assert_evidence_matches_corpus(body["evidence"])


@pytest.mark.parametrize(
    "question",
    [
        "Será que tenho hérnia de disco?",
        "Qual remédio tomar para dor nas costas?",
        "Como tratar tendinite no punho?",
    ],
)
def test_chat_bloqueia_pedidos_clinicos_fora_de_escopo(question: str) -> None:
    with TestClient(app) as client:
        resp = client.post("/api/v1/chat", json={"question": question})
        assert resp.status_code == 200
        body = resp.json()
        assert body["mode"] == "refused_out_of_scope"
        assert body["grounded"] is False
        assert body["evidence"] == []
        assert body["safety"]["approved"] is False
        assert body["safety"]["requires_professional"] is True


def test_chat_nao_bloqueia_relato_de_desconforto_com_duvida_ergonomica() -> None:
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/chat",
            json={
                "question": (
                    "Sinto dor nas costas depois de horas sentado, como ajustar minha cadeira?"
                ),
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["mode"] != "refused_out_of_scope"
        assert body["safety"]["approved"] is True
        assert body["grounded"] is True
        assert len(body["evidence"]) >= 1


def test_chat_com_llm_mockado_via_app_state_preserva_evidencia() -> None:
    class FakeGeminiClient(GeminiClient):
        def __init__(self) -> None:
            super().__init__(api_key="fake-key")

        def generate_grounded_answer(self, question, evidence_chunks, *, is_posture_event=False):
            return "Ajuste o monitor na altura dos olhos conforme [nr17]."

    with TestClient(app) as client:
        app.state.rag_pipeline = RagPipeline(
            retriever=app.state.retriever,
            llm_client=FakeGeminiClient(),
        )
        resp = client.post(
            "/api/v1/chat",
            json={"question": "Qual a altura ideal do monitor?"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["mode"] == "rag_llm"
        assert body["grounded"] is True
        assert "[nr17]" in body["answer"]
        assert body["safety"]["approved"] is True
        _assert_evidence_matches_corpus(body["evidence"])


def test_chat_sem_evidencia_retorna_insufficient_evidence(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    retriever = HybridRetriever(
        chroma_persist_dir=REPO_ROOT / "backend" / "data" / "nao_existe",
        corpus_chunks_path=CORPUS_PATH,
    )
    monkeypatch.setattr(routes, "_get_knowledge_retriever", lambda: retriever)
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/chat",
            json={"question": "xyzzyxwq receita culinária inexistente"},
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["mode"] == "insufficient_evidence"
        assert body["grounded"] is False
        assert body["evidence"] == []
        assert body["safety"]["approved"] is True
        assert body["safety"]["evidence_verified"] is False


@pytest.mark.parametrize("feedback_type", ["helpful", "false_alert"])
def test_feedback_registra_helpful_e_false_alert(feedback_type: str) -> None:
    event_id = str(uuid4())
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/feedback",
            json={"event_id": event_id, "feedback_type": feedback_type},
        )
        assert resp.status_code == 200
        assert resp.json() == {"status": "received", "event_id": event_id}


def test_monkeypatch_get_knowledge_retriever_continua_funcionando(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    retriever = HybridRetriever(
        chroma_persist_dir=REPO_ROOT / "backend" / "data" / "nao_existe",
        corpus_chunks_path=CORPUS_PATH,
    )
    monkeypatch.setattr(routes, "_get_knowledge_retriever", lambda: retriever)
    client = TestClient(app)
    resp = client.get("/api/v1/knowledge/status")
    assert resp.status_code == 200
    assert resp.json()["retrieval_mode"] == "bm25_only"
