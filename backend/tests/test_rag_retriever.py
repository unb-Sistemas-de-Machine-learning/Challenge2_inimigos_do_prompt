"""Testes unitários do HybridRetriever (BM25Okapi + ChromaDB + filtro `scope` + RRF) e /knowledge/status."""

from __future__ import annotations

import json
import logging
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import routes
from app.main import app
from app.rag.retriever import (
    HybridRetriever,
    chunks_to_evidence,
    infer_chunk_scope,
    resolve_allowed_scopes,
)
from app.schemas.contracts import EvidenceItem
from knowledge_base.ingest import reconstruir_de_chunks


def _build_mini_corpus(tmp_path: Path) -> tuple[Path, Path, Path]:
    corpus_dir = tmp_path / "corpus"
    corpus_dir.mkdir()
    chunks_path = corpus_dir / "chunks.jsonl"
    registros = [
        {
            "id": "nr17-geral-1",
            "text": "17.7.3.1 Os equipamentos devem permitir ajuste da tela e altura do monitor no escritório.",
            "metadata": {
                "document_id": "nr17",
                "title": "NR-17 - Ergonomia",
                "source": "Ministério do Trabalho e Emprego",
                "section": "17.7 Trabalho com máquinas, equipamentos e ferramentas manuais",
                "scope": "general",
                "page": 7,
                "url": "https://example.org/nr17",
                "document_type": "official",
                "version": "Portaria MTP nº 4.219/2022",
                "license": "Ato normativo oficial",
                "chunk": 0,
            },
        },
        {
            "id": "nr17-anexo1-checkout",
            "text": "4.4 Pesagem de mercadorias pelo operador de checkout com balança nivelada e monitor no caixa.",
            "metadata": {
                "document_id": "nr17",
                "title": "NR-17 - Ergonomia",
                "source": "Ministério do Trabalho e Emprego",
                "section": "Anexo I - Trabalho dos Operadores de Checkout",
                "scope": "checkout",
                "page": 11,
                "url": "https://example.org/nr17",
                "document_type": "official",
                "version": "Portaria MTP nº 4.219/2022",
                "license": "Ato normativo oficial",
                "chunk": 0,
            },
        },
        {
            "id": "nr17-anexo2-telemarketing",
            "text": "3.1 Bancada de teleatendimento com regulagem independente de teclado e altura do monitor de 26 cm.",
            "metadata": {
                "document_id": "nr17",
                "title": "NR-17 - Ergonomia",
                "source": "Ministério do Trabalho e Emprego",
                "section": "Anexo II - Trabalho em Teleatendimento/Telemarketing",
                "scope": "telemarketing",
                "page": 14,
                "url": "https://example.org/nr17",
                "document_type": "official",
                "version": "Portaria MTP nº 4.219/2022",
                "license": "Ato normativo oficial",
                "chunk": 0,
            },
        },
        {
            "id": "oms-sedentario-1",
            "text": "Adults should limit sedentary behaviour and replace sitting time with physical activity.",
            "metadata": {
                "document_id": "oms2020",
                "title": "WHO guidelines",
                "source": "World Health Organization",
                "section": "unspecified",
                "scope": "general",
                "page": 12,
                "url": "https://example.org/oms2020",
                "document_type": "official",
                "version": "2020",
                "license": "CC BY-NC-SA 3.0 IGO",
                "chunk": 0,
            },
        },
    ]
    chunks_path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in registros) + "\n",
        encoding="utf-8",
    )
    idx_dir = tmp_path / "chroma"
    manifest_path = tmp_path / "processed" / "manifest.json"
    reconstruir_de_chunks(
        chunks_path=chunks_path,
        index_dir=idx_dir,
        manifest_path=manifest_path,
        embedder_name="hash",
    )
    return chunks_path, idx_dir, manifest_path


def test_correcao_inversao_anexo_i_checkout_e_anexo_ii_telemarketing() -> None:
    # NR-17: Anexo I = Checkout; Anexo II = Teleatendimento/Telemarketing
    assert infer_chunk_scope({"section": "Anexo I - Trabalho dos Operadores de Checkout"}) == "checkout"
    assert infer_chunk_scope({"section": "Anexo II - Trabalho em Teleatendimento/Telemarketing"}) == "telemarketing"
    assert infer_chunk_scope({"section": "17.6 Mobiliário dos postos de trabalho"}) == "general"
    assert infer_chunk_scope({"scope": "checkout", "section": "qualquer"}) == "checkout"

    assert resolve_allowed_scopes("auto", "altura do monitor no escritorio") == {"general"}
    assert resolve_allowed_scopes("auto", "operador de checkout balanca") == {"general", "checkout"}
    assert resolve_allowed_scopes("auto", "anexo i nr 17") == {"general", "checkout"}
    assert resolve_allowed_scopes("auto", "pausas em teleatendimento e telemarketing") == {
        "general",
        "telemarketing",
    }
    assert resolve_allowed_scopes("auto", "anexo ii nr 17") == {"general", "telemarketing"}
    assert resolve_allowed_scopes("general", "telemarketing") == {"general"}
    assert resolve_allowed_scopes("checkout", "qualquer") == {"checkout"}
    assert resolve_allowed_scopes("all", "qualquer") is None


def test_quatro_modos_de_recuperacao_filtro_scope_e_evidence_literal(tmp_path: Path) -> None:
    pytest.importorskip("chromadb")
    chunks_path, idx_dir, manifest_path = _build_mini_corpus(tmp_path)
    retriever = HybridRetriever(
        chroma_persist_dir=idx_dir,
        corpus_chunks_path=chunks_path,
        kb_manifest_path=manifest_path,
        expected_embedder="hash",
    )

    # 1) vector (sem filtro) pode retornar chunks de qualquer escopo
    res_vec = retriever.retrieve("altura do monitor", top_k=4, mode="vector", scope="all")
    assert len(res_vec) == 4
    assert {c.scope for c in res_vec} == {"general", "checkout", "telemarketing"}

    # 2) vector_filtered com scope="general" bloqueia checkout e telemarketing no ChromaDB
    res_vec_f = retriever.retrieve("altura do monitor", top_k=4, mode="vector_filtered", scope="general")
    assert len(res_vec_f) >= 1
    assert all(c.scope == "general" for c in res_vec_f)
    assert all(c.url in {"https://example.org/nr17", "https://example.org/oms2020"} for c in res_vec_f)

    # 3) bm25_filtered com scope="general" retorna o chunk geral da NR-17 e bloqueia anexos
    res_bm25_f = retriever.retrieve("altura do monitor", top_k=3, mode="bm25_filtered", scope="general")
    assert len(res_bm25_f) == 1
    assert res_bm25_f[0].chunk_id == "nr17-geral-1"
    assert res_bm25_f[0].scope == "general"
    assert res_bm25_f[0].url == "https://example.org/nr17"

    # 4) hybrid_filtered combina BM25 + ChromaDB via RRF mantendo filtro de escopo
    res_hyb = retriever.retrieve("altura do monitor", top_k=3, mode="hybrid_filtered", scope="general")
    assert len(res_hyb) >= 1
    assert res_hyb[0].chunk_id == "nr17-geral-1"
    assert all(c.scope == "general" for c in res_hyb)
    # RRF determinístico: presente em ambos (BM25 + vetorial) deve ter score > 1/(60+1)
    assert res_hyb[0].score > round(1.0 / 61.0, 6)

    # Consulta explícita de checkout recupera Anexo I (e não Anexo II)
    res_chk = retriever.retrieve("operador de checkout balanca", top_k=2, mode="hybrid_filtered", scope="checkout")
    assert len(res_chk) == 1
    assert res_chk[0].chunk_id == "nr17-anexo1-checkout"

    # Consulta explícita de teleatendimento recupera Anexo II (e não Anexo I)
    res_tm = retriever.retrieve("bancada teleatendimento", top_k=2, mode="hybrid_filtered", scope="telemarketing")
    assert len(res_tm) == 1
    assert res_tm[0].chunk_id == "nr17-anexo2-telemarketing"

    # Conversão limpa para EvidenceItem com exact_quote literal
    evidencias = chunks_to_evidence(res_hyb)
    assert all(isinstance(ev, EvidenceItem) for ev in evidencias)
    assert evidencias[0].document_id == "nr17"
    assert evidencias[0].exact_quote == res_hyb[0].text
    assert evidencias[0].url == "https://example.org/nr17"


@pytest.mark.parametrize(
    ("expected_embedder", "manifest_override", "reason"),
    [
        ("hash", "valid", None),
        ("", "valid", None),
        ("outro-modelo", "valid", "diverge do manifesto"),
        ("hash", None, "Manifesto do índice ausente ou inválido"),
        ("hash", "invalid", "Manifesto do índice ausente ou inválido"),
        ("", "missing", "Manifesto do índice ausente ou inválido"),
        ("", "invalid", "Manifesto do índice ausente ou inválido"),
    ],
)
def test_api_valida_embedder_com_o_manifesto_do_indice_personalizado(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    expected_embedder: str,
    manifest_override: str | None,
    reason: str | None,
) -> None:
    pytest.importorskip("chromadb")
    chunks_path, idx_dir, manifest_path = _build_mini_corpus(tmp_path)
    # O manifesto do corpus existe, mas só pode servir de fallback no fluxo padrão.
    (chunks_path.parent / "manifest.json").write_text(
        manifest_path.read_text(encoding="utf-8"), encoding="utf-8",
    )
    monkeypatch.setenv("RAG_EMBEDDER", expected_embedder)
    monkeypatch.setenv("CHROMA_PERSIST_DIR", str(idx_dir))
    monkeypatch.setenv("RAG_MANIFEST_PATH", str(manifest_path) if manifest_override else "")
    if manifest_override == "invalid":
        manifest_path.write_text('{"parametros": []}', encoding="utf-8")
    elif manifest_override == "missing":
        manifest_path.unlink()
    monkeypatch.setattr(routes, "CORPUS_CHUNKS_PATH", chunks_path)

    with TestClient(app) as client:
        response = client.get("/api/v1/knowledge/status")
        retriever = app.state.retriever
        vector_hits = retriever.retrieve("altura do monitor", mode="vector_filtered")
        hits = retriever.retrieve("altura do monitor")
        bm25_hits = retriever.retrieve("altura do monitor", mode="bm25_filtered")

    assert response.status_code == 200
    status = response.json()
    if reason is None:
        assert status["retrieval_mode"] == "hybrid_chroma_bm25"
        assert status["embedder"] == "hash"
        assert vector_hits
        assert hits[0].score > bm25_hits[0].score
    else:
        assert status["retrieval_mode"] == "bm25_only"
        assert reason in status["degraded_reason"]
        assert vector_hits == []
        assert hits == bm25_hits


def test_endpoint_knowledge_status_reflete_estado_real(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("chromadb")
    chunks_path, idx_dir, manifest_path = _build_mini_corpus(tmp_path)
    client = TestClient(app)

    # Caso 1: ChromaDB indexado
    monkeypatch.setattr(
        routes,
        "_get_knowledge_retriever",
        lambda: HybridRetriever(
            chroma_persist_dir=idx_dir,
            corpus_chunks_path=chunks_path,
            kb_manifest_path=manifest_path,
        ),
    )
    resp_ok = client.get("/api/v1/knowledge/status")
    assert resp_ok.status_code == 200
    body_ok = resp_ok.json()
    assert body_ok["status"] == "indexed"
    assert body_ok["chroma_chunks"] == 4
    assert body_ok["corpus_chunks"] == 4
    assert body_ok["retrieval_mode"] == "hybrid_chroma_bm25"
    assert body_ok["metadata_schema"] == "spec-6.5-v2"
    assert body_ok["embedder"] == "hash"
    assert body_ok["embedder_kind"] == "hash"
    assert body_ok["embedder_loaded"] is True
    assert body_ok["degraded_reason"] and "hash" in body_ok["degraded_reason"].lower()

    # Caso 2: ChromaDB ausente, apenas corpus BM25
    monkeypatch.setattr(
        routes,
        "_get_knowledge_retriever",
        lambda: HybridRetriever(
            chroma_persist_dir=tmp_path / "inexistente",
            corpus_chunks_path=chunks_path,
            kb_manifest_path=manifest_path,
        ),
    )
    resp_bm25 = client.get("/api/v1/knowledge/status")
    assert resp_bm25.status_code == 200
    body_bm25 = resp_bm25.json()
    assert body_bm25["status"] == "not_indexed"
    assert body_bm25["chroma_chunks"] == 0
    assert body_bm25["corpus_chunks"] == 4
    assert body_bm25["retrieval_mode"] == "bm25_only"
    assert body_bm25["embedder_kind"] == "none"
    assert body_bm25["embedder_loaded"] is False
    assert body_bm25["degraded_reason"]


def test_embedder_hash_sinalizado_no_status_e_log_warning(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    pytest.importorskip("chromadb")
    import knowledge_base.embed as embed_mod

    chunks_path, idx_dir, manifest_path = _build_mini_corpus(tmp_path)
    retriever_hash = HybridRetriever(
        chroma_persist_dir=idx_dir,
        corpus_chunks_path=chunks_path,
        kb_manifest_path=manifest_path,
        embedder_override="hash",
    )

    with caplog.at_level(logging.WARNING, logger="app.rag.retriever"):
        st1 = retriever_hash.status()
        st2 = retriever_hash.status()

    assert st1["retrieval_mode"] == "hybrid_chroma_bm25"
    assert st1["embedder"] == "hash"
    assert st1["embedder_kind"] == "hash"
    assert st1["embedder_loaded"] is True
    assert st1["degraded_reason"] and "hash" in st1["degraded_reason"].lower()
    assert st2["embedder_kind"] == "hash"
    hash_warnings = [r for r in caplog.records if r.levelno == logging.WARNING and "hash" in r.message.lower()]
    assert len(hash_warnings) == 1

    # Contraste: embedder semântico real reporta embedder_kind="semantic" e degraded_reason=None
    class _FakeSemanticEmbedder:
        def encode(self, texts: list[str]) -> list[list[float]]:
            return [[0.0] * 384 for _ in texts]

    monkeypatch.setattr(embed_mod, "get_embedder", lambda name: _FakeSemanticEmbedder())
    retriever_sem = HybridRetriever(
        chroma_persist_dir=idx_dir,
        corpus_chunks_path=chunks_path,
        kb_manifest_path=manifest_path,
        embedder_override="sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
    )
    monkeypatch.setattr(routes, "_get_knowledge_retriever", lambda: retriever_sem)
    client = TestClient(app)
    resp_sem = client.get("/api/v1/knowledge/status")
    assert resp_sem.status_code == 200
    body_sem = resp_sem.json()
    assert body_sem["status"] == "indexed"
    assert body_sem["retrieval_mode"] == "hybrid_chroma_bm25"
    assert body_sem["embedder_kind"] == "semantic"
    assert body_sem["embedder_loaded"] is True
    assert body_sem["degraded_reason"] is None


def test_degradacao_explicita_quando_embedder_falha_com_chroma_presente(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    pytest.importorskip("chromadb")
    import knowledge_base.embed as embed_mod

    chunks_path, idx_dir, manifest_path = _build_mini_corpus(tmp_path)

    def _falhar_embedder(name: str):
        raise ModuleNotFoundError("No module named 'sentence_transformers'")

    monkeypatch.setattr(embed_mod, "get_embedder", _falhar_embedder)

    retriever = HybridRetriever(
        chroma_persist_dir=idx_dir,
        corpus_chunks_path=chunks_path,
        kb_manifest_path=manifest_path,
    )

    # 1) status() reporta modo efetivo bm25_only, embedder_loaded=False e motivo explícito
    st = retriever.status()
    assert st["chroma_chunks"] == 4
    assert st["corpus_chunks"] == 4
    assert st["retrieval_mode"] == "bm25_only"
    assert st["embedder_kind"] == "none"
    assert st["embedder_loaded"] is False
    assert st["degraded_reason"] and "sentence_transformers" in st["degraded_reason"]

    # 2) GET /api/v1/knowledge/status espelha os mesmos campos
    monkeypatch.setattr(routes, "_get_knowledge_retriever", lambda: retriever)
    client = TestClient(app)
    resp = client.get("/api/v1/knowledge/status")
    assert resp.status_code == 200
    body = resp.json()
    assert body["retrieval_mode"] == "bm25_only"
    assert body["embedder_kind"] == "none"
    assert body["embedder_loaded"] is False
    assert body["degraded_reason"] and "sentence_transformers" in body["degraded_reason"]

    # 3) retrieve() degrada para BM25 emitindo WARNING explícito apenas uma vez por instância (sem spam)
    with caplog.at_level(logging.WARNING, logger="app.rag.retriever"):
        hits_1 = retriever.retrieve("altura do monitor", top_k=2, mode="hybrid_filtered", scope="general")
        hits_2 = retriever.retrieve("altura do monitor", top_k=2, mode="hybrid_filtered", scope="general")

    assert len(hits_1) == 1 and hits_1[0].chunk_id == "nr17-geral-1"
    assert len(hits_2) == 1 and hits_2[0].chunk_id == "nr17-geral-1"
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "bm25_only" in warnings[0].message
    assert "sentence_transformers" in warnings[0].message


def test_corte_de_relevancia_vetorial_e_bm25_gera_insufficient_evidence(tmp_path: Path) -> None:
    pytest.importorskip("chromadb")
    from app.rag.pipeline import RagPipeline

    chunks_path, idx_dir, manifest_path = _build_mini_corpus(tmp_path)

    # 1) Corte por max_vector_distance: distância máxima 0.01 descarta candidatos distantes no ramo vetorial
    retriever_vec_strict = HybridRetriever(
        chroma_persist_dir=idx_dir,
        corpus_chunks_path=chunks_path,
        kb_manifest_path=manifest_path,
        max_vector_distance=0.01,
    )
    assert retriever_vec_strict.retrieve("receita bolo cenoura", top_k=3, mode="vector_filtered", scope="auto") == []

    # 2) Corte por min_bm25_score: limiar alto descarta matches lexicais fracos no ramo BM25
    retriever_bm25_strict = HybridRetriever(
        chroma_persist_dir=tmp_path / "inexistente",
        corpus_chunks_path=chunks_path,
        min_bm25_score=50.0,
    )
    assert retriever_bm25_strict.retrieve("altura do monitor", top_k=3, mode="bm25_filtered", scope="general") == []

    # 3) No RagPipeline, corte em ambos os ramos leva a mode="insufficient_evidence" e grounded=False
    retriever_both_strict = HybridRetriever(
        chroma_persist_dir=idx_dir,
        corpus_chunks_path=chunks_path,
        kb_manifest_path=manifest_path,
        max_vector_distance=0.01,
        min_bm25_score=50.0,
    )
    pipeline = RagPipeline(retriever=retriever_both_strict)
    resp = pipeline.answer_question("qual a receita de bolo de cenoura?")
    assert resp.mode == "insufficient_evidence"
    assert resp.grounded is False
    assert resp.evidence == []
