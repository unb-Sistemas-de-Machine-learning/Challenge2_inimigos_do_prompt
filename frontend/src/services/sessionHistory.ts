import type { DeviationType, FeedbackType, KnowledgeCardType } from '../types/contracts';

export const SESSION_HISTORY_STORAGE_KEY = 'ergoai_session_history_v1';
export const MAX_STORED_SESSIONS = 30;

export const ALL_DEVIATION_TYPES: DeviationType[] = [
  'FORWARD_HEAD',
  'TOO_CLOSE',
  'SHOULDER_TILT',
  'HEAD_TILT',
  'ELEVATED_SHOULDERS',
  'TRUNK_ROTATION',
];

export interface DeviationBreakdownItem {
  count: number;
  totalDurationMs: number;
}

export type DeviationBreakdown = Record<DeviationType, DeviationBreakdownItem>;

export interface SessionFeedbackEntry {
  id: string;
  timestamp: string;
  type: FeedbackType;
  deviationType: KnowledgeCardType;
}

export interface StoredSessionSummary {
  id: string;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  alertsCount: number;
  completedBreaks: number;
  postureScore: number; // 0 a 100
  deviationsByType: DeviationBreakdown;
  feedbacks: SessionFeedbackEntry[];
}

export function createEmptyDeviationBreakdown(): DeviationBreakdown {
  return {
    FORWARD_HEAD: { count: 0, totalDurationMs: 0 },
    TOO_CLOSE: { count: 0, totalDurationMs: 0 },
    SHOULDER_TILT: { count: 0, totalDurationMs: 0 },
    HEAD_TILT: { count: 0, totalDurationMs: 0 },
    ELEVATED_SHOULDERS: { count: 0, totalDurationMs: 0 },
    TRUNK_ROTATION: { count: 0, totalDurationMs: 0 },
  };
}

export function cloneDeviationBreakdown(source: DeviationBreakdown): DeviationBreakdown {
  const clone = createEmptyDeviationBreakdown();
  for (const type of ALL_DEVIATION_TYPES) {
    clone[type] = {
      count: source[type]?.count ?? 0,
      totalDurationMs: source[type]?.totalDurationMs ?? 0,
    };
  }
  return clone;
}

export function computePostureScore(validFrames: number, adequateFrames: number): number {
  if (validFrames <= 0) return 100;
  const ratio = Math.max(0, Math.min(1, adequateFrames / validFrames));
  return Math.round(ratio * 100);
}

export function aggregateDeviations(sessions: StoredSessionSummary[]): DeviationBreakdown {
  const totals = createEmptyDeviationBreakdown();
  for (const session of sessions) {
    for (const type of ALL_DEVIATION_TYPES) {
      const item = session.deviationsByType?.[type];
      if (item) {
        totals[type].count += item.count;
        totals[type].totalDurationMs += item.totalDurationMs;
      }
    }
  }
  return totals;
}

export function sortDeviationsByImpact(
  breakdown: DeviationBreakdown,
): Array<{ type: DeviationType; count: number; totalDurationMs: number }> {
  return ALL_DEVIATION_TYPES.map((type) => ({
    type,
    count: breakdown[type]?.count ?? 0,
    totalDurationMs: breakdown[type]?.totalDurationMs ?? 0,
  })).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return b.totalDurationMs - a.totalDurationMs;
  });
}

export function loadSessionHistory(storage: Storage | null = safeLocalStorage()): StoredSessionSummary[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SESSION_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as StoredSessionSummary[];
  } catch {
    return [];
  }
}

export function saveSessionSummary(
  summary: StoredSessionSummary,
  storage: Storage | null = safeLocalStorage(),
): StoredSessionSummary[] {
  const existing = loadSessionHistory(storage).filter((item) => item.id !== summary.id);
  const updated = [summary, ...existing].slice(0, MAX_STORED_SESSIONS);
  if (storage) {
    try {
      storage.setItem(SESSION_HISTORY_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignora erro de quota ou storage indisponível
    }
  }
  return updated;
}

export function clearSessionHistory(storage: Storage | null = safeLocalStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(SESSION_HISTORY_STORAGE_KEY);
  } catch {
    // Ignora
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}
