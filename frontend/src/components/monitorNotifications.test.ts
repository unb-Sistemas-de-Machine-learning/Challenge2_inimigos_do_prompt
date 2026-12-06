import { describe, expect, it } from 'vitest';
import {
  ALERT_MODE_STORAGE_KEY,
  NOTIFY_COOLDOWN_MS,
  NOTIFY_PERSISTENCE_MS,
  buildDeviationNotification,
  getActiveTopPopupDeviation,
  loadAlertMode,
  saveAlertMode,
  shouldNotifyDeviation,
} from './monitorNotifications';

const base = {
  alertMode: 'popup' as const,
  notificationsEnabled: true,
  permission: 'granted' as const,
  label: 'FORWARD_HEAD' as const,
  persistedMs: NOTIFY_PERSISTENCE_MS,
  lastNotifiedAtMs: undefined,
  pageHidden: true,
  nowMs: 100_000,
};

describe('monitorNotifications helpers', () => {
  it('notifica desvio persistente com aba oculta, modo popup e permissão concedida', () => {
    expect(shouldNotifyDeviation(base)).toBe(true);
  });

  it('não notifica no modo miniatura (pip)', () => {
    expect(shouldNotifyDeviation({ ...base, alertMode: 'pip' })).toBe(false);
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

  it('seleciona o desvio do pop-up no topo respeitando modo, alertas e dispensas', () => {
    expect(
      getActiveTopPopupDeviation({
        alertMode: 'pip',
        ragAlertsEnabled: true,
        activeAlerts: ['FORWARD_HEAD'],
        dismissedDeviations: new Set(),
      }),
    ).toBeNull();

    expect(
      getActiveTopPopupDeviation({
        alertMode: 'popup',
        ragAlertsEnabled: false,
        activeAlerts: ['FORWARD_HEAD'],
        dismissedDeviations: new Set(),
      }),
    ).toBeNull();

    expect(
      getActiveTopPopupDeviation({
        alertMode: 'popup',
        ragAlertsEnabled: true,
        activeAlerts: ['FORWARD_HEAD', 'TOO_CLOSE'],
        dismissedDeviations: new Set(),
        prolongedAbsence: true,
      }),
    ).toBeNull();

    expect(
      getActiveTopPopupDeviation({
        alertMode: 'popup',
        ragAlertsEnabled: true,
        activeAlerts: ['FORWARD_HEAD', 'TOO_CLOSE'],
        dismissedDeviations: new Set(['FORWARD_HEAD']),
      }),
    ).toBe('TOO_CLOSE');
  });

  it('persiste e carrega o modo de alerta com fallback seguro para pip', () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    });

    expect(loadAlertMode()).toBe('pip');
    saveAlertMode('popup');
    expect(store.get(ALERT_MODE_STORAGE_KEY)).toBe('popup');
    expect(loadAlertMode()).toBe('popup');
    store.set(ALERT_MODE_STORAGE_KEY, 'invalido');
    expect(loadAlertMode()).toBe('pip');
  });
});
