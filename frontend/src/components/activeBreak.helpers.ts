export const BREAK_DURATION_OPTIONS_MINUTES = [2, 3, 5] as const;
export type BreakDurationMinutes = (typeof BREAK_DURATION_OPTIONS_MINUTES)[number];

export const BREAK_INTERVAL_OPTIONS_MINUTES = [25, 45, 60] as const;
export const DEFAULT_BREAK_INTERVAL_MINUTES = 45;
export const DEFAULT_BREAK_DURATION_MINUTES: BreakDurationMinutes = 3;
export const BREAK_SNOOZE_MINUTES = 10;

export interface ActiveBreakStep {
  id: string;
  title: string;
  instruction: string;
  icon: string;
}

export const ACTIVE_BREAK_STEPS: ActiveBreakStep[] = [
  {
    id: 'stand-up',
    title: '1. Levante-se e afaste-se da tela',
    instruction:
      'Interrompa a posição sentada, dê alguns passos leves pelo ambiente e solte o peso dos ombros.',
    icon: '🚶',
  },
  {
    id: 'eye-rest',
    title: '2. Descanso visual (regra 20-20-20)',
    instruction:
      'Olhe para um ponto distante (~6 metros) por pelo menos 20 segundos e pisque normalmente.',
    icon: '👀',
  },
  {
    id: 'gentle-mobility',
    title: '3. Mobilidade suave de ombros e punhos',
    instruction:
      'Faça movimentos lentos e confortáveis de rotação de ombros para trás e solte punhos e mãos, sem forçar.',
    icon: '🧘',
  },
  {
    id: 'hydrate-return',
    title: '4. Hidrate-se e retorne alinhado',
    instruction:
      'Beba água e, ao voltar à cadeira, apoie as costas no encosto com o olhar nivelado ao topo da tela.',
    icon: '💧',
  },
];

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatMinutesLabel(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins === 0) return `${secs}s`;
  if (secs === 0) return `${mins} min`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function getBreakProgress(remainingSeconds: number, totalSeconds: number): number {
  if (totalSeconds <= 0) return 1;
  const elapsed = Math.max(0, totalSeconds - Math.max(0, remainingSeconds));
  return Math.min(1, elapsed / totalSeconds);
}

export function getActiveBreakStepIndex(
  remainingSeconds: number,
  totalSeconds: number,
  stepCount = ACTIVE_BREAK_STEPS.length,
): number {
  if (stepCount <= 1) return 0;
  const progress = getBreakProgress(remainingSeconds, totalSeconds);
  return Math.min(stepCount - 1, Math.floor(progress * stepCount));
}

export function getSecondsUntilNextBreak(
  activeSeatedSeconds: number,
  breakIntervalMinutes: number,
  snoozeExtraSeconds = 0,
): number {
  const targetSeconds = Math.max(60, breakIntervalMinutes * 60 + Math.max(0, snoozeExtraSeconds));
  return Math.max(0, targetSeconds - Math.max(0, activeSeatedSeconds));
}

export function isBreakDue(
  activeSeatedSeconds: number,
  breakIntervalMinutes: number,
  snoozeExtraSeconds = 0,
): boolean {
  return getSecondsUntilNextBreak(activeSeatedSeconds, breakIntervalMinutes, snoozeExtraSeconds) === 0;
}

export const BREAK_NOTIFY_COOLDOWN_MS = 10 * 60_000;

export function shouldNotifyBreakDue(params: {
  alertMode: 'pip' | 'popup';
  permission: NotificationPermission | 'unsupported';
  breakDue: boolean;
  pageHidden: boolean;
  lastNotifiedAtMs: number | undefined;
  nowMs: number;
  cooldownMs?: number;
}): boolean {
  if (params.alertMode !== 'popup' || params.permission !== 'granted') {
    return false;
  }
  if (!params.breakDue || !params.pageHidden) {
    return false;
  }
  if (params.lastNotifiedAtMs === undefined) {
    return true;
  }
  return params.nowMs - params.lastNotifiedAtMs >= (params.cooldownMs ?? BREAK_NOTIFY_COOLDOWN_MS);
}

export function buildBreakDueNotification(breakIntervalMinutes: number): {
  title: string;
  body: string;
  tag: string;
} {
  return {
    title: 'ErgoAI · Hora da Pausa Ativa',
    body: `Você completou ${breakIntervalMinutes} min contínuos em frente à tela. Levante-se por 2–5 min e descanse os olhos.`,
    tag: 'ergoai-break-due',
  };
}

/** Toca dois tons suaves via Web Audio API ao concluir a pausa ativa (sem arquivos externos). */
export function playBreakCompleteChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [523.25, 659.25];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.16);
      gain.gain.setValueAtTime(0.001, now + idx * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.12, now + idx * 0.16 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.16);
      osc.stop(now + idx * 0.16 + 0.38);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1000);
  } catch {
    // Ignora caso AudioContext seja bloqueado pelo navegador
  }
}
