# ErgoAI — Assistente de Ergonomia e Pausas Ativas
### https://unb-sistemas-de-machine-learning.github.io/Challenge2_inimigos_do_prompt/

**Challenge 2 — Inimigos do Prompt** (*Big Idea*: Qualidade de Vida)

O **ErgoAI** é uma aplicação web preventiva para estudantes e profissionais que passam longos períodos trabalhando sentados. O sistema combina:

- **Monitoramento postural 100% local no navegador** via webcam e `@mediapipe/tasks-vision` (nenhum frame de vídeo ou rosto é enviado ao backend).
- **RAG híbrido rastreável** (ChromaDB + BM25Okapi fundidos por RRF com filtro de escopo e corte de relevância) sobre fontes oficiais públicas (**NR-17 — Portaria MTP nº 4.219/2022** e **OMS 2020 — *Guidelines on physical activity and sedentary behaviour***).
- **8 cartões de conhecimento aprovados e validados no CI** (7 com citações literais verificadas contra o corpus oficial e 1 heurística operacional explicitamente identificada como tal), sincronizados automaticamente com o frontend.
- **Guardrail de escopo clínico** que recusa pedidos de diagnóstico médico, prescrição de medicamentos ou tratamento clínico, orientando a busca por profissional de saúde em casos de dor persistente.

> **Aviso de Escopo (RF20 / RN07):** o ErgoAI realiza estimativas geométricas educativas por câmera frontal e fornece orientações ergonômicas baseadas em normas públicas. Ele **não realiza diagnósticos médicos ou fisioterapêuticos** nem substitui avaliação profissional.

---

## Arquitetura Atual

O sistema é organizado em **componentes especializados determinísticos e de recuperação** (não utiliza agentes autônomos):

| Camada | Diretório / Módulo | Responsabilidade real |
| :--- | :--- | :--- |
| **Frontend & Motor Postural** | `frontend/` (`React 19`, `Vite`, `TypeScript`) | Captura local da webcam com MediaPipe, motor postural determinístico `v1.1.0-post-mvp` (`frontend/src/posture-engine/postureEngine.ts`) com 6 detectores geométricos + ausência prolongada, calibração (`notebook` e `external_monitor`), persistência temporal de `4000 ms` (RN03), notificações nativas, pausa ativa guiada, dashboard de sessão e operação offline independente do backend. |
| **Backend API & RAG** | `backend/app/` (`FastAPI`, `Pydantic`) | Endpoints REST em `/api/v1` (`/knowledge/status`, `/chat`, `/recommendations`, `/feedback`, `/setup/analyze`), `HybridRetriever` (ChromaDB + BM25Okapi + RRF `k=60` + filtro por `scope` + corte de relevância), `RagPipeline` (modo LLM via Gemini quando `GEMINI_API_KEY` está configurada ou modo extrativo literal como fallback), guardrail clínico (`app/safety/guardrail.py`) e auditoria/observabilidade sem PII. |
| **Base de Conhecimento** | `knowledge_base/` | Corpus processado versionado (`corpus/chunks.jsonl`, `507` chunks com metadados `spec-6.5-v2` e `scope`), bootstrap reproduzível do ChromaDB (`bootstrap.py`), pipeline completo de ingestão de PDFs (`ingest.py`), 8 cartões aprovados (`cards/*.yaml`) e gerador determinístico de `frontend/src/data/knowledgeCards.ts` (`cards.py`). |
| **Avaliação Quantitativa** | `evals/` | Protocolo RNF07 cobrindo avaliação postural sobre o motor TS real via Node.js (`30` cenários sintéticos controlados nas 6 classes geométricas), comparação das 4 variantes do RAG (`14` perguntas válidas + `10` fora do escopo com `10/10` de rejeição), avaliação de guardrail, ablação de limiares/latência RNF01 e concordância do checklist de visão. |

---

## Implementado vs. Escopo Futuro / Planejado

| Funcionalidade / Frente | Status | Detalhes no estado atual do repositório |
| :--- | :--- | :--- |
| Monitoramento postural local (6 detectores geométricos + ausência prolongada) | **Implementado** | `FORWARD_HEAD`, `TOO_CLOSE` (60% olhos / 40% ombros), `SHOULDER_TILT`, `HEAD_TILT`, `ELEVATED_SHOULDERS`, `TRUNK_ROTATION` e `PROLONGED_ABSENCE`, 100% no navegador com MediaPipe. |
| Notificações nativas, pausa ativa guiada, dashboard e modo offline | **Implementado** | Alertas locais funcionam de forma independente mesmo sem backend ou chave de LLM. |
| Chat ergonômico e recomendações via RAG híbrido com citações literais | **Implementado** | `POST /api/v1/chat` e `POST /api/v1/recommendations` com `HybridRetriever` (`Hit@3 = 1.0000`, `0%` de vazamento dos Anexos I/II em consultas gerais e `10/10` de rejeição fora do escopo). |
| Guardrail clínico e observabilidade/auditoria sem PII | **Implementado** | Recusa automática de diagnóstico, prescrição e tratamento clínico (`refused_out_of_scope`) + testes automatizados de auditoria sem dados pessoais. |
| 8 cartões de conhecimento aprovados e validados no CI | **Implementado** | Todos em `status: aprovado` em `knowledge_base/cards/*.yaml`, validados contra `chunks.jsonl` e exportados deterministicamente para `frontend/src/data/knowledgeCards.ts`. |
| Integração contínua (CI) completa | **Implementado** | `.github/workflows/ci.yml` valida Frontend (TypeScript + Vitest + Vite build), Python (`pytest` + cartões literais contra corpus) e documentação (`mkdocs build --strict`). |
| Análise de foto do posto de trabalho (`POST /api/v1/setup/analyze`) | **Integrada, com ativação por build** | Abra **Configurações → Foto do posto de trabalho** para preparar e revisar a imagem. O envio para análise e o plano de ajustes ficam disponíveis em builds com `VITE_SETUP_ANALYSIS_ENABLED=true`. Veja as condições de uso na [política de privacidade da foto](./docs/privacidade-foto-setup.md). |
| Coleta real de landmarks com voluntários | **Planejado / Escopo futuro** | Os datasets em `evals/` são baselines sintéticos controlados de regressão; o protocolo para coleta futura com voluntários está documentado em [docs/protocolo-coleta-landmarks.md](./docs/protocolo-coleta-landmarks.md). |
| Agentes autônomos e containerização Docker | **Planejado / Escopo futuro** | Não fazem parte da implementação atual; o backend opera com pipeline determinístico e execução local via `uv` e `npm`. |

---

## Como Rodar Localmente (Quickstart)

### 1. Pré-requisitos

- **Python 3.11+** e **[`uv`](https://docs.astral.sh/uv/)**
- **Node.js 22+** e **`npm`**

### 2. Instalar dependências do backend

A partir da **raiz do repositório**:

```bash
# Ambiente completo com embeddings semânticos locais (sentence-transformers + PyTorch) — recomendado para uso local
uv sync --project backend --extra dev --extra rag

# Alternativa leve sem PyTorch (apenas modo BM25 / testes rápidos com embedder hash)
uv sync --project backend --extra dev
```

### 3. Construir a base vetorial local (ChromaDB)

O corpus processado (`knowledge_base/corpus/chunks.jsonl`) já está versionado no repositório, dispensando o download manual dos PDFs:

```bash
# Modo semântico real (recomendado para rodar o RAG localmente; requer --extra rag)
uv run --project backend --extra rag python -m knowledge_base.bootstrap

# Modo rápido com embedder hash (APENAS para testes/CI — não gera embeddings semânticos reais)
uv run --project backend python -m knowledge_base.bootstrap --embedder hash
```

> Caso o índice ChromaDB ou o extra `--extra rag` não estejam presentes, o backend degrada explicitamente para `bm25_only`, emite `WARNING` no log e reporta o motivo em `GET /api/v1/knowledge/status`.

### 4. Configurar variáveis de ambiente (opcional)

Copie o arquivo de exemplo caso deseje habilitar a geração via Gemini:

```bash
cp backend/.env.example backend/.env
```

O backend carrega `backend/.env` na inicialização, se o arquivo existir. As variáveis do ambiente têm prioridade sobre os valores do arquivo.

- Com `GEMINI_API_KEY` preenchida: o backend sintetiza respostas fundamentadas em modo `rag_llm` mantendo citações literais verificadas.
- **Sem `GEMINI_API_KEY`:** o backend funciona normalmente em **modo extrativo/fallback** (`rag_extractive`), devolvendo trechos literais das fontes oficiais recuperadas.
- `RAG_EMBEDDER` é opcional. Por padrão, o backend usa o modelo registrado no manifesto do índice. Para trocar de modelo, reconstrua o índice com `bootstrap --embedder <modelo>`. Se `RAG_EMBEDDER` estiver definido e divergir do manifesto, a API desativa a busca vetorial e informa o motivo em `/api/v1/knowledge/status`.
- Ao usar um diretório personalizado em `CHROMA_PERSIST_DIR`, configure `RAG_MANIFEST_PATH` com o arquivo gerado por `bootstrap --manifest`. Caminhos relativos são resolvidos a partir de `backend/`. Se o manifesto indicado estiver ausente ou inválido, a API usa BM25. A validação com `RAG_EMBEDDER` exige esse manifesto para índices personalizados.

### 5. Subir o backend (execute a partir da raiz do repositório)

> **Importante:** rode o comando abaixo **a partir da raiz do repositório** (usando `--app-dir backend`) para que o pacote `knowledge_base` seja importável pelo `HybridRetriever`.

```bash
uv run --project backend --extra rag uvicorn app.main:app --app-dir backend --port 8000
```

*(Se instalou sem `--extra rag`, remova a flag `--extra rag` do comando acima.)*

Verifique a saúde da API e o estado real da base em:
- `http://localhost:8000/health`
- `http://localhost:8000/api/v1/knowledge/status`

### 6. Subir o frontend

Em outro terminal:

```bash
cd frontend
npm install
npm run dev
```

Acesse a aplicação em `http://localhost:5173`. O monitoramento postural local funciona diretamente no navegador mesmo sem o backend ligado.

---

## Testes, Avaliações (Evals) e Documentação

Todos os comandos Python abaixo devem ser executados a partir da **raiz do repositório**:

```bash
# Suíte completa de testes Python (backend + knowledge_base + evals)
uv run --project backend --extra dev pytest backend/tests knowledge_base/tests evals/tests -rs

# Validação literal dos 8 cartões YAML contra o corpus versionado
uv run --project backend --frozen python -m knowledge_base.cards --source corpus

# Regerar frontend/src/data/knowledgeCards.ts a partir dos cartões YAML validados
uv run --project backend --frozen python -m knowledge_base.cards --source corpus --export-frontend

# Avaliação RNF07 — Parte A (motor postural TS real sobre 30 cenários sintéticos nas 6 classes)
uv run --project backend --frozen python -m evals.eval_metrics --parte postura

# Avaliação RNF07 — Parte B (comparação das 4 variantes do RAG + rejeição fora do escopo)
uv run --project backend --extra rag python -m evals.eval_metrics --parte rag -k 3 --comparar-modos

# Testes unitários e build de produção do frontend
cd frontend && npm test -- --run && npm run build

# Build estrito da documentação MkDocs (mesmo check do CI)
uvx --with mkdocs-material mkdocs build --strict
```

---

## Documentação e Referências do Repositório

- **Especificação principal:** [SPEC.md](./SPEC.md)
- **Base de conhecimento e ingestão:** [knowledge_base/README.md](./knowledge_base/README.md)
- **Avaliações e datasets:** [evals/README.md](./evals/README.md)
- **Protocolo de avaliação quantitativa (RNF07):** [docs/protocolo-avaliacao-rnf07.md](./docs/protocolo-avaliacao-rnf07.md)
- **Especificação de requisitos:** [docs/especificacao-requisitos.md](./docs/especificacao-requisitos.md)
- **Política de privacidade na foto do setup (planejada):** [docs/privacidade-foto-setup.md](./docs/privacidade-foto-setup.md)
- **Protocolo de coleta futura de landmarks:** [docs/protocolo-coleta-landmarks.md](./docs/protocolo-coleta-landmarks.md)
- **ADRs de dados e RAG:** [docs/adr/0001-embeddings-vector-store-e-chunking.md](./docs/adr/0001-embeddings-vector-store-e-chunking.md), [docs/adr/0002-contrato-metadados-indice-e-secoes.md](./docs/adr/0002-contrato-metadados-indice-e-secoes.md) e [docs/adr/0003-recuperacao-hibrida-bm25-rrf.md](./docs/adr/0003-recuperacao-hibrida-bm25-rrf.md)
