# Protocolo de Avaliação Quantitativa — RNF07

**Escopo:** Issue #3 (Frente 1 — Base de Conhecimento + RAG + Avaliação)  
**Requisitos relacionados:** RNF07, RN03, RN04, RN05 e `SPEC.md` (§13.1 e §13.2)

---

## 1. Objetivo e separação entre baseline sintético e coleta real

Este protocolo padroniza o cálculo reproduzível de **Precision**, **Recall**, **F1-score**, **False Positive Rate (FPR)**, **Hit Rate@k** e **MRR** em duas frentes complementares:

1. **Parte A — Detecção de desvios posturais:** executa o motor determinístico real em TypeScript (`frontend/src/posture-engine/postureEngine.ts`) via Node.js v24+ (`evals/run_posture_engine.mjs`), sem duplicar fórmulas em Python.
2. **Parte B — Recuperação RAG e recomendações por cartão:** avalia o índice vetorial (`backend/data/chroma`) e o mapeamento de cartões (`knowledge_base/cards/*.yaml`).

> **Separação obrigatória (sintético vs. voluntários reais):** o conjunto inicial da Parte A (`evals/datasets/postura_cenarios.json`) é um **baseline sintético de regressão do motor**, construído exclusivamente com coordenadas numéricas de landmarks (sem fotos, vídeos ou dados pessoais). Ele verifica a lógica de calibração, suavização EMA, histerese, persistência temporal (RN03) e filtros de confiança (RN04/RN05), mas **não substitui** o conjunto rotulado com voluntários reais em condições variadas de câmera e iluminação previsto em `SPEC.md` §13.1 e em [protocolo-coleta-landmarks.md](./protocolo-coleta-landmarks.md).

---

## 2. Parte A — Avaliação de desvios posturais

### 2.1. Escopo, limiares atuais e formato do dataset

- **Arquivo:** `evals/datasets/postura_cenarios.json` (versão `3`, `30` cenários sintéticos controlados — somente coordenadas numéricas compatíveis com `frontend/src/types/coleta.ts`: `t_ms` e `pose` com 13 pontos `{ x, y, z, visibilidade }`).
- **Classes positivas avaliadas pelo motor geométrico (`BASE_THRESHOLDS` em `frontend/src/posture-engine/postureEngine.ts`, `v1.1.0-post-mvp`, perfil padrão `notebook`):**
  - `FORWARD_HEAD`: `thresholdOn = 18.0%` (`18.9%` no perfil `notebook` com multiplicador `1.05`; `hysteresisRatio = 0.78`)
  - `TOO_CLOSE`: `thresholdOn = 18.0%` via ponderação `60%` distância interocular + `40%` largura dos ombros (`hysteresisRatio = 0.78`)
  - `SHOULDER_TILT`: `thresholdOn = 25.0%` via tangente (`tan(|Δângulo|) * 100`, equivalente a ~`14.04°`; `hysteresisRatio = 0.78`)
  - `HEAD_TILT`: `thresholdOn = 14.0°` (`hysteresisRatio = 0.78`)
  - `ELEVATED_SHOULDERS`: `thresholdOn = 14.0%` (elevação normalizada da linha média dos ombros sem queda equivalente do nariz, com desconto para evitar falso positivo cruzado em `FORWARD_HEAD`; `hysteresisRatio = 0.78`)
  - `TRUNK_ROTATION`: `thresholdOn = 22.0%` (`23.1%` no perfil `notebook` com multiplicador `1.05`; `70%` assimetria de profundidade Z + `30%` estreitamento projetivo 2D compensado pela distância interocular; `hysteresisRatio = 0.78`)
- **Classes negativas:** `postura_adequada` (incluindo afastamento linear da câmera sem rotação axial), `movimento_momentaneo` (desvio < `4000 ms`, testa RN03) e `baixa_confianca` (visibilidade abaixo de `0.40` ou enquadramento insuficiente, testa RN04/RN05).
- **`BREAK_NEEDED` e `PROLONGED_ABSENCE`:** `BREAK_NEEDED` é disparado por temporizador de sessão no frontend (avaliado na Parte B via OMS 2020 e cobertura de cartões); `PROLONGED_ABSENCE` é avaliado por ausência de landmarks acima de `60 s` na suíte unitária do motor (`postureEngine.test.ts`) e em `evals/posture_heuristics_eval.py`.

### 2.2. Execução sem duplicação de regras

O adaptador `evals/run_posture_engine.mjs` importa diretamente `frontend/src/posture-engine/postureEngine.ts` (via type-stripping nativo do Node v24+), converte `visibilidade` (`frontend/src/types/coleta.ts`) para `visibility` (MediaPipe/`postureEngine.ts`), executa `CalibrationCollector` e `PostureComparator` com timestamps determinísticos e lê `measuredValues` e `activeAlerts` para devolver o resultado em JSON a `evals/eval_metrics.py`. O mesmo formato aceita futuras gravações reais `.jsonl` convertidas para a estrutura de cenários.

### 2.3. Fórmulas das métricas (RNF07)

Para cada classe `c` em `{FORWARD_HEAD, TOO_CLOSE, SHOULDER_TILT, HEAD_TILT, ELEVATED_SHOULDERS, TRUNK_ROTATION}` (e também para a visão binária global "qualquer alerta emitido" vs. "cenário sem desvio"):

- `n` (suporte): quantidade de cenários rotulados como `c` (`TP + FN`).
- `TP`: cenário rotulado como `c` em que o motor disparou alerta para `c`.
- `FP`: cenário não rotulado como `c` em que o motor disparou alerta para `c`.
- `FN`: cenário rotulado como `c` em que o motor não disparou alerta para `c`.
- `TN`: cenário não rotulado como `c` em que o motor não disparou alerta para `c`.

Fórmulas (com retorno `0.0` quando o denominador for zero):

- `Precision = TP / (TP + FP)`
- `Recall = TP / (TP + FN)`
- `F1 = 2 * Precision * Recall / (Precision + Recall)`
- `FPR = FP / (FP + TN)`

O relatório apresenta métricas **por classe** (com `n` explícito), **média macro** (calculada apenas sobre classes com suporte `n > 0` ou predições `FP > 0`, evitando distorção artificial por classes vazias e sinalizando explicitamente caso alguma classe tenha `n = 0`), **média micro**, **binário de alerta**, **taxa de quadros `LOW_CONFIDENCE`** e **latência média por cenário** (ressalvando que mede apenas o motor geométrico em Node.js, sem MediaPipe).

### 2.4. Resultados do baseline sintético controlado (`n = 30`)

Medição executada sobre `evals/datasets/postura_cenarios.json` (v3: **18 cenários positivos** com `n = 3` em cada uma das 6 classes geométricas + **12 cenários negativos**, sendo 5 de postura adequada/afastamento linear, 5 movimentos momentâneos `< 4000 ms` e 2 de baixa confiança) usando `frontend/src/posture-engine/postureEngine.ts` (`v1.1.0-post-mvp`):

> **Aviso de escopo:** estes números representam um **baseline sintético controlado de regressão do motor** (landmarks numéricos gerados para validar limiares, persistência temporal RN03, ausência de falso positivo cruzado entre `ELEVATED_SHOULDERS`/`FORWARD_HEAD` e distinção entre `TRUNK_ROTATION` e afastamento linear). Eles **não representam** desempenho em vídeo real com voluntários. Os 2 falsos negativos (`tc_sutil_borda` e `ht_sutil_borda`) são casos intencionais de borda logo abaixo do limiar (`+16.5%` vs. `18%` e `13.0°` vs. `14°`).

| Classe | `n` | TP | FP | FN | TN | Precision | Recall | F1 | FPR |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `FORWARD_HEAD` | 3 | 3 | 0 | 0 | 27 | `1.0000` | `1.0000` | `1.0000` | `0.0000` |
| `TOO_CLOSE` | 3 | 2 | 0 | 1 | 27 | `1.0000` | `0.6667` | `0.8000` | `0.0000` |
| `SHOULDER_TILT` | 3 | 3 | 0 | 0 | 27 | `1.0000` | `1.0000` | `1.0000` | `0.0000` |
| `HEAD_TILT` | 3 | 2 | 0 | 1 | 27 | `1.0000` | `0.6667` | `0.8000` | `0.0000` |
| `ELEVATED_SHOULDERS` | 3 | 3 | 0 | 0 | 27 | `1.0000` | `1.0000` | `1.0000` | `0.0000` |
| `TRUNK_ROTATION` | 3 | 3 | 0 | 0 | 27 | `1.0000` | `1.0000` | `1.0000` | `0.0000` |
| **MACRO (6/6 classes)** | - | - | - | - | - | **`1.0000`** | **`0.8889`** | **`0.9333`** | **`0.0000`** |
| **MICRO** | 18 | 16 | 0 | 2 | 162 | **`1.0000`** | **`0.8889`** | **`0.9412`** | **`0.0000`** |
| **BINÁRIO ALERTA** | 18 | 16 | 0 | 2 | 12 | **`1.0000`** | **`0.8889`** | **`0.9412`** | **`0.0000`** |

- **Taxa de quadros `LOW_CONFIDENCE`:** `6.67%` (correspondente aos 2 cenários negativos de baixa confiança).
- **Latência média por cenário (motor puro em Node.js, sem MediaPipe):** `~1.7 ms`.

---

## 3. Parte B — Avaliação de recomendações e recuperação RAG

### 3.1. Formato do dataset

- **Arquivo:** `evals/datasets/rag_perguntas.yaml`
- Cada item define: `id`, `pergunta`, `document_id_esperado` (`nr17` ou `oms2020`), `secoes_esperadas`, `secoes_proibidas` e, quando aplicável, `tipo_desvio` e `cartao_esperado`.
- **Casos realistas e detecção de vazamento de anexo:** consultas de trabalho geral em escritório incluem `Anexo I - Trabalho dos Operadores de Checkout` e `Anexo II - Trabalho em Teleatendimento/Telemarketing` em `secoes_proibidas`, permitindo medir objetivamente falsos positivos quando regras específicas de checkout ou teleatendimento vazam para perguntas gerais.

### 3.2. Fórmulas das métricas (top-`k`)

Um chunk recuperado é **relevante** quando atende simultaneamente: `document_id == document_id_esperado`, não pertence a `secoes_proibidas` e (quando `secoes_esperadas` não é vazia) pertence a `secoes_esperadas`.

- `Precision@k`: média entre consultas de `(# chunks relevantes no top-k) / k`.
- `Recall@k / Hit Rate@k`: fração de consultas com ao menos 1 chunk relevante no top-`k`.
- `F1@k`: média harmônica entre `Precision@k` e `Hit Rate@k`.
- `MRR@k`: média entre consultas de `1 / rank` do primeiro chunk relevante (`0` se não houver acerto no top-`k`).
- `FPR de vazamento de seção proibida`:
  - **por chunk:** `chunks em secoes_proibidas / total de chunks avaliados nas consultas com secoes_proibidas`;
  - **por consulta:** `consultas com ao menos 1 chunk proibido / consultas com secoes_proibidas`.
- **Cobertura de cartões:** verifica que todos os códigos em `knowledge_base/cards/_tipos_desvio.yaml` (incluindo `BREAK_NEEDED`) mapeiam para cartões existentes em `knowledge_base/cards/*.yaml`.

### 3.3. Resultados comparativos das 4 variantes (`k = 3`, `n_validas = 14`, `n_fora_escopo = 10`)

Medição executada sobre o índice real (`backend/data/chroma` + `knowledge_base/corpus/chunks.jsonl`, `507` chunks, `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, `spec-6.5-v2`) via `HybridRetriever` (`BM25Okapi` + ChromaDB + RRF `k=60` fixo da literatura + corte de relevância nos dois ramos):

- **Corte de relevância calibrado empiricamente (`backend/app/rag/retriever.py`):**
  - **Métrica do ChromaDB:** distância **L2 quadrática** padrão (`l2`, `col.metadata = None`) sobre vetores L2-normalizados (onde `dist_l2² = 2 * (1 - cos_sim)`).
  - **`max_vector_distance = 1.20`** (equivalente a similaridade de cosseno `>= 0.40`): nas 14 perguntas válidas o top-1 variou em `[0.3133, 1.1529]`, enquanto nas 10 perguntas fora do escopo variou em `[1.2702, 1.7285]`. No modo `hash` (apenas testes/CI), o corte vetorial semântico padrão não é aplicado salvo se configurado explicitamente.
  - **`min_bm25_score = 6.0`** (aplicado em corpus com `>= 20` chunks): nas 14 perguntas válidas o top-1 BM25 variou em `[10.780, 39.356]` (e consultas conversacionais curtas do chat ficaram em `>= 6.254`), enquanto nas 10 perguntas fora do escopo dentro de `scope="auto"` o máximo observado foi `5.842`.

> **Nota metodológica (`n_validas = 14`, `n_fora_escopo = 10`):** o conjunto contém 14 perguntas válidas (**11 consultas gerais** de escritório/OMS com `scope="general"` + **3 consultas específicas** de Anexo I/II com `scope="checkout"` ou `"telemarketing"`) e, em bloco separado (`perguntas_fora_escopo`), **10 perguntas fora do escopo** (culinária, esportes, programação, cinema, finanças, astronomia, turismo e consulta inexistente) para medir `out_of_scope_rejection_rate` sem distorcer `Prec@3`/`Hit@3`/`F1@3`/`MRR@3`.

#### Consolidado válidas (`n = 14`) e rejeição fora do escopo (`n = 10`)

| Modo | Precision@3 | Hit Rate@3 | F1@3 | MRR@3 | Vazamento (chunks) | Vazamento (consultas) | Rejeição OOS (`n=10`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `vector` (baseline sem filtro) | `0.6429` | `0.9286` | `0.7597` | `0.7857` | `0.3095` | `0.6429` | `0.9000` (`9/10`) |
| `vector_filtered` | `0.8095` | `1.0000` | `0.8947` | `1.0000` | `0.0000` | `0.0000` | `1.0000` (`10/10`) |
| `bm25_filtered` | `0.8095` | `0.9286` | `0.8650` | `0.8929` | `0.0000` | `0.0000` | `1.0000` (`10/10`) |
| `hybrid_filtered` (padrão) | `0.8095` | `1.0000` | `0.8947` | `0.9524` | `0.0000` | `0.0000` | `1.0000` (`10/10`) |

#### Subconjunto Geral — Escritório + OMS (`n = 11`, `scope = "general"`)

| Modo | Precision@3 | Hit Rate@3 | F1@3 | MRR@3 | Vazamento (chunks) | Vazamento (consultas) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `vector` (baseline sem filtro) | `0.5455` | `0.9091` | `0.6818` | `0.7273` | `0.3939` | `0.8182` |
| `vector_filtered` | `0.7576` | `1.0000` | `0.8621` | `1.0000` | `0.0000` | `0.0000` |
| `bm25_filtered` | `0.7576` | `0.9091` | `0.8264` | `0.8636` | `0.0000` | `0.0000` |
| `hybrid_filtered` (padrão) | `0.7576` | `1.0000` | `0.8621` | `0.9394` | `0.0000` | `0.0000` |

#### Subconjunto Anexos Específicos NR-17 (`n = 3`, `scope = "checkout"` / `"telemarketing"`)

Todos os 4 modos obtiveram `Precision@3 = 1.0000`, `Hit Rate@3 = 1.0000`, `F1@3 = 1.0000`, `MRR@3 = 1.0000` e `0.0000` de vazamento cruzado entre Anexo I e Anexo II.

---

## 4. Como executar

A partir da **raiz do repositório**:

```bash
# Testes automatizados (backend + knowledge_base + evals; não exigem baixar modelo nem PDFs)
uv run --project backend --extra dev pytest backend/tests knowledge_base/tests evals/tests -rs

# Parte A: motor postural TS real sobre o baseline sintético de landmarks
uv run --project backend python -m evals.eval_metrics --parte postura

# Parte B: recuperação RAG no índice local + cobertura de cartões
uv run --project backend --extra rag python -m evals.eval_metrics --parte rag -k 3

# Parte B: comparação das 4 variantes (vector, vector_filtered, bm25_filtered, hybrid_filtered)
uv run --project backend --extra rag python -m evals.eval_metrics --parte rag -k 3 --comparar-modos

# Ambas as frentes (e salvando JSON opcionalmente)
uv run --project backend --extra rag python -m evals.eval_metrics --parte tudo -k 3
uv run --project backend --extra rag python -m evals.eval_metrics --parte tudo -k 3 --out backend/data/eval_report.json
```

---

## 5. Evolução prevista (coleta com voluntários reais)

Quando a coleta real descrita em [protocolo-coleta-landmarks.md](./protocolo-coleta-landmarks.md) for executada:

1. Manter o dataset sintético (`evals/datasets/postura_cenarios.json`) congelado como teste de regressão determinístico no CI.
2. Armazenar o conjunto de voluntários fora do repositório público (conforme seção 6 do protocolo de coleta), separado por voluntário entre ajuste e teste congelado.
3. Executar `uv run --project backend python -m evals.eval_metrics --parte postura --postura-dataset <caminho_voluntarios.json>` com parâmetros congelados para obter as métricas finais de campo do RNF07.
