import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatResponse } from '../types/contracts';
import { askErgonomicsChat } from './chatApi';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('chatApi service', () => {
  it('retorna resposta fundamentada com citações de POST /api/v1/chat', async () => {
    const mockResponse: ChatResponse = {
      answer: 'Mantenha o monitor ajustado conforme [nr17].',
      grounded: true,
      confidence: 0.85,
      mode: 'rag_extractive',
      evidence: [
        {
          document_id: 'nr17',
          source: 'NR-17',
          section: '17.6',
          page: 9,
          exact_quote: 'O monitor deve ficar posicionado para evitar sobrecarga cervical.',
        },
      ],
      safety: {
        approved: true,
        scope: 'ergonomic_guidance',
        evidence_verified: true,
        requires_professional: false,
        reason: 'OK',
      },
    };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => mockResponse,
    });
    vi.stubGlobal('fetch', fetchMock);

    const resp = await askErgonomicsChat({
      question: 'Qual a altura ideal do monitor?',
      top_k: 3,
    });

    expect(resp.grounded).toBe(true);
    expect(resp.evidence[0].exact_quote).toContain('sobrecarga cervical');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/chat$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      question: 'Qual a altura ideal do monitor?',
      top_k: 3,
    });
  });

  it('preserva recusa educativa fora de escopo retornada pelo backend', async () => {
    const mockRefusal: ChatResponse = {
      answer: 'Não posso ajudar com diagnósticos ou prescrições médicas.',
      grounded: false,
      confidence: 1.0,
      mode: 'refused_out_of_scope',
      evidence: [],
      safety: {
        approved: false,
        scope: 'medical_diagnosis',
        evidence_verified: false,
        requires_professional: true,
        reason: 'Pedido de diagnóstico clínico fora do escopo (RN07).',
      },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => mockRefusal,
      }),
    );

    const resp = await askErgonomicsChat({ question: 'Será que tenho hérnia de disco?' });
    expect(resp.mode).toBe('refused_out_of_scope');
    expect(resp.safety?.approved).toBe(false);
    expect(resp.safety?.requires_professional).toBe(true);
  });

  it('propaga erro quando API retorna status HTTP não-OK ou falha de rede', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ detail: 'Internal error' }),
      }),
    );

    await expect(askErgonomicsChat({ question: 'Teste' })).rejects.toThrow(/500/);

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Network error')));
    await expect(askErgonomicsChat({ question: 'Teste' })).rejects.toThrow(/Network error/);
  });
});
