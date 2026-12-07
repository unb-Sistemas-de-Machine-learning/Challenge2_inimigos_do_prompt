import type { LandmarkPoint } from '../posture-engine/postureEngine';

export interface GuidedBreakMilestone {
  id: 'stand_up' | 'stretch' | 'hydrate' | 'return_posture';
  title: string;
  instruction: string;
  hint: string;
}

export const GUIDED_BREAK_MILESTONES: GuidedBreakMilestone[] = [
  {
    id: 'stand_up',
    title: '1. Levante-se da cadeira',
    instruction: 'Afaste-se da tela ou fique de pé por alguns segundos para aliviar a coluna.',
    hint: 'A câmera detecta quando você se levanta ou sai do enquadramento.',
  },
  {
    id: 'stretch',
    title: '2. Alongue braços e ombros',
    instruction: 'Erga os braços ou estique os ombros acima da linha do peito.',
    hint: 'A câmera valida seus punhos/cotovelos elevados.',
  },
  {
    id: 'hydrate',
    title: '3. Hidrate-se (beba água)',
    instruction: 'Leve um copo ou garrafa até a boca e dê um gole de água.',
    hint: 'A câmera identifica a mão próxima ao rosto.',
  },
  {
    id: 'return_posture',
    title: '4. Retorne alinhado',
    instruction: 'Volte à cadeira com a coluna ereta e o olhar nivelado à tela.',
    hint: 'A câmera confirma seu retorno em boa postura.',
  },
];

export const GUIDED_BREAK_HOLD_MS = 1800;

function isVisible(pt?: LandmarkPoint, minVis = 0.32): pt is LandmarkPoint {
  if (!pt) return false;
  return (pt.visibility ?? 1) >= minVis;
}

/**
 * Valida se o usuário se levantou ou afastou da estação de trabalho.
 */
export function detectStandUp(
  landmarks: LandmarkPoint[] | undefined,
  avgConfidence: number,
): boolean {
  if (!landmarks || landmarks.length < 17 || avgConfidence < 0.35) {
    return true;
  }
  const leftShoulder = landmarks[11];
  const rightShoulder = landmarks[12];
  if (!isVisible(leftShoulder, 0.3) || !isVisible(rightShoulder, 0.3)) {
    return true;
  }
  const avgShoulderY = (leftShoulder.y + rightShoulder.y) / 2;
  const shoulderSpan = Math.hypot(
    leftShoulder.x - rightShoulder.x,
    leftShoulder.y - rightShoulder.y,
  );
  // Ao levantar ou afastar, os ombros sobem muito no quadro ou ficam menores
  return avgShoulderY < 0.34 || shoulderSpan < 0.15;
}

/**
 * Valida alongamento com braços/punhos elevados próximos ou acima dos ombros.
 */
export function detectStretch(landmarks: LandmarkPoint[] | undefined): boolean {
  if (!landmarks || landmarks.length < 17) return false;
  const leftShoulder = landmarks[11];
  const rightShoulder = landmarks[12];
  const leftElbow = landmarks[13];
  const rightElbow = landmarks[14];
  const leftWrist = landmarks[15];
  const rightWrist = landmarks[16];

  const leftRaised =
    isVisible(leftShoulder) &&
    ((isVisible(leftWrist) && leftWrist.y <= leftShoulder.y + 0.08) ||
      (isVisible(leftElbow) && leftElbow.y <= leftShoulder.y + 0.04));

  const rightRaised =
    isVisible(rightShoulder) &&
    ((isVisible(rightWrist) && rightWrist.y <= rightShoulder.y + 0.08) ||
      (isVisible(rightElbow) && rightElbow.y <= rightShoulder.y + 0.04));

  return leftRaised || rightRaised;
}

/**
 * Valida hidratação quando uma das mãos/punhos se aproxima do rosto/boca.
 */
export function detectHydrate(landmarks: LandmarkPoint[] | undefined): boolean {
  if (!landmarks || landmarks.length < 17) return false;
  const nose = landmarks[0];
  const leftWrist = landmarks[15];
  const rightWrist = landmarks[16];
  if (!isVisible(nose, 0.35)) return false;

  const leftDist = isVisible(leftWrist)
    ? Math.hypot(leftWrist.x - nose.x, leftWrist.y - nose.y)
    : Infinity;
  const rightDist = isVisible(rightWrist)
    ? Math.hypot(rightWrist.x - nose.x, rightWrist.y - nose.y)
    : Infinity;

  return Math.min(leftDist, rightDist) < 0.24;
}

/**
 * Valida retorno alinhado ao posto sem alertas posturais ativos.
 */
export function detectAlignedReturn(
  landmarks: LandmarkPoint[] | undefined,
  avgConfidence: number,
  activeAlertsCount: number,
): boolean {
  if (!landmarks || landmarks.length < 13 || avgConfidence < 0.52) return false;
  return activeAlertsCount === 0;
}

export function evaluateGuidedMilestone(
  milestoneId: GuidedBreakMilestone['id'],
  landmarks: LandmarkPoint[] | undefined,
  avgConfidence: number,
  activeAlertsCount: number,
): boolean {
  switch (milestoneId) {
    case 'stand_up':
      return detectStandUp(landmarks, avgConfidence);
    case 'stretch':
      return detectStretch(landmarks);
    case 'hydrate':
      return detectHydrate(landmarks);
    case 'return_posture':
      return detectAlignedReturn(landmarks, avgConfidence, activeAlertsCount);
  }
}
