import { describe, expect, it } from 'vitest';
import type { ChatResponse } from '../types/contracts';
import {
  DEFAULT_ROUTINE_CONTEXT,
  MAX_CHAT_QUESTION_CHARS,
  classifyChatOutcome,
  composeChatQuestion,
  formatEvidenceHeader,
} from './ErgonomicsChatPanel.helpers';

describe('ErgonomicsChatPanel helpers', () => {
  it('compõe pergunta com ou sem contexto da rotina respeitando o limite máximo', () => {
    const plain = composeChatQuestion(
      '  Qual a altura ideal do monitor?  ',
      DEFAULT_ROUTINE_CONTEXT,
      false,
    );
    expect(plain).toBe('Qual a altura ideal do monitor?');

    const withRoutine = composeChatQuestion(
      'Como organizar pausas?',
      {
        hoursPerDay: 9,
        workstation: 'misto',
        breakFrequency: 'a cada 90 min',
        notes: 'cadeira sem apoio de braço',
      },
      true,
    );
    expect(withRoutine).toContain('Como organizar pausas?');
    expect(withRoutine).toContain('9h/dia');
    expect(withRoutine).toContain('notebook + monitor externo');
    expect(withRoutine).toContain('cadeira sem apoio de braço');

    const longQuestion = 'a'.repeat(MAX_CHAT_QUESTION_CHARS + 200);
    const truncated = composeChatQuestion(longQuestion, DEFAULT_ROUTINE_CONTEXT, true);
    expect(truncated.length).toBe(MAX_CHAT_QUESTION_CHARS);
  });

  it('classifica corretamente respostas fundamentadas, recusas clínicas e evidência insuficiente', () => {
    const baseEvidence = [
      {
        document_id: 'nr17',
        source: 'NR-17',
        section: '17.6',
        page: 12,
        exact_quote: 'O mobiliário deve permitir regulagem.',
      },
    ];

    const groundedResp: ChatResponse = {
      answer: 'Ajuste o monitor na altura dos olhos.',
      grounded: true,
      confidence: 0.85,
      mode: 'rag_llm',
      evidence: baseEvidence,
      safety: {
        approved: true,
        scope: 'ergonomic_guidance',
        evidence_verified: true,
        requires_professional: false,
        reason: 'OK',
      },
    };
    expect(classifyChatOutcome(groundedResp)).toBe('grounded');

    const refusedResp: ChatResponse = {
      answer: 'Não posso realizar diagnósticos médicos.',
      grounded: false,
      confidence: 1.0,
      mode: 'refused_out_of_scope',
      evidence: [],
      safety: {
        approved: false,
        scope: 'medical_diagnosis',
        evidence_verified: false,
        requires_professional: true,
        reason: 'Fora do escopo clínico.',
      },
    };
    expect(classifyChatOutcome(refusedResp)).toBe('refused_clinical');

    const insufficientResp: ChatResponse = {
      answer: 'Sem evidências suficientes.',
      grounded: false,
      confidence: 0.0,
      mode: 'insufficient_evidence',
      evidence: [],
    };
    expect(classifyChatOutcome(insufficientResp)).toBe('insufficient_evidence');
  });

  it('formata cabeçalho de evidência omitindo seção unspecified', () => {
    expect(
      formatEvidenceHeader({
        document_id: 'nr17',
        source: 'NR-17',
        section: 'Item 17.6',
        page: 8,
        exact_quote: 'Trecho.',
      }),
    ).toBe('NR-17 · Item 17.6 · p. 8');

    expect(
      formatEvidenceHeader({
        document_id: 'oms2020',
        source: 'OMS 2020',
        section: 'unspecified',
        exact_quote: 'Trecho.',
      }),
    ).toBe('OMS 2020');
  });
});
