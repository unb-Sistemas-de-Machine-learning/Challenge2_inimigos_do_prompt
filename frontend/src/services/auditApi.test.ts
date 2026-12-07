import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditEvent } from '../types/contracts';
import {
  clearAuditEvents,
  fetchAuditEvents,
  fetchAuditSummary,
  filterAuditEvents,
  formatSafetyLabel,
} from './auditApi';

function makeEvent(overrides: Partial<AuditEvent> = {}): AuditEvent {
  return {
    audit_id: '11111111-1111-1111-1111-111111111111',
    timestamp: '2026-12-06T12:00:00.000Z',
    event_type: 'chat',
    endpoint: '/api/v1/chat',
    method: 'POST',
    status_code: 200,
    latency_ms: 42.5,
    mode: 'rag_extractive',
    grounded: true,
    confidence: 0.85,
    evidence: [
      {
        document_id: 'nr17',
        source: 'NR-17',
        section: 'Mobiliário',
        page: 4,
        exact_quote: 'O mobiliário deve ser ajustável ao trabalhador.',
      },
    ],
    safety: {
      approved: true,
      scope: 'ergonomic_guidance',
      evidence_verified: true,
      requires_professional: false,
      reason: 'Aprovado com evidência literal.',
    },
    ...overrides,
  };
}

describe('auditApi', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('filtra eventos por evidências RAG e decisões do Agente Crítico', () => {
    const approvedWithEvidence = makeEvent({ audit_id: 'a1' });
    const refused = makeEvent({
      audit_id: 'a2',
      mode: 'refused_out_of_scope',
      grounded: false,
      evidence: [],
      safety: {
        approved: false,
        scope: 'medical_diagnosis',
        evidence_verified: false,
        requires_professional: true,
        reason: 'Pedido clínico bloqueado.',
      },
    });
    const plainHttp = makeEvent({
      audit_id: 'a3',
      event_type: 'http_request',
      endpoint: '/health',
      evidence: [],
      safety: null,
    });

    const items = [approvedWithEvidence, refused, plainHttp];
    expect(filterAuditEvents(items, 'all')).toHaveLength(3);
    expect(filterAuditEvents(items, 'with_evidence').map((i) => i.audit_id)).toEqual(['a1']);
    expect(filterAuditEvents(items, 'approved').map((i) => i.audit_id)).toEqual(['a1']);
    expect(filterAuditEvents(items, 'refused').map((i) => i.audit_id)).toEqual(['a2']);
  });

  it('formata rótulos de decisão do Agente Crítico corretamente', () => {
    expect(formatSafetyLabel(null).tone).toBe('neutral');
    expect(
      formatSafetyLabel({
        approved: true,
        scope: 'ergonomic_guidance',
        evidence_verified: true,
        requires_professional: false,
        reason: 'ok',
      }),
    ).toEqual({ statusLabel: 'Aprovado · Evidência Verificada', tone: 'approved' });
    expect(
      formatSafetyLabel({
        approved: false,
        scope: 'prescription',
        evidence_verified: false,
        requires_professional: true,
        reason: 'bloqueado',
      }),
    ).toEqual({ statusLabel: 'Bloqueado · Fora de Escopo Clínico', tone: 'refused' });
  });

  it('consulta /api/v1/audit, /api/v1/audit/summary e DELETE /api/v1/audit', async () => {
    const fetchMock = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'DELETE') {
        return new Response(JSON.stringify({ status: 'cleared', removed: 2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/v1/audit/summary')) {
        return new Response(
          JSON.stringify({
            total_requests: 5,
            total_errors: 0,
            error_rate: 0,
            latency_ms_avg: 30,
            latency_ms_p95: 80,
            total_model_calls: 1,
            total_prompt_tokens: 100,
            total_completion_tokens: 50,
            total_tokens: 150,
            safety_approved_count: 4,
            safety_refused_count: 1,
            rag_evidence_events_count: 3,
            experiments: [],
            pii_policy: 'Sem PII ou imagens.',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ total: 1, items: [makeEvent()] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const events = await fetchAuditEvents({ limit: 20, onlyWithEvidence: true });
    expect(events.total).toBe(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/audit?limit=20&only_with_evidence=true'),
      expect.objectContaining({ method: 'GET' }),
    );

    const summary = await fetchAuditSummary();
    expect(summary.safety_approved_count).toBe(4);
    expect(summary.safety_refused_count).toBe(1);

    const cleared = await clearAuditEvents();
    expect(cleared).toEqual({ status: 'cleared', removed: 2 });
  });
});
