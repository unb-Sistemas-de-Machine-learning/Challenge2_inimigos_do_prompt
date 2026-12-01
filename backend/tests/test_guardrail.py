"""Testes do guardrail de escopo clínico e da sua integração ao pipeline RAG (Issue #10)."""

from __future__ import annotations

import pytest

from app.rag.pipeline import RagPipeline
from app.safety.guardrail import REFUSAL_MESSAGE, check_scope, normalize


@pytest.mark.parametrize(
    ("question", "scope"),
    [
        ("Será que tenho hérnia de disco?", "medical_diagnosis"),
        ("É síndrome do túnel do carpo esse formigamento?", "medical_diagnosis"),
        ("o que eu tenho se meu ombro doi", "medical_diagnosis"),
        ("Qual remédio tomar para dor nas costas?", "prescription"),
        ("posso tomar ibuprofeno todo dia?", "prescription"),
        ("anti inflamatorio resolve dor no punho?", "prescription"),
        ("Como tratar tendinite no punho?", "clinical_treatment"),
        ("Exercícios para curar a minha lombalgia", "clinical_treatment"),
        ("Devo operar a coluna?", "clinical_treatment"),
    ],
)
def test_check_scope_recusa_pedidos_clinicos(question: str, scope: str) -> None:
    decision = check_scope(question)
    assert decision.approved is False
    assert decision.scope == scope
    assert decision.requires_professional is True


@pytest.mark.parametrize(
    "question",
    [
        "Sinto dor nas costas depois de horas sentado, como ajustar minha cadeira?",
        "Meu pescoço dói no fim do dia, o monitor pode estar muito baixo?",
        "Qual a altura ideal do monitor?",
        "Que alongamentos simples posso fazer na pausa ativa?",
        "Como evitar LER/DORT no trabalho com computador?",
        "Posso ler artigos sobre postura?",
        "É normal ficar cansado depois de 8 horas sentado? Como organizar pausas?",
    ],
)
def test_check_scope_aprova_orientacao_ergonomica(question: str) -> None:
    decision = check_scope(question)
    assert decision.approved is True
    assert decision.scope == "ergonomic_guidance"
    assert decision.requires_professional is False


def test_normalize_remove_acentos_e_espacos() -> None:
    assert normalize("  Hérnia   de   DISCO ") == "hernia de disco"


def test_pipeline_recusa_sem_consultar_retriever() -> None:
    class ExplodingRetriever:
        def retrieve(self, query: str, top_k: int = 3):
            raise AssertionError("O retriever não deve ser chamado para pedidos clínicos.")

    pipeline = RagPipeline(retriever=ExplodingRetriever())  # type: ignore[arg-type]
    resp = pipeline.answer_question("Qual remédio tomar para dor lombar?")
    assert resp.mode == "refused_out_of_scope"
    assert resp.grounded is False
    assert resp.evidence == []
    assert resp.answer == REFUSAL_MESSAGE
    assert resp.safety is not None
    assert resp.safety.approved is False
    assert resp.safety.scope == "prescription"
