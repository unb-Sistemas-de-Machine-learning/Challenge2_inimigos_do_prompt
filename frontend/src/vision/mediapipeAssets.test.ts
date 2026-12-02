import { describe, expect, it } from 'vitest';
import {
  CDN_MEDIAPIPE_WASM_URL,
  CDN_POSE_MODEL_URL,
  LOCAL_MEDIAPIPE_WASM_URL,
  LOCAL_POSE_MODEL_URL,
  LOCAL_WASM_PROBE_URL,
  resolveMediaPipeAssets,
} from './mediapipeAssets';

function makeResponse(ok: boolean, contentType = 'application/octet-stream'): Response {
  return {
    ok,
    headers: new Headers({ 'content-type': contentType }),
  } as Response;
}

describe('mediapipeAssets (RNF12)', () => {
  it('prioriza WASM e modelo empacotados localmente quando disponíveis', async () => {
    const fakeFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === LOCAL_WASM_PROBE_URL || url === LOCAL_POSE_MODEL_URL) {
        return makeResponse(true, 'application/wasm');
      }
      return makeResponse(false);
    };

    const resolved = await resolveMediaPipeAssets(fakeFetch);
    expect(resolved.wasmUrl).toBe(LOCAL_MEDIAPIPE_WASM_URL);
    expect(resolved.modelUrl).toBe(LOCAL_POSE_MODEL_URL);
    expect(resolved.wasmSource).toBe('local');
    expect(resolved.modelSource).toBe('local');
    expect(resolved.offlineReady).toBe(true);
  });

  it('rejeita fallback SPA text/html e recorre ao CDN quando binários locais não existem', async () => {
    const fakeFetch = async () => makeResponse(true, 'text/html; charset=utf-8');

    const resolved = await resolveMediaPipeAssets(fakeFetch);
    expect(resolved.wasmUrl).toBe(CDN_MEDIAPIPE_WASM_URL);
    expect(resolved.modelUrl).toBe(CDN_POSE_MODEL_URL);
    expect(resolved.wasmSource).toBe('cdn');
    expect(resolved.modelSource).toBe('cdn');
    expect(resolved.offlineReady).toBe(false);
  });

  it('suporta resolução híbrida (WASM local + modelo CDN em caso de ausência do .task)', async () => {
    const fakeFetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === LOCAL_WASM_PROBE_URL) {
        return makeResponse(true, 'application/wasm');
      }
      return makeResponse(false);
    };

    const resolved = await resolveMediaPipeAssets(fakeFetch);
    expect(resolved.wasmUrl).toBe(LOCAL_MEDIAPIPE_WASM_URL);
    expect(resolved.modelUrl).toBe(CDN_POSE_MODEL_URL);
    expect(resolved.wasmSource).toBe('local');
    expect(resolved.modelSource).toBe('cdn');
    expect(resolved.offlineReady).toBe(false);
  });
});
