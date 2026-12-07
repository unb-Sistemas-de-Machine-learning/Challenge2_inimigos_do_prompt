"""Agente RAG: recupera diretrizes rastreáveis nas fontes oficiais (NR-17 e OMS 2020)."""

from __future__ import annotations

from app.rag.pipeline import RagPipeline, extract_literal_quote
from app.schemas.contracts import (
    EvidenceItem,
    SetupObservation,
    UserRoutineContext,
)

_CATEGORY_QUERY_TERMS: dict[str, str] = {
    "monitor_height": "posicionamento monitor altura olhos tela conforto visual NR-17",
    "chair_support": "assento cadeira encosto apoio lombar pés postura sentada NR-17",
    "desk_distance": "distância monitor mobiliário superfície trabalho NR-17",
    "lighting": "iluminação reflexo ofuscamento tela conforto visual NR-17",
    "keyboard_mouse": "teclado mouse apoio punhos antebraços altura mesa NR-17",
}


class RagAgent:
    """Recupera evidências literais verificadas (`exact_quote`) nas fontes oficiais."""

    def __init__(self, rag_pipeline: RagPipeline) -> None:
        self.rag_pipeline = rag_pipeline

    def retrieve_for_context(
        self,
        *,
        routine: UserRoutineContext,
        observations: list[SetupObservation] | None = None,
        question: str | None = None,
        top_k: int = 3,
    ) -> list[EvidenceItem]:
        """Recupera trechos literais deduplicados para ajustes de setup e rotina de pausas."""
        queries: list[str] = []

        if question and question.strip():
            queries.append(question.strip())

        for obs in observations or []:
            if obs.status == "inadequado":
                term = _CATEGORY_QUERY_TERMS.get(obs.category)
                if term:
                    queries.append(term)

        if routine.dominant_deviations:
            queries.append(
                f"ergonomia postura mobiliário {' '.join(routine.dominant_deviations)} NR-17"
            )

        # Sempre recupera diretriz oficial sobre pausas e comportamento sedentário (OMS/NR-17)
        queries.append("pausas ativas comportamento sedentário tempo sentado OMS NR-17")

        if not queries:
            queries.append("mobiliário posto de trabalho monitor cadeira pausas NR-17 OMS")

        collected: list[EvidenceItem] = []
        seen_keys: set[tuple[str, str]] = set()
        per_query_k = max(2, min(top_k, 4))

        for query in queries:
            chunks = self.rag_pipeline.retriever.retrieve(query, top_k=per_query_k)
            for chunk in chunks:
                quote = extract_literal_quote(chunk.text, query)
                if not quote or quote not in chunk.text:
                    continue
                dedup_key = (chunk.document_id, quote)
                if dedup_key in seen_keys:
                    continue
                seen_keys.add(dedup_key)
                collected.append(chunk.to_evidence_item(exact_quote=quote))
                if len(collected) >= max(top_k, 4):
                    return collected

        return collected
