"""Retriever híbrido (BM25Okapi + ChromaDB via RRF) com filtro nativo por `scope`."""

from __future__ import annotations

import json
import logging
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from rank_bm25 import BM25Okapi

from app.schemas.contracts import EvidenceItem

logger = logging.getLogger(__name__)

COLECAO = "ergonomia"
RRF_K = 60.0  # Parâmetro padrão da literatura de RRF (fixo, não tunado no conjunto de teste)
# Limiares de corte de relevância calibrados empiricamente no corpus real (507 chunks, L2 quadrática no ChromaDB).
# Em vetores L2-normalizados, distância L2² = 1.20 equivale a similaridade de cosseno >= 0.40.
DEFAULT_MAX_VECTOR_DISTANCE = 1.20
DEFAULT_MIN_BM25_SCORE = 6.0
_MIN_CORPUS_FOR_BM25_THRESHOLD = 20

RetrievalMode = Literal["vector", "vector_filtered", "bm25_filtered", "hybrid_filtered"]
ScopeFilter = Literal["auto", "general", "checkout", "telemarketing", "all"]
VALID_SCOPES = frozenset({"general", "checkout", "telemarketing"})

_STOPWORDS_PT = {
    "a", "ao", "aos", "as", "com", "como", "da", "das", "de", "do", "dos", "e",
    "em", "entre", "na", "nas", "no", "nos", "o", "os", "ou", "para", "pela",
    "pelas", "pelo", "pelos", "por", "qual", "quais", "quando", "que", "se",
    "sem", "ser", "sua", "suas", "um", "uma", "sobre", "devo", "posso",
}

# NR-17: Anexo I = Operadores de Checkout; Anexo II = Teleatendimento/Telemarketing.
_CHECKOUT_TERMS = ("checkout", "operador de caixa", "supermercado")
_TELEMARKETING_TERMS = ("telemarketing", "call center", "teleatendimento")
_RE_ANEXO_II = re.compile(r"\banexo\s+(?:ii|2)\b", re.I)
_RE_ANEXO_I = re.compile(r"\banexo\s+(?:i|1)\b", re.I)


def normalize_text(text: str) -> str:
    """Normaliza acentuação, caixa e espaços para busca lexical."""
    lowered = text.lower().strip()
    decomposed = unicodedata.normalize("NFD", lowered)
    without_accents = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", without_accents)


def tokenize(text: str) -> list[str]:
    """Tokeniza texto removendo pontuação e stopwords em português."""
    norm = normalize_text(text)
    tokens = re.findall(r"[a-z0-9]+", norm)
    return [tok for tok in tokens if len(tok) > 1 and tok not in _STOPWORDS_PT]


def infer_chunk_scope(meta: dict[str, Any] | None) -> str:
    """Obtém o escopo de aplicabilidade do chunk (com fallback pela seção para chunks antigos)."""
    if not meta:
        return "general"
    raw_scope = str(meta.get("scope", "")).strip().lower()
    if raw_scope in VALID_SCOPES:
        return raw_scope
    section = str(meta.get("section") or "")
    if _RE_ANEXO_II.search(section):
        return "telemarketing"
    if _RE_ANEXO_I.search(section):
        return "checkout"
    return "general"


def resolve_allowed_scopes(scope: ScopeFilter, normalized_query: str) -> set[str] | None:
    """Resolve o conjunto de escopos permitidos (None = sem filtro)."""
    if scope == "all":
        return None
    if scope in VALID_SCOPES:
        return {scope}
    # Modo "auto": consultas gerais restringem a "general", liberando anexos apenas se citados na consulta.
    allowed = {"general"}
    if _RE_ANEXO_I.search(normalized_query) or any(t in normalized_query for t in _CHECKOUT_TERMS):
        allowed.add("checkout")
    if _RE_ANEXO_II.search(normalized_query) or any(t in normalized_query for t in _TELEMARKETING_TERMS):
        allowed.add("telemarketing")
    return allowed


def _build_chroma_where(allowed_scopes: set[str] | None) -> dict[str, Any] | None:
    if allowed_scopes is None:
        return None
    ordered = sorted(allowed_scopes)
    if len(ordered) == 1:
        return {"scope": ordered[0]}
    return {"scope": {"$in": ordered}}


@dataclass(frozen=True)
class RetrievedChunk:
    """Chunk recuperado com metadados rastreáveis."""

    chunk_id: str
    document_id: str
    source: str
    section: str | None
    page: int | None
    text: str
    score: float
    scope: str = "general"
    url: str | None = None

    def to_evidence_item(self, *, exact_quote: str | None = None) -> EvidenceItem:
        """Converte o chunk recuperado para EvidenceItem com `exact_quote` literal."""
        return EvidenceItem(
            document_id=self.document_id,
            source=self.source,
            section=self.section,
            page=self.page,
            url=self.url,
            exact_quote=self.text if exact_quote is None else exact_quote,
        )


def chunks_to_evidence(chunks: list[RetrievedChunk]) -> list[EvidenceItem]:
    """Converte uma lista de chunks recuperados para `GroundedRecommendation.evidence[]`."""
    return [c.to_evidence_item() for c in chunks if c.text]


def _classify_embedder_kind(
    embedder_name: str | None,
    embedder_loaded: bool,
) -> Literal["semantic", "hash", "none"]:
    if not embedder_loaded or not embedder_name:
        return "none"
    if embedder_name.strip().lower() == "hash":
        return "hash"
    return "semantic"


class HybridRetriever:
    """Busca híbrida combinando BM25Okapi (corpus JSONL) e ChromaDB vetorial com filtro por `scope` e RRF."""

    def __init__(
        self,
        chroma_persist_dir: str | Path,
        corpus_chunks_path: str | Path,
        kb_manifest_path: str | Path | None = None,
        embedder_override: str | None = None,
        max_vector_distance: float | None = None,
        min_bm25_score: float | None = None,
        *,
        expected_embedder: str | None = None,
        require_index_manifest: bool = False,
    ) -> None:
        self.chroma_persist_dir = Path(chroma_persist_dir)
        self.corpus_chunks_path = Path(corpus_chunks_path)
        self.kb_manifest_path = Path(kb_manifest_path) if kb_manifest_path else None
        self.embedder_override = embedder_override
        self.expected_embedder = expected_embedder
        self.require_index_manifest = require_index_manifest or bool(expected_embedder)
        self.max_vector_distance = max_vector_distance
        self.min_bm25_score = min_bm25_score

        self._corpus_records: list[dict[str, Any]] = []
        self._corpus_tokens: list[list[str]] = []
        self._bm25: BM25Okapi | None = None
        self._embedder_cache: tuple[str, Any] | None = None
        self._degradation_logged_reasons: set[str] = set()
        self._hash_embedder_warned: bool = False
        self._load_corpus()

    def _effective_min_bm25_score(self) -> float:
        if self.min_bm25_score is not None:
            return float(self.min_bm25_score)
        if len(self._corpus_records) >= _MIN_CORPUS_FOR_BM25_THRESHOLD:
            return DEFAULT_MIN_BM25_SCORE
        return 0.0

    def _effective_max_vector_distance(self, embedder_name: str | None) -> float | None:
        if self.max_vector_distance is not None:
            return float(self.max_vector_distance)
        if _classify_embedder_kind(embedder_name, True) == "hash":
            return None
        return DEFAULT_MAX_VECTOR_DISTANCE

    def _load_corpus(self) -> None:
        if not self.corpus_chunks_path.exists():
            return
        records: list[dict[str, Any]] = []
        for line in self.corpus_chunks_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except json.JSONDecodeError:
                continue
        if not records:
            return
        self._corpus_records = records
        self._corpus_tokens = [tokenize(str(r.get("text", ""))) for r in records]
        self._bm25 = BM25Okapi(self._corpus_tokens)

    def _read_manifest(self) -> dict[str, Any]:
        candidates = []
        if self.kb_manifest_path:
            candidates.append(self.kb_manifest_path)
        sibling = self.corpus_chunks_path.parent / "manifest.json"
        if not self.require_index_manifest and sibling not in candidates:
            candidates.append(sibling)
        for path in candidates:
            try:
                manifest = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(manifest, dict) and isinstance(manifest.get("parametros"), dict):
                return manifest
        return {}

    def _get_chroma_collection(self):
        if not self.chroma_persist_dir.exists():
            return None
        try:
            import chromadb

            client = chromadb.PersistentClient(path=str(self.chroma_persist_dir))
            return client.get_collection(COLECAO)
        except Exception:  # noqa: BLE001 - ChromaDB é opcional quando apenas BM25 está ativo
            return None

    def _warn_degradation_once(self, reason: str, mode: str) -> None:
        key = f"{mode}:{reason}"
        if key not in self._degradation_logged_reasons:
            self._degradation_logged_reasons.add(key)
            logger.warning(
                "Busca vetorial indisponível no modo '%s'; degradando para bm25_only (%s).",
                mode,
                reason,
            )

    def _warn_hash_embedder_once(self) -> None:
        if not self._hash_embedder_warned:
            self._hash_embedder_warned = True
            logger.warning(
                "Busca vetorial operando com embedder 'hash' (apenas testes/CI; sem embeddings semânticos reais)."
            )

    def _resolve_embedder(self) -> tuple[Any | None, str | None, str | None]:
        """Carrega o embedder configurado (com cache) e retorna (embedder, nome, erro)."""
        manifest_embedder = self._read_manifest().get("parametros", {}).get("embedder")
        if not isinstance(manifest_embedder, str) or not manifest_embedder.strip():
            manifest_embedder = None
        if self.require_index_manifest and not manifest_embedder:
            return (
                None,
                None,
                "Manifesto do índice ausente ou inválido; verifique RAG_MANIFEST_PATH.",
            )
        if self.expected_embedder and self.expected_embedder != manifest_embedder:
            reason = (
                f"Embedder esperado (RAG_EMBEDDER={self.expected_embedder}) "
                f"diverge do manifesto do índice ({manifest_embedder})."
            )
            return None, manifest_embedder, reason

        embedder_name = self.expected_embedder or self.embedder_override or manifest_embedder
        if not embedder_name:
            return None, None, "Nenhum embedder configurado no manifesto ou override."
        if self._embedder_cache is not None and self._embedder_cache[0] == embedder_name:
            if embedder_name.strip().lower() == "hash":
                self._warn_hash_embedder_once()
            return self._embedder_cache[1], embedder_name, None
        try:
            try:
                from knowledge_base.embed import get_embedder
            except ModuleNotFoundError:
                import sys

                repo_root = str(Path(__file__).resolve().parents[3])
                if repo_root not in sys.path:
                    sys.path.insert(0, repo_root)
                try:
                    from knowledge_base.embed import get_embedder
                except ModuleNotFoundError:
                    from sentence_transformers import SentenceTransformer

                    class _DirectSentenceTransformerEmbedder:
                        def __init__(self, model_name: str) -> None:
                            self.name = model_name
                            self.model = SentenceTransformer(model_name)

                        def encode(self, texts: list[str]) -> list[list[float]]:
                            return self.model.encode(texts, normalize_embeddings=True).tolist()

                    def get_embedder(name: str):  # type: ignore[misc]
                        return _DirectSentenceTransformerEmbedder(name)

            embedder = get_embedder(embedder_name)
            self._embedder_cache = (embedder_name, embedder)
            if embedder_name.strip().lower() == "hash":
                self._warn_hash_embedder_once()
            return embedder, embedder_name, None
        except Exception as exc:  # noqa: BLE001 - ambiente pode não ter --extra rag instalado
            reason = f"Falha ao carregar embedder '{embedder_name}': {exc}"
            return None, embedder_name, reason

    def _encode_for_chroma(self, query: str) -> tuple[list[list[float]] | None, str | None, str | None]:
        embedder, embedder_name, err = self._resolve_embedder()
        if embedder is None:
            return None, embedder_name, err
        try:
            return embedder.encode([query]), embedder_name, None
        except Exception as exc:  # noqa: BLE001
            return None, embedder_name, f"Falha ao gerar embedding da consulta: {exc}"

    def status(self) -> dict[str, Any]:
        """Retorna estado efetivo dos índices (ChromaDB, corpus BM25, embedder e eventual degradação)."""
        col = self._get_chroma_collection()
        chroma_count = 0
        if col is not None:
            try:
                chroma_count = int(col.count())
            except Exception:  # noqa: BLE001
                chroma_count = 0

        corpus_count = len(self._corpus_records)
        params = self._read_manifest().get("parametros", {})
        metadata_schema = params.get("metadata_schema")
        configured_name = self.embedder_override or params.get("embedder")
        embedder_name = configured_name if isinstance(configured_name, str) else None
        embedder_loaded = False
        embedder_kind: Literal["semantic", "hash", "none"] = "none"
        degraded_reason: str | None = None

        if chroma_count > 0:
            embedder_obj, resolved_name, emb_err = self._resolve_embedder()
            embedder_name = resolved_name or embedder_name
            if embedder_obj is not None:
                embedder_loaded = True
                embedder_kind = _classify_embedder_kind(embedder_name, True)
                mode = "hybrid_chroma_bm25"
                status_val = "indexed"
                if embedder_kind == "hash":
                    self._warn_hash_embedder_once()
                    degraded_reason = (
                        "Busca vetorial operando com embedder 'hash' "
                        "(apenas testes/CI, sem embeddings semânticos reais)."
                    )
                    detail = (
                        f"Índice vetorial ChromaDB ativo ({chroma_count} chunks) com busca híbrida BM25 "
                        "em modo hash (apenas testes/CI, sem embeddings semânticos reais)."
                    )
                else:
                    detail = f"Índice vetorial ChromaDB ativo ({chroma_count} chunks) com busca híbrida BM25."
            else:
                degraded_reason = emb_err or "Embedder vetorial indisponível."
                if corpus_count > 0:
                    mode = "bm25_only"
                    status_val = "not_indexed"
                    detail = (
                        f"ChromaDB presente ({chroma_count} chunks), mas embedder indisponível; "
                        f"operando em modo degradado bm25_only ({degraded_reason})."
                    )
                else:
                    mode = "unavailable"
                    status_val = "not_indexed"
                    detail = f"Busca vetorial indisponível ({degraded_reason}) e corpus BM25 ausente."
        elif corpus_count > 0:
            mode = "bm25_only"
            status_val = "not_indexed"
            degraded_reason = "Índice ChromaDB ausente ou vazio."
            detail = (
                f"ChromaDB não indexado; corpus versionado disponível ({corpus_count} chunks) "
                "em modo degradado bm25_only."
            )
        else:
            mode = "unavailable"
            status_val = "not_indexed"
            degraded_reason = "Índice ChromaDB e corpus BM25 indisponíveis."
            detail = "Base de conhecimento ainda não indexada."

        return {
            "status": status_val,
            "detail": detail,
            "chroma_chunks": chroma_count,
            "corpus_chunks": corpus_count,
            "retrieval_mode": mode,
            "metadata_schema": metadata_schema if isinstance(metadata_schema, str) else None,
            "embedder": embedder_name,
            "embedder_kind": embedder_kind,
            "embedder_loaded": embedder_loaded,
            "degraded_reason": degraded_reason,
        }

    def retrieve(
        self,
        query: str,
        top_k: int = 3,
        *,
        mode: RetrievalMode = "hybrid_filtered",
        scope: ScopeFilter = "auto",
    ) -> list[RetrievedChunk]:
        """Recupera até `top_k` chunks relevantes conforme `mode` e filtro `scope`.

        Modos suportados:
        - `vector`: apenas ChromaDB, sem filtro de escopo (baseline).
        - `vector_filtered`: apenas ChromaDB, com filtro nativo `where={"scope": ...}`.
        - `bm25_filtered`: apenas BM25Okapi sobre `chunks.jsonl`, com filtro de escopo.
        - `hybrid_filtered` (padrão): BM25Okapi + ChromaDB com filtro de escopo, fundidos via RRF (k=60).
        """
        query_tokens = tokenize(query)
        if not query_tokens:
            return []

        norm_query = normalize_text(query)
        use_bm25 = mode in ("bm25_filtered", "hybrid_filtered")
        use_vector = mode in ("vector", "vector_filtered", "hybrid_filtered")
        allowed_scopes = None if mode == "vector" else resolve_allowed_scopes(scope, norm_query)

        rrf_scores: dict[str, float] = {}
        chunk_by_id: dict[str, dict[str, Any]] = {}

        # 1. Busca lexical BM25Okapi no corpus JSONL (com corte mínimo de relevância)
        if use_bm25 and self._bm25 is not None and self._corpus_records:
            min_bm25 = self._effective_min_bm25_score()
            bm25_scores = self._bm25.get_scores(query_tokens)
            ranked_indices = sorted(
                range(len(bm25_scores)),
                key=lambda idx: bm25_scores[idx],
                reverse=True,
            )
            rank = 1
            for idx in ranked_indices:
                score = float(bm25_scores[idx])
                if score <= 0.0 or score < min_bm25:
                    break
                rec = self._corpus_records[idx]
                meta = rec.get("metadata", {})
                chunk_scope = infer_chunk_scope(meta)
                if allowed_scopes is not None and chunk_scope not in allowed_scopes:
                    continue
                cid = str(rec.get("id", f"bm25-{idx}"))
                chunk_by_id[cid] = rec
                rrf_scores[cid] = rrf_scores.get(cid, 0.0) + 1.0 / (RRF_K + rank)
                rank += 1
                if rank > max(top_k * 4, 15):
                    break

        # 2. Busca vetorial no ChromaDB (com filtro nativo por `scope` e corte por distância)
        if use_vector:
            col = self._get_chroma_collection()
            if col is None:
                self._warn_degradation_once("Índice ChromaDB ausente ou indisponível.", mode)
            else:
                emb, embedder_name, emb_err = self._encode_for_chroma(query)
                if emb is None:
                    self._warn_degradation_once(emb_err or "Embedder vetorial indisponível.", mode)
                else:
                    try:
                        n_candidates = top_k if mode == "vector" else max(top_k * 4, 12)
                        query_kwargs: dict[str, Any] = {
                            "query_embeddings": emb,
                            "n_results": n_candidates,
                            "include": ["documents", "metadatas", "distances"],
                        }
                        where_filter = _build_chroma_where(allowed_scopes)
                        if where_filter is not None:
                            query_kwargs["where"] = where_filter
                        res = col.query(**query_kwargs)
                        ids = res.get("ids", [[]])[0]
                        docs = res.get("documents", [[]])[0]
                        metas = res.get("metadatas", [[]])[0]
                        raw_dists = res.get("distances")
                        dists = raw_dists[0] if raw_dists else [None] * len(ids)
                        max_dist = self._effective_max_vector_distance(embedder_name)
                        rank = 1
                        for cid, doc, meta, dist in zip(ids, docs, metas, dists):
                            if max_dist is not None and dist is not None and float(dist) > max_dist:
                                continue
                            chunk_scope = infer_chunk_scope(meta)
                            if allowed_scopes is not None and chunk_scope not in allowed_scopes:
                                continue
                            cid_str = str(cid)
                            if cid_str not in chunk_by_id:
                                chunk_by_id[cid_str] = {
                                    "id": cid_str,
                                    "text": doc,
                                    "metadata": meta,
                                }
                            rrf_scores[cid_str] = rrf_scores.get(cid_str, 0.0) + 1.0 / (RRF_K + rank)
                            rank += 1
                    except Exception as exc:  # noqa: BLE001 - fallback seguro para BM25 no modo híbrido
                        self._warn_degradation_once(f"Falha na consulta ao ChromaDB: {exc}", mode)

        if not rrf_scores:
            return []

        ordered_ids = sorted(rrf_scores, key=lambda cid: rrf_scores[cid], reverse=True)[:top_k]
        results: list[RetrievedChunk] = []
        for cid in ordered_ids:
            rec = chunk_by_id[cid]
            meta = rec.get("metadata", {})
            raw_page = meta.get("page")
            page = int(raw_page) if isinstance(raw_page, (int, float)) else None
            raw_url = meta.get("url")
            results.append(
                RetrievedChunk(
                    chunk_id=cid,
                    document_id=str(meta.get("document_id", "desconhecido")),
                    source=str(meta.get("source", meta.get("title", "Fonte oficial"))),
                    section=meta.get("section"),
                    page=page,
                    text=str(rec.get("text", "")),
                    score=round(rrf_scores[cid], 6),
                    scope=infer_chunk_scope(meta),
                    url=raw_url if isinstance(raw_url, str) and raw_url else None,
                )
            )
        return results
