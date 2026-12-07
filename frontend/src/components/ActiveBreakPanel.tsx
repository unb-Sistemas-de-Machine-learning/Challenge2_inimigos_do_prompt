import { useEffect, useRef, useState } from 'react';
import stepStandUpImg from '../../assets/img/Levante-se e afaste-se da tela.jpg';
import stepEyeRestImg from '../../assets/img/Descanso visual.jpg';
import stepMobilityImg from '../../assets/img/Mobilidade suave de ombros e punhos.jpg';
import stepHydrateImg from '../../assets/img/Hidrate-se e retorne alinhado.jpg';
import { KNOWLEDGE_CARDS } from '../data/knowledgeCards';
import {
  ACTIVE_BREAK_STEPS,
  BREAK_DURATION_OPTIONS_MINUTES,
  BREAK_INTERVAL_OPTIONS_MINUTES,
  DEFAULT_BREAK_DURATION_MINUTES,
  formatCountdown,
  formatMinutesLabel,
  getActiveBreakStepIndex,
  getBreakProgress,
  playBreakCompleteChime,
  type BreakDurationMinutes,
} from './activeBreak.helpers';

const ACTIVE_BREAK_STEP_IMAGES: Record<string, string> = {
  'stand-up': stepStandUpImg,
  'eye-rest': stepEyeRestImg,
  'gentle-mobility': stepMobilityImg,
  'hydrate-return': stepHydrateImg,
};

interface ActiveBreakPanelProps {
  activeSeatedSeconds: number;
  secondsUntilNextBreak: number;
  breakIntervalMinutes: number;
  completedBreaksCount: number;
  autoStart?: boolean;
  variant?: 'page' | 'sidebar';
  onChangeBreakInterval: (minutes: number) => void;
  onComplete: (durationMinutes: BreakDurationMinutes, elapsedSeconds: number) => void;
  onBackToMonitor: () => void;
  onStartGuidedBreak?: (durationMinutes: BreakDurationMinutes) => void;
}

export function ActiveBreakPanel({
  activeSeatedSeconds,
  secondsUntilNextBreak,
  breakIntervalMinutes,
  completedBreaksCount,
  autoStart = false,
  variant = 'page',
  onChangeBreakInterval,
  onComplete,
  onBackToMonitor,
  onStartGuidedBreak,
}: ActiveBreakPanelProps) {
  const [selectedMinutes, setSelectedMinutes] = useState<BreakDurationMinutes>(
    DEFAULT_BREAK_DURATION_MINUTES,
  );
  const totalSeconds = selectedMinutes * 60;
  const [remainingSeconds, setRemainingSeconds] = useState<number>(totalSeconds);
  const [running, setRunning] = useState<boolean>(autoStart);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const chimePlayedRef = useRef<boolean>(false);

  useEffect(() => {
    setRemainingSeconds(selectedMinutes * 60);
    setRunning(autoStart);
    chimePlayedRef.current = false;
  }, [selectedMinutes, autoStart]);

  useEffect(() => {
    if (!running || remainingSeconds <= 0) return;
    const timerId = window.setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          setRunning(false);
          if (soundEnabled && !chimePlayedRef.current) {
            chimePlayedRef.current = true;
            playBreakCompleteChime();
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [running, remainingSeconds, soundEnabled]);

  const progressPct = Math.round(getBreakProgress(remainingSeconds, totalSeconds) * 100);
  const activeStepIndex = getActiveBreakStepIndex(remainingSeconds, totalSeconds);
  const breakCard = KNOWLEDGE_CARDS.BREAK_NEEDED;
  const elapsedSeconds = Math.max(0, totalSeconds - remainingSeconds);
  const hasStarted = remainingSeconds < totalSeconds || running;

  return (
    <section
      className={`active-break-page ${variant === 'sidebar' ? 'active-break-sidebar' : ''}`}
      aria-labelledby="active-break-title"
    >
      {variant !== 'sidebar' ? (
        <div className="active-break-page-header">
          <div className="active-break-page-title-block">
            <span className="active-break-badge">Pausa Ativa Guiada · RF21</span>
            <h2 id="active-break-title">{breakCard.titulo}</h2>
            <p className="active-break-lead">{breakCard.orientacaoCurta}</p>
          </div>

          <div className="active-break-stats-row">
            <div className="active-break-stat-chip">
              <span>Tempo sentado</span>
              <strong>{formatMinutesLabel(activeSeatedSeconds)}</strong>
            </div>
            <div className="active-break-stat-chip">
              <span>Próxima pausa</span>
              <strong>
                {secondsUntilNextBreak === 0 ? 'Agora' : formatMinutesLabel(secondsUntilNextBreak)}
              </strong>
            </div>
            <div className="active-break-stat-chip">
              <span>Pausas hoje</span>
              <strong>{completedBreaksCount}</strong>
            </div>
          </div>
        </div>
      ) : (
        <div className="active-break-stats-row">
          <div className="active-break-stat-chip">
            <span>Sentado</span>
            <strong>{formatMinutesLabel(activeSeatedSeconds)}</strong>
          </div>
          <div className="active-break-stat-chip">
            <span>Próx. pausa</span>
            <strong>
              {secondsUntilNextBreak === 0 ? 'Agora' : formatMinutesLabel(secondsUntilNextBreak)}
            </strong>
          </div>
          <div className="active-break-stat-chip">
            <span>Hoje</span>
            <strong>{completedBreaksCount}</strong>
          </div>
        </div>
      )}

      <div className="active-break-settings-bar">
        <div className="active-break-duration-row">
          <span className="active-break-label">Duração da pausa:</span>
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

        <div className="active-break-duration-row">
          <span className="active-break-label">Lembrar a cada:</span>
          <div className="active-break-duration-pills">
            {BREAK_INTERVAL_OPTIONS_MINUTES.map((mins) => (
              <button
                key={mins}
                type="button"
                className={`active-break-pill ${breakIntervalMinutes === mins ? 'active' : ''}`}
                onClick={() => onChangeBreakInterval(mins)}
              >
                {mins} min
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          className={`active-break-pill ${soundEnabled ? 'active' : ''}`}
          aria-pressed={soundEnabled}
          onClick={() => setSoundEnabled((v) => !v)}
          title="Toca um aviso sonoro suave ao finalizar a pausa"
        >
          Som ao concluir: {soundEnabled ? 'ON' : 'OFF'}
        </button>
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
          {variant === 'sidebar' && onStartGuidedBreak ? (
            <>
              <button
                type="button"
                className="btn-ink btn-primary active-break-cta-full"
                onClick={() => onStartGuidedBreak(selectedMinutes)}
              >
                Iniciar Pausa ({selectedMinutes} min)
              </button>
              <div className="active-break-secondary-row">
                <button
                  type="button"
                  className="btn-ink btn-white"
                  onClick={() => {
                    chimePlayedRef.current = false;
                    setRemainingSeconds(selectedMinutes * 60);
                    setRunning(false);
                  }}
                >
                  Reiniciar
                </button>
                <button
                  type="button"
                  className="btn-ink btn-coral"
                  onClick={() => onComplete(selectedMinutes, elapsedSeconds)}
                >
                  Concluir
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn-ink btn-primary"
                onClick={() => setRunning((r) => !r)}
                disabled={remainingSeconds === 0}
              >
                {running
                  ? 'Pausar Cronômetro'
                  : hasStarted
                    ? 'Retomar Cronômetro'
                    : 'Iniciar Pausa'}
              </button>
              <button
                type="button"
                className="btn-ink btn-white"
                onClick={() => {
                  chimePlayedRef.current = false;
                  setRemainingSeconds(selectedMinutes * 60);
                  setRunning(false);
                }}
              >
                Reiniciar
              </button>
              <button
                type="button"
                className="btn-ink btn-coral"
                onClick={() => onComplete(selectedMinutes, elapsedSeconds)}
              >
                {remainingSeconds === 0 ? '✓ Concluir e Voltar' : 'Concluir Pausa'}
              </button>
              <button
                type="button"
                className="btn-ink btn-white"
                onClick={onBackToMonitor}
              >
                Voltar ao Monitor
              </button>
            </>
          )}
        </div>
      </div>

      {variant === 'sidebar' ? (
        <div className="active-break-sidebar-goals" aria-label="Metas da pausa na câmera">
          <span className="active-break-label">Metas validadas na câmera</span>
          <div className="active-break-goals-grid">
            <span>1. Levantar</span>
            <span>2. Alongar</span>
            <span>3. Hidratar</span>
            <span>4. Alinhar</span>
          </div>
        </div>
      ) : (
        <>
          <div className="active-break-steps">
            {ACTIVE_BREAK_STEPS.map((step, idx) => {
              const state =
                idx < activeStepIndex || remainingSeconds === 0
                  ? 'done'
                  : idx === activeStepIndex
                    ? 'current'
                    : 'pending';
              const stepImg = ACTIVE_BREAK_STEP_IMAGES[step.id];
              return (
                <div key={step.id} className={`active-break-step step-${state}`}>
                  <div className="active-break-step-media">
                    {stepImg ? (
                      <img
                        src={stepImg}
                        alt={step.title}
                        className="active-break-step-img"
                      />
                    ) : (
                      <span className="active-break-step-icon" aria-hidden="true">
                        {step.icon}
                      </span>
                    )}
                    {state === 'done' && (
                      <span className="active-break-step-done-badge" aria-label="Concluído">
                        ✓
                      </span>
                    )}
                  </div>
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
        </>
      )}
    </section>
  );
}
