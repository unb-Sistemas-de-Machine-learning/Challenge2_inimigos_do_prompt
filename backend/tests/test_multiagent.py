"""Testes unitários e de integração da arquitetura multiagente (Issue #9)."""

from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.agents import (
    PlannerAgent,
    SafetyCriticAgent,
    VisionAgent,
)
from app.agents.vision_agent import decode_setup_image
from app.main import app
from app.observability.audit import get_audit_store
from app.schemas.contracts import (
    EvidenceItem,
    PlanActionItem,
    SetupObservation,
    UserRoutineContext,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
CORPUS_PATH = REPO_ROOT / "knowledge_base" / "corpus" / "chunks.jsonl"

# PNG 1x1 válido em base64 para testar processamento em memória sem persistência (RNF02)
TINY_PNG_BASE64 = base64.b64encode(
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xff\xff?"
    b"\x00\x05\xfe\x02\xfeA\xe2&\x05\x00\x00\x00\x00IEND\xaeB`\x82"
).decode("ascii")


def _load_corpus() -> list[dict]:
    return [
        json.loads(line)
        for line in CORPUS_PATH.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def test_vision_agent_decodifica_imagem_em_memoria_e_rejeita_base64_invalido() -> None:
    raw = decode_setup_image(f"data:image/png;base64,{TINY_PNG_BASE64}")
    assert raw.startswith(b"\x89PNG")

    with pytest.raises(ValueError, match="inválida"):
        decode_setup_image("!!!nao-eh-base64!!!")


def test_vision_agent_fallback_gera_observacoes_estruturadas_com_ressalvas() -> None:
    agent = VisionAgent()
    analysis, used_multimodal = agent.analyze(
        image_base64=TINY_PNG_BASE64,
        image_mime_type="image/png",
        routine=UserRoutineContext(equipment_type="notebook", dominant_deviations=["FORWARD_HEAD"]),
        manual_cues=["monitor_baixo", "reflexo_tela"],
    )
    assert used_multimodal is False
    assert len(analysis.observations) >= 2
    assert any(obs.category == "monitor_height" and obs.status == "inadequado" for obs in analysis.observations)
    assert any(obs.category == "lighting" and obs.status == "inadequado" for obs in analysis.observations)
    assert all(obs.requires_confirmation is True for obs in analysis.observations)
    assert len(analysis.limitations) >= 2


def test_planner_agent_organiza_acoes_e_rotina_de_pausas_por_jornada() -> None:
    planner = PlannerAgent()
    routine = UserRoutineContext(
        work_hours_per_day=9.0,
        break_interval_minutes=60,
        equipment_type="dual_monitor",
        dominant_deviations=["FORWARD_HEAD", "TRUNK_ROTATION"],
    )
    observations = [
        SetupObservation(
            category="monitor_height",
            status="inadequado",
            description="Tela baixa em relação aos olhos.",
            confidence=0.8,
            requires_confirmation=True,
        )
    ]
    evidence = [
        EvidenceItem(
            document_id="nr17",
            source="NR-17",
            section="Mobiliário",
            page=4,
            exact_quote="O mobiliário deve ser ajustável ao trabalhador.",
        )
    ]
    actions, schedule = planner.build_plan(
        routine=routine,
        observations=observations,
        evidence=evidence,
    )
    assert len(actions) >= 3
    assert actions[0].priority == "alta"
    assert schedule.interval_minutes == 45  # reduzido de 60 para 45 em jornada >= 8h
    assert schedule.break_duration_minutes == 5
    assert schedule.daily_breaks_target == 12


def test_safety_critic_agent_bloqueia_entrada_clinica_e_vazamento_na_saida() -> None:
    critic = SafetyCriticAgent()

    blocked_in = critic.pre_check_input("Qual anti-inflamatório posso tomar para dor lombar?")
    assert blocked_in.approved is False
    assert blocked_in.requires_professional is True

    allowed_in = critic.pre_check_input("Como ajustar a altura do monitor no trabalho?")
    assert allowed_in.approved is True

    leaked_plan = [
        PlanActionItem(
            priority="alta",
            category="medical",
            action="Tome 500 miligramas de analgésico após o expediente.",
            rationale="Alívio clínico.",
        )
    ]
    blocked_out = critic.review_plan(actions=leaked_plan, evidence=[])
    assert blocked_out.approved is False
    assert blocked_out.scope == "clinical_output_blocked"
    assert blocked_out.requires_professional is True


def test_api_setup_analyze_executa_fluxo_completo_multiagente_sem_reter_imagem() -> None:
    get_audit_store().clear()
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/setup/analyze",
            json={
                "image_base64": TINY_PNG_BASE64,
                "image_mime_type": "image/png",
                "manual_cues": ["monitor_baixo"],
                "routine": {
                    "work_hours_per_day": 8,
                    "break_interval_minutes": 45,
                    "equipment_type": "notebook",
                    "dominant_deviations": ["FORWARD_HEAD", "TOO_CLOSE"],
                },
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["image_retained"] is False
        assert len(body["analysis"]["observations"]) >= 1
        assert len(body["analysis"]["limitations"]) >= 1
        assert body["safety"]["approved"] is True
        assert body["safety"]["evidence_verified"] is True
        assert body["plan"]["break_schedule"]["interval_minutes"] == 45
        assert len(body["evidence"]) >= 1

        agents_executed = [step["agent"] for step in body["agent_trace"]]
        assert "vision" in agents_executed
        assert "rag" in agents_executed
        assert "planner" in agents_executed
        assert "safety_critic" in agents_executed

        # Verifica correspondência literal com o corpus oficial
        corpus = _load_corpus()
        for ev in body["evidence"]:
            assert any(ev["exact_quote"] in chunk["text"] for chunk in corpus)

        # Verifica que o middleware registrou evidências e decisão de segurança na auditoria
        audit_resp = client.get("/api/v1/audit?only_with_evidence=true")
        assert audit_resp.status_code == 200
        audit_items = audit_resp.json()["items"]
        assert any(item["endpoint"] == "/api/v1/setup/analyze" for item in audit_items)


def test_api_setup_analyze_rejeita_base64_invalido_com_422() -> None:
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/setup/analyze",
            json={"image_base64": "invalido***", "image_mime_type": "image/png"},
        )
        assert resp.status_code == 422


def test_api_plan_gera_plano_fundamentado_e_bloqueia_pedido_clinico() -> None:
    with TestClient(app) as client:
        ok_resp = client.post(
            "/api/v1/plan",
            json={
                "routine": {
                    "work_hours_per_day": 6,
                    "break_interval_minutes": 30,
                    "equipment_type": "external_monitor",
                    "dominant_deviations": ["SHOULDER_TILT"],
                },
                "question": "Como organizar minhas pausas e o apoio dos braços?",
            },
        )
        assert ok_resp.status_code == 200
        ok_body = ok_resp.json()
        assert ok_body["mode"] == "multiagent_grounded"
        assert ok_body["safety"]["approved"] is True
        assert ok_body["safety"]["evidence_verified"] is True
        assert ok_body["break_schedule"]["interval_minutes"] == 30
        assert ok_body["break_schedule"]["break_duration_minutes"] == 2
        assert len(ok_body["evidence"]) >= 1

        blocked_resp = client.post(
            "/api/v1/plan",
            json={
                "routine": {"work_hours_per_day": 8},
                "question": "Será que tenho hérnia de disco e qual remédio tomar?",
            },
        )
        assert blocked_resp.status_code == 200
        blocked_body = blocked_resp.json()
        assert blocked_body["mode"] == "refused_out_of_scope"
        assert blocked_body["safety"]["approved"] is False
        assert blocked_body["safety"]["requires_professional"] is True
        assert blocked_body["actions"] == []
        assert blocked_body["evidence"] == []
