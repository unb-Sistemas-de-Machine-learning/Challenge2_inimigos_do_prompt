export const LOCAL_MEDIAPIPE_WASM_URL = '/mediapipe/wasm';
export const LOCAL_POSE_MODEL_URL = '/mediapipe/models/pose_landmarker_lite.task';
export const LOCAL_WASM_PROBE_URL = `${LOCAL_MEDIAPIPE_WASM_URL}/vision_wasm_internal.wasm`;

export const CDN_MEDIAPIPE_WASM_URL =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
export const CDN_POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

export type MediaPipeAssetSource = 'local' | 'cdn';

export interface ResolvedMediaPipeAssets {
  wasmUrl: string;
  modelUrl: string;
  wasmSource: MediaPipeAssetSource;
  modelSource: MediaPipeAssetSource;
  offlineReady: boolean;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

async function isLocalAssetAvailable(url: string, fetchImpl: FetchLike): Promise<boolean> {
  try {
    const response = await fetchImpl(url, { method: 'HEAD' });
    if (!response.ok) return false;
    // Em dev servers SPA, fallback pode retornar text/html 200; rejeita HTML para binários
    const contentType = response.headers?.get?.('content-type') ?? '';
    if (contentType.includes('text/html')) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve os assets do MediaPipe priorizando o pacote local (RNF12 — modo offline)
 * e recorrendo ao CDN apenas quando os binários locais não estiverem empacotados.
 */
export async function resolveMediaPipeAssets(
  fetchImpl: FetchLike = fetch,
): Promise<ResolvedMediaPipeAssets> {
  const [hasLocalWasm, hasLocalModel] = await Promise.all([
    isLocalAssetAvailable(LOCAL_WASM_PROBE_URL, fetchImpl),
    isLocalAssetAvailable(LOCAL_POSE_MODEL_URL, fetchImpl),
  ]);

  const wasmSource: MediaPipeAssetSource = hasLocalWasm ? 'local' : 'cdn';
  const modelSource: MediaPipeAssetSource = hasLocalModel ? 'local' : 'cdn';

  return {
    wasmUrl: hasLocalWasm ? LOCAL_MEDIAPIPE_WASM_URL : CDN_MEDIAPIPE_WASM_URL,
    modelUrl: hasLocalModel ? LOCAL_POSE_MODEL_URL : CDN_POSE_MODEL_URL,
    wasmSource,
    modelSource,
    offlineReady: hasLocalWasm && hasLocalModel,
  };
}
