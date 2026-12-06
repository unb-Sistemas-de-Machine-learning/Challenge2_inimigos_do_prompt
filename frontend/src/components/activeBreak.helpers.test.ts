import { describe, expect, it } from 'vitest';
import {
  ACTIVE_BREAK_STEPS,
  BREAK_DURATION_OPTIONS_MINUTES,
  BREAK_NOTIFY_COOLDOWN_MS,
  buildBreakDueNotification,
  formatCountdown,
  formatMinutesLabel,
  getActiveBreakStepIndex,
  getBreakProgress,
  getSecondsUntilNextBreak,
  isBreakDue,
  shouldNotifyBreakDue,
} from './activeBreak.helpers';

describe('activeBreak.helpers', () => {
  it('oferece opções de pausa ativa entre 2 e 5 minutos', () => {
    expect(BREAK_DURATION_OPTIONS_MINUTES).toEqual([2, 3, 5]);
    expect(ACTIVE_BREAK_STEPS.length).toBeGreaterThanOrEqual(4);
  });

  it('formata cronômetro MM:SS e rótulos de tempo corretamente', () => {
    expect(formatCountdown(180)).toBe('03:00');
    expect(formatCountdown(65)).toBe('01:05');
    expect(formatCountdown(-5)).toBe('00:00');

    expect(formatMinutesLabel(45)).toBe('45s');
    expect(formatMinutesLabel(120)).toBe('2 min');
    expect(formatMinutesLabel(125)).toBe('2m 05s');
  });

  it('calcula progresso e avança etapas visuais ao longo da pausa', () => {
    expect(getBreakProgress(180, 180)).toBe(0);
    expect(getBreakProgress(90, 180)).toBeCloseTo(0.5, 5);
    expect(getBreakProgress(0, 180)).toBe(1);

    expect(getActiveBreakStepIndex(180, 180, 4)).toBe(0);
    expect(getActiveBreakStepIndex(120, 180, 4)).toBe(1);
    expect(getActiveBreakStepIndex(60, 180, 4)).toBe(2);
    expect(getActiveBreakStepIndex(10, 180, 4)).toBe(3);
    expect(getActiveBreakStepIndex(0, 180, 4)).toBe(3);
  });

  it('calcula tempo restante até a próxima pausa e respeita adiamento (snooze)', () => {
    expect(getSecondsUntilNextBreak(10 * 60, 45)).toBe(35 * 60);
    expect(isBreakDue(44 * 60, 45)).toBe(false);
    expect(isBreakDue(45 * 60, 45)).toBe(true);
    expect(isBreakDue(45 * 60, 45, 10 * 60)).toBe(false);
    expect(isBreakDue(55 * 60, 45, 10 * 60)).toBe(true);
  });

  it('decide notificação de pausa em segundo plano respeitando modo, permissão e cooldown', () => {
    const base = {
      alertMode: 'popup' as const,
      permission: 'granted' as const,
      breakDue: true,
      pageHidden: true,
      lastNotifiedAtMs: undefined,
      nowMs: 500_000,
    };
    expect(shouldNotifyBreakDue(base)).toBe(true);
    expect(shouldNotifyBreakDue({ ...base, alertMode: 'pip' })).toBe(false);
    expect(shouldNotifyBreakDue({ ...base, pageHidden: false })).toBe(false);
    expect(shouldNotifyBreakDue({ ...base, breakDue: false })).toBe(false);
    expect(
      shouldNotifyBreakDue({
        ...base,
        lastNotifiedAtMs: 500_000,
        nowMs: 500_000 + BREAK_NOTIFY_COOLDOWN_MS - 1,
      }),
    ).toBe(false);
    expect(
      shouldNotifyBreakDue({
        ...base,
        lastNotifiedAtMs: 500_000,
        nowMs: 500_000 + BREAK_NOTIFY_COOLDOWN_MS,
      }),
    ).toBe(true);

    const n = buildBreakDueNotification(45);
    expect(n.tag).toBe('ergoai-break-due');
    expect(n.body).toContain('45 min');
  });
});
