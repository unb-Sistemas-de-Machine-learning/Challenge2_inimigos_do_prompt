import type { ChatRequest, ChatResponse } from '../types/contracts';

const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:8000';

export async function checkRagConnection(): Promise<{
  online: boolean;
  indexedChunks: number;
}> {
  const controller = new AbortController();
  const timerId = globalThis.setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/knowledge/status`, {
      signal: controller.signal,
    });
    if (!res.ok) return { online: false, indexedChunks: 0 };
    const data = (await res.json()) as {
      status?: string;
      chroma_chunks?: number;
      corpus_chunks?: number;
    };
    const count =
      (typeof data.chroma_chunks === 'number' && data.chroma_chunks > 0
        ? data.chroma_chunks
        : data.corpus_chunks) ?? 0;
    return {
      online: true,
      indexedChunks: count,
    };
  } catch {
    return { online: false, indexedChunks: 0 };
  } finally {
    globalThis.clearTimeout(timerId);
  }
}

export async function askErgonomicsChat(
  payload: ChatRequest,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<ChatResponse> {
  const controller = new AbortController();
  const externalSignal = options?.signal;
  const onExternalAbort = () => controller.abort();

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timerId = globalThis.setTimeout(
    () => controller.abort(),
    options?.timeoutMs ?? 10_000,
  );

  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Chat API request failed: ${res.status}`);
    }
    return (await res.json()) as ChatResponse;
  } finally {
    globalThis.clearTimeout(timerId);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
