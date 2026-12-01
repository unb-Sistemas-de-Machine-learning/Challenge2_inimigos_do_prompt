import { describe, expect, it } from 'vitest';
import { PostureComparator } from '../posture-engine/postureEngine';
import type { RecommendationResponse } from '../types/contracts';
import {
  RAG_COOLDOWN_MS,
  RAG_PERSISTENCE_MS,
  buildPostureEvent,
  isUsableOnlineRecommendation,
  mapFeedbackTypeToLocal,
  shouldRequestRecommendation,
} from './monitorRecommendations';

describe('monitorRecommendations helpers', () => {
  it('gera PostureEvent numérico sem campos de imagem/vídeo', () => {
    const event = buildPostureEvent({
      eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      timestamp: '2026-12-01T12:00:00.000Z',
      label: 'FORWARD_HEAD',
      landmarksConfidence: 0.93,
      durationMinutes: 0.45,
      measured: {
        FORWARD_HEAD: 23.4,
        TOO_CLOSE: 11.2,
        SHOULDER_TILT: 6.1,
        HEAD_TILT: 4.5,
        ELEVATED_SHOULDERS: 3.0,
        TRUNK_ROTATION: 7.2,
      },
      ratioConfidence: 1.35,
    });

    expect(event.classification.label).toBe('FORWARD_HEAD');
    expect(event.landmarks_confidence).toBe(0.93);
    expect(event.features.head_forward_offset).toBe(23.4);
    expect(event.features.apparent_face_scale).toBe(11.2);
    expect(Object.keys(event)).not.toContain('image');
    expect(Object.keys(event)).not.toContain('frame');
  });

  it('respeita persistência mínima, cooldown e estado de pausa de alertas', () => {
    expect(
      shouldRequestRecommendation({
        ragAlertsEnabled: true,
        label: 'FORWARD_HEAD',
        persistedMs: RAG_PERSISTENCE_MS - 1000,
        lastRequestedAtMs: undefined,
        inFlight: false,
        nowMs: 20_000,
      }),
    ).toBe(false);

    expect(
      shouldRequestRecommendation({
        ragAlertsEnabled: true,
        label: 'FORWARD_HEAD',
        persistedMs: RAG_PERSISTENCE_MS,
        lastRequestedAtMs: undefined,
        inFlight: false,
        nowMs: 20_000,
      }),
    ).toBe(true);

    expect(
      shouldRequestRecommendation({
        ragAlertsEnabled: true,
        label: 'FORWARD_HEAD',
        persistedMs: RAG_PERSISTENCE_MS + 5_000,
        lastRequestedAtMs: 20_000,
        inFlight: false,
        nowMs: 20_000 + RAG_COOLDOWN_MS - 1000,
      }),
    ).toBe(false);

    expect(
      shouldRequestRecommendation({
        ragAlertsEnabled: true,
        label: 'FORWARD_HEAD',
        persistedMs: RAG_PERSISTENCE_MS + 65_000,
        lastRequestedAtMs: 20_000,
        inFlight: false,
        nowMs: 20_000 + RAG_COOLDOWN_MS,
      }),
    ).toBe(true);

    expect(
      shouldRequestRecommendation({
        ragAlertsEnabled: false,
        label: 'FORWARD_HEAD',
        persistedMs: RAG_PERSISTENCE_MS + 5_000,
        lastRequestedAtMs: undefined,
        inFlight: false,
        nowMs: 20_000,
      }),
    ).toBe(false);
  });

  it('valida recomendação online aproveitando apenas respostas aprovadas com evidência', () => {
    const valid: RecommendationResponse = {
      recommendation_id: '33333333-3333-4333-8333-333333333333',
      recommendation: 'Ajuste o monitor.',
      category: 'FORWARD_HEAD',
      confidence: 0.85,
      evidence: [
        {
          document_id: 'nr17',
          source: 'NR-17',
          exact_quote: 'O monitor deve permitir regulagem.',
        },
      ],
      safety: {
        approved: true,
        scope: 'ergonomic_guidance',
        evidence_verified: true,
        requires_professional: false,
        reason: 'OK',
      },
      mode: 'rag_extractive',
      local_alerts_independent: true,
    };

    expect(isUsableOnlineRecommendation(valid)).toBe(true);
    expect(
      isUsableOnlineRecommendation({
        ...valid,
        mode: 'insufficient_evidence',
        evidence: [],
        safety: { ...valid.safety, approved: false },
      }),
    ).toBe(false);
  });

  it('mapeia feedback da API para ajuste local de tolerância no PostureComparator', () => {
    const comparator = new PostureComparator();
    const afterFalse = comparator.applyFeedback(mapFeedbackTypeToLocal('false_alert'));
    expect(afterFalse).toBe(1.1);

    const afterHelpful = comparator.applyFeedback(mapFeedbackTypeToLocal('helpful'));
    expect(afterHelpful).toBe(1.07);
  });
});
