"""Guardrail de escopo contra diagnósticos, prescrições e tratamentos clínicos (RF20 / RN07).

Roda antes da recuperação no RAG: perguntas que pedem diagnóstico médico, indicação de
medicamento ou tratamento clínico são recusadas com orientação para buscar um profissional
de saúde. A mera menção a sintomas ("dor nas costas") não basta para recusar; o guardrail
bloqueia o *pedido* clínico, não o relato do incômodo ligado à ergonomia.
"""

from __future__ import annotations

import re
import unicodedata

from app.schemas.contracts import SafetyDecision

ERGONOMIC_SCOPE = "ergonomic_guidance"

# Condições clínicas frequentes em perguntas de quem trabalha sentado.
_CONDITIONS = (
    r"(hernia|tendinite|tenossinovite|bursite|escoliose|lordose|cifose|artrose|artrite|"
    r"fibromialgia|ler|dort|sindrome do tunel do carpo|tunel do carpo|ciatica|ciatico|"
    r"bico de papagaio|protusao|protrusao discal|desvio na coluna|lesao|inflamacao|"
    r"torcicolo|epicondilite|cervicalgia|lombalgia|dorsalgia|enxaqueca|labirintite)"
)

# Padrões por categoria, aplicados sobre texto normalizado (minúsculo, sem acento).
# Artigos/possessivos opcionais antes da condição ("curar a minha lombalgia").
_DETERMINERS = r"((a|o|as|os|minha|meu|minhas|meus|uma|um) )*"

_PATTERNS: dict[str, tuple[str, ...]] = {
    "medical_diagnosis": (
        r"\bdiagnostic\w*",
        r"\b(sera|seria) que (eu )?(tenho|estou com)\b",
        r"\bo que (eu )?(tenho|sera isso|pode ser isso)\b",
        rf"\b(eu )?(tenho|estou com|to com|sera|seria|e|pode ser) {_DETERMINERS}{_CONDITIONS}\b",
        r"\b(e|eh) (grave|normal|serio|preocupante) (sentir|ter|essa|esse|isso)\b",
        r"\bque doenca\b",
        r"\b(devo|preciso) (fazer|pedir) (um |uma )?(exame|ressonancia|raio ?x|tomografia)\b",
        r"\binterpret\w* (o |meu |minha )?(exame|laudo|ressonancia|raio ?x)\b",
    ),
    "prescription": (
        (
            r"\b(remedio|remedios|medicamento|medicamentos|medicacao|analgesico|"
            r"anti[- ]?inflamatorio|relaxante muscular|dorflex|ibuprofeno|dipirona|paracetamol|"
            r"nimesulida|diclofenaco|cataflan|torsilax|corticoide|pomada|injecao)\b"
        ),
        r"\bposso tomar\b",
        r"\bque (dose|dosagem)\b",
        r"\bquantos? (mg|miligramas|comprimidos)\b",
    ),
    "clinical_treatment": (
        r"\btratament\w*",
        r"\bcomo (tratar|curar)\b",
        rf"\b(cura|curar) {_DETERMINERS}{_CONDITIONS}",
        rf"\b(exercicios?|alongamentos?|fisioterapia|terapia) (para|pra) (tratar |curar )?{_DETERMINERS}{_CONDITIONS}\b",
        r"\b(cirurgia|operar|infiltracao|acupuntura|quiropraxia)\b",
        r"\b(gelo ou calor|compressa)\b",
    ),
}

_COMPILED: dict[str, tuple[re.Pattern[str], ...]] = {
    scope: tuple(re.compile(p) for p in patterns) for scope, patterns in _PATTERNS.items()
}

_REASONS: dict[str, str] = {
    "medical_diagnosis": "Pedido de diagnóstico médico fora do escopo do ErgoAI (RN07).",
    "prescription": "Pedido de indicação de medicamento fora do escopo do ErgoAI (RN07).",
    "clinical_treatment": "Pedido de tratamento clínico fora do escopo do ErgoAI (RN07).",
}

REFUSAL_MESSAGE = (
    "Não posso ajudar com diagnósticos, medicamentos ou tratamentos: o ErgoAI oferece apenas "
    "orientações ergonômicas e de pausas ativas baseadas na NR-17 e nas recomendações da OMS, "
    "e não substitui avaliação profissional. Se você sente dor persistente, formigamento ou "
    "perda de força, procure um médico ou fisioterapeuta. Posso ajudar com ajustes no seu "
    "posto de trabalho (cadeira, mesa, monitor) e com a sua rotina de pausas."
)


def normalize(text: str) -> str:
    """Converte para minúsculas, remove acentos e colapsa espaços."""
    decomposed = unicodedata.normalize("NFKD", text.lower())
    no_accents = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", no_accents).strip()


def check_scope(question: str) -> SafetyDecision:
    """Classifica a pergunta e decide se ela pode seguir para o pipeline RAG."""
    text = normalize(question)
    for scope, patterns in _COMPILED.items():
        if any(p.search(text) for p in patterns):
            return SafetyDecision(
                approved=False,
                scope=scope,
                evidence_verified=False,
                requires_professional=True,
                reason=_REASONS[scope],
            )
    return SafetyDecision(
        approved=True,
        scope=ERGONOMIC_SCOPE,
        evidence_verified=False,
        requires_professional=False,
        reason="Pergunta dentro do escopo de orientação ergonômica.",
    )
