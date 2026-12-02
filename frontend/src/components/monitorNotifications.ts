import { KNOWLEDGE_CARDS } from '../data/knowledgeCards';
import type { DeviationType } from '../types/contracts';

export const NOTIFY_PERSISTENCE_MS = 30_000;
export const NOTIFY_COOLDOWN_MS = 5 * 60_000;
const NOTIFY_BODY_MAX_CHARS = 180;

export type NotificationPermissionState = NotificationPermission | 'unsupported';

export function getNotificationPermission(): NotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

/**
 * Decide se um desvio persistente deve virar notificação do sistema (RF08).
 * Só notifica com a aba oculta: com a página visível os alertas visuais já bastam.
 */
export function shouldNotifyDeviation(params: {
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
