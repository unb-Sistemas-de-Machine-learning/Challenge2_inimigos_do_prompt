import type { ChatResponse, EvidenceItem } from '../types/contracts';

export type WorkstationType = 'notebook' | 'monitor_externo' | 'misto';

export interface RoutineContext {
  hoursPerDay: number;
  workstation: WorkstationType;
  breakFrequency: string;
  notes: string;
  workArea?: string;
  dualMonitor?: 'sim' | 'nao';
  chairType?: string;
  waterHabit?: string;
}

export const DEFAULT_ROUTINE_CONTEXT: RoutineContext = {
  hoursPerDay: 8,
  workstation: 'notebook',
  breakFrequency: 'a cada 60 min',
  notes: '',
  workArea: 'Programação / TI',
  dualMonitor: 'nao',
  chairType: 'Ergonômica com ajustes',
  waterHabit: 'Às vezes, quando lembro',
};

export const ROUTINE_STORAGE_KEY = 'ergoai_routine_context_v1';

export function loadRoutineContext(): {
  context: RoutineContext;
  configured: boolean;
} {
  try {
    const raw = localStorage.getItem(ROUTINE_STORAGE_KEY);
    if (!raw) {
      return { context: DEFAULT_ROUTINE_CONTEXT, configured: false };
    }
    const parsed = JSON.parse(raw) as Partial<RoutineContext>;
    return {
      context: {
        hoursPerDay: typeof parsed.hoursPerDay === 'number' ? parsed.hoursPerDay : 8,
        workstation:
          parsed.workstation === 'monitor_externo' || parsed.workstation === 'misto'
            ? parsed.workstation
            : 'notebook',
        breakFrequency:
          typeof parsed.breakFrequency === 'string'
            ? parsed.breakFrequency
            : 'a cada 60 min',
        notes: typeof parsed.notes === 'string' ? parsed.notes : '',
        workArea: typeof parsed.workArea === 'string' ? parsed.workArea : 'Programação / TI',
        dualMonitor: parsed.dualMonitor === 'sim' ? 'sim' : 'nao',
        chairType:
          typeof parsed.chairType === 'string' ? parsed.chairType : 'Ergonômica com ajustes',
        waterHabit:
          typeof parsed.waterHabit === 'string'
            ? parsed.waterHabit
            : 'Às vezes, quando lembro',
      },
      configured: true,
    };
  } catch {
    return { context: DEFAULT_ROUTINE_CONTEXT, configured: false };
  }
}

export function saveRoutineContext(context: RoutineContext): void {
  try {
    localStorage.setItem(ROUTINE_STORAGE_KEY, JSON.stringify(context));
  } catch {
    // Ignora indisponibilidade de storage
  }
}

export const SUGGESTED_QUESTIONS: string[] = [
  'Qual a altura e distância ideais do monitor segundo a NR-17?',
  'Como organizar pausas ativas durante longos períodos sentado?',
  'Como ajustar cadeira, apoio de antebraços e pés no posto de trabalho?',
  'Quais cuidados ergonômicos ajudam a reduzir fadiga visual na tela?',
];

export const MAX_CHAT_QUESTION_CHARS = 2000;

const WORKSTATION_LABELS: Record<WorkstationType, string> = {
  notebook: 'notebook',
  monitor_externo: 'monitor externo',
  misto: 'notebook + monitor externo',
};

export function buildRoutineContextSummary(routine: RoutineContext): string {
  const parts = [
    `trabalho ~${routine.hoursPerDay}h/dia`,
    `estação: ${WORKSTATION_LABELS[routine.workstation]}`,
    `pausas: ${routine.breakFrequency.trim() || 'raras'}`,
  ];
  if (routine.workArea?.trim()) {
    parts.push(`atuação: ${routine.workArea.trim()}`);
  }
  if (routine.dualMonitor) {
    parts.push(`duas telas: ${routine.dualMonitor === 'sim' ? 'sim' : 'não'}`);
  }
  if (routine.chairType?.trim()) {
    parts.push(`cadeira: ${routine.chairType.trim()}`);
  }
  if (routine.waterHabit?.trim()) {
    parts.push(`água: ${routine.waterHabit.trim()}`);
  }
  const cleanNotes = routine.notes.trim();
  if (cleanNotes) {
    parts.push(`dores/observações: ${cleanNotes}`);
  }
  return parts.join(' | ');
}

export function composeChatQuestion(
  question: string,
  routine: RoutineContext,
  includeRoutine: boolean,
): string {
  const cleanQuestion = question.trim();
  if (!cleanQuestion) return '';

  if (!includeRoutine) {
    return cleanQuestion.slice(0, MAX_CHAT_QUESTION_CHARS);
  }

  const composed = `${cleanQuestion}\n\n[Contexto da rotina: ${buildRoutineContextSummary(routine)}]`;
  return composed.slice(0, MAX_CHAT_QUESTION_CHARS);
}

export type ChatOutcomeKind = 'refused_clinical' | 'grounded' | 'insufficient_evidence';

export function classifyChatOutcome(response: ChatResponse): ChatOutcomeKind {
  if (response.mode === 'refused_out_of_scope' || response.safety?.approved === false) {
    return 'refused_clinical';
  }
  if (response.grounded && response.evidence.length > 0) {
    return 'grounded';
  }
  return 'insufficient_evidence';
}

export function formatEvidenceHeader(item: EvidenceItem): string {
  const parts: string[] = [item.source || item.document_id];
  if (item.section && item.section !== 'unspecified') {
    parts.push(item.section);
  }
  if (item.page !== undefined && item.page !== null) {
    parts.push(`p. ${item.page}`);
  }
  return parts.join(' · ');
}
