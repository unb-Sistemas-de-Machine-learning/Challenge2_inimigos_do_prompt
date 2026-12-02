import { describe, expect, it } from 'vitest';
import {
  aggregateDeviations,
  clearSessionHistory,
  computePostureScore,
  createEmptyDeviationBreakdown,
  loadSessionHistory,
  saveSessionSummary,
  sortDeviationsByImpact,
  type StoredSessionSummary,
} from './sessionHistory';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function makeSession(id: string, forwardCount: number, tooCloseCount: number): StoredSessionSummary {
  const breakdown = createEmptyDeviationBreakdown();
  breakdown.FORWARD_HEAD = { count: forwardCount, totalDurationMs: forwardCount * 10_000 };
  breakdown.TOO_CLOSE = { count: tooCloseCount, totalDurationMs: tooCloseCount * 5_000 };
  return {
    id,
    startedAt: '2026-12-01T10:00:00.000Z',
    endedAt: '2026-12-01T10:30:00.000Z',
    durationSeconds: 1800,
    alertsCount: forwardCount + tooCloseCount,
    completedBreaks: 1,
    postureScore: 86,
    deviationsByType: breakdown,
    feedbacks: [],
  };
}

describe('sessionHistory', () => {
  it('calcula pontuação postural entre 0 e 100', () => {
    expect(computePostureScore(0, 0)).toBe(100);
    expect(computePostureScore(100, 82)).toBe(82);
    expect(computePostureScore(50, 60)).toBe(100);
  });

  it('salva, atualiza sem duplicar e limpa histórico local (RNF09)', () => {
    const storage = createMemoryStorage();
    const s1 = makeSession('sess-1', 2, 1);
    const s2 = makeSession('sess-2', 1, 3);

    saveSessionSummary(s1, storage);
    saveSessionSummary(s2, storage);
    expect(loadSessionHistory(storage).map((s) => s.id)).toEqual(['sess-2', 'sess-1']);

    // Atualiza sess-1 sem duplicar
    saveSessionSummary({ ...s1, completedBreaks: 2 }, storage);
    const loaded = loadSessionHistory(storage);
    expect(loaded).toHaveLength(2);
    expect(loaded[0].id).toBe('sess-1');
    expect(loaded[0].completedBreaks).toBe(2);

    clearSessionHistory(storage);
    expect(loadSessionHistory(storage)).toEqual([]);
  });

  it('agrega desvios por tipo e ordena por impacto', () => {
    const sessions = [makeSession('s1', 2, 1), makeSession('s2', 1, 4)];
    const aggregated = aggregateDeviations(sessions);
    expect(aggregated.FORWARD_HEAD).toEqual({ count: 3, totalDurationMs: 30_000 });
    expect(aggregated.TOO_CLOSE).toEqual({ count: 5, totalDurationMs: 25_000 });
    expect(aggregated.SHOULDER_TILT).toEqual({ count: 0, totalDurationMs: 0 });

    const sorted = sortDeviationsByImpact(aggregated);
    expect(sorted[0].type).toBe('TOO_CLOSE');
    expect(sorted[1].type).toBe('FORWARD_HEAD');
  });
});
