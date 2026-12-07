import type {
  AuditEvent,
  AuditEventsResponse,
  AuditSummaryResponse,
  SafetyDecision,
} from '../types/contracts';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8000';

export type AuditFilterMode = 'all' | 'with_evidence' | 'approved' | 'refused';

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  const onExternalAbort = () => controller.abort();

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timerId = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Audit API request failed (${res.status}) at ${url}`);
    }
    return (await res.json()) as T;
  } finally {
    globalThis.clearTimeout(timerId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchAuditEvents(options?: {
  limit?: number;
  eventType?: string;
  onlyWithEvidence?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<AuditEventsResponse> {
  const params = new URLSearchParams();
  if (options?.limit !== undefined) {
    params.set('limit', String(options.limit));
  }
  if (options?.eventType) {
    params.set('event_type', options.eventType);
  }
  if (options?.onlyWithEvidence) {
    params.set('only_with_evidence', 'true');
  }
  const query = params.toString();
  const url = `${API_BASE_URL}/api/v1/audit${query ? `?${query}` : ''}`;

  return fetchJsonWithTimeout<AuditEventsResponse>(
    url,
    { method: 'GET', signal: options?.signal },
    options?.timeoutMs ?? 5000,
  );
}

export async function fetchAuditSummary(options?: {
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<AuditSummaryResponse> {
  return fetchJsonWithTimeout<AuditSummaryResponse>(
    `${API_BASE_URL}/api/v1/audit/summary`,
    { method: 'GET', signal: options?.signal },
    options?.timeoutMs ?? 5000,
  );
}

export async function clearAuditEvents(options?: {
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ status: string; removed: number }> {
  return fetchJsonWithTimeout<{ status: string; removed: number }>(
    `${API_BASE_URL}/api/v1/audit`,
    { method: 'DELETE', signal: options?.signal },
    options?.timeoutMs ?? 5000,
  );
}

export function filterAuditEvents(
  items: AuditEvent[],
  filter: AuditFilterMode,
): AuditEvent[] {
  switch (filter) {
    case 'with_evidence':
      return items.filter((item) => item.evidence && item.evidence.length > 0);
    case 'approved':
      return items.filter((item) => item.safety?.approved === true);
    case 'refused':
      return items.filter((item) => item.safety?.approved === false);
    default:
      return items;
  }
}

export function formatSafetyLabel(decision?: SafetyDecision | null): {
  statusLabel: string;
  tone: 'approved' | 'refused' | 'neutral';
} {
  if (!decision) {
    return { statusLabel: 'Sem decisão clínica', tone: 'neutral' };
  }
  if (decision.approved) {
    return {
      statusLabel: decision.evidence_verified
        ? 'Aprovado · Evidência Verificada'
        : 'Aprovado · Escopo Ergonômico',
      tone: 'approved',
    };
  }
  return {
    statusLabel: 'Bloqueado · Fora de Escopo Clínico',
    tone: 'refused',
  };
}
