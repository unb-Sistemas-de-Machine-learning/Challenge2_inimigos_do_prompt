import { type FormEvent, type KeyboardEvent, useEffect, useState } from 'react';
import ergoChatImg from '../../assets/img/ergo-chat.jpeg';
import ergoPsicoImg from '../../assets/img/ergo-psico.jpeg';
import { askErgonomicsChat, checkRagConnection } from '../services/chatApi';
import '../styles/chat.css';
import type { ChatResponse } from '../types/contracts';
import {
  MAX_CHAT_QUESTION_CHARS,
  SUGGESTED_QUESTIONS,
  classifyChatOutcome,
  composeChatQuestion,
  formatEvidenceHeader,
  loadRoutineContext,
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
  const [{ context: routine, configured: hasRoutine }] = useState(() =>
    loadRoutineContext(),
  );
  const [ragStatus, setRagStatus] = useState<{
    checked: boolean;
    online: boolean;
    indexedChunks: number;
  }>({ checked: false, online: false, indexedChunks: 0 });
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);

  useEffect(() => {
    let active = true;
    void checkRagConnection().then((res) => {
      if (active) {
        setRagStatus({ checked: true, ...res });
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const submitQuestion = async (rawQuestion: string) => {
    const clean = rawQuestion.trim();
    if (!clean || loading) return;

    const finalQuestion = composeChatQuestion(clean, routine, hasRoutine);
    if (!finalQuestion) return;

    const userMsg: ChatMessageItem = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      displayText: clean,
      sentWithRoutine: hasRoutine,
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    try {
      const response = await askErgonomicsChat({ question: finalQuestion, top_k: 5 });
      setRagStatus((prev) => ({ ...prev, checked: true, online: true }));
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
      setRagStatus((prev) => ({ ...prev, checked: true, online: false }));
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'error',
          displayText:
            'Backend RAG offline no momento. Verifique se a API FastAPI está rodando na porta 8000.',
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
    <section className="chat-rag-panel" aria-label="Chat RAG">
      <div className="chat-status-bar">
        <div className="chat-header-pills">
          {hasRoutine && (
            <span className="chat-context-pill">Contexto da calibração ativo</span>
          )}
          <span
            className={`chat-scope-pill ${ragStatus.checked && !ragStatus.online ? 'offline' : ''}`}
          >
            {!ragStatus.checked
              ? 'Verificando RAG...'
              : ragStatus.online
                ? `● RAG Online (${ragStatus.indexedChunks} trechos)`
                : '○ RAG Offline'}
          </span>
        </div>
      </div>

      <div className="chat-messages-list" role="log" aria-live="polite">
        {messages.length === 0 ? (
          <div className="chat-empty-state">
            <img
              src={ergoPsicoImg}
              alt="Mascote Guia Postural"
              className="chat-empty-mascot"
            />
            <strong>Como posso ajudar na sua postura hoje?</strong>
            <p>
              Pergunte sobre altura da tela, posição da cadeira ou rotina de pausas.
            </p>
            <div className="chat-suggestions" aria-label="Perguntas sugeridas">
              {SUGGESTED_QUESTIONS.slice(0, 3).map((q) => (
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
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <article key={msg.id} className="chat-bubble chat-bubble-user">
                  <p>{msg.displayText}</p>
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
                <div key={msg.id} className="chat-assistant-row">
                  <img src={ergoChatImg} alt="ErgoAI" className="chat-reply-avatar" />
                  <article className="chat-bubble chat-bubble-refusal">
                    <div className="chat-bubble-meta">
                      <span className="chat-badge badge-refusal">
                        Fora do escopo clínico
                      </span>
                    </div>
                    <p>{resp.answer}</p>
                    {resp.safety?.requires_professional && (
                      <div className="chat-professional-note">
                        Procure um médico ou fisioterapeuta para avaliação clínica.
                      </div>
                    )}
                  </article>
                </div>
              );
            }

            if (outcome === 'insufficient_evidence') {
              return (
                <div key={msg.id} className="chat-assistant-row">
                  <img src={ergoChatImg} alt="ErgoAI" className="chat-reply-avatar" />
                  <article className="chat-bubble chat-bubble-insufficient">
                    <div className="chat-bubble-meta">
                      <span className="chat-badge badge-insufficient">
                        Evidência insuficiente na base oficial
                      </span>
                    </div>
                    <p>{resp.answer}</p>
                  </article>
                </div>
              );
            }

            return (
              <div key={msg.id} className="chat-assistant-row">
                <img src={ergoChatImg} alt="ErgoAI" className="chat-reply-avatar" />
                <article className="chat-bubble chat-bubble-assistant">
                  <div className="chat-bubble-meta">
                    <span className="chat-badge badge-grounded">
                      {resp.mode === 'rag_llm' ? 'RAG + LLM' : 'RAG Extrativo'}
                    </span>
                    <small>Confiança: {Math.round(resp.confidence * 100)}%</small>
                  </div>
                  <p className="chat-answer-text">{resp.answer}</p>

                  <details className="chat-evidence-details">
                    <summary>Fontes ({resp.evidence.length})</summary>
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
              </div>
            );
          })
        )}

        {loading && (
          <div className="chat-assistant-row">
            <img
              src={ergoChatImg}
              alt="ErgoAI pensando"
              className="chat-reply-avatar thinking"
            />
            <div className="chat-loading-pill">
              <span className="typing-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span>Analisando sua pergunta...</span>
            </div>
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
          placeholder="Pergunte sobre postura, cadeira, monitor ou pausas..."
          disabled={loading}
        />
        <button
          type="submit"
          className="btn-ink btn-primary chat-submit-btn"
          disabled={loading || !input.trim()}
        >
          {loading ? 'Enviando...' : 'Perguntar'}
        </button>
      </form>
    </section>
  );
}
