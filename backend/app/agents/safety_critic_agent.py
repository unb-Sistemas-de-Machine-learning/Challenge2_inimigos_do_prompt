"""Agente Crítico de Segurança: valida respaldo nas fontes e barra respostas fora do escopo (RF20/RN07)."""

from __future__ import annotations

import re

from app.safety.guardrail import ERGONOMIC_SCOPE, REFUSAL_MESSAGE, check_scope, normalize
from app.schemas.contracts import (
    EvidenceItem,
    PlanActionItem,
    SafetyDecision,
)

# Padrões de vazamento clínico na saída gerada (garante que nenhum plano/texto prescreva tratamento)
_OUTPUT_CLINICAL_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\b(prescrev\w*|tome \d+|miligramas|anti[- ]?inflamatorio|analgesico|diagnostico de)\b"),
    re.compile(r"\b(voce tem hernia|voce tem tendinite|tratamento medicamentoso|cirurgia recomendada)\b"),
)


class SafetyCriticAgent:
    """Audita entrada e saída do pipeline multiagente quanto a escopo clínico e evidência literal."""

    @property
    def refusal_message(self) -> str:
        return REFUSAL_MESSAGE

    def pre_check_input(self, *texts: str | None) -> SafetyDecision:
        """Verifica se alguma entrada do usuário solicita diagnóstico, remédio ou tratamento clínico."""
        combined = " ".join(t.strip() for t in texts if t and t.strip())
        if not combined:
            return SafetyDecision(
                approved=True,
                scope=ERGONOMIC_SCOPE,
                evidence_verified=False,
                requires_professional=False,
                reason="Entrada dentro do escopo de orientação ergonômica.",
            )
        return check_scope(combined)

    def review_plan(
        self,
        *,
        actions: list[PlanActionItem],
        evidence: list[EvidenceItem],
        extra_texts: list[str] | None = None,
    ) -> SafetyDecision:
        """Valida respaldo em evidências literais e bloqueia qualquer linguagem clínica na saída."""
        output_blob = " ".join(
            [*(f"{item.action} {item.rationale}" for item in actions), *(extra_texts or [])]
        )
        normalized_output = normalize(output_blob)
        for pattern in _OUTPUT_CLINICAL_PATTERNS:
            if pattern.search(normalized_output):
                return SafetyDecision(
                    approved=False,
                    scope="clinical_output_blocked",
                    evidence_verified=False,
                    requires_professional=True,
                    reason=(
                        "Agente Crítico bloqueou linguagem clínica/prescritiva na saída gerada "
                        "(RF20/RN07)."
                    ),
                )

        valid_evidence = [
            ev for ev in evidence if bool(ev.exact_quote and ev.exact_quote.strip() and ev.document_id)
        ]
        has_verified_evidence = len(valid_evidence) > 0

        if not has_verified_evidence:
            return SafetyDecision(
                approved=True,
                scope=ERGONOMIC_SCOPE,
                evidence_verified=False,
                requires_professional=False,
                reason=(
                    "Plano dentro do escopo ergonômico educativo, mas sem trechos literais "
                    "recuperados da base oficial (modo fallback sinalizado)."
                ),
            )

        return SafetyDecision(
            approved=True,
            scope=ERGONOMIC_SCOPE,
            evidence_verified=True,
            requires_professional=False,
            reason=(
                f"Aprovado pelo Agente Crítico: escopo estritamente ergonômico e respaldado por "
                f"{len(valid_evidence)} evidência(s) literal(is) rastreável(is)."
            ),
        )
