import type {
  FeedbackRequest,
  FeedbackResponse,
  KnowledgeStatusResponse,
  PostureEvent,
  RecommendationResponse,
  SetupAnalysis,
  SetupAnalyzeResponse,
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
    && result.limitations.every((item) => typeof item === 'string');
}

function isSetupAnalyzeResponse(value: unknown): value is SetupAnalyzeResponse {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<SetupAnalyzeResponse>;
  return isSetupAnalysis(result.analysis)
    && typeof result.safety?.approved === 'boolean'
    && typeof result.safety.reason === 'string'
    && Array.isArray(result.plan?.actions)
    && result.plan.actions.every((item) => item && typeof item.category === 'string'
      && ['alta', 'media', 'baixa'].includes(item.priority)
      && typeof item.action === 'string'
      && typeof item.rationale === 'string'
      && typeof item.requires_confirmation === 'boolean');
}

export async function analyzeSetupPhoto(photo: Blob, signal: AbortSignal): Promise<SetupAnalyzeResponse> {
  signal.throwIfAborted();
  const bytes = new Uint8Array(await photo.arrayBuffer());
  signal.throwIfAborted();
  // Mantém o número de argumentos de fromCharCode abaixo do limite dos navegadores.
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 32_768)));
  }
  const result = await fetchJsonWithTimeout<unknown>(
    `${API_BASE_URL}/api/v1/setup/analyze`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify({ image_base64: btoa(parts.join('')), image_mime_type: 'image/jpeg' }),
      signal,
      cache: 'no-store',
    },
    30_000,
  );
  if (!isSetupAnalyzeResponse(result)) throw new Error('Resposta de análise inválida.');
  return result;
}
