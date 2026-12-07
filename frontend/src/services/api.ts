import type {
  FeedbackRequest,
  FeedbackResponse,
  KnowledgeStatusResponse,
  PostureEvent,
  RecommendationResponse,
  SetupAnalysis,
} from '../types/contracts';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8000';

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
      throw new Error(`API request failed (${res.status}) at ${url}`);
    }
    return (await res.json()) as T;
  } finally {
    globalThis.clearTimeout(timerId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function checkApiHealth(): Promise<{ status: string }> {
  const res = await fetch(`${API_BASE_URL}/health`);
  if (!res.ok) {
    throw new Error(`API health check failed: ${res.status}`);
  }
  return res.json();
}

export async function fetchKnowledgeStatus(options?: {
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<KnowledgeStatusResponse> {
  return fetchJsonWithTimeout<KnowledgeStatusResponse>(
    `${API_BASE_URL}/api/v1/knowledge/status`,
    { method: 'GET', signal: options?.signal },
    options?.timeoutMs ?? 5000,
  );
}

export async function fetchRecommendation(
  event: PostureEvent,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<RecommendationResponse> {
  return fetchJsonWithTimeout<RecommendationResponse>(
    `${API_BASE_URL}/api/v1/recommendations`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      signal: options?.signal,
    },
    options?.timeoutMs ?? 6000,
  );
}

export async function submitFeedback(
  payload: FeedbackRequest,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<FeedbackResponse> {
  return fetchJsonWithTimeout<FeedbackResponse>(
    `${API_BASE_URL}/api/v1/feedback`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: options?.signal,
    },
    options?.timeoutMs ?? 5000,
  );
}

function isSetupAnalysis(value: unknown): value is SetupAnalysis {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<SetupAnalysis>;
  return typeof result.analysis_id === 'string'
    && Array.isArray(result.observations)
    && result.observations.every((item) => item && typeof item.category === 'string'
      && typeof item.description === 'string'
      && typeof item.confidence === 'number'
      && Number.isFinite(item.confidence) && item.confidence >= 0 && item.confidence <= 1
      && typeof item.requires_confirmation === 'boolean')
    && Array.isArray(result.limitations)
    && result.limitations.every((item) => typeof item === 'string')
    && (result.adjustments === undefined || (Array.isArray(result.adjustments)
      && result.adjustments.every((item) => typeof item === 'string')));
}

export async function analyzeSetupPhoto(photo: Blob, signal: AbortSignal): Promise<SetupAnalysis> {
  const body = new FormData();
  body.append('image', photo, 'setup.jpg');
  const result = await fetchJsonWithTimeout<unknown>(
    `${API_BASE_URL}/api/v1/setup/analyze`,
    { method: 'POST', body, signal, cache: 'no-store' },
    30_000,
  );
  if (!isSetupAnalysis(result)) throw new Error('Resposta de análise inválida.');
  return result;
}
