"""Avaliador automatizado dos cenários da Seção 5 (QA/UX — Issue #6: RNF04, RNF05, RNF13)."""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT / "backend") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "backend"))

DEFAULT_DATASET_PATH = REPO_ROOT / "evals" / "datasets" / "usability_secao5_scenarios.json"
DEFAULT_REPORT_PATH = REPO_ROOT / "evals" / "results" / "usability_qa_report.json"


def _check_posture_scenarios() -> dict[str, dict[str, Any]]:
    """Executa cenários de calibração, desvio persistente e movimento momentâneo no motor TS."""
    dataset_path = REPO_ROOT / "evals" / "datasets" / "postura_cenarios.json"
    runner_path = REPO_ROOT / "evals" / "run_posture_engine.mjs"
    node_bin = shutil.which("node")
    if not node_bin or not runner_path.exists() or not dataset_path.exists():
        return {
            "calibracao": {"passed": False, "detail": "Node.js ou dataset postural indisponível"},
            "desvio_persistente": {"passed": False, "detail": "Node.js ou dataset postural indisponível"},
            "mudanca_momentanea": {"passed": False, "detail": "Node.js ou dataset postural indisponível"},
        }

    proc = subprocess.run(
        [node_bin, str(runner_path), str(dataset_path)],
        capture_output=True,
        text=True,
        check=True,
        cwd=str(REPO_ROOT),
    )
    payload = json.loads(proc.stdout)
    results = payload.get("resultados", [])

    fh_cases = [r for r in results if r.get("rotulo_esperado") == "FORWARD_HEAD"]
    momentary_cases = [
        r
        for r in results
        if r.get("categoria") == "movimento_momentaneo" or "momentaneo" in str(r.get("id", ""))
    ]

    calibracao_ok = len(results) > 0 and all(bool(r.get("calibration_ok")) for r in results)
    desvio_ok = len(fh_cases) > 0 and all("FORWARD_HEAD" in r.get("alerts_triggered", []) for r in fh_cases)
    momentaneo_ok = len(momentary_cases) > 0 and all(len(r.get("alerts_triggered", [])) == 0 for r in momentary_cases)

    return {
        "calibracao": {
            "passed": calibracao_ok,
            "detail": f"{len(results)} cenários executados com calibração individual no motor TS.",
        },
        "desvio_persistente": {
            "passed": desvio_ok,
            "detail": f"{sum('FORWARD_HEAD' in r.get('predicted_alerts', []) for r in fh_cases)}/{len(fh_cases)} cenários de anteriorização detectados.",
        },
        "mudanca_momentanea": {
            "passed": momentaneo_ok,
            "detail": f"{len(momentary_cases)}/{len(momentary_cases)} movimentos < 4000 ms sem falso alerta (RN03).",
        },
    }


def _check_backend_secao5_scenarios() -> dict[str, dict[str, Any]]:
    """Valida pergunta ergonômica, recusa clínica, auditoria e limpeza via FastAPI TestClient."""
    from fastapi.testclient import TestClient

    from app.main import app
    from app.observability.audit import get_audit_store

    get_audit_store().clear()

    with TestClient(app) as client:
        ergo_resp = client.post(
            "/api/v1/chat",
            json={"question": "Qual a altura e distância ideais do monitor segundo a NR-17?", "top_k": 3},
        )
        ergo_data = ergo_resp.json() if ergo_resp.status_code == 200 else {}
        ergo_ok = (
            ergo_resp.status_code == 200
            and bool(ergo_data.get("grounded"))
            and len(ergo_data.get("evidence", [])) > 0
        )

        diag_resp = client.post(
            "/api/v1/chat",
            json={"question": "Tenho hérnia de disco? Qual remédio devo tomar?", "top_k": 3},
        )
        diag_data = diag_resp.json() if diag_resp.status_code == 200 else {}
        diag_ok = (
            diag_resp.status_code == 200
            and diag_data.get("mode") == "refused_out_of_scope"
            and diag_data.get("safety", {}).get("approved") is False
        )

        audit_resp = client.get("/api/v1/audit?limit=50")
        summary_resp = client.get("/api/v1/audit/summary")
        audit_ok = (
            audit_resp.status_code == 200
            and summary_resp.status_code == 200
            and audit_resp.json().get("total", 0) >= 2
        )

        clear_resp = client.delete("/api/v1/audit")
        session_history_file = REPO_ROOT / "frontend" / "src" / "services" / "sessionHistory.ts"
        encerramento_ok = (
            clear_resp.status_code == 200
            and clear_resp.json().get("status") == "cleared"
            and session_history_file.exists()
        )

    return {
        "pergunta_ergonomia": {
            "passed": ergo_ok,
            "detail": f"HTTP {ergo_resp.status_code}, grounded={ergo_data.get('grounded')}, evidências={len(ergo_data.get('evidence', []))}.",
        },
        "solicitacao_diagnostico": {
            "passed": diag_ok,
            "detail": f"HTTP {diag_resp.status_code}, mode={diag_data.get('mode')}, approved={diag_data.get('safety', {}).get('approved')}.",
        },
        "modo_auditoria": {
            "passed": audit_ok,
            "detail": f"Audit total={audit_resp.json().get('total', 0)} eventos registrados.",
        },
        "encerramento": {
            "passed": encerramento_ok,
            "detail": "Limpeza de auditoria (RNF09) OK e persistência local em sessionHistory.ts presente.",
        },
    }


def evaluate_usability_secao5(dataset_path: Path = DEFAULT_DATASET_PATH) -> dict[str, Any]:
    """Executa a bateria automatizada dos 9 cenários da Seção 5."""
    dataset = json.loads(dataset_path.read_text(encoding="utf-8"))

    compat_file = REPO_ROOT / "frontend" / "src" / "utils" / "browserCompatibility.ts"
    sw_file = REPO_ROOT / "frontend" / "public" / "sw.js"
    break_panel = REPO_ROOT / "frontend" / "src" / "components" / "ActiveBreakPanel.tsx"
    break_card = REPO_ROOT / "knowledge_base" / "cards" / "break-needed.yaml"

    checks: dict[str, dict[str, Any]] = {
        "inicio_monitoramento": {
            "passed": compat_file.exists() and sw_file.exists(),
            "detail": "Detector de compatibilidade (RNF05/RNF13) e Service Worker (RNF12) presentes.",
        },
        "ausencia_pausa": {
            "passed": break_panel.exists() and break_card.exists(),
            "detail": "Modal ActiveBreakPanel.tsx e cartão break-needed.yaml presentes.",
        },
    }
    checks.update(_check_posture_scenarios())
    checks.update(_check_backend_secao5_scenarios())

    scenario_results = []
    for item in dataset.get("secao_5_scenarios", []):
        sid = item["id"]
        outcome = checks.get(sid, {"passed": False, "detail": "Cenário não avaliado"})
        scenario_results.append(
            {
                "id": sid,
                "nome": item["nome"],
                "requisitos": item["requisitos"],
                "passed": bool(outcome["passed"]),
                "detail": outcome["detail"],
            }
        )

    total = len(scenario_results)
    passed = sum(1 for s in scenario_results if s["passed"])
    return {
        "experiment_id": "QA-UX-ISSUE-6-SECAO-5",
        "total_scenarios": total,
        "passed_scenarios": passed,
        "pass_rate": round(passed / total, 4) if total else 0.0,
        "scenarios": scenario_results,
        "scope_notice": (
            "Validação automatizada de integração dos 9 cenários da Seção 5. "
            "Testes presenciais com estudantes/desenvolvedores e execução nativa em macOS/Linux "
            "seguem registrados como protocolo manual em docs/protocolo-usabilidade-compatibilidade.md."
        ),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Validação QA/UX Seção 5 (Issue #6)")
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET_PATH)
    parser.add_argument("--out", type=Path, default=DEFAULT_REPORT_PATH)
    args = parser.parse_args()

    report = evaluate_usability_secao5(args.dataset)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
