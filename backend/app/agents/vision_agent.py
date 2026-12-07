"""Agente de Visão: extrai observações estruturadas da foto do posto de trabalho (RF15/RF16/RNF02).

A imagem recebida é validada e processada apenas em memória (retenção zero: nenhuma imagem
é gravada em disco, banco ou logs). Quando a chave do Gemini não está configurada ou a API
externa falha, aplica fallback heurístico estruturado com ressalvas explícitas.
"""

from __future__ import annotations

import base64
import json
import logging
import re
from uuid import uuid4

from app.llm.client import GeminiClient
from app.schemas.contracts import (
    SetupAnalysis,
    SetupObservation,
    UserRoutineContext,
)

logger = logging.getLogger(__name__)

MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB

_VISION_PROMPT = """Você é o Agente de Visão ergonômica do ErgoAI.
Analise a foto do posto de trabalho e retorne APENAS um JSON válido com a estrutura:
{
  "observations": [
    {
      "category": "monitor_height | chair_support | desk_distance | lighting | keyboard_mouse",
      "status": "adequado | inadequado",
      "description": "descrição objetiva e educativa em português do Brasil",
      "confidence": 0.0 a 1.0,
      "requires_confirmation": true
    }
  ],
  "limitations": ["lista de limitações visuais da foto (ângulo, iluminação, oclusão)"]
}
Regras obrigatórias:
- Não emita diagnósticos médicos ou avaliações clínicas.
- Não identifique pessoas nem descreva características pessoais.
- Sempre informe limitações relevantes da análise a partir de uma única imagem 2D.
"""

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
        raise ValueError("Imagem excede o limite máximo de 5 MB.")
    return raw


class VisionAgent:
    """Extrai observações estruturadas (`SetupAnalysis`) a partir da foto do posto de trabalho."""

    def __init__(self, llm_client: GeminiClient | None = None) -> None:
        self.llm_client = llm_client or GeminiClient()

    def _analyze_with_gemini(
        self,
        image_bytes: bytes,
        mime_type: str,
    ) -> tuple[list[SetupObservation], list[str]] | None:
        if not self.llm_client.is_configured:
            return None
        try:
            from google import genai
            from google.genai import types

            client = genai.Client(api_key=self.llm_client.api_key)
            response = client.models.generate_content(
                model=self.llm_client.model,
                contents=[
                    _VISION_PROMPT,
                    types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
                ],
            )
            raw_text = getattr(response, "text", None)
            if not isinstance(raw_text, str) or not raw_text.strip():
                return None
            match = re.search(r"\{.*\}", raw_text, flags=re.DOTALL)
            if not match:
                return None
            parsed = json.loads(match.group(0))
            observations = [
                SetupObservation.model_validate(item)
                for item in parsed.get("observations", [])
                if isinstance(item, dict)
            ]
            limitations = [
                str(lim).strip()
                for lim in parsed.get("limitations", [])
                if str(lim).strip()
            ]
            if not observations:
                return None
            return observations, limitations
        except Exception as exc:  # noqa: BLE001 - degradação controlada para fallback determinístico
            logger.warning("Agente de Visão: fallback ativado após erro no Gemini (%s).", exc)
            return None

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
                    status="inadequado" if "FORWARD_HEAD" in routine.dominant_deviations else "adequado",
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
        image_bytes: bytes | None = None

        if image_base64:
            image_bytes = decode_setup_image(image_base64)

        try:
            if image_bytes is not None:
                llm_result = self._analyze_with_gemini(image_bytes, image_mime_type)
                if llm_result is not None:
                    observations, limitations = llm_result
                    if not limitations:
                        limitations = [
                            "Estimativa visual a partir de foto única 2D; requer confirmação do usuário."
                        ]
                    return (
                        SetupAnalysis(
                            analysis_id=uuid4(),
                            observations=observations,
                            limitations=limitations,
                        ),
                        True,
                    )

            observations, limitations = self._build_fallback_observations(
                resolved_routine,
                resolved_cues,
                has_image=image_bytes is not None,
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
            image_bytes = None
