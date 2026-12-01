import type {
  DeviationType,
  FeedbackType,
  KnowledgeCardType,
  PostureEvent,
  RecommendationResponse,
} from '../types/contracts';

export const RAG_PERSISTENCE_MS = 15_000;
export const RAG_COOLDOWN_MS = 60_000;

export function generateEventId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, Number(value.toFixed(4))));
}

export interface BuildPostureEventParams {
  eventId?: string;
  timestamp?: string;
  label: KnowledgeCardType;
  landmarksConfidence: number;
  durationMinutes: number;
  measured?: Partial<Record<DeviationType, number>> | null;
  ratioConfidence?: number;
  cameraMode?: 'frontal' | 'lateral';
}

/**
 * Monta PostureEvent estritamente numérico (sem frames ou imagens, RNF02)
 * para consulta ao pipeline RAG em POST /api/v1/recommendations.
 */
export function buildPostureEvent(params: BuildPostureEventParams): PostureEvent {
  const m = params.measured ?? {};
  const rawHead = m.FORWARD_HEAD ?? 0;
  const rawTrunk = m.TRUNK_ROTATION ?? m.HEAD_TILT ?? 0;
  const rawShoulder = m.SHOULDER_TILT ?? m.ELEVATED_SHOULDERS ?? 0;
  const rawScale = m.TOO_CLOSE ?? 0;

  const estimatedConfidence =
    params.ratioConfidence !== undefined
      ? clampUnit(0.55 + Math.min(0.45, Math.max(0, params.ratioConfidence - 1) * 0.45))
      : clampUnit(params.landmarksConfidence);

  return {
    event_id: params.eventId ?? generateEventId(),
    timestamp: params.timestamp ?? new Date().toISOString(),
    camera_mode: params.cameraMode ?? 'frontal',
    landmarks_confidence: clampUnit(params.landmarksConfidence),
    duration_minutes: Math.max(0, Number(params.durationMinutes.toFixed(2))),
    features: {
      head_forward_offset: Number(rawHead.toFixed(4)),
      trunk_inclination: Number(rawTrunk.toFixed(4)),
      shoulder_asymmetry: Number(rawShoulder.toFixed(4)),
      apparent_face_scale: Number(rawScale.toFixed(4)),
    },
    classification: {
      label: params.label,
      confidence: estimatedConfidence,
    },
  };
}

export function shouldRequestRecommendation(params: {
  ragAlertsEnabled: boolean;
  label: KnowledgeCardType | null;
  persistedMs: number;
  lastRequestedAtMs: number | undefined;
  inFlight: boolean;
  nowMs: number;
  minPersistenceMs?: number;
  cooldownMs?: number;
}): boolean {
  if (!params.ragAlertsEnabled || !params.label || params.inFlight) {
    return false;
  }
  const minPersistence = params.minPersistenceMs ?? RAG_PERSISTENCE_MS;
  if (params.persistedMs < minPersistence) {
    return false;
  }
  if (params.lastRequestedAtMs === undefined) {
    return true;
  }
  const cooldown = params.cooldownMs ?? RAG_COOLDOWN_MS;
  return params.nowMs - params.lastRequestedAtMs >= cooldown;
}

export function mapFeedbackTypeToLocal(feedbackType: FeedbackType): 'util' | 'falso_alerta' {
  return feedbackType === 'helpful' ? 'util' : 'falso_alerta';
}

export function isUsableOnlineRecommendation(
  resp: RecommendationResponse | null,
): resp is RecommendationResponse {
  return Boolean(
    resp &&
      resp.safety.approved &&
      resp.evidence.length > 0 &&
      resp.mode !== 'insufficient_evidence',
  );
}
