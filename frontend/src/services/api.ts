import type {
  FeedbackRequest,
  FeedbackResponse,
  KnowledgeStatusResponse,
  PostureEvent,
  RecommendationResponse,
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
