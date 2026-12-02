import { describe, expect, it } from 'vitest';
import {
  BASE_THRESHOLDS,
  CALIBRATION_PROFILES,
  CalibrationCollector,
  CONFIDENCE_LIMITS,
  DEFAULT_PROLONGED_ABSENCE_MS,
  extractFeatures,
  median,
  PARAMETERS_VERSION,
  POSE_INDEX,
  PostureComparator,
  TOO_CLOSE_WEIGHTS,
  type CalibrationData,
  type CalibrationProfileId,
  type LandmarkPoint,
} from './postureEngine';

function createNeutralLandmarks(overrides: Partial<Record<number, Partial<LandmarkPoint>>> = {}): LandmarkPoint[] {
  const base: Record<number, LandmarkPoint> = {
    [POSE_INDEX.NOSE]: { x: 0.5, y: 0.35, z: -0.2, visibility: 0.95 },
    [POSE_INDEX.LEFT_EYE]: { x: 0.55, y: 0.3, z: -0.18, visibility: 0.95 },
    [POSE_INDEX.RIGHT_EYE]: { x: 0.45, y: 0.3, z: -0.18, visibility: 0.95 },
    [POSE_INDEX.LEFT_EAR]: { x: 0.6, y: 0.31, z: -0.1, visibility: 0.9 },
    [POSE_INDEX.RIGHT_EAR]: { x: 0.4, y: 0.31, z: -0.1, visibility: 0.9 },
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.7, y: 0.65, z: 0.0, visibility: 0.95 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.3, y: 0.65, z: 0.0, visibility: 0.95 },
  };

  const landmarks: LandmarkPoint[] = Array.from({ length: 13 }, (_, idx) => {
    const point = base[idx] ?? { x: 0.5, y: 0.5, z: 0, visibility: 0.9 };
    return { ...point, ...(overrides[idx] ?? {}) };
  });

  return landmarks;
}

function createShoulderTiltLandmarks(tiltPct: number): LandmarkPoint[] {
  // dx = |0.70 - 0.30| = 0.40 -> tan(angle) * 100 = (dy / dx) * 100 = tiltPct
  const dx = 0.4;
  const dy = (tiltPct / 100) * dx;
  return createNeutralLandmarks({
    [POSE_INDEX.LEFT_SHOULDER]: { x: 0.7, y: 0.65 + dy / 2, z: 0.0, visibility: 0.95 },
    [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.3, y: 0.65 - dy / 2, z: 0.0, visibility: 0.95 },
  });
}

function createCalibration(profileId: CalibrationProfileId = 'notebook'): CalibrationData {
  const collector = new CalibrationCollector(1000, 3, profileId);
  const neutral = extractFeatures(createNeutralLandmarks());
  collector.start(0, profileId);
  collector.addSample(neutral, 200);
  collector.addSample(neutral, 600);
  collector.addSample(neutral, 1000);
  const result = collector.finalize();
  if (!result.ok) {
    throw new Error(`Falha ao criar calibração de teste: ${result.reason}`);
  }
  return result.calibration;
}

describe('median', () => {
  it('calcula a mediana para listas ímpares, pares e vazias sem mutar o array original', () => {
    expect(median([])).toBe(0);
    const odd = [10, 2, 6];
    expect(median(odd)).toBe(6);
    expect(odd).toEqual([10, 2, 6]);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });
});

describe('extractFeatures', () => {
  it('retorna inválido e userAbsent=true quando não há landmarks suficientes', () => {
    const emptyRes = extractFeatures(undefined);
    expect(emptyRes.valid).toBe(false);
    expect(emptyRes.userAbsent).toBe(true);
    expect(emptyRes.avgConfidence).toBe(0);

    const shortRes = extractFeatures(createNeutralLandmarks().slice(0, 10));
    expect(shortRes.valid).toBe(false);
    expect(shortRes.userAbsent).toBe(true);
  });

  it('rejeita quadros com confiança abaixo do mínimo (RN05) e diferencia ausência', () => {
    const lowSingleLandmark = createNeutralLandmarks({
      [POSE_INDEX.NOSE]: { visibility: CONFIDENCE_LIMITS.minLandmarkConfidence - 0.05 },
    });
    const resLow = extractFeatures(lowSingleLandmark);
    expect(resLow.valid).toBe(false);
    expect(resLow.userAbsent).toBe(false);
    expect(resLow.minConfidence).toBeLessThan(CONFIDENCE_LIMITS.minLandmarkConfidence);

    const absentLandmarks = createNeutralLandmarks({
      [POSE_INDEX.NOSE]: { visibility: 0.1 },
      [POSE_INDEX.LEFT_EYE]: { visibility: 0.1 },
      [POSE_INDEX.RIGHT_EYE]: { visibility: 0.1 },
      [POSE_INDEX.LEFT_SHOULDER]: { visibility: 0.1 },
      [POSE_INDEX.RIGHT_SHOULDER]: { visibility: 0.1 },
    });
    const resAbsent = extractFeatures(absentLandmarks);
    expect(resAbsent.valid).toBe(false);
    expect(resAbsent.userAbsent).toBe(true);
  });

  it('rejeita enquadramento muito distante (ombros ou olhos abaixo do limite)', () => {
    const tinyFrame = createNeutralLandmarks({
      [POSE_INDEX.LEFT_SHOULDER]: { x: 0.52, y: 0.65 },
      [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.48, y: 0.65 },
    });
    const res = extractFeatures(tinyFrame);
    expect(res.valid).toBe(false);
    expect(res.userAbsent).toBe(false);
    expect(res.reason).toContain('distante');
  });

  it('extrai métricas geométricas exatas e snapshotLandmarks para postura neutra', () => {
    const res = extractFeatures(createNeutralLandmarks());
    expect(res.valid).toBe(true);
    expect(res.userAbsent).toBe(false);
    expect(res.avgConfidence).toBeCloseTo(0.95, 5);
    expect(res.minConfidence).toBeCloseTo(0.95, 5);
    expect(res.metrics).toBeDefined();
    expect(res.metrics!.shoulderWidth).toBeCloseTo(0.4, 5);
    expect(res.metrics!.eyeDist).toBeCloseTo(0.1, 5);
    expect(res.metrics!.neckHeightRatio).toBeCloseTo(0.75, 5);
    expect(res.metrics!.noseDepthDelta).toBeCloseTo(0.2, 5);
    expect(res.metrics!.shoulderAngleDeg).toBeCloseTo(0, 5);
    expect(res.metrics!.headAngleDeg).toBeCloseTo(0, 5);
    expect(res.metrics!.midShoulderY).toBeCloseTo(0.65, 5);
    expect(res.metrics!.noseY).toBeCloseTo(0.35, 5);
    expect(res.metrics!.shoulderDepthDiff).toBeCloseTo(0, 5);
    expect(res.snapshotLandmarks?.[POSE_INDEX.NOSE]).toBeDefined();
    expect(res.snapshotLandmarks?.[POSE_INDEX.LEFT_EAR]).toBeDefined();
  });

  it('usa presence como fallback de confiança quando visibility não está presente', () => {
    const landmarks = createNeutralLandmarks().map(({ x, y, z }) => ({
      x,
      y,
      z,
      presence: 0.85,
    }));
    const res = extractFeatures(landmarks);
    expect(res.valid).toBe(true);
    expect(res.avgConfidence).toBeCloseTo(0.85, 5);
  });
});

describe('CalibrationCollector', () => {
  it('permanece inativo antes de start() e após cancel()', () => {
    const collector = new CalibrationCollector(2000, 3);
    const neutral = extractFeatures(createNeutralLandmarks());

    expect(collector.addSample(neutral, 100)).toEqual({
      active: false,
      progress: 0,
      remainingMs: 0,
      done: false,
      sampleCount: 0,
    });

    collector.start(0);
    collector.addSample(neutral, 500);
    collector.cancel();

    const finalized = collector.finalize();
    expect(finalized.ok).toBe(false);
  });

  it('falha ao finalizar se não atingir minSamples e ignora amostras inválidas', () => {
    const collector = new CalibrationCollector(2000, 4);
    const valid = extractFeatures(createNeutralLandmarks());
    const invalid = extractFeatures(undefined);

    collector.start(0);
    collector.addSample(valid, 400);
    collector.addSample(invalid, 800);
    collector.addSample(valid, 1200);
    const step = collector.addSample(invalid, 2000);

    expect(step.done).toBe(true);
    expect(step.progress).toBe(1);
    expect(step.remainingMs).toBe(0);
    expect(step.sampleCount).toBe(2);

    const finalized = collector.finalize();
    expect(finalized.ok).toBe(false);
    if (!finalized.ok) {
      expect(finalized.reason).toContain('2/4');
    }
  });

  it('consolida calibração robusta por mediana (resistente a outliers) e preserva profileId', () => {
    const collector = new CalibrationCollector(1000, 3, 'notebook');
    const neutral = extractFeatures(createNeutralLandmarks());
    const outlier = extractFeatures(
      createNeutralLandmarks({
        [POSE_INDEX.NOSE]: { y: 0.55 },
      }),
    );

    collector.start(100, 'external_monitor');
    expect(collector.getProfileId()).toBe('external_monitor');

    const p1 = collector.addSample(neutral, 600);
    expect(p1.progress).toBeCloseTo(0.5, 5);
    expect(p1.remainingMs).toBe(500);
    expect(p1.done).toBe(false);

    collector.addSample(outlier, 800);
    const p3 = collector.addSample(neutral, 1100);
    expect(p3.done).toBe(true);
    expect(p3.sampleCount).toBe(3);

    const finalized = collector.finalize();
    expect(finalized.ok).toBe(true);
    if (finalized.ok) {
      expect(finalized.calibration.profileId).toBe('external_monitor');
      expect(finalized.calibration.version).toBe(PARAMETERS_VERSION);
      expect(finalized.calibration.sampleCount).toBe(3);
      // Mediana de [0.35, 0.55, 0.35] === 0.35
      expect(finalized.calibration.metrics.noseY).toBeCloseTo(0.35, 5);
      expect(finalized.calibration.referenceLandmarks[POSE_INDEX.NOSE]?.y).toBeCloseTo(0.35, 5);
    }
  });
});

describe('PostureComparator — persistência temporal, histerese e SHOULDER_TILT (> 25%)', () => {
  it('retorna UNCALIBRATED antes de receber calibração', () => {
    const comparator = new PostureComparator();
    const res = comparator.evaluate(extractFeatures(createNeutralLandmarks()), 0);
    expect(res.status).toBe('UNCALIBRATED');
    expect(res.valid).toBe(false);
    expect(res.activeAlerts).toEqual([]);
  });

  it('não dispara SHOULDER_TILT para inclinação <= 25% e dispara acima de 25% após persistência', () => {
    expect(BASE_THRESHOLDS.SHOULDER_TILT.thresholdOn).toBe(25.0);

    const comparator = new PostureComparator({
      emaAlpha: 1.0,
      persistenceMs: 4000,
      recoveryMs: 1200,
      profileId: 'notebook',
    });
    comparator.setCalibration(createCalibration('notebook'));

    // 24% está abaixo do limiar de 25% -> não deve alertar mesmo após 10s
    const belowThreshold = extractFeatures(createShoulderTiltLandmarks(24));
    expect(comparator.evaluate(belowThreshold, 0).activeAlerts).toEqual([]);
    const after10sBelow = comparator.evaluate(belowThreshold, 10_000);
    expect(after10sBelow.status).toBe('ADEQUATE');
    expect(after10sBelow.activeAlerts).toEqual([]);
    expect(after10sBelow.measuredValues?.SHOULDER_TILT).toBeCloseTo(24, 2);

    // 28% está acima do limiar de 25% -> exige persistência temporal completa (RN03)
    const aboveThreshold = extractFeatures(createShoulderTiltLandmarks(28));
    const t0 = comparator.evaluate(aboveThreshold, 20_000);
    expect(t0.status).toBe('ADEQUATE');
    expect(t0.activeAlerts).toEqual([]);

    const t3999 = comparator.evaluate(aboveThreshold, 23_999);
    expect(t3999.status).toBe('ADEQUATE');
    expect(t3999.activeAlerts).toEqual([]);

    const t4000 = comparator.evaluate(aboveThreshold, 24_000);
    expect(t4000.status).toBe('ALERT_PERSISTENT');
    expect(t4000.activeAlerts).toContain('SHOULDER_TILT');
    expect(t4000.measuredValues?.SHOULDER_TILT).toBeCloseTo(28, 2);
  });

  it('reseta o contador de persistência quando um desvio transitório cai abaixo de thresholdOff', () => {
    const comparator = new PostureComparator({
      emaAlpha: 1.0,
      persistenceMs: 4000,
      recoveryMs: 1200,
    });
    comparator.setCalibration(createCalibration('notebook'));

    const tilted = extractFeatures(createShoulderTiltLandmarks(30));
    const neutral = extractFeatures(createNeutralLandmarks());

    // Mantém desvio por 3s (< 4s)
    comparator.evaluate(tilted, 0);
    expect(comparator.evaluate(tilted, 3000).activeAlerts).toEqual([]);

    // Volta à postura neutra (abaixo de thresholdOff = 19.5%) -> reinicia cronômetro
    comparator.evaluate(neutral, 3500);

    // Novo desvio começa em 4000 ms -> aos 7999 ms ainda não deve alertar
    comparator.evaluate(tilted, 4000);
    expect(comparator.evaluate(tilted, 7999).activeAlerts).toEqual([]);
    expect(comparator.evaluate(tilted, 8000).activeAlerts).toContain('SHOULDER_TILT');
  });

  it('aplica histerese corretamente: mantém alerta na faixa morta e só limpa após recoveryMs abaixo de thresholdOff', () => {
    const comparator = new PostureComparator({
      emaAlpha: 1.0,
      persistenceMs: 4000,
      recoveryMs: 1200,
    });
    comparator.setCalibration(createCalibration('notebook'));

    // thresholdOn = 25%, thresholdOff = 25 * 0.78 = 19.5%
    const aboveOn = extractFeatures(createShoulderTiltLandmarks(28));
    const inHysteresisBand = extractFeatures(createShoulderTiltLandmarks(22));
    const belowOff = extractFeatures(createShoulderTiltLandmarks(15));

    // Ativa alerta em t = 4000
    comparator.evaluate(aboveOn, 0);
    expect(comparator.evaluate(aboveOn, 4000).activeAlerts).toContain('SHOULDER_TILT');

    // Cai para 22% (entre 19.5% e 25%) por 5 segundos -> alerta DEVE permanecer ativo
    expect(comparator.evaluate(inHysteresisBand, 5000).activeAlerts).toContain('SHOULDER_TILT');
    expect(comparator.evaluate(inHysteresisBand, 9000).activeAlerts).toContain('SHOULDER_TILT');

    // Cai para 15% (<= 19.5%) -> exige recoveryMs (1200 ms) contínuos para desativar
    expect(comparator.evaluate(belowOff, 10_000).activeAlerts).toContain('SHOULDER_TILT');
    expect(comparator.evaluate(belowOff, 11_199).activeAlerts).toContain('SHOULDER_TILT');

    const recovered = comparator.evaluate(belowOff, 11_200);
    expect(recovered.status).toBe('ADEQUATE');
    expect(recovered.activeAlerts).toEqual([]);
  });

  it('suavização EMA amortece pico isolado de 1 frame sem disparar alerta imediato', () => {
    const comparator = new PostureComparator({
      emaAlpha: 0.28,
      persistenceMs: 0,
    });
    comparator.setCalibration(createCalibration('notebook'));

    const neutral = extractFeatures(createNeutralLandmarks());
    comparator.evaluate(neutral, 0);

    // Pico súbito de 35% em 1 único frame: 0.28 * 35% ~ 9.8% (< 25%)
    const spike = extractFeatures(createShoulderTiltLandmarks(35));
    const res = comparator.evaluate(spike, 100);
    expect(res.activeAlerts).toEqual([]);
    expect(res.measuredValues?.SHOULDER_TILT).toBeLessThan(15);
  });
});

describe('PostureComparator — regressão dos demais padrões, perfis e ausência', () => {
  it('calcula TOO_CLOSE com ponderação 60% olhos + 40% ombros', () => {
    const comparator = new PostureComparator({ emaAlpha: 1.0, persistenceMs: 1000 });
    comparator.setCalibration(createCalibration('notebook'));

    // Olhos +25% (eyeDist 0.125), ombros +15% (shoulderWidth 0.46)
    // Combinado = 0.6 * 1.25 + 0.4 * 1.15 = 0.75 + 0.46 = 1.21 -> +21% (> 18%)
    const closeLandmarks = createNeutralLandmarks({
      [POSE_INDEX.LEFT_EYE]: { x: 0.5625, y: 0.3 },
      [POSE_INDEX.RIGHT_EYE]: { x: 0.4375, y: 0.3 },
      [POSE_INDEX.LEFT_SHOULDER]: { x: 0.73, y: 0.65 },
      [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.27, y: 0.65 },
    });
    const features = extractFeatures(closeLandmarks);
    comparator.evaluate(features, 0);
    const res = comparator.evaluate(features, 1000);

    const expectedTooClose = (TOO_CLOSE_WEIGHTS.eyeWeight * 1.25 + TOO_CLOSE_WEIGHTS.shoulderWeight * 1.15 - 1) * 100;
    expect(res.measuredValues?.TOO_CLOSE).toBeCloseTo(expectedTooClose, 2);
    expect(res.activeAlerts).toContain('TOO_CLOSE');
  });

  it('detecta ELEVATED_SHOULDERS sem gerar falso positivo cruzado de FORWARD_HEAD', () => {
    const comparator = new PostureComparator({ emaAlpha: 1.0, persistenceMs: 1000 });
    comparator.setCalibration(createCalibration('notebook'));

    // Ombros sobem 0.08 (20% de shoulderWidth=0.40) enquanto nariz e Z ficam estáveis
    const raisedShoulders = createNeutralLandmarks({
      [POSE_INDEX.LEFT_SHOULDER]: { x: 0.7, y: 0.57, z: 0.0 },
      [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.3, y: 0.57, z: 0.0 },
    });
    const features = extractFeatures(raisedShoulders);
    comparator.evaluate(features, 0);
    const res = comparator.evaluate(features, 1000);

    expect(res.activeAlerts).toContain('ELEVATED_SHOULDERS');
    expect(res.activeAlerts).not.toContain('FORWARD_HEAD');
  });

  it('detecta FORWARD_HEAD, HEAD_TILT e TRUNK_ROTATION isoladamente', () => {
    const comparator = new PostureComparator({ emaAlpha: 1.0, persistenceMs: 1000 });
    comparator.setCalibration(createCalibration('notebook'));

    // FORWARD_HEAD: nariz desce e avança no eixo Z
    const forwardHead = extractFeatures(
      createNeutralLandmarks({
        [POSE_INDEX.NOSE]: { x: 0.5, y: 0.45, z: -0.35 },
      }),
    );
    comparator.evaluate(forwardHead, 0);
    expect(comparator.evaluate(forwardHead, 1000).activeAlerts).toContain('FORWARD_HEAD');

    // HEAD_TILT: inclinação lateral da cabeça > 14°
    comparator.setCalibration(createCalibration('notebook'));
    const headTilt = extractFeatures(
      createNeutralLandmarks({
        [POSE_INDEX.LEFT_EYE]: { x: 0.55, y: 0.34 },
        [POSE_INDEX.RIGHT_EYE]: { x: 0.45, y: 0.26 },
      }),
    );
    comparator.evaluate(headTilt, 0);
    expect(comparator.evaluate(headTilt, 1000).activeAlerts).toContain('HEAD_TILT');

    // TRUNK_ROTATION: assimetria de profundidade Z nos ombros
    comparator.setCalibration(createCalibration('notebook'));
    const trunkRotation = extractFeatures(
      createNeutralLandmarks({
        [POSE_INDEX.LEFT_SHOULDER]: { x: 0.68, y: 0.65, z: -0.1 },
        [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.32, y: 0.65, z: 0.1 },
      }),
    );
    comparator.evaluate(trunkRotation, 0);
    expect(comparator.evaluate(trunkRotation, 1000).activeAlerts).toContain('TRUNK_ROTATION');
  });

  it('aplica multiplicadores de perfil (external_monitor mais rigoroso que notebook) e ajuste por feedback (RF11)', () => {
    expect(CALIBRATION_PROFILES.external_monitor.thresholdMultipliers.SHOULDER_TILT).toBe(0.95);

    const comparator = new PostureComparator({ emaAlpha: 1.0, persistenceMs: 1000 });
    comparator.setCalibration(createCalibration('external_monitor'));

    // 24.2% >= 25 * 0.95 (23.75%) -> dispara em external_monitor, mas não dispararia em notebook
    const tilt24 = extractFeatures(createShoulderTiltLandmarks(24.2));
    comparator.evaluate(tilt24, 0);
    expect(comparator.evaluate(tilt24, 1000).activeAlerts).toContain('SHOULDER_TILT');

    // Feedback 'falso_alerta' aumenta tolerância (+0.1) e 'util' reduz (-0.03), respeitando limites [0.75, 1.6]
    expect(comparator.applyFeedback('falso_alerta')).toBe(1.1);
    expect(comparator.applyFeedback('util')).toBe(1.07);
    comparator.setToleranceFactor(2.5);
    expect(comparator.evaluate(extractFeatures(createNeutralLandmarks()), 2000).toleranceFactor).toBe(1.6);
    comparator.setToleranceFactor(0.1);
    expect(comparator.evaluate(extractFeatures(createNeutralLandmarks()), 3000).toleranceFactor).toBe(0.75);
  });

  it('detecta PROLONGED_ABSENCE após ausência contínua e limpa alertas ativos', () => {
    const comparator = new PostureComparator({
      emaAlpha: 1.0,
      persistenceMs: 1000,
      prolongedAbsenceMs: DEFAULT_PROLONGED_ABSENCE_MS,
    });
    comparator.setCalibration(createCalibration('notebook'));

    // Ativa um alerta antes do usuário sair
    const tilted = extractFeatures(createShoulderTiltLandmarks(30));
    comparator.evaluate(tilted, 0);
    expect(comparator.evaluate(tilted, 1000).activeAlerts).toContain('SHOULDER_TILT');

    const absent = extractFeatures(undefined);
    const tStart = comparator.evaluate(absent, 5000);
    expect(tStart.status).toBe('LOW_CONFIDENCE');
    expect(tStart.prolongedAbsence).toBe(false);

    const tProlonged = comparator.evaluate(absent, 5000 + DEFAULT_PROLONGED_ABSENCE_MS);
    expect(tProlonged.status).toBe('PROLONGED_ABSENCE');
    expect(tProlonged.prolongedAbsence).toBe(true);
    expect(tProlonged.activeAlerts).toEqual([]);
    expect(tProlonged.absenceDurationMs).toBe(DEFAULT_PROLONGED_ABSENCE_MS);
  });

  it('evita falso positivo de TOO_CLOSE em abdução isolada de ombros e de TRUNK_ROTATION ao afastar em linha reta', () => {
    const calib = createCalibration('external_monitor');

    // Abdução isolada de ombros (+22% ombros, 0% olhos) -> 0.6*1.0 + 0.4*1.22 = 1.088 (+8.8% < 18%)
    const compArm = new PostureComparator({ profileId: 'notebook' });
    compArm.setCalibration(createCalibration('notebook'));
    let lastArm = compArm.evaluate(extractFeatures(createNeutralLandmarks()), 0);
    for (let t = 0; t <= 6000; t += 250) {
      lastArm = compArm.evaluate(
        extractFeatures(
          createNeutralLandmarks({
            [POSE_INDEX.LEFT_SHOULDER]: { x: 0.744, y: 0.65 },
            [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.256, y: 0.65 },
          }),
        ),
        t,
      );
    }
    expect(lastArm.activeAlerts).not.toContain('TOO_CLOSE');

    // Afastamento linear da câmera (olhos e ombros encolhem 18% na mesma proporção, sem delta Z)
    const compFar = new PostureComparator({ profileId: 'external_monitor' });
    compFar.setCalibration(calib);
    let farRes = compFar.evaluate(extractFeatures(createNeutralLandmarks()), 0);
    for (let t = 0; t <= 6000; t += 250) {
      farRes = compFar.evaluate(
        extractFeatures(
          createNeutralLandmarks({
            [POSE_INDEX.LEFT_EYE]: { x: 0.541, y: 0.3 },
            [POSE_INDEX.RIGHT_EYE]: { x: 0.459, y: 0.3 },
            [POSE_INDEX.LEFT_SHOULDER]: { x: 0.664, y: 0.65, z: 0.0 },
            [POSE_INDEX.RIGHT_SHOULDER]: { x: 0.336, y: 0.65, z: 0.0 },
          }),
        ),
        t,
      );
      expect(farRes.evaluationLatencyMs).toBeLessThanOrEqual(500);
    }
    expect(farRes.activeAlerts).not.toContain('TRUNK_ROTATION');
  });
});
