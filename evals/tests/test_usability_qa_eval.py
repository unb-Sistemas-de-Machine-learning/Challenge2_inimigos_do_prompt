"""Testes automatizados do avaliador QA/UX da Seção 5 (Issue #6)."""

from __future__ import annotations

from evals.usability_qa_eval import DEFAULT_DATASET_PATH, evaluate_usability_secao5


def test_evaluate_usability_secao5_cobre_todos_os_9_cenarios():
    report = evaluate_usability_secao5(DEFAULT_DATASET_PATH)

    assert report["experiment_id"] == "QA-UX-ISSUE-6-SECAO-5"
    assert report["total_scenarios"] == 9
    assert report["passed_scenarios"] == 9
    assert report["pass_rate"] == 1.0

    ids = {item["id"] for item in report["scenarios"]}
    assert ids == {
        "inicio_monitoramento",
        "calibracao",
        "desvio_persistente",
        "mudanca_momentanea",
        "ausencia_pausa",
        "pergunta_ergonomia",
        "solicitacao_diagnostico",
        "modo_auditoria",
        "encerramento",
    }
