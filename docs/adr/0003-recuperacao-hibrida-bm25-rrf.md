# ADR 0003 — Recuperação híbrida (`BM25Okapi` + ChromaDB via RRF) e filtro nativo por `scope`

- **Status:** ACEITA (v1)
- **Data:** 2026-11-28
- **Responsável:** Engenheiro de Dados
- **Relacionada a:** [ADR 0001](./0001-embeddings-vector-store-e-chunking.md), [ADR 0002](./0002-contrato-metadados-indice-e-secoes.md), `SPEC.md` §6.5 e §9.3

## Contexto

Na avaliação quantitativa do baseline vetorial puro (`evals/eval_metrics.py --parte rag -k 3`), a busca semântica isolada no ChromaDB apresentou **64,29% das consultas (9/14)** e **30,95% dos chunks (13/42)** contaminados por regras específicas dos Anexos I (checkout) e II (teleatendimento) da NR-17, incluindo falha completa (`Hit=0`) na consulta sobre altura do monitor (`rag-01`).

Além disso, a primeira versão de `backend/app/rag/retriever.py` filtrava anexos por string-matching na `section` pós-consulta e continha uma inversão entre os termos de Anexo I e Anexo II (`_ANNEX_I_TERMS` continha termos de telemarketing e `_ANNEX_II_TERMS` continha termos de checkout).

## Decisão

### 1. Biblioteca lexical e tokenização

- **Biblioteca:** `rank-bm25==0.2.2` (já presente em `backend/pyproject.toml`), classe **`BM25Okapi`**, indexada em memória sobre `knowledge_base/corpus/chunks.jsonl`.
- **Tokenização:** normalização `NFD` sem acentos, minúsculas, extração alfanumérica `[a-z0-9]+` (tokens com mais de 1 caractere) e remoção de stopwords básicas em português, preservando termos normativos (`nr17`, `17`, `aet`, `oms`).

### 2. Filtro nativo por `scope` e correção de Anexo I / Anexo II

- O recuperador (`HybridRetriever` em `backend/app/rag/retriever.py`) passa a usar o metadado `scope` (`"general"`, `"checkout"`, `"telemarketing"`, introduzido na ADR 0002 v2) diretamente:
  - No **ChromaDB**, via filtro nativo `where={"scope": ...}` (ou `{"scope": {"$in": [...]}}`) antes da recuperação de candidatos.
  - No **`BM25Okapi`**, descartando chunks fora dos escopos permitidos antes de ranquear.
  - **Fallback retrocompatível:** se algum chunk antigo não possuir `scope`, `infer_chunk_scope()` infere a partir de `section` (checando `\banexo\s+(?:ii|2)\b` -> `"telemarketing"` antes de `\banexo\s+(?:i|1)\b` -> `"checkout"`).
- **Correção da inversão:** na NR-17, **Anexo I = Operadores de Checkout (`checkout`)** e **Anexo II = Teleatendimento/Telemarketing (`telemarketing`)**.
- **Comportamento padrão (`scope="auto"`):** consultas gerais restringem a `{"general"}`; anexos específicos só são liberados quando explicitamente solicitados (`scope="checkout"`, `scope="telemarketing"`, `scope="all"`) ou citados na consulta.

### 3. Fusão de rankings via Reciprocal Rank Fusion (RRF)

- **Fórmula:** $\text{score}(d) = \sum_{i \in \{\text{BM25}, \text{ChromaDB}\}} \frac{1}{k_{\text{RRF}} + \text{rank}_i(d)}$, com **`k_rrf = 60` fixo da literatura**.
- **Motivo:** as escalas de score do `BM25Okapi` e de distância vetorial do ChromaDB não são diretamente comparáveis; RRF opera apenas sobre posições (ranks), é determinístico e evita ajustar pesos/hiperparâmetros sobre um conjunto pequeno (`n=14`), reduzindo o risco de overfitting.

### 4. Modos explícitos e contrato de evidência

- `HybridRetriever.retrieve(query, top_k=3, *, mode="hybrid_filtered", scope="auto")` suporta os 4 modos para auditoria e avaliação comparativa: `vector`, `vector_filtered`, `bm25_filtered` e `hybrid_filtered`.
- Conversão direta para `EvidenceItem` (`GroundedRecommendation.evidence[]`) via `RetrievedChunk.to_evidence_item()` e `chunks_to_evidence()`, garantindo `exact_quote` igual ao texto literal do chunk recuperado (`SPEC.md` §9.3).

## Consequências e limitações

- O endpoint `GET /api/v1/knowledge/status` passa a refletir o estado real do índice (`chroma_chunks`, `corpus_chunks`, `retrieval_mode`, `metadata_schema`, `embedder`).
- Sem `--extra rag` (ou sem `backend/data/chroma`), o `HybridRetriever` degrada de forma segura para `BM25Okapi` sobre `knowledge_base/corpus/chunks.jsonl`.
- A avaliação comparativa em `evals/datasets/rag_perguntas.yaml` possui `n=14` perguntas (11 gerais + 3 de anexos) e deve ser tratada como baseline controlado de regressão, não como avaliação estatística definitiva.
