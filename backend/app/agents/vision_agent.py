"""Agente de Visão: extrai observações estruturadas da foto do posto de trabalho (RF15/RF16/RNF02).

A imagem recebida é validada e processada apenas em memória (retenção zero: nenhuma imagem
é gravada em disco, banco ou logs). Antes do modelo multimodal, o formato é conferido pelos
*magic bytes* e os metadados (EXIF/XMP/IPTC) são removidos. O modelo devolve observações e uma
autoavaliação da foto em JSON estruturado; as ressalvas (`limitations`) e a exigência de
confirmação são decididas aqui por regras determinísticas. Quando a chave do Gemini não está
configurada ou a API externa falha, aplica fallback heurístico estruturado com ressalvas explícitas.
"""

from __future__ import annotations

import base64
import logging
import re
from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, Field, ValidationError

from app.agents.image_sanitizer import (
    ImageValidationError,
    SanitizedImage,
    sanitize_setup_image,
)
from app.llm.client import GeminiClient
from app.schemas.contracts import (
    SetupAnalysis,
    SetupObservation,
    UserRoutineContext,
)

logger = logging.getLogger(__name__)

MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB

SETUP_CATEGORIES: dict[str, str] = {
    "monitor_height": "altura da tela em relação aos olhos, incluindo notebook sem suporte",
    "desk_distance": "distância até a tela e altura/profundidade da superfície de trabalho",
    "chair_support": "cadeira: altura do assento, encosto, apoio lombar e apoio dos pés",
    "keyboard_mouse": "posição do teclado e do mouse e apoio dos antebraços/punhos",
    "lighting": "iluminação do ambiente e reflexos ou ofuscamento na tela",
}

# Abaixo deste valor a observação é descartada; abaixo de CONFIRMATION_THRESHOLD
# ela é mantida, mas marcada como dependente de confirmação do usuário.
MIN_OBSERVATION_CONFIDENCE = 0.35
CONFIRMATION_THRESHOLD = 0.75
MAX_DESCRIPTION_CHARS = 300
# Ocasionalmente o modelo emite caracteres de controle no lugar de letras acentuadas
# (ex.: "posi\x14ao"); a resposta é refeita uma vez e, persistindo, os caracteres são removidos.
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")
MAX_MODEL_ATTEMPTS = 2

DISCLAIMER_LIMITATION = (
    "Análise baseada em uma única foto 2D: confirme cada ponto no seu posto. Ela não mede "
    "ângulos exatos nem substitui a avaliação ergonômica feita por um profissional (NR-17)."
)
_QUALITY_LIMITATIONS: dict[str, str] = {
    "workstation_not_visible": (
        "O posto de trabalho (mesa, cadeira e monitor) não aparece de forma suficiente na foto; "
        "não foi possível tirar conclusões seguras."
    ),
    "angle": (
        "O ângulo da foto dificulta avaliar alturas e distâncias; prefira fotografar de lado, "
        "na altura da mesa, mostrando cadeira, mesa e monitor."
    ),
    "lighting": (
        "A iluminação da foto (muito escura, estourada ou contraluz) limita a avaliação; "
        "observações sobre reflexos e detalhes podem estar imprecisas."
    ),
    "person_visible": (
        "A foto parece incluir uma pessoa. Por privacidade, enquadre apenas o posto de trabalho; "
        "a análise não avalia pessoas."
    ),
    "low_confidence": (
        "Alguns itens não puderam ser avaliados com segurança e foram omitidos da análise."
    ),
}

_VISION_PROMPT = (
    "Você é o Agente de Visão ergonômica do ErgoAI. Analise a foto de um posto de trabalho de "
    "escritório e identifique possíveis problemas ergonômicos no MOBILIÁRIO e EQUIPAMENTOS, "
    "à luz da NR-17.\n"
    "Regras obrigatórias:\n"
    "1. Use somente estas categorias: "
    + ", ".join(f"{key} ({label})" for key, label in SETUP_CATEGORIES.items())
    + ".\n"
    "2. Descreva apenas o que é visível, em português do Brasil, em uma frase curta e com "
    "linguagem de possibilidade (ex.: 'aparenta estar', 'pode estar'). Não invente medidas.\n"
    "3. Não descreva nem identifique pessoas, rostos ou características físicas.\n"
    "4. Não leia nem transcreva textos de telas, documentos, crachás ou objetos pessoais.\n"
    "5. Não emita diagnósticos médicos nem avaliações clínicas.\n"
    "6. Use status 'inadequado' só quando houver indício visual claro; caso contrário, "
    "'adequado'. Omita categorias que não puderem ser avaliadas.\n"
    "7. confidence (0 a 1) deve refletir quão visível e inequívoco é o item na foto.\n"
    "8. Em image_quality, avalie honestamente se o ângulo e a iluminação permitem conclusões, "
    "se o posto de trabalho está visível e se aparece alguma pessoa."
)


class _VisionObservation(BaseModel):
    category: str
    status: Literal["adequado", "inadequado"]
    description: str
    confidence: float


class _VisionImageQuality(BaseModel):
    workstation_visible: bool
    angle_adequate: bool
    lighting_adequate: bool
    person_visible: bool


class VisionModelOutput(BaseModel):
    """Esquema de saída estruturada solicitado ao modelo multimodal."""

    image_quality: _VisionImageQuality
    observations: list[_VisionObservation] = Field(default_factory=list)


def _has_corrupted_text(output: VisionModelOutput) -> bool:
    return any(_CONTROL_CHARS.search(item.description) for item in output.observations)


def build_setup_analysis(output: VisionModelOutput) -> SetupAnalysis:
    """Aplica as regras determinísticas de ressalva sobre a saída bruta do modelo."""
    quality = output.image_quality
    limitations: list[str] = []

    if quality.person_visible:
        limitations.append(_QUALITY_LIMITATIONS["person_visible"])
    if not quality.workstation_visible:
        limitations.append(_QUALITY_LIMITATIONS["workstation_not_visible"])
        limitations.append(DISCLAIMER_LIMITATION)
        return SetupAnalysis(analysis_id=uuid4(), observations=[], limitations=limitations)

    degraded_image = not quality.angle_adequate or not quality.lighting_adequate
    if not quality.angle_adequate:
        limitations.append(_QUALITY_LIMITATIONS["angle"])
    if not quality.lighting_adequate:
        limitations.append(_QUALITY_LIMITATIONS["lighting"])

    observations: list[SetupObservation] = []
    seen_categories: set[str] = set()
    dropped_low_confidence = False
    for item in output.observations:
        category = item.category.strip().lower()
        if category not in SETUP_CATEGORIES or category in seen_categories:
            continue
        confidence = min(1.0, max(0.0, item.confidence))
        if degraded_image:
            confidence = round(confidence * 0.8, 3)
        if confidence < MIN_OBSERVATION_CONFIDENCE:
            dropped_low_confidence = True
            continue
        description = " ".join(_CONTROL_CHARS.sub("", item.description).split())
        description = description[:MAX_DESCRIPTION_CHARS]
        if not description:
            continue
        seen_categories.add(category)
        observations.append(
            SetupObservation(
                category=category,
                status=item.status,
                description=description,
                confidence=confidence,
                requires_confirmation=degraded_image or confidence < CONFIRMATION_THRESHOLD,
            )
        )

    if dropped_low_confidence:
        limitations.append(_QUALITY_LIMITATIONS["low_confidence"])
    limitations.append(DISCLAIMER_LIMITATION)

    observations.sort(key=lambda obs: (obs.status != "inadequado", -obs.confidence))
    return SetupAnalysis(analysis_id=uuid4(), observations=observations, limitations=limitations)


_CUE_OBSERVATIONS: dict[str, tuple[str, str, str]] = {
    "monitor_baixo": (
        "monitor_height",
        "inadequado",
        "Indício de tela abaixo da linha horizontal dos olhos, podendo favorecer flexão cervical.",
    ),
    "sem_suporte_notebook": (
        "monitor_height",
        "inadequado",
        "Uso de notebook diretamente sobre a mesa tende a baixar a linha de visão; considere suporte + teclado externo.",
    ),
    "reflexo_tela": (
        "lighting",
        "inadequado",
        "Possível ofuscamento ou reflexo direto sobre o monitor; ajuste a posição em relação a janelas e luminárias.",
    ),
    "sem_apoio_lombar": (
        "chair_support",
        "inadequado",
        "Encosto aparenta oferecer pouco apoio lombar contínuo; verifique regulagem de altura e profundidade do assento.",
    ),
    "mesa_alta": (
        "keyboard_mouse",
        "inadequado",
        "Superfície de trabalho aparenta estar elevada em relação aos cotovelos, favorecendo elevação de ombros.",
    ),
}


def decode_setup_image(image_base64: str) -> bytes:
    """Valida e decodifica imagem base64 em memória sem persistir em disco."""
    payload = image_base64.strip()
    if "," in payload and payload.lower().startswith("data:"):
        payload = payload.split(",", 1)[1]
    try:
        raw = base64.b64decode(payload, validate=True)
    except Exception as exc:
        raise ValueError("Imagem em base64 inválida.") from exc
    if not raw:
        raise ValueError("Imagem vazia.")
    if len(raw) > MAX_IMAGE_BYTES:
        raise ImageValidationError(
            "image_too_large", "Imagem excede o limite máximo de 5 MB.", status_code=413
        )
    return raw


class VisionAgent:
    """Extrai observações estruturadas (`SetupAnalysis`) a partir da foto do posto de trabalho."""

    def __init__(self, llm_client: GeminiClient | None = None) -> None:
        self.llm_client = llm_client or GeminiClient()

    def _analyze_with_gemini(self, image: SanitizedImage) -> SetupAnalysis | None:
        if not self.llm_client.is_configured:
            return None
        output: VisionModelOutput | None = None
        for _ in range(MAX_MODEL_ATTEMPTS):
            raw = self.llm_client.generate_structured_from_image(
                _VISION_PROMPT, image.data, image.mime_type, VisionModelOutput
            )
            if raw is None:
                break
            try:
                output = VisionModelOutput.model_validate_json(raw)
            except ValidationError:
                logger.warning("Agente de Visão: saída do modelo fora do esquema esperado.")
                output = None
                continue
            if not _has_corrupted_text(output):
                break
            logger.warning("Agente de Visão: saída com caracteres corrompidos; refazendo.")
        return build_setup_analysis(output) if output is not None else None

    def _build_fallback_observations(
        self,
        routine: UserRoutineContext,
        manual_cues: list[str],
        has_image: bool,
    ) -> tuple[list[SetupObservation], list[str]]:
        observations: list[SetupObservation] = []
        seen_categories: set[str] = set()

        for cue in manual_cues:
            normalized = cue.strip().lower().replace(" ", "_")
            if normalized in _CUE_OBSERVATIONS:
                category, obs_status, description = _CUE_OBSERVATIONS[normalized]
                observations.append(
                    SetupObservation(
                        category=category,
                        status=obs_status,  # type: ignore[arg-type]
                        description=description,
                        confidence=0.68 if has_image else 0.6,
                        requires_confirmation=True,
                    )
                )
                seen_categories.add(category)

        if "monitor_height" not in seen_categories:
            if routine.equipment_type == "notebook":
                observations.append(
                    SetupObservation(
                        category="monitor_height",
                        status="inadequado",
                        description=(
                            "Em estações com notebook, a tela costuma ficar abaixo da linha "
                            "dos olhos; recomenda-se elevar a tela e usar teclado/mouse externos."
                        ),
                        confidence=0.62,
                        requires_confirmation=True,
                    )
                )
            else:
                observations.append(
                    SetupObservation(
                        category="monitor_height",
                        status="adequado",
                        description=(
                            "Verifique se a borda superior do monitor externo permanece próxima "
                            "à linha horizontal dos olhos e a distância confortável de leitura."
                        ),
                        confidence=0.6,
                        requires_confirmation=True,
                    )
                )

        if "chair_support" not in seen_categories:
            observations.append(
                SetupObservation(
                    category="chair_support",
                    status="inadequado"
                    if "FORWARD_HEAD" in routine.dominant_deviations
                    else "adequado",
                    description=(
                        "Confirme o apoio dos pés no piso ou suporte e o encosto ajustado à "
                        "região lombar para reduzir projeção anterior do tronco."
                    ),
                    confidence=0.58,
                    requires_confirmation=True,
                )
            )

        if "lighting" not in seen_categories:
            observations.append(
                SetupObservation(
                    category="lighting",
                    status="adequado",
                    description=(
                        "Avalie visualmente se há reflexos diretos na tela ou contraste excessivo "
                        "no ambiente de trabalho."
                    ),
                    confidence=0.55,
                    requires_confirmation=True,
                )
            )

        limitations = [
            "Análise por imagem 2D única não mede ângulos antropométricos exatos nem substitui avaliação presencial.",
            "Todas as observações exigem confirmação visual do usuário no posto de trabalho.",
        ]
        if not self.llm_client.is_configured:
            limitations.append(
                "Modelo multimodal remoto indisponível (GEMINI_API_KEY não configurada): observações geradas por checklist ergonômico estruturado."
            )
        elif has_image:
            limitations.append(
                "A análise automática da foto falhou nesta requisição: observações geradas por "
                "checklist ergonômico estruturado."
            )
        if not has_image:
            limitations.append(
                "Nenhuma foto foi enviada nesta requisição; análise baseada apenas no perfil de equipamento e pistas informadas."
            )

        return observations, limitations

    def analyze(
        self,
        *,
        image_base64: str | None = None,
        image_mime_type: str = "image/jpeg",
        routine: UserRoutineContext | None = None,
        manual_cues: list[str] | None = None,
    ) -> tuple[SetupAnalysis, bool]:
        """Executa análise do posto de trabalho em memória.

        Retorna `(SetupAnalysis, used_multimodal_llm)`.
        """
        resolved_routine = routine or UserRoutineContext()
        resolved_cues = manual_cues or []
        image: SanitizedImage | None = None

        if image_base64:
            # O mime_type declarado é ignorado: o formato real vem dos magic bytes.
            image = sanitize_setup_image(decode_setup_image(image_base64))

        try:
            if image is not None:
                llm_analysis = self._analyze_with_gemini(image)
                if llm_analysis is not None:
                    if not llm_analysis.observations and (
                        resolved_cues or resolved_routine.equipment_type
                    ):
                        fallback_obs, fallback_limits = self._build_fallback_observations(
                            resolved_routine,
                            resolved_cues,
                            has_image=True,
                        )
                        llm_analysis = llm_analysis.model_copy(
                            update={
                                "observations": fallback_obs,
                                "limitations": llm_analysis.limitations or fallback_limits,
                            }
                        )
                    return llm_analysis, True

            observations, limitations = self._build_fallback_observations(
                resolved_routine,
                resolved_cues,
                has_image=image is not None,
            )
            return (
                SetupAnalysis(
                    analysis_id=uuid4(),
                    observations=observations,
                    limitations=limitations,
                ),
                False,
            )
        finally:
            # Garante descarte imediato da referência dos bytes da imagem em memória (RNF02)
            image = None
