import { useState } from 'react';
import { KNOWLEDGE_CARDS } from '../data/knowledgeCards';
import {
  aggregateDeviations,
  sortDeviationsByImpact,
  type DeviationBreakdown,
  type SessionFeedbackEntry,
  type StoredSessionSummary,
} from '../services/sessionHistory';
import {
  BREAK_INTERVAL_OPTIONS_MINUTES,
  formatMinutesLabel,
} from './activeBreak.helpers';

interface SessionDashboardPanelProps {
  cameraActive: boolean;
  liveStatus: string;
  currentDurationSeconds: number;
  secondsUntilNextBreak: number;
  breakIntervalMinutes: number;
  onChangeBreakInterval: (minutes: number) => void;
  onOpenActiveBreak: () => void;
  currentPostureScore: number;
  currentAlertsCount: number;
  currentCompletedBreaks: number;
  currentDeviations: DeviationBreakdown;
  currentFeedbacks: SessionFeedbackEntry[];
  history: StoredSessionSummary[];
  onClearHistory: () => void;
  isOffline: boolean;
  offlineAssetStatus: string;
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatDurationMs(ms: number): string {
  const secs = Math.max(0, Math.round(ms / 1000));
  return formatMinutesLabel(secs);
}

export function SessionDashboardPanel({
  cameraActive,
  liveStatus,
  currentDurationSeconds,
  secondsUntilNextBreak,
  breakIntervalMinutes,
  onChangeBreakInterval,
  onOpenActiveBreak,
  currentPostureScore,
  currentAlertsCount,
  currentCompletedBreaks,
  currentDeviations,
  currentFeedbacks,
  history,
  onClearHistory,
  isOffline,
  offlineAssetStatus,
}: SessionDashboardPanelProps) {
  const [scope, setScope] = useState<'current' | 'history'>('current');
  const [confirmClear, setConfirmClear] = useState(false);

  const consolidatedHistory = aggregateDeviations(history);
  const activeBreakdown = scope === 'current' ? currentDeviations : consolidatedHistory;
  const sortedDeviations = sortDeviationsByImpact(activeBreakdown);
  const maxCount = Math.max(1, ...sortedDeviations.map((item) => item.count));
  const totalFeedbacks: SessionFeedbackEntry[] = [
    ...currentFeedbacks,
    ...history.flatMap((s) => s.feedbacks ?? []),
  ].slice(0, 10);

  return (
    <div className="dashboard-panel">
      <div className="dashboard-header">
        <div>
          <span className="dashboard-badge">Dashboard &amp; Histórico Local · RF17 / RF18</span>
          <h2>Indicadores da Sessão e Desvios por Tipo</h2>
        </div>
        <div className="dashboard-header-actions">
          <span className={`dashboard-net-pill ${isOffline ? 'offline' : 'online'}`}>
            {isOffline ? 'Modo Offline Ativo (RNF12)' : offlineAssetStatus}
          </span>
          <button
            type="button"
            className="btn-ink btn-primary"
            onClick={onOpenActiveBreak}
          >
            ⏱ Iniciar Pausa Ativa
          </button>
        </div>
      </div>

      {/* KPIs principais da sessão (SPEC.md §12.2 Tela 1) */}
      <div className="dashboard-kpi-grid">
        <div className="dashboard-kpi-card">
          <span className="kpi-label">Indicador Postural</span>
          <strong className="kpi-value">{currentPostureScore}%</strong>
          <small className="kpi-sub">
            {cameraActive ? liveStatus : 'Monitoramento pausado'}
          </small>
        </div>

        <div className="dashboard-kpi-card">
          <span className="kpi-label">Tempo de Atividade</span>
          <strong className="kpi-value">{formatMinutesLabel(currentDurationSeconds)}</strong>
          <small className="kpi-sub">
            {currentAlertsCount} alerta{currentAlertsCount === 1 ? '' : 's'} nesta sessão
          </small>
        </div>

        <div className="dashboard-kpi-card">
          <span className="kpi-label">Próxima Pausa Ativa</span>
          <strong className="kpi-value">
            {secondsUntilNextBreak === 0
              ? 'Agora!'
              : formatMinutesLabel(secondsUntilNextBreak)}
          </strong>
          <div className="kpi-interval-row">
            <span>Intervalo:</span>
            {BREAK_INTERVAL_OPTIONS_MINUTES.map((mins) => (
              <button
                key={mins}
                type="button"
                className={`kpi-mini-pill ${breakIntervalMinutes === mins ? 'active' : ''}`}
                onClick={() => onChangeBreakInterval(mins)}
              >
                {mins}m
              </button>
            ))}
          </div>
        </div>

        <div className="dashboard-kpi-card">
          <span className="kpi-label">Pausas Concluídas</span>
          <strong className="kpi-value">{currentCompletedBreaks}</strong>
          <small className="kpi-sub">
            {history.length} sess{history.length === 1 ? 'ão' : 'ões'} salva
            {history.length === 1 ? '' : 's'} localmente
          </small>
        </div>
      </div>

      {/* Detalhamento de desvios por tipo */}
      <div className="dashboard-section-card">
        <div className="dashboard-section-header">
          <div>
            <h3>Detalhamento de Desvios por Tipo</h3>
            <p className="dashboard-section-sub">
              Ocorrências persistentes e tempo acumulado por padrão geométrico.
            </p>
          </div>
          <div className="dashboard-scope-toggle">
            <button
              type="button"
              className={`scope-btn ${scope === 'current' ? 'active' : ''}`}
              onClick={() => setScope('current')}
            >
              Sessão Atual
            </button>
            <button
              type="button"
              className={`scope-btn ${scope === 'history' ? 'active' : ''}`}
              onClick={() => setScope('history')}
            >
              Histórico ({history.length})
            </button>
          </div>
        </div>

        <div className="deviation-donut-layout">
          {(() => {
            const totalCount = sortedDeviations.reduce((sum, d) => sum + d.count, 0);
            const palette = ['#ff6b4a', '#f59e0b', '#0d9488', '#6366f1', '#ec4899', '#3b82f6'];
            const radius = 80;
            const circumference = 2 * Math.PI * radius;
            let cumulative = 0;

            return (
              <>
                <div className="deviation-donut-card" aria-label="Gráfico de rosca de desvios por tipo">
                  <svg
                    viewBox="0 0 220 220"
                    className="deviation-donut-svg"
                    role="img"
                    aria-label={`Total de ${totalCount} desvios`}
                  >
                    <circle
                      cx="110"
                      cy="110"
                      r={radius}
                      fill="transparent"
                      stroke="rgba(22, 22, 22, 0.08)"
                      strokeWidth="30"
                    />
                    {totalCount > 0 &&
                      sortedDeviations.map((item, idx) => {
                        if (item.count <= 0) return null;
                        const fraction = item.count / totalCount;
                        const dash = fraction * circumference;
                        const offset = -cumulative * circumference;
                        cumulative += fraction;
                        return (
                          <circle
                            key={item.type}
                            cx="110"
                            cy="110"
                            r={radius}
                            fill="transparent"
                            stroke={palette[idx % palette.length]}
                            strokeWidth="30"
                            strokeDasharray={`${dash} ${circumference}`}
                            strokeDashoffset={offset}
                            transform="rotate(-90 110 110)"
                          />
                        );
                      })}
                  </svg>
                  <div className="deviation-donut-center">
                    <strong>{totalCount}</strong>
                    <span>desvios</span>
                  </div>
                </div>

                <div className="deviation-breakdown-list">
                  {sortedDeviations.map((item, idx) => {
                    const card = KNOWLEDGE_CARDS[item.type];
                    const color = palette[idx % palette.length];
                    const pct = totalCount > 0 ? Math.round((item.count / totalCount) * 100) : 0;
                    const widthPct =
                      item.count === 0 ? 0 : Math.max(8, Math.round((item.count / maxCount) * 100));
                    return (
                      <div key={item.type} className="deviation-breakdown-row">
                        <div className="deviation-row-top">
                          <span className="deviation-row-label">
                            <i className="deviation-legend-dot" style={{ background: color }} />
                            <strong>{card.titulo}</strong>
                          </span>
                          <span className="deviation-row-stats">
                            <strong>{pct}%</strong> · {item.count} ocorr. ·{' '}
                            {formatDurationMs(item.totalDurationMs)}
                          </span>
                        </div>
                        <div className="deviation-bar-track" aria-hidden="true">
                          <div
                            className={`deviation-bar-fill ${item.count > 0 ? 'has-data' : ''}`}
                            style={{
                              width: `${widthPct}%`,
                              background: item.count > 0 ? color : undefined,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            );
          })()}
        </div>
      </div>

      {/* Histórico de sessões anteriores e feedbacks (RF18 + RNF09) */}
      <div className="dashboard-bottom-grid">
        <div className="dashboard-section-card">
          <div className="dashboard-section-header">
            <h3>Histórico de Sessões</h3>
            {history.length > 0 && (
              confirmClear ? (
                <div style={{ display: 'flex', gap: '0.4rem' }}>
                  <button
                    type="button"
                    className="btn-ink btn-coral dashboard-clear-btn"
                    onClick={() => {
                      onClearHistory();
                      setConfirmClear(false);
                    }}
                  >
                    Confirmar limpeza
                  </button>
                  <button
                    type="button"
                    className="btn-ink btn-white dashboard-clear-btn"
                    onClick={() => setConfirmClear(false)}
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn-ink btn-white dashboard-clear-btn"
                  onClick={() => setConfirmClear(true)}
                >
                  Limpar histórico local
                </button>
              )
            )}
          </div>

          {history.length === 0 ? (
            <p className="dashboard-empty">
              Nenhuma sessão encerrada registrada ainda. Ao pausar a webcam ou concluir o
              monitoramento, o resumo fica salvo localmente (sem imagens).
            </p>
          ) : (
            <div className="session-history-list">
              {history.slice(0, 8).map((sess) => {
                const topTypes = sortDeviationsByImpact(sess.deviationsByType).filter(
                  (d) => d.count > 0,
                );
                return (
                  <div key={sess.id} className="session-history-item">
                    <div className="session-history-top">
                      <strong>{formatDateTime(sess.startedAt)}</strong>
                      <span className="session-score-pill">{sess.postureScore}% alinhado</span>
                    </div>
                    <div className="session-history-meta">
                      <span>Duração: {formatMinutesLabel(sess.durationSeconds)}</span>
                      <span>Alertas: {sess.alertsCount}</span>
                      <span>Pausas: {sess.completedBreaks}</span>
                    </div>
                    {topTypes.length > 0 ? (
                      <div className="session-history-tags">
                        {topTypes.map((d) => (
                          <span key={d.type} className="session-deviation-tag">
                            {KNOWLEDGE_CARDS[d.type].titulo}: {d.count}x (
                            {formatDurationMs(d.totalDurationMs)})
                          </span>
                        ))}
                      </div>
                    ) : (
                      <small className="session-clean-note">
                        Nenhum desvio persistente nesta sessão.
                      </small>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="dashboard-section-card">
          <h3>Feedbacks Registrados (RF10/RF18)</h3>
          {totalFeedbacks.length === 0 ? (
            <p className="dashboard-empty">
              Ainda não há feedbacks registrados. Use &ldquo;Útil&rdquo; ou &ldquo;Falso
              Alerta&rdquo; nos cards de postura para calibrar a tolerância local.
            </p>
          ) : (
            <div className="feedback-history-list">
              {totalFeedbacks.map((fb) => (
                <div key={fb.id} className="feedback-history-item">
                  <span
                    className={`feedback-type-pill ${fb.type === 'helpful' ? 'helpful' : 'false'}`}
                  >
                    {fb.type === 'helpful' ? 'Útil' : 'Falso Alerta'}
                  </span>
                  <div>
                    <strong>{KNOWLEDGE_CARDS[fb.deviationType]?.titulo ?? fb.deviationType}</strong>
                    <small>{formatDateTime(fb.timestamp)}</small>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
