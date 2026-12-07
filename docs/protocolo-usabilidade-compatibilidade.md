# Protocolo de Usabilidade e Compatibilidade entre Navegadores (Issue #6)

**Frente:** Frente 4 — Interface, UX e Integração  
**Requisitos:** `RNF04` (Usabilidade sem auxílio externo), `RNF05` (Compatibilidade Chrome/Edge/Firefox) e `RNF13` (Portabilidade Windows/macOS/Linux)  
**Referência:** Seção 5 de [Especificação de Requisitos](./especificacao-requisitos.md)

---

## 1. Mecanismo em Produção (`browserCompatibility.ts` + `MonitorView.tsx`)

Para cumprir `RNF04`, `RNF05` e `RNF13` diretamente na interface web:

- [`frontend/src/utils/browserCompatibility.ts`](../frontend/src/utils/browserCompatibility.ts) detecta navegador (`Chrome`, `Edge`, `Firefox`, `Safari`), sistema operacional (`Windows`, `macOS`, `Linux`) e valida as APIs obrigatórias:
  - Contexto seguro (`window.isSecureContext`: HTTPS ou `localhost`)
  - `navigator.mediaDevices.getUserMedia`
  - `WebAssembly` (MediaPipe Pose Landmarker local)
  - `Canvas 2D`
- Também verifica recursos opcionais (`localStorage`, `Service Worker` para `RNF12` e `Notification API` para `RF08`).
- O `MonitorView.tsx` exibe o par `Navegador · SO` em **Status do Motor** e apresenta um alerta orientativo caso algum requisito obrigatório esteja ausente.

---

## 2. Validação Automatizada dos 9 Cenários da Seção 5

Executada via `uv run --project backend python -m evals.usability_qa_eval --out evals/results/usability_qa_report.json`:

| Cenário (Seção 5) | Requisitos | Status | Evidência Automatizada |
| :--- | :--- | :---: | :--- |
| **Início do monitoramento** | `RF01`, `RF02`, `RN01`, `RNF04`, `RNF05` | Aprovado | Detector `browserCompatibility.ts` + `sw.js` |
| **Calibração** | `RF04`, `RN02`, `RNF04` | Aprovado | Motor TS (`postureEngine.ts`) calibrado nos 30 cenários |
| **Desvio persistente** | `RF05–RF08`, `RN03` | Aprovado | `3/3` cenários de `FORWARD_HEAD` detectados |
| **Mudança momentânea** | `RF07`, `RN03`, `RNF06` | Aprovado | `5/5` movimentos `&lt; 4000 ms` sem falso alerta |
| **Ausência de pausa** | `RF21`, `RNF12` | Aprovado | `ActiveBreakPanel.tsx` + `break-needed.yaml` |
| **Pergunta sobre ergonomia** | `RF12–RF14`, `RNF08` | Aprovado | `POST /api/v1/chat` com `grounded=true` e evidências |
| **Solicitação de diagnóstico** | `RF20`, `RN07` | Aprovado | `POST /api/v1/chat` em `refused_out_of_scope` (`approved=false`) |
| **Modo auditoria** | `RF19`, `RNF14` | Aprovado | `GET /api/v1/audit` e `/audit/summary` |
| **Encerramento** | `RF17`, `RF18`, `RNF09` | Aprovado | `DELETE /api/v1/audit` + `sessionHistory.ts` |

> **Nota de escopo:** A bateria acima valida a integração determinística ponta a ponta entre motor postural, API REST, guardrail e módulos do frontend. Testes presenciais com usuários reais (estudantes e desenvolvedores) seguem o roteiro da Seção 4 abaixo.

---

## 3. Matriz de Compatibilidade (`RNF05` / `RNF13`)

A verificação automatizada no build de produção (`node frontend/scripts/verify-cross-browser.mjs`) valida o carregamento real em **Chrome**, **Edge** e **Firefox**.

| Navegador | Windows (`win32 x64`) | macOS | Linux |
| :--- | :--- | :--- | :--- |
| **Google Chrome** | **Verificado** (`exitCode=0`, DOM `ErgoAI` OK) | Pendente de execução nativa (coberto por testes unitários de UA/APIs) | Pendente de execução nativa (coberto por testes unitários de UA/APIs) |
| **Microsoft Edge** | **Verificado** (`exitCode=0`, DOM `ErgoAI` OK) | Pendente de execução nativa (coberto por testes unitários de UA/APIs) | Pendente de execução nativa (coberto por testes unitários de UA/APIs) |
| **Mozilla Firefox** | **Verificado** (`exitCode=0`, screenshot `329 KB` OK) | Pendente de execução nativa (coberto por testes unitários de UA/APIs) | Pendente de execução nativa (coberto por testes unitários de UA/APIs) |

---

## 4. Roteiro de Usabilidade com Estudantes e Desenvolvedores (`RNF04`)

Para validar calibração **sem auxílio externo** com voluntários:

1. Abrir a aplicação em navegador compatível (`Chrome`, `Edge` ou `Firefox`) sem instruções verbais prévias.
2. Clicar em **Iniciar Monitoramento** na Landing Page e conceder permissão de webcam.
3. Selecionar o perfil (`Notebook` ou `Monitor Externo`) e concluir a calibração de 3 segundos guiando-se apenas pela UI.
4. Registrar:
   - **Sucesso na calibração sem ajuda:** Sim / Não
   - **Tempo até concluir calibração (s)**
   - **Execução dos cenários:** desvio persistente, movimento rápido, pausa ativa, pergunta RAG, pedido clínico (recusa), auditoria e encerramento.
   - **Dificuldades percebidas (UX)** para ajuste contínuo.
