import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FeedbackRequest, PostureEvent, RecommendationResponse } from '../types/contracts';
import {
  analyzeSetupPhoto,
  fetchKnowledgeStatus,
  fetchRecommendation,
  submitFeedback,
} from './api';

const sampleEvent: PostureEvent = {
  event_id: '11111111-1111-4111-8111-111111111111',
  timestamp: '2026-12-01T15:00:00.000Z',
  camera_mode: 'frontal',
  landmarks_confidence: 0.91,
  duration_minutes: 0.5,
  features: {
    head_forward_offset: 24.5,
    trunk_inclination: 4.0,
    shoulder_asymmetry: 3.1,
    apparent_face_scale: 8.2,
  },
  classification: {
    label: 'FORWARD_HEAD',
    confidence: 0.86,
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('análise de foto do posto de trabalho', () => {
  it('envia o JPEG preparado como base64 e interpreta o plano e as ressalvas', async () => {
    const result = {
      analysis: {
        analysis_id: '11111111-1111-4111-8111-111111111111',
        observations: [],
        limitations: ['A foto não permite medir distâncias.'],
      },
      plan: { actions: [{
        category: 'monitor',
        priority: 'alta',
        action: 'Confira a altura do monitor.',
        rationale: 'Verifique a linha de visão.',
        requires_confirmation: true,
      }] },
      safety: { approved: true, reason: 'Ajustes dentro do escopo.' },
    };
    const fetchMock = vi.fn().mockResolvedValue(Response.json(result));
    vi.stubGlobal('fetch', fetchMock);
    const jpegBytes = new Uint8Array(70_000);
    jpegBytes[0] = 255;
    jpegBytes[32_767] = 128;
    jpegBytes[32_768] = 129;
    jpegBytes[69_999] = 254;
    const photo = new Blob([jpegBytes], { type: 'image/jpeg' });

    await expect(analyzeSetupPhoto(photo, new AbortController().signal)).resolves.toEqual(result);

    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/setup\/analyze$/);
    expect(request.method).toBe('POST');
    expect(request.cache).toBe('no-store');
    expect(request.headers).toEqual({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    const body = JSON.parse(request.body);
    expect(Object.keys(body)).toEqual(['image_base64', 'image_mime_type']);
    expect(body.image_mime_type).toBe('image/jpeg');
    expect(Uint8Array.from(atob(body.image_base64), (byte) => byte.charCodeAt(0))).toEqual(jpegBytes);
  });

  it('rejeita uma resposta incompatível com o painel de resultados', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      analysis_id: '11111111-1111-4111-8111-111111111111',
      observations: [null],
      limitations: [],
    })));

    await expect(analyzeSetupPhoto(
      new Blob([], { type: 'image/jpeg' }),
      new AbortController().signal,
    )).rejects.toThrow('Resposta de análise inválida.');
  });

  it('respeita o cancelamento antes de ler ou transmitir o JPEG', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    controller.abort();

    await expect(analyzeSetupPhoto(new Blob([], { type: 'image/jpeg' }), controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('API client (recommendations, feedback, knowledge/status)', () => {
  it('envia PostureEvent sem imagem e retorna RecommendationResponse com exact_quote', async () => {
    const mockResp: RecommendationResponse = {
      recommendation_id: '22222222-2222-4222-8222-222222222222',
      recommendation: 'Ajuste o topo do monitor na altura dos olhos conforme NR-17.',
      category: 'FORWARD_HEAD',
      confidence: 0.85,
      evidence: [
        {
          document_id: 'nr17',
          source: 'NR-17',
          section: '17.6',
          page: 8,
          exact_quote: 'O mobiliário deve permitir regulagem adequada.',
        },
      ],
      safety: {
        approved: true,
        scope: 'ergonomic_guidance',
        evidence_verified: true,
        requires_professional: false,
        reason: 'Recomendação fundamentada.',
      },
      mode: 'rag_extractive',
      local_alerts_independent: true,
    };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => mockResp,
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchRecommendation(sampleEvent);
    expect(result.mode).toBe('rag_extractive');
    expect(result.evidence[0].exact_quote).toBeTruthy();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/recommendations$/);
    expect(init.method).toBe('POST');

    const sentBody = JSON.parse(String(init.body));
    expect(sentBody.event_id).toBe(sampleEvent.event_id);
    expect(sentBody).not.toHaveProperty('image');
    expect(sentBody).not.toHaveProperty('frame');
    expect(sentBody).not.toHaveProperty('video');
  });

  it('lança erro quando API retorna 501 ou falha de rede (ativando fallback offline)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 501,
        json: async () => ({ detail: 'Not implemented' }),
      }),
    );

    await expect(fetchRecommendation(sampleEvent)).rejects.toThrow(/501/);

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(fetchRecommendation(sampleEvent)).rejects.toThrow(/Failed to fetch/);
  });

  it('envia FeedbackRequest para POST /api/v1/feedback', async () => {
    const payload: FeedbackRequest = {
      event_id: sampleEvent.event_id,
      feedback_type: 'false_alert',
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: 'received', event_id: payload.event_id }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const resp = await submitFeedback(payload);
    expect(resp).toEqual({ status: 'received', event_id: payload.event_id });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/feedback$/);
    expect(JSON.parse(String(init.body))).toEqual(payload);
  });

  it('consulta GET /api/v1/knowledge/status', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'not_indexed',
        detail: 'BM25 ativo',
        chroma_chunks: 0,
        corpus_chunks: 507,
        retrieval_mode: 'bm25_only',
        embedder_loaded: false,
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const status = await fetchKnowledgeStatus();
    expect(status.corpus_chunks).toBe(507);
    expect(status.retrieval_mode).toBe('bm25_only');
  });
});
