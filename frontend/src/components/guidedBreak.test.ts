import { describe, expect, it } from 'vitest';
import type { LandmarkPoint } from '../posture-engine/postureEngine';
import {
  detectAlignedReturn,
  detectHydrate,
  detectStandUp,
  detectStretch,
} from './guidedBreak';

function makeBaseLandmarks(): LandmarkPoint[] {
  const pts: LandmarkPoint[] = Array.from({ length: 20 }, () => ({
    x: 0.5,
    y: 0.6,
    z: 0,
    visibility: 0.95,
  }));
  pts[0] = { x: 0.5, y: 0.35, visibility: 0.95 }; // nariz
  pts[11] = { x: 0.6, y: 0.55, visibility: 0.95 }; // ombro esquerdo
  pts[12] = { x: 0.4, y: 0.55, visibility: 0.95 }; // ombro direito
  pts[13] = { x: 0.65, y: 0.72, visibility: 0.95 }; // cotovelo esquerdo
  pts[14] = { x: 0.35, y: 0.72, visibility: 0.95 }; // cotovelo direito
  pts[15] = { x: 0.62, y: 0.85, visibility: 0.95 }; // punho esquerdo
  pts[16] = { x: 0.38, y: 0.85, visibility: 0.95 }; // punho direito
  return pts;
}

describe('guidedBreak — validadores de marcos pela câmera', () => {
  it('detecta levantar/afastar quando pessoa sai do quadro ou ombros sobem', () => {
    expect(detectStandUp(undefined, 0)).toBe(true);
    const standing = makeBaseLandmarks();
    standing[11] = { x: 0.56, y: 0.28, visibility: 0.95 };
    standing[12] = { x: 0.44, y: 0.28, visibility: 0.95 };
    expect(detectStandUp(standing, 0.9)).toBe(true);

    const seated = makeBaseLandmarks();
    expect(detectStandUp(seated, 0.9)).toBe(false);
  });

  it('detecta alongamento quando punhos/cotovelos sobem perto dos ombros', () => {
    const resting = makeBaseLandmarks();
    expect(detectStretch(resting)).toBe(false);

    const stretching = makeBaseLandmarks();
    stretching[15] = { x: 0.62, y: 0.42, visibility: 0.95 };
    expect(detectStretch(stretching)).toBe(true);
  });

  it('detecta hidratação quando punho se aproxima do rosto', () => {
    const resting = makeBaseLandmarks();
    expect(detectHydrate(resting)).toBe(false);

    const drinking = makeBaseLandmarks();
    drinking[16] = { x: 0.48, y: 0.4, visibility: 0.95 };
    expect(detectHydrate(drinking)).toBe(true);
  });

  it('detecta retorno alinhado apenas com boa confiança e sem alertas ativos', () => {
    const seated = makeBaseLandmarks();
    expect(detectAlignedReturn(seated, 0.85, 0)).toBe(true);
    expect(detectAlignedReturn(seated, 0.85, 1)).toBe(false);
    expect(detectAlignedReturn(seated, 0.3, 0)).toBe(false);
  });
});
