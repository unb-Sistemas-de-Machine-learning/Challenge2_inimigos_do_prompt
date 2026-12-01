import { type FormEvent, type KeyboardEvent, useState } from 'react';
import { askErgonomicsChat } from '../services/chatApi';
import '../styles/chat.css';
import type { ChatResponse } from '../types/contracts';
import {
  DEFAULT_ROUTINE_CONTEXT,
  MAX_CHAT_QUESTION_CHARS,
  SUGGESTED_QUESTIONS,
  type RoutineContext,
  type WorkstationType,
  classifyChatOutcome,
  composeChatQuestion,
  formatEvidenceHeader,
} from './ErgonomicsChatPanel.helpers';

interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant' | 'error';
  displayText: string;
  sentWithRoutine?: boolean;
  response?: ChatResponse;
  retryQuestion?: string;
}

export function ErgonomicsChatPanel() {
  const [routine, setRoutine] = useState<RoutineContext>(DEFAULT_ROUTINE_CONTEXT);
  const [includeRoutine, setIncludeRoutine] = useState(true);
  const [routineOpen, setRoutineOpen] = useState(true);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);

  const submitQuestion = async (rawQuestion: string, overrideWithRoutine?: boolean) => {
    const clean = rawQuestion.trim();
    if (!clean || loading) return;

    const useRoutine = overrideWithRoutine ?? includeRoutine;
    const finalQuestion = composeChatQuestion(clean, routine, useRoutine);
    if (!finalQuestion) return;

    const userMsg: ChatMessageItem = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      displayText: clean,
      sentWithRoutine: useRoutine,
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    try {
      const response = await askErgonomicsChat({ question: finalQuestion, top_k: 3 });
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'assistant',
          displayText: response.answer,
          response,
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'error',
          displayText:
            'Não foi possível consultar o servidor RAG agora. Verifique se o backend está ativo — o monitoramento postural local continua funcionando normalmente.',
          retryQuestion: clean,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submitQuestion(input);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submitQuestion(input);
    }
  };

  return (
    <section className="chat-rag-panel" aria-label="Consulta Ergonômica RAG">
      <header className="chat-rag-header">
        <div>
          <h2>Consulta Ergonômica (RAG)</h2>
          <p>
            Orientações educativas fundamentadas na <strong>NR-17</strong> e{' '}
            <strong>OMS 2020</strong>. Não realiza diagnósticos nem prescrições médicas
            (RF20).
          </p>
        </div>
        <span className="chat-scope-pill">Fontes literais obrigatórias</span>
      </header>

      <div className="chat-routine-card">
        <div className="chat-routine-top">
          <button
            type="button"
            className="chat-routine-toggle"
            onClick={() => setRoutineOpen((v) => !v)}
          >
            <span>Sua rotina de trabalho</span>
            <small>{routineOpen ? 'Ocultar ▲' : 'Editar ▼'}</small>
          </button>
          <label className="chat-routine-checkbox">
            <input
              type="checkbox"
              checked={includeRoutine}
              onChange={(e) => setIncludeRoutine(e.target.checked)}
            />
            <span>Incluir rotina na pergunta</span>
          </label>
        </div>

        {routineOpen && (
          <div className="chat-routine-grid">
            <label>
              <span>Horas/dia no PC</span>
              <input
                type="number"
                min={1}
                max={18}
                value={routine.hoursPerDay}
                onChange={(e) =>
                  setRoutine((prev) => ({
                    ...prev,
                    hoursPerDay: Math.max(1, Math.min(18, Number(e.target.value) || 1)),
                  }))
                }
              />
            </label>

            <label>
              <span>Estação principal</span>
              <select
                value={routine.workstation}
                onChange={(e) =>
                  setRoutine((prev) => ({
                    ...prev,
                    workstation: e.target.value as WorkstationType,
                  }))
                }
              >
                <option value="notebook">Notebook</option>
                <option value="monitor_externo">Monitor externo</option>
                <option value="misto">Notebook + Monitor</option>
              </select>
            </label>

            <label>
              <span>Pausas atuais</span>
              <input
                type="text"
                value={routine.breakFrequency}
                placeholder="ex.: a cada 60 min"
                onChange={(e) =>
                  setRoutine((prev) => ({ ...prev, breakFrequency: e.target.value }))
                }
              />
            </label>

            <label className="chat-routine-notes">
              <span>Detalhes do posto (opcional)</span>
              <input
                type="text"
                value={routine.notes}
                placeholder="ex.: cadeira sem apoio de braço, tela baixa..."
                onChange={(e) =>
                  setRoutine((prev) => ({ ...prev, notes: e.target.value }))
                }
              />
            </label>
          </div>
        )}
      </div>

      <div className="chat-suggestions" aria-label="Perguntas sugeridas">
        {SUGGESTED_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            className="chat-suggestion-chip"
            disabled={loading}
            onClick={() => void submitQuestion(q)}
          >
            {q}
          </button>
        ))}
      </div>

      <div className="chat-messages-list" role="log" aria-live="polite">
        {messages.length === 0 ? (
          <div className="chat-empty-state">
            <strong>Pergunte sobre ergonomia, mobiliário ou pausas ativas</strong>
            <p>
              Exemplos válidos: altura do monitor, distância da tela, pausas em jornadas
              sentado ou ajustes da cadeira. Solicitações clínicas ou de medicamentos são
              recusadas com orientação segura.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <article key={msg.id} className="chat-bubble chat-bubble-user">
                  <p>{msg.displayText}</p>
                  {msg.sentWithRoutine && (
                    <small className="chat-routine-tag">
                      Enviado com contexto da rotina
                    </small>
                  )}
                </article>
              );
            }

            if (msg.role === 'error') {
              return (
                <article key={msg.id} className="chat-bubble chat-bubble-error">
                  <strong>Serviço RAG indisponível</strong>
                  <p>{msg.displayText}</p>
                  {msg.retryQuestion && (
                    <button
                      type="button"
                      className="chat-inline-btn"
                      onClick={() => void submitQuestion(msg.retryQuestion!)}
                    >
                      Tentar novamente
                    </button>
                  )}
                </article>
              );
            }

            const resp = msg.response!;
            const outcome = classifyChatOutcome(resp);

            if (outcome === 'refused_clinical') {
              return (
                <article key={msg.id} className="chat-bubble chat-bubble-refusal">
                  <div className="chat-bubble-meta">
                    <span className="chat-badge badge-refusal">
                      Fora do escopo clínico · Recusa educativa
                    </span>
                    {resp.safety?.scope && (
                      <small>Categoria: {resp.safety.scope}</small>
                    )}
                  </div>
                  <p>{resp.answer}</p>
                  {resp.safety?.reason && (
                    <p className="chat-safety-reason">{resp.safety.reason}</p>
                  )}
                  {resp.safety?.requires_professional && (
                    <div className="chat-professional-note">
                      Procure um médico ou fisioterapeuta para avaliação clínica.
                    </div>
                  )}
                  <button
                    type="button"
                    className="chat-inline-btn"
                    onClick={() =>
                      setInput(
                        'Como ajustar cadeira, monitor e pausas ativas para melhorar o conforto no computador?',
                      )
                    }
                  >
                    Reformular como dúvida de ergonomia
                  </button>
                </article>
              );
            }

            if (outcome === 'insufficient_evidence') {
              return (
                <article key={msg.id} className="chat-bubble chat-bubble-insufficient">
                  <div className="chat-bubble-meta">
                    <span className="chat-badge badge-insufficient">
                      Evidência insuficiente na base oficial
                    </span>
                  </div>
                  <p>{resp.answer}</p>
                </article>
              );
            }

            return (
              <article key={msg.id} className="chat-bubble chat-bubble-assistant">
                <div className="chat-bubble-meta">
                  <span className="chat-badge badge-grounded">
                    {resp.mode === 'rag_llm' ? 'RAG + LLM' : 'RAG Extrativo'}
                  </span>
                  <small>Confiança: {Math.round(resp.confidence * 100)}%</small>
                </div>
                <p className="chat-answer-text">{resp.answer}</p>

                <details className="chat-evidence-details">
                  <summary>
                    Fontes e trechos oficiais ({resp.evidence.length})
                  </summary>
                  <div className="chat-evidence-list">
                    {resp.evidence.map((ev, idx) => (
                      <div
                        key={`${ev.document_id}-${idx}`}
                        className="chat-evidence-item"
                      >
                        <strong className="chat-evidence-source">
                          {formatEvidenceHeader(ev)}
                        </strong>
                        <blockquote className="chat-evidence-quote">
                          &ldquo;{ev.exact_quote}&rdquo;
                        </blockquote>
                      </div>
                    ))}
                  </div>
                </details>
              </article>
            );
          })
        )}

        {loading && (
          <div className="chat-bubble chat-bubble-loading">
            Consultando base oficial (NR-17 e OMS 2020)...
          </div>
        )}
      </div>

      <form className="chat-input-form" onSubmit={handleSubmit}>
        <textarea
          rows={2}
          maxLength={MAX_CHAT_QUESTION_CHARS}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Descreva sua dúvida sobre ergonomia, postura no posto ou pausas..."
          disabled={loading}
        />
        <div className="chat-input-actions">
          <small>
            {input.length}/{MAX_CHAT_QUESTION_CHARS}
          </small>
          <button
            type="submit"
            className="btn-ink btn-primary"
            disabled={loading || !input.trim()}
          >
            {loading ? 'Consultando...' : 'Consultar RAG'}
          </button>
        </div>
      </form>
    </section>
  );
}
