import { KNOWLEDGE_CARDS } from '../data/knowledgeCards';
import type { DeviationType } from '../types/contracts';

export const NOTIFY_PERSISTENCE_MS = 30_000;
export const POPUP_SYSTEM_NOTIFY_PERSISTENCE_MS = 3_000;
export const NOTIFY_COOLDOWN_MS = 30_000;
export const ALERT_MODE_STORAGE_KEY = 'ergoai.posture_alert_mode';
const NOTIFY_BODY_MAX_CHARS = 180;

export type PostureAlertMode = 'pip' | 'popup';
export type NotificationPermissionState = NotificationPermission | 'unsupported';

export function loadAlertMode(): PostureAlertMode {
  try {
    const saved = localStorage.getItem(ALERT_MODE_STORAGE_KEY);
    return saved === 'popup' ? 'popup' : 'pip';
  } catch {
    return 'pip';
  }
}

export function saveAlertMode(mode: PostureAlertMode): void {
  try {
    localStorage.setItem(ALERT_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignora indisponibilidade de storage
  }
}

export function getNotificationPermission(): NotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

/**
 * Decide se um desvio persistente deve virar notificação do sistema (RF08).
 * Só notifica no modo 'popup' e com a aba oculta (com a aba visível, o pop-up no topo atende).
 */
export function shouldNotifyDeviation(params: {
  alertMode?: PostureAlertMode;
  notificationsEnabled: boolean;
  permission: NotificationPermissionState;
  label: DeviationType | null;
  persistedMs: number;
  lastNotifiedAtMs: number | undefined;
  pageHidden: boolean;
  nowMs: number;
  minPersistenceMs?: number;
  cooldownMs?: number;
}): boolean {
  if (params.alertMode && params.alertMode !== 'popup') {
    return false;
  }
  if (!params.notificationsEnabled || params.permission !== 'granted') {
    return false;
  }
  if (!params.label || !params.pageHidden) {
    return false;
  }
  if (params.persistedMs < (params.minPersistenceMs ?? NOTIFY_PERSISTENCE_MS)) {
    return false;
  }
  if (params.lastNotifiedAtMs === undefined) {
    return true;
  }
  return params.nowMs - params.lastNotifiedAtMs >= (params.cooldownMs ?? NOTIFY_COOLDOWN_MS);
}

/**
 * Seleciona o desvio a ser exibido no pop-up fixo do topo da tela quando o modo 'popup'
 * está ativo e a aba está visível.
 */
export function getActiveTopPopupDeviation(params: {
  alertMode: PostureAlertMode;
  ragAlertsEnabled: boolean;
  activeAlerts: DeviationType[];
  dismissedDeviations: ReadonlySet<DeviationType>;
  prolongedAbsence?: boolean;
}): DeviationType | null {
  if (params.alertMode !== 'popup' || !params.ragAlertsEnabled || params.prolongedAbsence) {
    return null;
  }
  for (const deviation of params.activeAlerts) {
    if (!params.dismissedDeviations.has(deviation)) {
      return deviation;
    }
  }
  return null;
}

/**
 * Monta título e corpo apenas com texto dos cartões validados (sem frames da webcam, RNF02).
 * `tag` por tipo faz o navegador substituir a notificação anterior do mesmo desvio.
 */
export function buildDeviationNotification(label: DeviationType): {
  title: string;
  body: string;
  tag: string;
} {
  const card = KNOWLEDGE_CARDS[label];
  const action = card.acaoRecomendada.trim();
  const body =
    action.length > NOTIFY_BODY_MAX_CHARS
      ? `${action.slice(0, NOTIFY_BODY_MAX_CHARS - 1).trimEnd()}…`
      : action;
  return {
    title: `ErgoAI · ${card.titulo}`,
    body,
    tag: `ergoai-${label}`,
  };
}
