import { useEffect, useState } from 'react';
import { KNOWLEDGE_CARDS } from '../data/knowledgeCards';
import {
  ACTIVE_BREAK_STEPS,
  BREAK_DURATION_OPTIONS_MINUTES,
  DEFAULT_BREAK_DURATION_MINUTES,
  formatCountdown,
  getActiveBreakStepIndex,
  getBreakProgress,
  type BreakDurationMinutes,
} from './activeBreak.helpers';

interface ActiveBreakPanelProps {
  onComplete: (durationMinutes: BreakDurationMinutes, elapsedSeconds: number) => void;
  onClose: () => void;
  completedBreaksCount: number;
}

export function ActiveBreakPanel({
  onComplete,
  onClose,
  completedBreaksCount,
}: ActiveBreakPanelProps) {
  const [selectedMinutes, setSelectedMinutes] = useState<BreakDurationMinutes>(
    DEFAULT_BREAK_DURATION_MINUTES,
  );
  const totalSeconds = selectedMinutes * 60;
  const [remainingSeconds, setRemainingSeconds] = useState<number>(totalSeconds);
  const [running, setRunning] = useState<boolean>(true);

  useEffect(() => {
    setRemainingSeconds(selectedMinutes * 60);
    setRunning(true);
  }, [selectedMinutes]);

  useEffect(() => {
    if (!running || remainingSeconds <= 0) return;
    const timerId = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          setRunning(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [running, remainingSeconds]);

  const progressPct = Math.round(getBreakProgress(remainingSeconds, totalSeconds) * 100);
  const activeStepIndex = getActiveBreakStepIndex(remainingSeconds, totalSeconds);
  const breakCard = KNOWLEDGE_CARDS.BREAK_NEEDED;
  const elapsedSeconds = Math.max(0, totalSeconds - remainingSeconds);

  return (
    <div
      className="active-break-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="active-break-title"
    >
      <div className="active-break-modal">
        <div className="active-break-header">
          <div>
            <span className="active-break-badge">Pausa Ativa Guiada · RF21</span>
            <h2 id="active-break-title">{breakCard.titulo}</h2>
          </div>
          <button
            type="button"
            className="btn-ink btn-white active-break-close-btn"
            onClick={onClose}
            aria-label="Fechar pausa ativa"
          >
            ✕ Fechar
          </button>
        </div>

        <p className="active-break-lead">{breakCard.orientacaoCurta}</p>

        <div className="active-break-duration-row">
          <span className="active-break-label">Duração da pausa (2–5 min):</span>
          <div className="active-break-duration-pills">
            {BREAK_DURATION_OPTIONS_MINUTES.map((mins) => (
              <button
                key={mins}
                type="button"
                className={`active-break-pill ${selectedMinutes === mins ? 'active' : ''}`}
                onClick={() => setSelectedMinutes(mins)}
              >
                {mins} min
              </button>
            ))}
          </div>
        </div>

        <div className="active-break-timer-card">
          <div className="active-break-clock" aria-live="polite">
            {formatCountdown(remainingSeconds)}
          </div>
          <div className="active-break-progress-track" aria-hidden="true">
            <div
              className="active-break-progress-fill"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <div className="active-break-timer-controls">
            <button
              type="button"
              className="btn-ink btn-white"
              onClick={() => setRunning((r) => !r)}
              disabled={remainingSeconds === 0}
            >
              {running ? 'Pausar Cronômetro' : 'Retomar Cronômetro'}
            </button>
            <button
              type="button"
              className="btn-ink btn-white"
              onClick={() => {
                setRemainingSeconds(selectedMinutes * 60);
                setRunning(true);
              }}
            >
              Reiniciar
            </button>
          </div>
        </div>

        <div className="active-break-steps">
          {ACTIVE_BREAK_STEPS.map((step, idx) => {
            const state =
              idx < activeStepIndex || remainingSeconds === 0
                ? 'done'
                : idx === activeStepIndex
                  ? 'current'
                  : 'pending';
            return (
              <div key={step.id} className={`active-break-step step-${state}`}>
                <span className="active-break-step-icon" aria-hidden="true">
                  {state === 'done' ? '✓' : step.icon}
                </span>
                <div>
                  <strong>{step.title}</strong>
                  <p>{step.instruction}</p>
                </div>
              </div>
            );
          })}
        </div>

        {breakCard.trechoEvidencia && (
          <div className="active-break-evidence">
            <strong>Base educativa ({breakCard.fonte})</strong>
            <p>&ldquo;{breakCard.trechoEvidencia}&rdquo;</p>
          </div>
        )}

        <div className="active-break-footer">
          <small className="active-break-meta">
            Pausas concluídas nesta sessão: <strong>{completedBreaksCount}</strong>
          </small>
          <button
            type="button"
            className="btn-ink btn-primary active-break-complete-btn"
            onClick={() => onComplete(selectedMinutes, elapsedSeconds)}
          >
            {remainingSeconds === 0 ? '✓ Concluir Pausa e Voltar' : 'Concluir Pausa Agora'}
          </button>
        </div>
      </div>
    </div>
  );
}
