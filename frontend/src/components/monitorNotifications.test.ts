import { describe, expect, it } from 'vitest';
import {
  NOTIFY_COOLDOWN_MS,
  NOTIFY_PERSISTENCE_MS,
  buildDeviationNotification,
  shouldNotifyDeviation,
} from './monitorNotifications';

const base = {
  notificationsEnabled: true,
  permission: 'granted' as const,
  label: 'FORWARD_HEAD' as const,
  persistedMs: NOTIFY_PERSISTENCE_MS,
  lastNotifiedAtMs: undefined,
  pageHidden: true,
  nowMs: 100_000,
};

describe('monitorNotifications helpers', () => {
  it('notifica desvio persistente com aba oculta e permissão concedida', () => {
    expect(shouldNotifyDeviation(base)).toBe(true);
  });

  it('não notifica antes da persistência mínima', () => {
    expect(
      shouldNotifyDeviation({ ...base, persistedMs: NOTIFY_PERSISTENCE_MS - 1 }),
    ).toBe(false);
  });

  it('não notifica com a aba visível, sem desvio ou com notificações desligadas', () => {
    expect(shouldNotifyDeviation({ ...base, pageHidden: false })).toBe(false);
    expect(shouldNotifyDeviation({ ...base, label: null })).toBe(false);
    expect(shouldNotifyDeviation({ ...base, notificationsEnabled: false })).toBe(false);
  });

  it('não notifica sem permissão ou sem suporte do navegador', () => {
    expect(shouldNotifyDeviation({ ...base, permission: 'denied' })).toBe(false);
    expect(shouldNotifyDeviation({ ...base, permission: 'default' })).toBe(false);
    expect(shouldNotifyDeviation({ ...base, permission: 'unsupported' })).toBe(false);
  });

  it('respeita o cooldown por tipo de desvio', () => {
    expect(
      shouldNotifyDeviation({
        ...base,
        lastNotifiedAtMs: 100_000,
        nowMs: 100_000 + NOTIFY_COOLDOWN_MS - 1,
      }),
    ).toBe(false);
    expect(
      shouldNotifyDeviation({
        ...base,
        lastNotifiedAtMs: 100_000,
        nowMs: 100_000 + NOTIFY_COOLDOWN_MS,
      }),
    ).toBe(true);
  });

  it('monta notificação só com texto do cartão e tag por tipo', () => {
    const n = buildDeviationNotification('TOO_CLOSE');
    expect(n.title).toBe('ErgoAI · Aproximação Excessiva da Tela');
    expect(n.tag).toBe('ergoai-TOO_CLOSE');
    expect(n.body.length).toBeLessThanOrEqual(180);
    expect(n.body.length).toBeGreaterThan(0);
  });
});
