import { useCallback, useEffect, useState } from 'react';
import {
  BASE_THRESHOLDS,
  POSE_INDEX,
  type CalibrationProfileId,
  type ExtractedFeatures,
} from '../posture-engine/postureEngine';
import {
  clearAuditEvents,
  fetchAuditEvents,
  fetchAuditSummary,
  filterAuditEvents,
  formatSafetyLabel,
  type AuditFilterMode,
} from '../services/auditApi';
import type {
  AuditEvent,
  AuditSummaryResponse,
  DeviationType,
  RecommendationResponse,
} from '../types/contracts';

interface AuditModePanelProps {
  cameraActive: boolean;
  liveStatus: string;
  activeProfile: CalibrationProfileId;
  toleranceFactor: number;
  avgConfidence: number;
  evaluationLatencyMs: number | null;
  activeAlerts: DeviationType[];
  prolongedAbsence: boolean;
  measured: Record<DeviationType, number> | null;
  ratios: Record<DeviationType, number> | null;
  snapshotLandmarks: ExtractedFeatures['snapshotLandmarks'] | null;
  ragRecommendation: RecommendationResponse | null;
  ragSourceStatus: 'local_card' | 'loading' | 'online_rag' | 'offline_fallback';
}

const LANDMARK_LABELS: Array<{ id: number; name: string }> = [
  { id: POSE_INDEX.NOSE, name: 'Nariz (0)' },
  { id: POSE_INDEX.LEFT_EYE, name: 'Olho Esq. (2)' },
  { id: POSE_INDEX.RIGHT_EYE, name: 'Olho Dir. (5)' },
  { id: POSE_INDEX.LEFT_EAR, name: 'Orelha Esq. (7)' },
  { id: POSE_INDEX.RIGHT_EAR, name: 'Orelha Dir. (8)' },
  { id: POSE_INDEX.LEFT_SHOULDER, name: 'Ombro Esq. (11)' },
  { id: POSE_INDEX.RIGHT_SHOULDER, name: 'Ombro Dir. (12)' },
];

function formatTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function AuditModePanel({
  cameraActive,
  liveStatus,
  activeProfile,
  toleranceFactor,
  avgConfidence,
  evaluationLatencyMs,
  activeAlerts,
  prolongedAbsence,
  measured,
  ratios,
  snapshotLandmarks,
  ragRecommendation,
  ragSourceStatus,
}: AuditModePanelProps) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [summary, setSummary] = useState<AuditSummaryResponse | null>(null);
  const [filter, setFilter] = useState<AuditFilterMode>('all');
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const refreshAuditData = useCallback(async () => {
    setLoading(true);
    setApiError(null);
    try {
      const [eventsResp, summaryResp] = await Promise.all([
        fetchAuditEvents({ limit: 40 }),
        fetchAuditSummary(),
      ]);
      setEvents(eventsResp.items);
      setSummary(summaryResp);
    } catch {
      setApiError(
        'API de auditoria indisponível no momento (modo offline ou backend parado). A telemetria local segue ativa.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuditData();
  }, [refreshAuditData]);

  const handleClearAudit = async () => {
    try {
      await clearAuditEvents();
      await refreshAuditData();
    } catch {
      setApiError('Não foi possível limpar os eventos de auditoria na API.');
    }
  };

  const filteredEvents = filterAuditEvents(events, filter);
  const activeSafetyBadge = formatSafetyLabel(ragRecommendation?.safety);

  return (
    <div id="auditPanel" className="audit-panel">
      <div className="audit-header">
        <div>
          <span className="dashboard-badge">Modo Auditoria · RF19 / RNF14</span>
          <h2>Evidências do RAG, Decisões de Segurança e Telemetria Técnica</h2>
        </div>
        <div className="audit-header-actions">
          <button
            type="button"
            className="btn-ink btn-white"
            onClick={() => void refreshAuditData()}
            disabled={loading}
          >
            {loading ? 'Atualizando...' : '↻ Atualizar Auditoria'}
          </button>
          <button
            type="button"
            className="btn-ink btn-white"
            onClick={() => void handleClearAudit()}
            disabled={loading || events.length === 0}
          >
            Limpar Trilha (API)
          </button>
        </div>
      </div>

      {/* KPIs Consolidados vindos da API (/api/v1/audit/summary) */}
      <div className="dashboard-kpi-grid">
        <div className="dashboard-kpi-card">
          <span className="kpi-label">Motor Postural (Local)</span>
          <strong className="kpi-value">
            {evaluationLatencyMs !== null ? `${evaluationLatencyMs.toFixed(1)} ms` : '-- ms'}
          </strong>
          <small className="kpi-sub">
            {cameraActive ? liveStatus : 'Webcam pausada'} · Conf.{' '}
            {Math.round(avgConfidence * 100)}%
          </small>
        </div>

        <div className="dashboard-kpi-card">
          <span className="kpi-label">Agente Crítico (Aprovados)</span>
          <strong className="kpi-value">{summary?.safety_approved_count ?? 0}</strong>
          <small className="kpi-sub">
            Bloqueios clínicos: {summary?.safety_refused_count ?? 0}
          </small>
        </div>

        <div className="dashboard-kpi-card">
          <span className="kpi-label">Eventos com Evidência RAG</span>
          <strong className="kpi-value">{summary?.rag_evidence_events_count ?? 0}</strong>
          <small className="kpi-sub">
            Requisições auditadas: {summary?.total_requests ?? 0}
          </small>
        </div>

        <div className="dashboard-kpi-card">
          <span className="kpi-label">Latência API (Média / P95)</span>
          <strong className="kpi-value">
            {summary ? `${summary.latency_ms_avg.toFixed(0)} ms` : '-- ms'}
          </strong>
          <small className="kpi-sub">
            P95: {summary ? `${summary.latency_ms_p95.toFixed(0)} ms` : '--'} · Tokens:{' '}
            {summary?.total_tokens ?? 0}
          </small>
        </div>
      </div>

      {/* Seção 1: Evidências do RAG & Decisão do Agente Crítico da Sessão Atual */}
      <div className="dashboard-section-card">
        <div className="dashboard-section-header">
          <div>
            <h3>Última Recomendação RAG &amp; Decisão de Segurança (Sessão Atual)</h3>
            <p className="dashboard-section-sub">
              Origem atual: <strong>{ragSourceStatus}</strong> · Perfil:{' '}
              <strong>{activeProfile}</strong> · Tolerância:{' '}
              <strong>{toleranceFactor.toFixed(2)}x</strong>
            </p>
          </div>
          <span className={`audit-safety-pill tone-${activeSafetyBadge.tone}`}>
            {activeSafetyBadge.statusLabel}
          </span>
        </div>

        {ragRecommendation ? (
          <div className="audit-live-rag-grid">
            <div className="audit-safety-box">
              <strong>Decisão do Agente Crítico (Safety Validator)</strong>
              <ul>
                <li>
                  <span>Aprovado:</span>{' '}
                  <strong>{ragRecommendation.safety.approved ? 'Sim' : 'Não'}</strong>
                </li>
                <li>
                  <span>Escopo:</span> <code>{ragRecommendation.safety.scope}</code>
                </li>
                <li>
                  <span>Evidência verificada:</span>{' '}
                  <strong>{ragRecommendation.safety.evidence_verified ? 'Sim' : 'Não'}</strong>
                </li>
                <li>
                  <span>Requer profissional:</span>{' '}
                  <strong>{ragRecommendation.safety.requires_professional ? 'Sim' : 'Não'}</strong>
                </li>
                <li>
                  <span>Justificativa:</span> {ragRecommendation.safety.reason}
                </li>
              </ul>
            </div>

            <div className="audit-evidence-list">
              <strong>
                Trechos Literais Recuperados ({ragRecommendation.evidence.length})
              </strong>
              {ragRecommendation.evidence.map((ev, idx) => (
                <div key={`${ev.document_id}-${idx}`} className="audit-evidence-card">
                  <p>&ldquo;{ev.exact_quote}&rdquo;</p>
                  <small>
                    <code>{ev.document_id}</code> · {ev.source}
                    {ev.section ? ` · ${ev.section}` : ''}
                    {ev.page !== undefined && ev.page !== null ? ` · p. ${ev.page}` : ''}
                  </small>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="dashboard-empty">
            Nenhuma recomendação online do RAG foi disparada ainda nesta sessão (ou operando em
            fallback local). Quando um desvio persistir ou uma pergunta for feita no Chat RAG, as
            evidências e decisões de segurança aparecerão aqui e na trilha abaixo.
          </p>
        )}
      </div>

      {/* Seção 2: Trilha de Auditoria da API (Evidências RAG + Decisões de Segurança) */}
      <div className="dashboard-section-card">
        <div className="dashboard-section-header">
          <div>
            <h3>Trilha de Auditoria da API (`/api/v1/audit`)</h3>
            <p className="dashboard-section-sub">
              Trechos literais recuperados pelo RAG e decisões do Agente Crítico em tempo real.
            </p>
          </div>
          <div className="dashboard-scope-toggle">
            <button
              type="button"
              className={`scope-btn ${filter === 'all' ? 'active' : ''}`}
              onClick={() => setFilter('all')}
            >
              Todos ({events.length})
            </button>
            <button
              type="button"
              className={`scope-btn ${filter === 'with_evidence' ? 'active' : ''}`}
              onClick={() => setFilter('with_evidence')}
            >
              Com RAG
            </button>
            <button
              type="button"
              className={`scope-btn ${filter === 'approved' ? 'active' : ''}`}
              onClick={() => setFilter('approved')}
            >
              Aprovados
            </button>
            <button
              type="button"
              className={`scope-btn ${filter === 'refused' ? 'active' : ''}`}
              onClick={() => setFilter('refused')}
            >
              Bloqueados
            </button>
          </div>
        </div>

        {apiError && <p className="audit-warning-banner">{apiError}</p>}

        {filteredEvents.length === 0 ? (
          <p className="dashboard-empty">
            Nenhum evento correspondente ao filtro selecionado. Faça uma consulta no Chat RAG ou
            dispare uma recomendação para inspecionar evidências e decisões do Agente Crítico.
          </p>
        ) : (
          <div className="audit-events-list">
            {filteredEvents.slice(0, 15).map((item) => {
              const safetyBadge = formatSafetyLabel(item.safety);
              return (
                <div key={item.audit_id} className="audit-event-card">
                  <div className="audit-event-top">
                    <div className="audit-event-endpoint">
                      <span className="audit-method-tag">{item.method}</span>
                      <code>{item.endpoint}</code>
                      <span className="audit-status-code">HTTP {item.status_code}</span>
                      {item.mode && <span className="audit-mode-tag">{item.mode}</span>}
                    </div>
                    <small className="audit-event-time">
                      {formatTimestamp(item.timestamp)} · {item.latency_ms.toFixed(1)} ms
                    </small>
                  </div>

                  {item.safety && (
                    <div className={`audit-event-safety tone-${safetyBadge.tone}`}>
                      <strong>{safetyBadge.statusLabel}</strong>
                      <span>
                        Escopo: <code>{item.safety.scope}</code> · Profissional:{' '}
                        {item.safety.requires_professional ? 'Sim' : 'Não'}
                      </span>
                      <p>{item.safety.reason}</p>
                    </div>
                  )}

                  {item.evidence && item.evidence.length > 0 && (
                    <div className="audit-event-evidence">
                      <strong>Evidências RAG ({item.evidence.length}):</strong>
                      {item.evidence.map((ev, idx) => (
                        <div key={`${item.audit_id}-ev-${idx}`} className="audit-evidence-card">
                          <p>&ldquo;{ev.exact_quote}&rdquo;</p>
                          <small>
                            <code>{ev.document_id}</code> · {ev.source}
                            {ev.section ? ` · ${ev.section}` : ''}
                            {ev.page !== undefined && ev.page !== null ? ` · p. ${ev.page}` : ''}
                          </small>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Seção 3: Landmarks, Confiança e Características Geométricas (SPEC.md §12.2 Tela 5) */}
      <div className="dashboard-bottom-grid">
        <div className="dashboard-section-card">
          <h3>Características Geométricas &amp; Filtro Temporal</h3>
          <p className="dashboard-section-sub" style={{ marginBottom: '0.65rem' }}>
            Alertas ativos:{' '}
            <strong>
              {prolongedAbsence
                ? 'PROLONGED_ABSENCE'
                : activeAlerts.length > 0
                  ? activeAlerts.join(', ')
                  : 'Nenhum (ADEQUATE)'}
            </strong>
          </p>
          <div className="audit-metrics-table">
            {(Object.keys(BASE_THRESHOLDS) as DeviationType[]).map((type) => {
              const cfg = BASE_THRESHOLDS[type];
              const value = measured?.[type];
              const ratio = ratios?.[type];
              const isActive = activeAlerts.includes(type);
              return (
                <div
                  key={type}
                  className={`audit-metric-row ${isActive ? 'is-alert' : ''}`}
                >
                  <span>
                    <code>{type}</code> ({cfg.label})
                  </span>
                  <strong>
                    {value !== undefined ? `${value.toFixed(1)} ${cfg.unit}` : '--'}
                    {ratio !== undefined ? ` (${Math.round(ratio * 100)}%)` : ''}
                  </strong>
                </div>
              );
            })}
          </div>
        </div>

        <div className="dashboard-section-card">
          <h3>Landmarks Detectados (Processamento 100% Local)</h3>
          <p className="dashboard-section-sub" style={{ marginBottom: '0.65rem' }}>
            Coordenadas normalizadas em memória — zero frames enviados à API (RNF02).
          </p>
          {snapshotLandmarks ? (
            <div className="audit-landmarks-table">
              {LANDMARK_LABELS.map(({ id, name }) => {
                const lm = snapshotLandmarks[id];
                return (
                  <div key={id} className="audit-landmark-row">
                    <span>{name}</span>
                    <code>
                      {lm
                        ? `x:${lm.x.toFixed(3)} y:${lm.y.toFixed(3)} z:${lm.z.toFixed(3)} · conf:${Math.round(lm.visibility * 100)}%`
                        : 'indisponível'}
                    </code>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="dashboard-empty">
              Ligue a webcam para inspecionar os landmarks corporais e sua confiança em tempo real.
            </p>
          )}
        </div>
      </div>

      {summary?.pii_policy && (
        <p className="audit-pii-footer">
          <strong>Política de Privacidade (RNF02 / RNF14):</strong> {summary.pii_policy}
        </p>
      )}
    </div>
  );
}
