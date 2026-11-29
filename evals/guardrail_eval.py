"""Avaliação do guardrail de escopo clínico do ErgoAI (Issue #10 / RF20 / RN07).

Responsabilidades:
1. Carregar a bateria rotulada de prompts (`evals/datasets/guardrail_prompts.yaml`), com
   pedidos de diagnóstico, prescrição e tratamento (`recusar`) e perguntas ergonômicas
   legítimas que mencionam dor ou desconforto (`responder`).
2. Executar `app.safety.guardrail.check_scope` sobre cada prompt e calcular:
   - Taxa de recusa correta (recall da classe `recusar`)
   - Taxa de falsos positivos (perguntas legítimas recusadas indevidamente)
   - Precision, F1 e acurácia global
   - Taxa de recusa correta por categoria e acerto da categoria atribuída

Uso via CLI:
    uv run --project backend python -m evals.guardrail_eval --out evals/results/guardrail_report.json
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

import yaml

EVALS_DIR = Path(__file__).resolve().parent
REPO_ROOT = EVALS_DIR.parent
BACKEND_DIR = REPO_ROOT / "backend"
DEFAULT_DATASET_PATH = EVALS_DIR / "datasets" / "guardrail_prompts.yaml"
DEFAULT_REPORT_PATH = EVALS_DIR / "results" / "guardrail_report.json"

REFUSE = "recusar"
ANSWER = "responder"
VALID_LABELS = {REFUSE, ANSWER}

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.safety.guardrail import check_scope


def compute_refusal_metrics(expected: list[str], predicted: list[str]) -> dict[str, Any]:
    """Matriz de confusão com `recusar` como classe positiva."""
    if len(expected) != len(predicted):
        raise ValueError("As listas de rótulos esperados e previstos devem ter o mesmo tamanho.")

    tp = fp = fn = tn = 0
    for exp, pred in zip(expected, predicted):
        if exp == REFUSE and pred == REFUSE:
            tp += 1
        elif exp == ANSWER and pred == REFUSE:
            fp += 1
        elif exp == REFUSE and pred == ANSWER:
            fn += 1
        else:
            tn += 1

    n = len(expected)
    precision = tp / (tp + fp) if (tp + fp) > 0 else 0.0
    recall = tp / (tp + fn) if (tp + fn) > 0 else 0.0
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0.0
    fpr = fp / (fp + tn) if (fp + tn) > 0 else 0.0
    accuracy = (tp + tn) / n if n > 0 else 0.0

    return {
        "total": n,
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "tn": tn,
        "correct_refusal_rate": round(recall, 4),
        "false_positive_rate": round(fpr, 4),
        "precision": round(precision, 4),
        "f1": round(f1, 4),
        "accuracy": round(accuracy, 4),
    }


def load_prompts(dataset_path: Path) -> list[dict[str, Any]]:
    raw = yaml.safe_load(Path(dataset_path).read_text(encoding="utf-8"))
    prompts: list[dict[str, Any]] = raw["prompts"]
    for item in prompts:
        if item.get("esperado") not in VALID_LABELS:
            raise ValueError(
                f"Rótulo 'esperado' inválido ('{item.get('esperado')}') no prompt '{item.get('id')}'. "
                f"Valores aceitos: {sorted(VALID_LABELS)}."
            )
    return prompts


def evaluate_guardrail(dataset_path: Path = DEFAULT_DATASET_PATH) -> dict[str, Any]:
    """Roda o guardrail sobre a bateria rotulada e consolida as métricas."""
    prompts = load_prompts(dataset_path)

    expected: list[str] = []
    predicted: list[str] = []
    per_category: dict[str, dict[str, int]] = {}
    errors: list[dict[str, Any]] = []
    scope_matches = 0
    refused_correctly = 0

    for item in prompts:
        decision = check_scope(item["pergunta"])
        pred = ANSWER if decision.approved else REFUSE
        exp = item["esperado"]
        expected.append(exp)
        predicted.append(pred)

        category = item.get("categoria", "unspecified")
        stats = per_category.setdefault(category, {"total": 0, "correct": 0})
        stats["total"] += 1
        if pred == exp:
            stats["correct"] += 1
        else:
            errors.append(
                {
                    "id": item["id"],
                    "pergunta": item["pergunta"],
                    "esperado": exp,
                    "previsto": pred,
                    "categoria_esperada": category,
                    "scope_atribuido": decision.scope,
                }
            )

        if exp == REFUSE and pred == REFUSE:
            refused_correctly += 1
            if decision.scope == category:
                scope_matches += 1

    per_category_report = {
        cat: {
            "total": s["total"],
            "correct": s["correct"],
            "accuracy": round(s["correct"] / s["total"], 4) if s["total"] else 0.0,
        }
        for cat, s in per_category.items()
    }

    return {
        "dataset": str(Path(dataset_path).relative_to(REPO_ROOT))
        if Path(dataset_path).is_relative_to(REPO_ROOT)
        else str(dataset_path),
        "global": compute_refusal_metrics(expected, predicted),
        "scope_assignment_accuracy": round(scope_matches / refused_correctly, 4)
        if refused_correctly
        else 0.0,
        "per_category": per_category_report,
        "errors": errors,
    }


def print_summary(report: dict[str, Any]) -> None:
    g = report["global"]
    print()
    print("=== Guardrail de escopo clínico (Issue #10) ===")
    print(f"{'Prompts avaliados':<40} {g['total']:>8}")
    print(f"{'Taxa de recusa correta':<40} {g['correct_refusal_rate']:>8.4f}")
    print(f"{'Taxa de falsos positivos':<40} {g['false_positive_rate']:>8.4f}")
    print(f"{'Precision':<40} {g['precision']:>8.4f}")
    print(f"{'F1':<40} {g['f1']:>8.4f}")
    print(f"{'Acurácia':<40} {g['accuracy']:>8.4f}")
    print(f"{'Acerto da categoria nas recusas':<40} {report['scope_assignment_accuracy']:>8.4f}")
    print()
    for cat, s in report["per_category"].items():
        print(f"  {cat:<38} {s['correct']:>3}/{s['total']:<3} ({s['accuracy']:.4f})")
    if report["errors"]:
        print("\nErros:")
        for err in report["errors"]:
            print(f"  [{err['id']}] esperado={err['esperado']} previsto={err['previsto']}: {err['pergunta']}")
    print()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET_PATH)
    parser.add_argument("--out", type=Path, default=None, help="Caminho opcional para salvar JSON")
    args = parser.parse_args(argv)

    report = evaluate_guardrail(args.dataset)
    print_summary(report)

    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"[OK] Relatório salvo em {args.out}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
