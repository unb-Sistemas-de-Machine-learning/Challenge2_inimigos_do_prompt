import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { useEffect, useRef, useState } from 'react';
import calibrationVideo from '../../assets/img/calibration.mp4';
import ergoGif from '../../assets/img/ergo.gif';
import ergoLogo from '../../assets/img/ergoAI-fundo.jpeg';
import stepStandUpImg from '../../assets/img/Levante-se e afaste-se da tela.jpg';
import stepMobilityImg from '../../assets/img/Mobilidade suave de ombros e punhos.jpg';
import stepHydrateImg from '../../assets/img/Hidrate-se e retorne alinhado.jpg';
import stepEyeRestImg from '../../assets/img/Descanso visual.jpg';
import typeTooClose from '../../assets/img/types/type-1.jpg';
import typeHeadTilt from '../../assets/img/types/type-3.jpg';
import typeShoulderTilt from '../../assets/img/types/type-5.jpg';
import typeForwardHead from '../../assets/img/types/type-7.jpg';
import soundFah from '../../assets/img/types/sounds/original-fah.mp3';
import soundSiren from '../../assets/img/types/sounds/red-siren-alert.mp3';
import soundSpongeBob from '../../assets/img/types/sounds/sponge-bob-sad.mp3';
import soundWinXp from '../../assets/img/types/sounds/windows-xp-error-sound.mp3';
import { KNOWLEDGE_CARDS, type KnowledgeCard } from '../data/knowledgeCards';
import { fetchRecommendation, submitFeedback } from '../services/api';
import type {
  DeviationType,
  FeedbackType,
  KnowledgeCardType,
  RecommendationResponse,
} from '../types/contracts';
import { ActiveBreakPanel } from './ActiveBreakPanel';
import {
  BREAK_DURATION_OPTIONS_MINUTES,
  BREAK_SNOOZE_MINUTES,
  DEFAULT_BREAK_DURATION_MINUTES,
  DEFAULT_BREAK_INTERVAL_MINUTES,
  buildBreakDueNotification,
  formatCountdown,
  formatMinutesLabel,
  getSecondsUntilNextBreak,
  isBreakDue,
  playBreakCompleteChime,
  shouldNotifyBreakDue,
  type BreakDurationMinutes,
} from './activeBreak.helpers';
import {
  GUIDED_BREAK_HOLD_MS,
  GUIDED_BREAK_MILESTONES,
  evaluateGuidedMilestone,
} from './guidedBreak';
import { ErgonomicsChatPanel } from './ErgonomicsChatPanel';
import {
  buildRoutineContextSummary,
  loadRoutineContext,
  saveRoutineContext,
  type RoutineContext,
  type WorkstationType,
} from './ErgonomicsChatPanel.helpers';
import { SessionDashboardPanel } from './SessionDashboardPanel';
import { SetupPhotoDialog } from './SetupPhotoDialog';
import {
  clearSessionHistory,
  cloneDeviationBreakdown,
  computePostureScore,
  createEmptyDeviationBreakdown,
  loadSessionHistory,
  saveSessionSummary,
  type DeviationBreakdown,
  type SessionFeedbackEntry,
  type StoredSessionSummary,
} from '../services/sessionHistory';
import {
  resolveMediaPipeAssets,
  type ResolvedMediaPipeAssets,
} from '../vision/mediapipeAssets';
import {
  checkBrowserCompatibility,
  type BrowserCompatibilityReport,
} from '../utils/browserCompatibility';
import {
  RAG_COOLDOWN_MS,
  RAG_PERSISTENCE_MS,
  buildPostureEvent,
  generateEventId,
  isUsableOnlineRecommendation,
  mapFeedbackTypeToLocal,
  shouldRequestRecommendation,
} from './monitorRecommendations';
import {
  POPUP_SYSTEM_NOTIFY_PERSISTENCE_MS,
  buildDeviationNotification,
  getActiveTopPopupDeviation,
  getNotificationPermission,
  loadAlertMode,
  saveAlertMode,
  shouldNotifyDeviation,
  type NotificationPermissionState,
  type PostureAlertMode,
} from './monitorNotifications';
import { AuditModePanel } from './AuditModePanel';
import {
  CALIBRATION_PROFILES,
  CalibrationCollector,
  POSE_INDEX,
  PostureComparator,
  extractFeatures,
  type CalibrationData,
  type CalibrationProfileId,
  type CalibrationProfilesMap,
  type ExtractedFeatures,
  type LandmarkPoint,
} from '../posture-engine/postureEngine';

interface MonitorViewProps {
  onBack: () => void;
}

type SidebarTab = 'calibrar' | 'monitor' | 'chat' | 'dashboard' | 'break' | 'audit';

const CALIBRATION_STORAGE_KEY = 'ergoai_calibration_v1';

const CALIB_GUIDE_STEPS = [
  {
    badge: 'Passo 1 de 4',
    title: 'Posicione a câmera',
    text: 'Deixe o rosto e os dois ombros visíveis no quadro à esquerda.',
  },
  {
    badge: 'Passo 2 de 4',
    title: 'Ajuste sua postura',
    text: 'Siga o boneco acima com coluna ereta, ombros relaxados e olhar horizontal.',
  },
  {
    badge: 'Passo 3 de 4',
    title: 'Grave 3 segundos',
    text: 'Clique em Iniciar Calibração (3s) abaixo do vídeo para salvar sua referência.',
  },
  {
    badge: 'Por que calibrar?',
    title: 'Referência sob medida',
    text: 'Cada pessoa e mesa têm uma altura diferente. A mediana dos seus pontos evita falsos alertas.',
  },
] as const;
const CALIBRATION_PROFILES_STORAGE_KEY = 'ergoai_calibration_profiles_v1';
const ACTIVE_PROFILE_STORAGE_KEY = 'ergoai_active_profile_v1';
const BREAK_INTERVAL_STORAGE_KEY = 'ergoai_break_interval_minutes_v1';
const SOUND_SETTINGS_STORAGE_KEY = 'ergoai_sound_settings_v1';
const COMPLETE_CALIB_DONE_KEY = 'ergoai_complete_calib_done_v1';

type AlarmSoundId = 'fah' | 'siren' | 'spongebob' | 'winxp';

const ALARM_SOUNDS: { id: AlarmSoundId; label: string; src: string }[] = [
  { id: 'fah', label: 'Faaah!', src: soundFah },
  { id: 'siren', label: 'Sirene de Alerta', src: soundSiren },
  { id: 'spongebob', label: 'Bob Esponja Triste', src: soundSpongeBob },
  { id: 'winxp', label: 'Erro Windows XP', src: soundWinXp },
];

const DEVIATION_MEME_IMAGES: Record<
  DeviationType,
  { src: string; caption: string }
> = {
  FORWARD_HEAD: {
    src: typeForwardHead,
    caption: 'Você não quer ficar assim, né? Recue o queixo e apoie as costas.',
  },
  TOO_CLOSE: {
    src: typeTooClose,
    caption: 'Colado na tela assim? Afaste o tronco cerca de um braço.',
  },
  SHOULDER_TILT: {
    src: typeShoulderTilt,
    caption: 'Ombros desalinhados (> 25%)! Relaxe e apoie os dois lados por igual.',
  },
  HEAD_TILT: {
    src: typeHeadTilt,
    caption: 'Cabeça tombada? Centralize o olhar no monitor.',
  },
  ELEVATED_SHOULDERS: {
    src: typeShoulderTilt,
    caption: 'Ombros tensos e elevados? Solte o ar e relaxe o trapézio.',
  },
  TRUNK_ROTATION: {
    src: typeHeadTilt,
    caption: 'Tronco rotacionado? Alinhe a cadeira de frente para a tela principal.',
  },
};

function getMetricLevel(ratio?: number): 'ok' | 'warn' | 'danger' {
  if (ratio === undefined) return 'ok';
  if (ratio >= 1) return 'danger';
  if (ratio >= 0.8) return 'warn';
  return 'ok';
}

const POSE_CONNECTIONS: [number, number][] = [
  [POSE_INDEX.LEFT_EAR, POSE_INDEX.LEFT_EYE],
  [POSE_INDEX.LEFT_EYE, POSE_INDEX.NOSE],
  [POSE_INDEX.NOSE, POSE_INDEX.RIGHT_EYE],
  [POSE_INDEX.RIGHT_EYE, POSE_INDEX.RIGHT_EAR],
  [POSE_INDEX.LEFT_SHOULDER, POSE_INDEX.RIGHT_SHOULDER],
];

function isVisible(lm?: { visibility?: number; presence?: number }): boolean {
  if (!lm) return false;
  const score = lm.visibility ?? lm.presence ?? 1;
  return score >= 0.45;
}

function drawNeckAxis(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  nose?: { x: number; y: number },
  leftShoulder?: { x: number; y: number },
  rightShoulder?: { x: number; y: number },
) {
  if (!nose || !leftShoulder || !rightShoulder) return;
  const midX = ((leftShoulder.x + rightShoulder.x) / 2) * width;
  const midY = ((leftShoulder.y + rightShoulder.y) / 2) * height;
  ctx.beginPath();
  ctx.moveTo(midX, midY);
  ctx.lineTo(nose.x * width, nose.y * height);
  ctx.stroke();
}

function drawPoseOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  landmarks: LandmarkPoint[] | null,
  calibration: CalibrationData | null,
  hasAlert: boolean,
) {
  ctx.clearRect(0, 0, width, height);

  if (calibration?.referenceLandmarks) {
    const ref = calibration.referenceLandmarks;
    ctx.save();
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.7)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 6]);
    for (const [aId, bId] of POSE_CONNECTIONS) {
      const a = ref[aId];
      const b = ref[bId];
      if (!a || !b) continue;
      ctx.beginPath();
      ctx.moveTo(a.x * width, a.y * height);
      ctx.lineTo(b.x * width, b.y * height);
      ctx.stroke();
    }
    drawNeckAxis(
      ctx,
      width,
      height,
      ref[POSE_INDEX.NOSE],
      ref[POSE_INDEX.LEFT_SHOULDER],
      ref[POSE_INDEX.RIGHT_SHOULDER],
    );
    ctx.restore();
  }

  if (!landmarks) return;

  const lineColor = hasAlert ? '#FF6B4A' : '#FFD15C';
  ctx.save();
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';

  for (const [aId, bId] of POSE_CONNECTIONS) {
    const a = landmarks[aId];
    const b = landmarks[bId];
    if (!isVisible(a) || !isVisible(b)) continue;
    ctx.beginPath();
    ctx.moveTo(a.x * width, a.y * height);
    ctx.lineTo(b.x * width, b.y * height);
    ctx.stroke();
  }

  const nose = landmarks[POSE_INDEX.NOSE];
  const leftShoulder = landmarks[POSE_INDEX.LEFT_SHOULDER];
  const rightShoulder = landmarks[POSE_INDEX.RIGHT_SHOULDER];
  if (isVisible(nose) && isVisible(leftShoulder) && isVisible(rightShoulder)) {
    drawNeckAxis(ctx, width, height, nose, leftShoulder, rightShoulder);
  }

  for (const id of Object.values(POSE_INDEX)) {
    const lm = landmarks[id];
    if (!isVisible(lm)) continue;
    ctx.beginPath();
    ctx.arc(lm.x * width, lm.y * height, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = hasAlert ? '#FF6B4A' : '#10B981';
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
  }
  ctx.restore();
}

export function MonitorView({ onBack }: MonitorViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const memeImgsRef = useRef<Partial<Record<DeviationType, HTMLImageElement>>>({});
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const collectorRef = useRef(new CalibrationCollector(3000, 10));
  const comparatorRef = useRef(
    new PostureComparator({
      persistenceMs: 4500,
      recoveryMs: 5000,
      alertCooldownMs: 5000,
      singleActiveAlert: true,
      thresholdScale: 2.2,
      prolongedAbsenceMs: 8000,
    }),
  );
  const calibrationRef = useRef<CalibrationData | null>(null);
  const calibratingRef = useRef(false);
  const showOverlayRef = useRef(true);
  const alertSinceRef = useRef<Partial<Record<KnowledgeCardType, number>>>({});
  const lastRagRequestRef = useRef<Partial<Record<KnowledgeCardType, number>>>({});
  const ragInFlightRef = useRef(false);
  const lastConfidenceRef = useRef(0);
  const measuredRef = useRef<Record<DeviationType, number> | null>(null);
  const ratiosRef = useRef<Record<DeviationType, number> | null>(null);
  const activeEventIdRef = useRef<string | null>(null);
  const prevAlertTypeRef = useRef<KnowledgeCardType | null>(null);
  const notificationsEnabledRef = useRef(true);
  const alertModeRef = useRef<PostureAlertMode>(loadAlertMode());
  const lastNotifiedRef = useRef<Partial<Record<DeviationType, number>>>({});
  const sessionIdRef = useRef<string>(generateEventId());
  const sessionStartedAtRef = useRef<string | null>(null);
  const validFramesRef = useRef(0);
  const adequateFramesRef = useRef(0);
  const prevActiveAlertsRef = useRef<Set<DeviationType>>(new Set());
  const sessionDeviationsRef = useRef<DeviationBreakdown>(createEmptyDeviationBreakdown());
  const sessionAlertsCountRef = useRef(0);
  const sessionFeedbacksRef = useRef<SessionFeedbackEntry[]>([]);
  const completedBreaksRef = useRef(0);
  const currentDurationSecondsRef = useRef(0);
  const prolongedAbsenceRef = useRef(false);
  const isOnBreakTabRef = useRef(false);
  const lastBreakNotifiedRef = useRef<number | undefined>(undefined);
  const activeSeatedSecondsRef = useRef(0);
  const breakIntervalMinutesRef = useRef(DEFAULT_BREAK_INTERVAL_MINUTES);
  const breakSnoozeSecondsRef = useRef(0);

  const [isPreloading, setIsPreloading] = useState(true);
  const [modelReady, setModelReady] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [isPiPActive, setIsPiPActive] = useState(false);
  const [pipNotice, setPipNotice] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [browserCompat] = useState<BrowserCompatibilityReport>(() => checkBrowserCompatibility());
  const [activeTab, setActiveTab] = useState<SidebarTab>('calibrar');
  const [showOverlay, setShowOverlay] = useState(true);
  const [ragAlertsEnabled, setRagAlertsEnabled] = useState(true);
  const [alertMode, setAlertMode] = useState<PostureAlertMode>(() => loadAlertMode());
  const [dismissedPopupDeviations, setDismissedPopupDeviations] = useState<Set<DeviationType>>(
    () => new Set(),
  );
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermissionState>(() => getNotificationPermission());
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [calibProgress, setCalibProgress] = useState(0);
  const [calibMessage, setCalibMessage] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [ragSidebarOpen, setRagSidebarOpen] = useState(false);
  const [breakSidebarOpen, setBreakSidebarOpen] = useState(false);
  const [guidedBreakActive, setGuidedBreakActive] = useState(false);
  const [guidedBreakDurationMinutes, setGuidedBreakDurationMinutes] =
    useState<BreakDurationMinutes>(DEFAULT_BREAK_DURATION_MINUTES);
  const [guidedBreakRemainingSeconds, setGuidedBreakRemainingSeconds] = useState(
    DEFAULT_BREAK_DURATION_MINUTES * 60,
  );
  const [guidedBreakStepIdx, setGuidedBreakStepIdx] = useState(0);
  const [guidedBreakStepProgress, setGuidedBreakStepProgress] = useState(0);
  const [guidedBreakCompleted, setGuidedBreakCompleted] = useState(false);
  const guidedBreakActiveRef = useRef(false);
  const guidedBreakStepIdxRef = useRef(0);
  const guidedBreakCompletedRef = useRef(false);
  const guidedBreakHoldStartRef = useRef<number | null>(null);
  const [dismissedHudAlert, setDismissedHudAlert] = useState<DeviationType | null>(null);
  const [pinnedAlert, setPinnedAlert] = useState<{
    deviation: DeviationType;
    card: KnowledgeCard;
    ragRecommendation: RecommendationResponse | null;
    ragSourceStatus: 'local_card' | 'loading' | 'online_rag' | 'offline_fallback';
  } | null>(null);
  const [calibStepIdx, setCalibStepIdx] = useState(0);
  const [calibMode, setCalibMode] = useState<'completa' | 'normal' | 'rapida'>('normal');
  const [calibModeMenuOpen, setCalibModeMenuOpen] = useState(false);
  const [completeCalibDone, setCompleteCalibDone] = useState<boolean>(() => {
    try {
      return localStorage.getItem(COMPLETE_CALIB_DONE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [calibStage, setCalibStage] = useState<'questionnaire' | 'camera'>('camera');
  const [questionIdx, setQuestionIdx] = useState(0);
  const [questionnaireSaved, setQuestionnaireSaved] = useState(false);
  const [customBreakFreqOpen, setCustomBreakFreqOpen] = useState(false);
  const [customWorkAreaOpen, setCustomWorkAreaOpen] = useState(false);
  const [isPhotoDragOver, setIsPhotoDragOver] = useState(false);
  const [auditModeEnabled, setAuditModeEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ergoai_audit_mode_enabled_v1') === 'true';
    } catch {
      return false;
    }
  });
  const [routineContext, setRoutineContext] = useState<RoutineContext>(
    () => loadRoutineContext().context,
  );
  const [setupPhotoName, setSetupPhotoName] = useState<string | null>(null);
  const [setupPhotoPreview, setSetupPhotoPreview] = useState<string | null>(null);
  const [awayAlertsEnabled, setAwayAlertsEnabled] = useState(true);
  const [badPostureSeconds, setBadPostureSeconds] = useState(0);
  const badPostureStartRef = useRef<number | null>(null);
  const prevAlarmSoundKeyRef = useRef<DeviationType | null>(null);
  const soundEnabledRef = useRef(true);
  const selectedSoundIdRef = useRef<AlarmSoundId>('fah');
  const soundVolumeRef = useRef(0.7);

  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem(SOUND_SETTINGS_STORAGE_KEY);
      if (raw) return (JSON.parse(raw) as { enabled?: boolean }).enabled ?? true;
    } catch {
      // Ignora
    }
    return true;
  });
  const [selectedSoundId, setSelectedSoundId] = useState<AlarmSoundId>(() => {
    try {
      const raw = localStorage.getItem(SOUND_SETTINGS_STORAGE_KEY);
      if (raw) {
        const id = (JSON.parse(raw) as { soundId?: AlarmSoundId }).soundId;
        if (id && ALARM_SOUNDS.some((s) => s.id === id)) return id;
      }
    } catch {
      // Ignora
    }
    return 'fah';
  });
  const [soundVolume, setSoundVolume] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(SOUND_SETTINGS_STORAGE_KEY);
      if (raw) {
        const vol = (JSON.parse(raw) as { volume?: number }).volume;
        if (typeof vol === 'number') return Math.max(0, Math.min(1, vol));
      }
    } catch {
      // Ignora
    }
    return 0.7;
  });
  const [persistenceSeconds, setPersistenceSeconds] = useState(4);
  const [recoverySeconds, setRecoverySeconds] = useState(5);

  const playAlarmSound = (soundId = selectedSoundIdRef.current, vol = soundVolumeRef.current) => {
    const sound = ALARM_SOUNDS.find((s) => s.id === soundId) ?? ALARM_SOUNDS[0];
    try {
      const audio = new Audio(sound.src);
      audio.volume = Math.max(0, Math.min(1, vol));
      void audio.play().catch(() => {});
    } catch {
      // Ignora erro de reprodução sem interação
    }
  };

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
    selectedSoundIdRef.current = selectedSoundId;
    soundVolumeRef.current = soundVolume;
    try {
      localStorage.setItem(
        SOUND_SETTINGS_STORAGE_KEY,
        JSON.stringify({ enabled: soundEnabled, soundId: selectedSoundId, volume: soundVolume }),
      );
    } catch {
      // Ignora
    }
  }, [soundEnabled, selectedSoundId, soundVolume]);

  useEffect(() => {
    comparatorRef.current.setPersistenceMs(persistenceSeconds * 1000);
  }, [persistenceSeconds]);

  useEffect(() => {
    comparatorRef.current.setRecoveryMs(recoverySeconds * 1000);
  }, [recoverySeconds]);
  const [activeProfile, setActiveProfile] = useState<CalibrationProfileId>(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_PROFILE_STORAGE_KEY);
      if (saved === 'notebook' || saved === 'external_monitor') {
        return saved;
      }
      return 'notebook';
    } catch {
      return 'notebook';
    }
  });
  const [calibrationProfiles, setCalibrationProfiles] = useState<CalibrationProfilesMap>(() => {
    try {
      const savedProfiles = localStorage.getItem(CALIBRATION_PROFILES_STORAGE_KEY);
      if (savedProfiles) {
        return JSON.parse(savedProfiles) as CalibrationProfilesMap;
      }
      const legacy = localStorage.getItem(CALIBRATION_STORAGE_KEY);
      if (legacy) {
        const parsed = JSON.parse(legacy) as CalibrationData;
        return { notebook: { ...parsed, profileId: 'notebook' } };
      }
      return {};
    } catch {
      return {};
    }
  });
  const [calibration, setCalibration] = useState<CalibrationData | null>(() => {
    try {
      const savedActive = localStorage.getItem(ACTIVE_PROFILE_STORAGE_KEY);
      const initialProfile: CalibrationProfileId =
        savedActive === 'external_monitor' ? 'external_monitor' : 'notebook';
      const savedProfiles = localStorage.getItem(CALIBRATION_PROFILES_STORAGE_KEY);
      if (savedProfiles) {
        const map = JSON.parse(savedProfiles) as CalibrationProfilesMap;
        return map[initialProfile] ?? null;
      }
      if (initialProfile === 'notebook') {
        const saved = localStorage.getItem(CALIBRATION_STORAGE_KEY);
        return saved ? (JSON.parse(saved) as CalibrationData) : null;
      }
      return null;
    } catch {
      return null;
    }
  });
  const [liveStatus, setLiveStatus] = useState<string>('Aguardando webcam');
  const [activeAlerts, setActiveAlerts] = useState<DeviationType[]>([]);
  const [prolongedAbsence, setProlongedAbsence] = useState(false);
  const [absenceSeconds, setAbsenceSeconds] = useState(0);
  const autoBreakCountedRef = useRef(false);
  const absenceStartedAtRef = useRef<number | null>(null);
  const [measured, setMeasured] = useState<Record<DeviationType, number> | null>(null);
  const [ratios, setRatios] = useState<Record<DeviationType, number> | null>(null);
  const [auditAvgConfidence, setAuditAvgConfidence] = useState(0);
  const [auditLatencyMs, setAuditLatencyMs] = useState<number | null>(null);
  const [auditLandmarks, setAuditLandmarks] = useState<
    ExtractedFeatures['snapshotLandmarks'] | null
  >(null);
  const [ragRecommendation, setRagRecommendation] =
    useState<RecommendationResponse | null>(null);
  const [ragSourceStatus, setRagSourceStatus] = useState<
    'local_card' | 'loading' | 'online_rag' | 'offline_fallback'
  >('local_card');
  const [toleranceFactor, setToleranceFactor] = useState(1.0);
  const [feedbackNotice, setFeedbackNotice] = useState<{
    type: FeedbackType;
    synced: boolean;
    toleranceFactor: number;
  } | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [mediaPipeAssets, setMediaPipeAssets] = useState<ResolvedMediaPipeAssets | null>(null);
  const [breakIntervalMinutes, setBreakIntervalMinutes] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(BREAK_INTERVAL_STORAGE_KEY));
      return Number.isFinite(saved) && saved >= 10 && saved <= 120
        ? saved
        : DEFAULT_BREAK_INTERVAL_MINUTES;
    } catch {
      return DEFAULT_BREAK_INTERVAL_MINUTES;
    }
  });
  const [activeSeatedSeconds, setActiveSeatedSeconds] = useState(0);
  const [breakSnoozeSeconds, setBreakSnoozeSeconds] = useState(0);
  const [autoStartBreak, setAutoStartBreak] = useState(false);
  const [completedBreaks, setCompletedBreaks] = useState(0);
  const [currentDurationSeconds, setCurrentDurationSeconds] = useState(0);
  const [currentPostureScore, setCurrentPostureScore] = useState(100);
  const [currentAlertsCount, setCurrentAlertsCount] = useState(0);
  const [currentDeviations, setCurrentDeviations] = useState<DeviationBreakdown>(() =>
    createEmptyDeviationBreakdown(),
  );
  const [currentFeedbacks, setCurrentFeedbacks] = useState<SessionFeedbackEntry[]>([]);
  const [sessionHistory, setSessionHistory] = useState<StoredSessionSummary[]>(() =>
    loadSessionHistory(),
  );

  useEffect(() => {
    showOverlayRef.current = showOverlay;
  }, [showOverlay]);

  useEffect(() => {
    notificationsEnabledRef.current = notificationsEnabled;
  }, [notificationsEnabled]);

  useEffect(() => {
    alertModeRef.current = alertMode;
    saveAlertMode(alertMode);
  }, [alertMode]);

  // Limpa dispensas de desvios que já normalizaram para que novos episódios voltem a avisar
  useEffect(() => {
    setDismissedPopupDeviations((prev) => {
      if (prev.size === 0) return prev;
      const activeSet = new Set(activeAlerts);
      let changed = false;
      const next = new Set<DeviationType>();
      for (const dev of prev) {
        if (activeSet.has(dev)) {
          next.add(dev);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeAlerts]);

  useEffect(() => {
    prolongedAbsenceRef.current = prolongedAbsence;
  }, [prolongedAbsence]);

  useEffect(() => {
    isOnBreakTabRef.current = activeTab === 'break';
    if (activeTab !== 'break') {
      setAutoStartBreak(false);
    }
  }, [activeTab]);

  useEffect(() => {
    activeSeatedSecondsRef.current = activeSeatedSeconds;
  }, [activeSeatedSeconds]);

  useEffect(() => {
    breakIntervalMinutesRef.current = breakIntervalMinutes;
  }, [breakIntervalMinutes]);

  useEffect(() => {
    breakSnoozeSecondsRef.current = breakSnoozeSeconds;
  }, [breakSnoozeSeconds]);

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const persistCurrentSession = () => {
    const duration = currentDurationSecondsRef.current;
    const alerts = sessionAlertsCountRef.current;
    const breaks = completedBreaksRef.current;
    if (duration < 5 && alerts === 0 && breaks === 0) return;

    const summary: StoredSessionSummary = {
      id: sessionIdRef.current,
      startedAt: sessionStartedAtRef.current ?? new Date().toISOString(),
      endedAt: new Date().toISOString(),
      durationSeconds: duration,
      alertsCount: alerts,
      completedBreaks: breaks,
      postureScore: computePostureScore(validFramesRef.current, adequateFramesRef.current),
      deviationsByType: cloneDeviationBreakdown(sessionDeviationsRef.current),
      feedbacks: [...sessionFeedbacksRef.current],
    };
    const updated = saveSessionSummary(summary);
    setSessionHistory(updated);
  };

  const handleChangeBreakInterval = (minutes: number) => {
    setBreakIntervalMinutes(minutes);
    setBreakSnoozeSeconds(0);
    try {
      localStorage.setItem(BREAK_INTERVAL_STORAGE_KEY, String(minutes));
    } catch {
      // Ignora
    }
  };

  const handleCompleteActiveBreak = (
    _durationMinutes: BreakDurationMinutes,
    _elapsedSeconds: number,
  ) => {
    completedBreaksRef.current += 1;
    setCompletedBreaks(completedBreaksRef.current);
    setActiveSeatedSeconds(0);
    activeSeatedSecondsRef.current = 0;
    setBreakSnoozeSeconds(0);
    breakSnoozeSecondsRef.current = 0;
    lastBreakNotifiedRef.current = undefined;
    setAutoStartBreak(false);
    setGuidedBreakActive(false);
    setGuidedBreakCompleted(false);
    setActiveTab('monitor');
  };

  useEffect(() => {
    guidedBreakActiveRef.current = guidedBreakActive;
    guidedBreakStepIdxRef.current = guidedBreakStepIdx;
    guidedBreakCompletedRef.current = guidedBreakCompleted;
  }, [guidedBreakActive, guidedBreakStepIdx, guidedBreakCompleted]);

  useEffect(() => {
    if (!guidedBreakActive || guidedBreakRemainingSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setGuidedBreakRemainingSeconds((prev) => {
        if (prev <= 1) {
          if (soundEnabledRef.current) {
            playBreakCompleteChime();
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [guidedBreakActive, guidedBreakRemainingSeconds]);

  const startGuidedBreak = (durationMinutes: BreakDurationMinutes = DEFAULT_BREAK_DURATION_MINUTES) => {
    // Desativa alertas do postureEngine ao trocar para o pausaEngine
    comparatorRef.current.clearActiveAlerts();
    setActiveAlerts([]);
    setProlongedAbsence(false);
    setBadPostureSeconds(0);
    badPostureStartRef.current = null;
    prevAlarmSoundKeyRef.current = null;
    setDismissedHudAlert(null);

    setGuidedBreakDurationMinutes(durationMinutes);
    setGuidedBreakRemainingSeconds(durationMinutes * 60);
    setGuidedBreakStepIdx(0);
    setGuidedBreakStepProgress(0);
    setGuidedBreakCompleted(false);
    guidedBreakHoldStartRef.current = null;
    guidedBreakStepIdxRef.current = 0;
    guidedBreakCompletedRef.current = false;
    setGuidedBreakActive(true);
    setBreakSidebarOpen(false);
    setRagSidebarOpen(false);
    setActiveTab('monitor');
    if (!cameraActive) {
      void startCamera();
    }
  };

  const advanceGuidedMilestone = () => {
    guidedBreakHoldStartRef.current = null;
    setGuidedBreakStepProgress(0);
    if (guidedBreakStepIdx + 1 < GUIDED_BREAK_MILESTONES.length) {
      const nextIdx = guidedBreakStepIdx + 1;
      guidedBreakStepIdxRef.current = nextIdx;
      setGuidedBreakStepIdx(nextIdx);
    } else {
      guidedBreakCompletedRef.current = true;
      setGuidedBreakCompleted(true);
      if (soundEnabledRef.current) {
        playBreakCompleteChime();
      }
    }
  };

  const handleClearHistory = () => {
    clearSessionHistory();
    setSessionHistory([]);
  };

  // Cronômetro da sessão ativa e tempo contínuo sentado para lembrete de pausa ativa (RF17/RF21)
  useEffect(() => {
    if (!cameraActive) return;
    if (!sessionStartedAtRef.current) {
      sessionStartedAtRef.current = new Date().toISOString();
    }
    const tickId = window.setInterval(() => {
      currentDurationSecondsRef.current += 1;
      setCurrentDurationSeconds(currentDurationSecondsRef.current);
      if (!prolongedAbsenceRef.current && !isOnBreakTabRef.current) {
        const nextSeated = activeSeatedSecondsRef.current + 1;
        activeSeatedSecondsRef.current = nextSeated;
        setActiveSeatedSeconds(nextSeated);
        const nowEpochMs = Date.now();
        const dueNow = isBreakDue(
          nextSeated,
          breakIntervalMinutesRef.current,
          breakSnoozeSecondsRef.current,
        );
        if (
          shouldNotifyBreakDue({
            alertMode: alertModeRef.current,
            permission: getNotificationPermission(),
            breakDue: dueNow,
            pageHidden: document.hidden,
            lastNotifiedAtMs: lastBreakNotifiedRef.current,
            nowMs: nowEpochMs,
          })
        ) {
          lastBreakNotifiedRef.current = nowEpochMs;
          const { title, body, tag } = buildBreakDueNotification(breakIntervalMinutesRef.current);
          const shrimpIconUrl = new URL('/assets/img/logo.png', window.location.origin).href;
          try {
            const notification = new Notification(title, {
              body,
              tag,
              icon: shrimpIconUrl,
            });
            notification.onclick = () => {
              window.focus();
              setAutoStartBreak(true);
              setActiveTab('break');
              notification.close();
            };
          } catch {
            if ('serviceWorker' in navigator) {
              void navigator.serviceWorker.ready
                .then((reg) =>
                  reg.showNotification(title, {
                    body,
                    tag,
                    icon: shrimpIconUrl,
                    badge: shrimpIconUrl,
                  }),
                )
                .catch(() => {});
            }
          }
        }
      }
      setCurrentPostureScore(
        computePostureScore(validFramesRef.current, adequateFramesRef.current),
      );
      setCurrentDeviations(cloneDeviationBreakdown(sessionDeviationsRef.current));
    }, 1000);
    return () => window.clearInterval(tickId);
  }, [cameraActive]);

  // Pede permissão de notificação sem bloquear o fluxo; se negada, ficam só os alertas visuais
  const requestNotificationPermission = async () => {
    if (getNotificationPermission() !== 'default') return;
    try {
      setNotificationPermission(await Notification.requestPermission());
    } catch {
      setNotificationPermission(getNotificationPermission());
    }
  };

  const dispatchSystemNotification = (deviation: DeviationType, nowEpochMs: number) => {
    lastNotifiedRef.current[deviation] = nowEpochMs;
    const { title, body, tag } = buildDeviationNotification(deviation);
    const shrimpIconUrl = new URL('/assets/img/logo.png', window.location.origin).href;
    try {
      const notification = new Notification(title, {
        body,
        tag,
        icon: shrimpIconUrl,
      });
      notification.onclick = () => {
        window.focus();
        notification.close();
      };
    } catch {
      // Alguns navegadores (ex.: contextos estritos / mobile) exigem Service Worker
      if ('serviceWorker' in navigator) {
        void navigator.serviceWorker.ready
          .then((reg) =>
            reg.showNotification(title, {
              body,
              tag,
              icon: shrimpIconUrl,
              badge: shrimpIconUrl,
            }),
          )
          .catch(() => {});
      }
    }
  };

  const handleChangeAlertMode = (mode: PostureAlertMode) => {
    setAlertMode(mode);
    alertModeRef.current = mode;
    setPipNotice(null);
    if (mode === 'pip') {
      if (cameraActive && !document.pictureInPictureElement) {
        void togglePiP(true);
      }
      return;
    }
    setNotificationsEnabled(true);
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture();
      setIsPiPActive(false);
    }
    const pipVideo = pipVideoRef.current as
      | (HTMLVideoElement & {
          webkitPresentationMode?: string;
          webkitSetPresentationMode?: (m: string) => void;
        })
      | null;
    if (pipVideo?.webkitPresentationMode === 'picture-in-picture') {
      pipVideo.webkitSetPresentationMode?.('inline');
      setIsPiPActive(false);
    }
    if (getNotificationPermission() === 'default') {
      void requestNotificationPermission();
    }
  };

  const handleDismissTopPopup = (deviation: DeviationType) => {
    setDismissedPopupDeviations((prev) => {
      const next = new Set(prev);
      next.add(deviation);
      return next;
    });
  };

  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_PROFILE_STORAGE_KEY, activeProfile);
    } catch {
      // Ignora indisponibilidade de storage
    }
    const profileCalib = calibrationProfiles[activeProfile] ?? null;
    setCalibration(profileCalib);
    collectorRef.current.setProfileId(activeProfile);
    comparatorRef.current.setProfileId(activeProfile);
  }, [activeProfile, calibrationProfiles]);

  useEffect(() => {
    if (activeTab !== 'calibrar' || isCalibrating) return;
    const stepTimer = window.setInterval(() => {
      setCalibStepIdx((prev) => (prev + 1) % CALIB_GUIDE_STEPS.length);
    }, 3800);
    return () => window.clearInterval(stepTimer);
  }, [activeTab, isCalibrating]);

  useEffect(() => {
    if (activeAlerts.length === 0) {
      setDismissedHudAlert(null);
    }
  }, [activeAlerts]);

  useEffect(() => {
    calibrationRef.current = calibration;
    comparatorRef.current.setCalibration(calibration);
  }, [calibration]);

  // Pré-carrega imagens de alerta e escuta fechamento da janela Picture-in-Picture
  useEffect(() => {
    for (const [key, item] of Object.entries(DEVIATION_MEME_IMAGES) as [
      DeviationType,
      { src: string; caption: string },
    ][]) {
      const img = new Image();
      img.src = item.src;
      memeImgsRef.current[key] = img;
    }

    const pipVideo = pipVideoRef.current as
      | (HTMLVideoElement & {
          webkitPresentationMode?: string;
        })
      | null;
    const handleLeavePiP = () => setIsPiPActive(false);
    const handleWebkitPresentation = () => {
      if (pipVideo?.webkitPresentationMode !== 'picture-in-picture') {
        setIsPiPActive(false);
      }
    };
    pipVideo?.addEventListener('leavepictureinpicture', handleLeavePiP);
    pipVideo?.addEventListener('webkitpresentationmodechanged', handleWebkitPresentation);
    return () => {
      pipVideo?.removeEventListener('leavepictureinpicture', handleLeavePiP);
      pipVideo?.removeEventListener('webkitpresentationmodechanged', handleWebkitPresentation);
    };
  }, []);

  const isPiPSupported = (): boolean => {
    if (typeof document === 'undefined') return false;
    if (document.pictureInPictureEnabled) return true;
    const pipVideo = pipVideoRef.current as
      | (HTMLVideoElement & {
          webkitSupportsPresentationMode?: (mode: string) => boolean;
        })
      | null;
    return Boolean(pipVideo?.webkitSupportsPresentationMode?.('picture-in-picture'));
  };

  const togglePiP = async (fromUserGesture = true) => {
    const pipVideo = pipVideoRef.current as
      | (HTMLVideoElement & {
          webkitSupportsPresentationMode?: (mode: string) => boolean;
          webkitSetPresentationMode?: (mode: string) => void;
          webkitPresentationMode?: string;
        })
      | null;
    const pipCanvas = pipCanvasRef.current;
    if (!pipVideo || !pipCanvas) return;

    if (!isPiPSupported()) {
      if (fromUserGesture) {
        setPipNotice(
          'Miniatura PiP não suportada neste navegador. Use "Pop-up no topo".',
        );
      }
      return;
    }

    setPipNotice(null);

    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        setIsPiPActive(false);
        return;
      }
      if (pipVideo.webkitPresentationMode === 'picture-in-picture') {
        pipVideo.webkitSetPresentationMode?.('inline');
        setIsPiPActive(false);
        return;
      }

      // Garante tamanho final antes de capturar o stream para não resetar o track no Safari/Chrome
      const sourceVideo = videoRef.current;
      const targetW = canvasRef.current?.width || sourceVideo?.videoWidth || 640;
      const targetH = canvasRef.current?.height || sourceVideo?.videoHeight || 480;
      if (pipCanvas.width !== targetW || pipCanvas.height !== targetH) {
        pipCanvas.width = targetW;
        pipCanvas.height = targetH;
      }

      // Desenha um frame inicial imediatamente para destravar loadedmetadata no stream
      const pctx = pipCanvas.getContext('2d');
      if (pctx && sourceVideo && sourceVideo.readyState >= 2) {
        pctx.save();
        pctx.scale(-1, 1);
        pctx.drawImage(sourceVideo, -pipCanvas.width, 0, pipCanvas.width, pipCanvas.height);
        pctx.restore();
      } else if (pctx) {
        pctx.fillStyle = '#141416';
        pctx.fillRect(0, 0, pipCanvas.width, pipCanvas.height);
      }

      if (!pipVideo.srcObject) {
        const stream = pipCanvas.captureStream(10);
        pipVideo.srcObject = stream;
      }

      await pipVideo.play();
      if (pipVideo.readyState < 1) {
        await new Promise<void>((resolve) => {
          const onLoaded = () => {
            pipVideo.removeEventListener('loadedmetadata', onLoaded);
            resolve();
          };
          pipVideo.addEventListener('loadedmetadata', onLoaded);
          window.setTimeout(onLoaded, 1200);
        });
      }

      if (typeof pipVideo.requestPictureInPicture === 'function' && document.pictureInPictureEnabled) {
        await pipVideo.requestPictureInPicture();
      } else if (pipVideo.webkitSupportsPresentationMode?.('picture-in-picture')) {
        pipVideo.webkitSetPresentationMode?.('picture-in-picture');
      } else {
        throw new Error('PiP unavailable');
      }
      setIsPiPActive(true);
    } catch {
      setIsPiPActive(false);
      if (fromUserGesture) {
        setPipNotice(
          'Não foi possível abrir a Miniatura PiP neste navegador. Tente "Pop-up no topo".',
        );
      }
    }
  };

  // Tenta abrir PiP automaticamente ao sair da aba apenas quando o modo 'pip' está selecionado
  useEffect(() => {
    if (!cameraActive) return;

    const handleVisibility = () => {
      if (
        alertModeRef.current === 'pip' &&
        document.hidden &&
        !document.pictureInPictureElement
      ) {
        void togglePiP(false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);

    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.setActionHandler(
          'enterpictureinpicture' as MediaSessionAction,
          () => {
            if (alertModeRef.current === 'pip' && !document.pictureInPictureElement) {
              void togglePiP(false);
            }
          },
        );
      } catch {
        // Navegador não suporta enterpictureinpicture automático
      }
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if ('mediaSession' in navigator) {
        try {
          navigator.mediaSession.setActionHandler(
            'enterpictureinpicture' as MediaSessionAction,
            null,
          );
        } catch {
          // Ignora
        }
      }
    };
  }, [cameraActive]);

  // Desativa a câmera automaticamente ao entrar na aba de Chat RAG
  useEffect(() => {
    if (activeTab === 'chat' && cameraActive) {
      stopCamera();
    }
  }, [activeTab, cameraActive]);

  // Atalho de setas (← / →) no questionário de calibração completa
  useEffect(() => {
    if (activeTab !== 'calibrar' || calibStage !== 'questionnaire' || questionnaireSaved) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (questionIdx < 7) {
          setQuestionIdx((q) => Math.min(7, q + 1));
        } else {
          saveRoutineContext(routineContext);
          try {
            localStorage.setItem(COMPLETE_CALIB_DONE_KEY, 'true');
          } catch {
            // Ignora
          }
          setCompleteCalibDone(true);
          setQuestionnaireSaved(true);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setQuestionIdx((q) => Math.max(0, q - 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, calibStage, questionnaireSaved, questionIdx, routineContext]);

  // Ativa Miniatura PiP automaticamente ao sair da tela de monitoramento para outras abas do app
  useEffect(() => {
    if (!cameraActive || !awayAlertsEnabled || alertMode !== 'pip') return;
    const isAwayFromCameraTab =
      activeTab === 'dashboard' || activeTab === 'break';
    if (isAwayFromCameraTab && !document.pictureInPictureElement) {
      void togglePiP(false);
    } else if (activeTab === 'monitor' && document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
      setIsPiPActive(false);
    }
  }, [activeTab, cameraActive, alertMode, awayAlertsEnabled]);

  // Fallback para navegadores (ex.: Firefox) que pausam video.currentTime em aba oculta
  useEffect(() => {
    if (!cameraActive) return;
    const bgTimer = window.setInterval(() => {
      if (!document.hidden || alertModeRef.current !== 'popup') return;
      const nowEpochMs = Date.now();
      const activeKeys = (Object.keys(alertSinceRef.current) as KnowledgeCardType[]).filter(
        (k): k is DeviationType => k !== 'PROLONGED_ABSENCE' && k !== 'BREAK_NEEDED',
      );
      const topDeviation = activeKeys[0] ?? null;
      if (
        topDeviation &&
        shouldNotifyDeviation({
          alertMode: alertModeRef.current,
          notificationsEnabled: notificationsEnabledRef.current,
          permission: getNotificationPermission(),
          label: topDeviation,
          persistedMs: nowEpochMs - (alertSinceRef.current[topDeviation] ?? nowEpochMs),
          lastNotifiedAtMs: lastNotifiedRef.current[topDeviation],
          pageHidden: true,
          nowMs: nowEpochMs,
          minPersistenceMs: POPUP_SYSTEM_NOTIFY_PERSISTENCE_MS,
        })
      ) {
        dispatchSystemNotification(topDeviation, nowEpochMs);
      }
    }, 1000);
    return () => window.clearInterval(bgTimer);
  }, [cameraActive]);

  const stopCamera = () => {
    persistCurrentSession();
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture();
      setIsPiPActive(false);
    }
    const stream = videoRef.current?.srcObject as MediaStream | null;
    stream?.getTracks().forEach((track) => track.stop());
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraActive(false);
    setLiveStatus('Webcam pausada');
  };

  const startCamera = async () => {
    setCameraError(null);
    // Pede antes do primeiro await: o Firefox só aceita o pedido dentro do clique do usuário
    if (alertModeRef.current === 'popup') {
      void requestNotificationPermission();
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: false,
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      setCameraActive(true);
      setLiveStatus(
        calibrationRef.current ? 'Monitorando postura' : 'Pronto para calibrar',
      );
    } catch {
      setCameraError(
        'Não foi possível acessar a webcam. Verifique as permissões do navegador.',
      );
      setCameraActive(false);
    }
  };

  const startCalibration = () => {
    if (!cameraActive) {
      setCalibMessage('Ligue a webcam antes de iniciar a calibração.');
      return;
    }
    if (calibMode === 'completa') {
      saveRoutineContext(routineContext);
    }
    const durationMs = calibMode === 'rapida' ? 2000 : 5000;
    const minSamples = calibMode === 'rapida' ? 6 : 12;
    setCalibMessage(null);
    setCalibProgress(0);
    collectorRef.current = new CalibrationCollector(durationMs, minSamples);
    collectorRef.current.start(performance.now(), activeProfile);
    calibratingRef.current = true;
    setIsCalibrating(true);
    setActiveTab('calibrar');
  };

  const startQuickCalibration = () => {
    if (!cameraActive) return;
    setCalibMessage(null);
    setCalibProgress(0);
    collectorRef.current = new CalibrationCollector(2000, 6);
    collectorRef.current.start(performance.now(), activeProfile);
    calibratingRef.current = true;
    setIsCalibrating(true);
  };

  // Preloading + inicialização do MediaPipe PoseLandmarker
  useEffect(() => {
    let cancelled = false;

    async function initMediaPipe() {
      try {
        const assets = await resolveMediaPipeAssets();
        if (!cancelled) {
          setMediaPipeAssets(assets);
        }
        const vision = await FilesetResolver.forVisionTasks(assets.wasmUrl);
        let landmarker: PoseLandmarker;
        try {
          landmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: assets.modelUrl, delegate: 'GPU' },
            runningMode: 'VIDEO',
            numPoses: 1,
          });
        } catch {
          landmarker = await PoseLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: assets.modelUrl, delegate: 'CPU' },
            runningMode: 'VIDEO',
            numPoses: 1,
          });
        }
        if (!cancelled) {
          landmarkerRef.current = landmarker;
          setModelReady(true);
        }
      } catch {
        if (!cancelled) setModelReady(false);
      } finally {
        if (!cancelled) setIsPreloading(false);
      }
    }

    const fallbackTimer = window.setTimeout(() => {
      if (!cancelled) setIsPreloading(false);
    }, 2200);

    initMediaPipe();

    return () => {
      cancelled = true;
      window.clearTimeout(fallbackTimer);
      landmarkerRef.current?.close();
      stopCamera();
    };
  }, []);

  // Loop de inferência e desenho dos landmarks (~10 FPS)
  useEffect(() => {
    if (!cameraActive || !modelReady) return;

    let lastVideoTime = -1;
    const intervalId = window.setInterval(() => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const landmarker = landmarkerRef.current;
      if (!video || !canvas || !landmarker || video.readyState < 2) return;
      if (video.currentTime === lastVideoTime) return;
      lastVideoTime = video.currentTime;

      if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
        canvas.width = video.videoWidth || 640;
        canvas.height = video.videoHeight || 480;
      }

      const result = landmarker.detectForVideo(video, performance.now());
      const landmarks = (result.landmarks?.[0] as LandmarkPoint[] | undefined) ?? null;
      const features = extractFeatures(landmarks ?? undefined);

      if (calibratingRef.current) {
        const step = collectorRef.current.addSample(features);
        setCalibProgress(Math.round(step.progress * 100));
        if (step.done) {
          calibratingRef.current = false;
          setIsCalibrating(false);
          const finalized = collectorRef.current.finalize();
          if (finalized.ok) {
            const profileKey = finalized.calibration.profileId ?? activeProfile;
            setCalibrationProfiles((prev) => {
              const updated: CalibrationProfilesMap = {
                ...prev,
                [profileKey]: finalized.calibration,
              };
              localStorage.setItem(
                CALIBRATION_PROFILES_STORAGE_KEY,
                JSON.stringify(updated),
              );
              return updated;
            });
            if (profileKey === 'notebook') {
              localStorage.setItem(
                CALIBRATION_STORAGE_KEY,
                JSON.stringify(finalized.calibration),
              );
            }
            setCalibration(finalized.calibration);
            setCalibMessage(
              `Calibração concluída para ${CALIBRATION_PROFILES[profileKey].label}! Iniciando monitoramento.`,
            );
            setActiveTab('monitor');
          } else {
            setCalibMessage(finalized.reason);
          }
        }
      }

      lastConfidenceRef.current = features.avgConfidence;
      setAuditAvgConfidence(features.avgConfidence);
      setAuditLandmarks(features.snapshotLandmarks ?? null);
      const nowEpochMs = Date.now();
      let currentAlerts: DeviationType[] = [];

      if (guidedBreakActiveRef.current) {
        // pausaEngine ativo: ignora alertas posturais para não conflitar com os marcos da pausa
        setActiveAlerts([]);
        setProlongedAbsence(false);
        setBadPostureSeconds(0);
        badPostureStartRef.current = null;
        prevAlarmSoundKeyRef.current = null;
        setLiveStatus('Pausa ativa em andamento');

        if (!guidedBreakCompletedRef.current) {
          const currentIdx = guidedBreakStepIdxRef.current;
          const milestone = GUIDED_BREAK_MILESTONES[currentIdx];
          if (milestone) {
            const alertsCountForReturn =
              milestone.id === 'return_posture'
                ? comparatorRef.current.evaluate(features).activeAlerts.length
                : 0;
            const matched = evaluateGuidedMilestone(
              milestone.id,
              landmarks ?? undefined,
              features.avgConfidence,
              alertsCountForReturn,
            );
            if (matched) {
              if (guidedBreakHoldStartRef.current === null) {
                guidedBreakHoldStartRef.current = nowEpochMs;
              }
              const heldMs = nowEpochMs - guidedBreakHoldStartRef.current;
              const pct = Math.min(100, Math.round((heldMs / GUIDED_BREAK_HOLD_MS) * 100));
              setGuidedBreakStepProgress(pct);
              if (heldMs >= GUIDED_BREAK_HOLD_MS) {
                guidedBreakHoldStartRef.current = null;
                setGuidedBreakStepProgress(0);
                if (currentIdx + 1 < GUIDED_BREAK_MILESTONES.length) {
                  const nextIdx = currentIdx + 1;
                  guidedBreakStepIdxRef.current = nextIdx;
                  setGuidedBreakStepIdx(nextIdx);
                } else {
                  guidedBreakCompletedRef.current = true;
                  setGuidedBreakCompleted(true);
                  if (soundEnabledRef.current) {
                    playBreakCompleteChime();
                  }
                }
              }
            } else {
              guidedBreakHoldStartRef.current = null;
              setGuidedBreakStepProgress(0);
            }
          }
        }
      } else {
        const evaluation = comparatorRef.current.evaluate(features);
        setAuditLatencyMs(evaluation.evaluationLatencyMs);
        currentAlerts = evaluation.activeAlerts;
        const activeSet = new Set<KnowledgeCardType>(evaluation.activeAlerts);
        if (evaluation.prolongedAbsence) {
          activeSet.add('PROLONGED_ABSENCE');
        }
        for (const key of Object.keys(alertSinceRef.current) as KnowledgeCardType[]) {
          if (!activeSet.has(key)) {
            delete alertSinceRef.current[key];
          }
        }
        for (const key of activeSet) {
          if (alertSinceRef.current[key] === undefined) {
            alertSinceRef.current[key] = nowEpochMs;
          }
        }

        // Notificação do sistema para desvio persistente com a aba oculta (RF08)
        const topDeviation = evaluation.activeAlerts[0] ?? null;
        if (
          topDeviation &&
          shouldNotifyDeviation({
            alertMode: alertModeRef.current,
            notificationsEnabled: notificationsEnabledRef.current,
            permission: getNotificationPermission(),
            label: topDeviation,
            persistedMs: nowEpochMs - (alertSinceRef.current[topDeviation] ?? nowEpochMs),
            lastNotifiedAtMs: lastNotifiedRef.current[topDeviation],
            pageHidden: document.hidden,
            nowMs: nowEpochMs,
            minPersistenceMs: POPUP_SYSTEM_NOTIFY_PERSISTENCE_MS,
          })
        ) {
          dispatchSystemNotification(topDeviation, nowEpochMs);
        }

        setActiveAlerts(evaluation.activeAlerts);
        const isAbsentNow = Boolean(evaluation.prolongedAbsence);
        setProlongedAbsence(isAbsentNow);
        if (isAbsentNow) {
          if (absenceStartedAtRef.current === null) {
            absenceStartedAtRef.current = nowEpochMs;
          }
          const nextAbsenceSec = Math.max(
            1,
            Math.floor((nowEpochMs - absenceStartedAtRef.current) / 1000),
          );
          setAbsenceSeconds((prev) => (prev === nextAbsenceSec ? prev : nextAbsenceSec));
          if (!autoBreakCountedRef.current) {
            autoBreakCountedRef.current = true;
            completedBreaksRef.current += 1;
            setCompletedBreaks(completedBreaksRef.current);
            setActiveSeatedSeconds(0);
            activeSeatedSecondsRef.current = 0;
            setBreakSnoozeSeconds(0);
            breakSnoozeSecondsRef.current = 0;
            lastBreakNotifiedRef.current = undefined;
          }
        } else {
          autoBreakCountedRef.current = false;
          absenceStartedAtRef.current = null;
          setAbsenceSeconds((prev) => (prev === 0 ? prev : 0));
        }

        if (topDeviation && topDeviation !== prevAlarmSoundKeyRef.current) {
          prevAlarmSoundKeyRef.current = topDeviation;
          if (soundEnabledRef.current) {
            playAlarmSound();
          }
        } else if (!topDeviation) {
          prevAlarmSoundKeyRef.current = null;
        }

        // Contabiliza métricas por tipo de desvio para o Dashboard e Histórico (RF17/RF18)
        if (features.valid && calibrationRef.current && !evaluation.prolongedAbsence) {
          validFramesRef.current += 1;
          if (evaluation.activeAlerts.length === 0) {
            adequateFramesRef.current += 1;
          }
          let countChanged = false;
          for (const deviationType of evaluation.activeAlerts) {
            if (!prevActiveAlertsRef.current.has(deviationType)) {
              sessionDeviationsRef.current[deviationType].count += 1;
              sessionAlertsCountRef.current += 1;
              countChanged = true;
            }
            sessionDeviationsRef.current[deviationType].totalDurationMs += 100;
          }
          prevActiveAlertsRef.current = new Set(evaluation.activeAlerts);
          if (countChanged) {
            setCurrentAlertsCount(sessionAlertsCountRef.current);
            setCurrentDeviations(cloneDeviationBreakdown(sessionDeviationsRef.current));
          }
        } else {
          prevActiveAlertsRef.current = new Set();
        }
        if ('measuredValues' in evaluation && evaluation.measuredValues) {
          measuredRef.current = evaluation.measuredValues;
          setMeasured(evaluation.measuredValues);
        }
        if ('ratios' in evaluation && evaluation.ratios) {
          ratiosRef.current = evaluation.ratios;
          setRatios(evaluation.ratios);
          const hasAnyDeviation =
            evaluation.activeAlerts.length > 0 ||
            Object.values(evaluation.ratios).some((r) => r >= 1);
          if (hasAnyDeviation && calibrationRef.current && !evaluation.prolongedAbsence) {
            if (badPostureStartRef.current === null) {
              badPostureStartRef.current = nowEpochMs;
            }
            const nextSec = Math.max(1, Math.floor((nowEpochMs - badPostureStartRef.current) / 1000));
            setBadPostureSeconds((prev) => (prev === nextSec ? prev : nextSec));
          } else {
            badPostureStartRef.current = null;
            setBadPostureSeconds((prev) => (prev === 0 ? prev : 0));
          }
        }
        if (evaluation.prolongedAbsence) {
          setLiveStatus('Ausência prolongada — Pausa contabilizada');
        } else if (!features.valid) {
          setLiveStatus('Confiança baixa — centralize rosto e ombros');
        } else if (!calibrationRef.current) {
          setLiveStatus('Landmarks detectados · Calibragem pendente');
        } else if (evaluation.activeAlerts.length > 0) {
          setLiveStatus('Desvio persistente identificado');
        } else {
          setLiveStatus('Postura adequada');
        }
      }

      const ctx = canvas.getContext('2d');
      if (ctx) {
        if (showOverlayRef.current) {
          drawPoseOverlay(
            ctx,
            canvas.width,
            canvas.height,
            landmarks,
            calibrationRef.current,
            currentAlerts.length > 0,
          );
        } else {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
      }

      // Atualiza o canvas espelhado usado pelo modo Miniatura (Picture-in-Picture)
      const pipCanvas = pipCanvasRef.current;
      if (pipCanvas) {
        if (pipCanvas.width !== canvas.width || pipCanvas.height !== canvas.height) {
          pipCanvas.width = canvas.width;
          pipCanvas.height = canvas.height;
        }
        const pctx = pipCanvas.getContext('2d');
        if (pctx) {
          pctx.save();
          pctx.scale(-1, 1);
          pctx.drawImage(video, -pipCanvas.width, 0, pipCanvas.width, pipCanvas.height);
          pctx.restore();

          if (showOverlayRef.current) {
            pctx.save();
            pctx.scale(-1, 1);
            pctx.drawImage(canvas, -pipCanvas.width, 0, pipCanvas.width, pipCanvas.height);
            pctx.restore();
          }

          if (currentAlerts.length > 0) {
            const topAlert = currentAlerts[0];
            pctx.save();
            pctx.strokeStyle = '#EF4444';
            pctx.lineWidth = 14;
            pctx.strokeRect(7, 7, pipCanvas.width - 14, pipCanvas.height - 14);

            const memeImg = memeImgsRef.current[topAlert];
            if (memeImg && memeImg.complete && memeImg.naturalWidth > 0) {
              const boxSize = Math.min(130, Math.round(pipCanvas.width * 0.24));
              const pad = 18;
              pctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
              pctx.fillRect(pad, pad, boxSize, boxSize);
              pctx.drawImage(memeImg, pad + 4, pad + 4, boxSize - 8, boxSize - 8);
              pctx.strokeStyle = '#EF4444';
              pctx.lineWidth = 3;
              pctx.strokeRect(pad, pad, boxSize, boxSize);
            }
            pctx.restore();
          }
        }
      }
    }, 100);

    return () => window.clearInterval(intervalId);
  }, [cameraActive, modelReady]);

  const primaryAlertType: KnowledgeCardType | null = prolongedAbsence
    ? 'PROLONGED_ABSENCE'
    : activeAlerts[0] ?? null;

  useEffect(() => {
    if (primaryAlertType !== prevAlertTypeRef.current) {
      prevAlertTypeRef.current = primaryAlertType;
      setFeedbackNotice(null);
      setRagRecommendation(null);
      setRagSourceStatus('local_card');
      activeEventIdRef.current = primaryAlertType ? generateEventId() : null;
    }

    if (!ragAlertsEnabled || !primaryAlertType) {
      return;
    }

    const controller = new AbortController();
    let disposed = false;

    const maybeFetchRecommendation = async () => {
      const nowMs = Date.now();
      const startedAt = alertSinceRef.current[primaryAlertType] ?? nowMs;
      const persistedMs = Math.max(0, nowMs - startedAt);
      const shouldFetch = shouldRequestRecommendation({
        ragAlertsEnabled,
        label: primaryAlertType,
        persistedMs,
        lastRequestedAtMs: lastRagRequestRef.current[primaryAlertType],
        inFlight: ragInFlightRef.current,
        nowMs,
        minPersistenceMs: RAG_PERSISTENCE_MS,
        cooldownMs: RAG_COOLDOWN_MS,
      });
      if (!shouldFetch) return;

      ragInFlightRef.current = true;
      lastRagRequestRef.current[primaryAlertType] = nowMs;
      setRagSourceStatus('loading');

      const event = buildPostureEvent({
        eventId: activeEventIdRef.current ?? generateEventId(),
        label: primaryAlertType,
        landmarksConfidence: lastConfidenceRef.current || 0.8,
        durationMinutes: persistedMs / 60_000,
        measured: measuredRef.current,
        ratioConfidence:
          primaryAlertType === 'PROLONGED_ABSENCE'
            ? undefined
            : ratiosRef.current?.[primaryAlertType],
        cameraMode: 'frontal',
      });
      event.user_context = buildRoutineContextSummary(routineContext);
      activeEventIdRef.current = event.event_id;

      try {
        const resp = await fetchRecommendation(event, { signal: controller.signal });
        if (disposed) return;
        if (isUsableOnlineRecommendation(resp)) {
          setRagRecommendation(resp);
          setRagSourceStatus('online_rag');
        } else {
          setRagRecommendation(null);
          setRagSourceStatus('offline_fallback');
        }
      } catch (err) {
        if (disposed) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setRagRecommendation(null);
        setRagSourceStatus('offline_fallback');
      } finally {
        ragInFlightRef.current = false;
      }
    };

    void maybeFetchRecommendation();
    const timerId = window.setInterval(() => {
      void maybeFetchRecommendation();
    }, 1000);

    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(timerId);
    };
  }, [ragAlertsEnabled, primaryAlertType]);

  const handleAlertFeedback = async (feedbackType: FeedbackType) => {
    const updatedFactor = comparatorRef.current.applyFeedback(
      mapFeedbackTypeToLocal(feedbackType),
    );
    setToleranceFactor(updatedFactor);
    const eventId = activeEventIdRef.current ?? generateEventId();
    activeEventIdRef.current = eventId;
    const feedbackEntry: SessionFeedbackEntry = {
      id: generateEventId(),
      timestamp: new Date().toISOString(),
      type: feedbackType,
      deviationType: primaryAlertType ?? 'FORWARD_HEAD',
    };
    sessionFeedbacksRef.current = [feedbackEntry, ...sessionFeedbacksRef.current].slice(0, 50);
    setCurrentFeedbacks(sessionFeedbacksRef.current);
    try {
      await submitFeedback({ event_id: eventId, feedback_type: feedbackType });
      setFeedbackNotice({
        type: feedbackType,
        synced: true,
        toleranceFactor: updatedFactor,
      });
    } catch {
      setFeedbackNotice({
        type: feedbackType,
        synced: false,
        toleranceFactor: updatedFactor,
      });
    }
  };

  if (isPreloading) {
    return (
      <div className="preload-screen">
        <div className="preload-card">
          <img src={ergoGif} alt="Carregando ErgoAI" className="preload-gif" />
          <h2>Preparando monitoramento local...</h2>
          <p>
            Carregando modelo MediaPipe PoseLandmarker e ambiente 100% privado no seu
            navegador.
          </p>
          <div className="preload-track" aria-hidden="true">
            <div className="preload-fill" />
          </div>
        </div>
      </div>
    );
  }

  const primaryCard = prolongedAbsence
    ? KNOWLEDGE_CARDS.PROLONGED_ABSENCE
    : activeAlerts[0]
      ? KNOWLEDGE_CARDS[activeAlerts[0]]
      : null;

  const secondsUntilNextBreak = getSecondsUntilNextBreak(
    activeSeatedSeconds,
    breakIntervalMinutes,
    breakSnoozeSeconds,
  );
  const breakDue = isBreakDue(
    activeSeatedSeconds,
    breakIntervalMinutes,
    breakSnoozeSeconds,
  );
  const offlineAssetStatus = mediaPipeAssets?.offlineReady
    ? 'Offline Pronto (MediaPipe Local)'
    : 'Service Worker Ativo (RNF12)';
  const topPopupDeviation = getActiveTopPopupDeviation({
    alertMode,
    ragAlertsEnabled,
    activeAlerts,
    dismissedDeviations: dismissedPopupDeviations,
    prolongedAbsence,
  });
  const topPopupUseOnlineRag =
    topPopupDeviation !== null &&
    topPopupDeviation === activeAlerts[0] &&
    ragSourceStatus === 'online_rag' &&
    Boolean(ragRecommendation);

  return (
    <div className="monitor-workspace">
      <header className="monitor-topbar">
        <div className="monitor-topbar-left">
          <button
            type="button"
            className="monitor-flat-btn"
            onClick={() => {
              stopCamera();
              onBack();
            }}
          >
            ← Voltar
          </button>
        </div>

        <div className="monitor-segmented">
          <button
            type="button"
            className={`monitor-seg-btn ${activeTab === 'calibrar' ? 'active' : ''}`}
            onClick={() => setActiveTab('calibrar')}
          >
            1. Calibrar
          </button>
          <button
            type="button"
            className={`monitor-seg-btn ${activeTab === 'monitor' ? 'active' : ''}`}
            onClick={() => setActiveTab('monitor')}
          >
            2. Monitorar
          </button>
          <button
            type="button"
            className={`monitor-seg-btn ${activeTab === 'chat' ? 'active' : ''}`}
            onClick={() => setActiveTab('chat')}
          >
            3. Chat RAG
          </button>
          <button
            type="button"
            className={`monitor-seg-btn ${activeTab === 'dashboard' ? 'active' : ''}`}
            onClick={() => setActiveTab('dashboard')}
          >
            4. Dashboard
          </button>
          <button
            type="button"
            className={`monitor-seg-btn ${activeTab === 'break' ? 'active' : ''} ${breakDue ? 'has-due' : ''}`}
            onClick={() => {
              setAutoStartBreak(false);
              setActiveTab('break');
            }}
          >
            5. Pausa Ativa{breakDue ? ' · Agora' : ''}
          </button>
          {auditModeEnabled && (
            <button
              type="button"
              className={`monitor-seg-btn ${activeTab === 'audit' ? 'active' : ''}`}
              onClick={() => setActiveTab('audit')}
            >
              6. Auditoria
            </button>
          )}
        </div>

        <div className="monitor-topbar-right">
          <div className={`monitor-status-pill ${cameraActive ? 'online' : ''}`}>
            <i className="dot-status" />
            <span>{cameraActive ? liveStatus : 'Aguardando webcam'}</span>
          </div>

          <div className="settings-anchor">
            <button
              type="button"
              className={`monitor-flat-btn ${settingsOpen ? 'active' : ''}`}
              onClick={() => setSettingsOpen((v) => !v)}
              aria-expanded={settingsOpen}
            >
              ⚙ Configurações
            </button>
          </div>
        </div>
      </header>

      {settingsOpen && (
        <div
          className="settings-modal-backdrop"
          role="presentation"
          onClick={() => setSettingsOpen(false)}
        >
          <div
            className="settings-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Configurações do sistema"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="settings-modal-header">
              <div>
                <h2>Configurações do ErgoAI</h2>
                <p>Ajuste monitor, sons de alarme e parâmetros internos do motor postural.</p>
              </div>
              <button
                type="button"
                className="monitor-flat-btn"
                onClick={() => setSettingsOpen(false)}
              >
                ✕ Fechar
              </button>
            </div>

            <div className="settings-modal-body">
              <section className="settings-section">
                <h3>1. Perfil de Monitor</h3>
                <div className="profile-switch-list">
                  {(Object.keys(CALIBRATION_PROFILES) as CalibrationProfileId[]).map(
                    (profId) => {
                      const prof = CALIBRATION_PROFILES[profId];
                      const isCalibrated = Boolean(calibrationProfiles[profId]);
                      return (
                        <button
                          key={profId}
                          type="button"
                          className={`profile-switch-btn ${activeProfile === profId ? 'active' : ''}`}
                          onClick={() => setActiveProfile(profId)}
                        >
                          <span>{prof.label}</span>
                          <small>{isCalibrated ? 'Calibrado' : 'Pendente'}</small>
                        </button>
                      );
                    },
                  )}
                </div>
              </section>

              <section className="settings-section">
                <SetupPhotoDialog />
              </section>

              <section className="settings-section">
                <div className="settings-toggle-row">
                  <div>
                    <h3>2. Som dos Alarmes</h3>
                    <small>Toca um áudio quando um desvio postural é confirmado.</small>
                  </div>
                  <button
                    type="button"
                    className={`control-btn ${soundEnabled ? 'control-btn-points active' : ''}`}
                    onClick={() => setSoundEnabled((v) => !v)}
                  >
                    {soundEnabled ? 'Som: ATIVADO' : 'Som: DESATIVADO'}
                  </button>
                </div>

                <div className="sound-grid">
                  {ALARM_SOUNDS.map((sound) => (
                    <button
                      key={sound.id}
                      type="button"
                      className={`sound-option-btn ${selectedSoundId === sound.id ? 'active' : ''}`}
                      onClick={() => setSelectedSoundId(sound.id)}
                      disabled={!soundEnabled}
                    >
                      <span>{sound.label}</span>
                    </button>
                  ))}
                </div>

                <div className="settings-range-row">
                  <label htmlFor="alarmVolumeRange">
                    Volume: <strong>{Math.round(soundVolume * 100)}%</strong>
                  </label>
                  <input
                    id="alarmVolumeRange"
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(soundVolume * 100)}
                    disabled={!soundEnabled}
                    onChange={(e) => setSoundVolume(Number(e.target.value) / 100)}
                  />
                  <button
                    type="button"
                    className="btn-ink btn-white monitor-back-btn"
                    onClick={() => playAlarmSound(selectedSoundId, soundVolume)}
                    disabled={!soundEnabled}
                  >
                    ▶ Testar som
                  </button>
                </div>
              </section>

              <section className="settings-section">
                <h3>3. Parâmetros Internos do Sistema</h3>
                <div className="settings-internal-grid">
                  <div className="settings-range-card">
                    <label htmlFor="persistenceRange">
                      Persistência para alertar: <strong>{persistenceSeconds}s</strong>
                    </label>
                    <input
                      id="persistenceRange"
                      type="range"
                      min={2}
                      max={10}
                      step={1}
                      value={persistenceSeconds}
                      onChange={(e) => setPersistenceSeconds(Number(e.target.value))}
                    />
                  </div>

                  <div className="settings-range-card">
                    <label htmlFor="recoveryRange">
                      Tempo para limpar alerta: <strong>{recoverySeconds}s</strong>
                    </label>
                    <input
                      id="recoveryRange"
                      type="range"
                      min={1}
                      max={10}
                      step={1}
                      value={recoverySeconds}
                      onChange={(e) => setRecoverySeconds(Number(e.target.value))}
                    />
                  </div>

                  <div className="settings-range-card">
                    <label htmlFor="toleranceRange">
                      Tolerância postural: <strong>{toleranceFactor.toFixed(2)}x</strong>
                    </label>
                    <input
                      id="toleranceRange"
                      type="range"
                      min={0.75}
                      max={1.6}
                      step={0.05}
                      value={toleranceFactor}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        const clamped = Math.max(0.75, Math.min(1.6, Number(val.toFixed(2))));
                        comparatorRef.current.setToleranceFactor(clamped);
                        setToleranceFactor(clamped);
                      }}
                    />
                  </div>

                  <div className="settings-range-card">
                    <label htmlFor="breakSelect">
                      Intervalo de pausa ativa: <strong>{breakIntervalMinutes} min</strong>
                    </label>
                    <select
                      id="breakSelect"
                      className="settings-select"
                      value={breakIntervalMinutes}
                      onChange={(e) => handleChangeBreakInterval(Number(e.target.value))}
                    >
                      <option value={15}>15 minutos</option>
                      <option value={25}>25 minutos</option>
                      <option value={45}>45 minutos</option>
                      <option value={60}>60 minutos</option>
                    </select>
                  </div>
                </div>

                <div className="motor-status-list" style={{ marginTop: '0.75rem' }}>
                  <div className="motor-status-row">
                    <span>Visão</span>
                    <strong>{modelReady ? 'MediaPipe OK' : 'Carregando IA'}</strong>
                  </div>
                  <div className="motor-status-row">
                    <span>Referência</span>
                    <strong>
                      {calibration
                        ? activeProfile === 'notebook'
                          ? 'Notebook ✓'
                          : 'Monitor Ext. ✓'
                        : 'Sem referência'}
                    </strong>
                  </div>
                  <div className="motor-status-row">
                    <span>Execução</span>
                    <strong>
                      {isOffline
                        ? 'Offline (RNF12)'
                        : mediaPipeAssets?.offlineReady
                          ? 'Assets Locais'
                          : '100% Local'}
                    </strong>
                  </div>
                </div>

                <div className="settings-toggle-row" style={{ marginTop: '0.75rem' }}>
                  <div>
                    <strong style={{ fontSize: '0.86rem' }}>Aba de Auditoria técnica (RF19)</strong>
                    <small style={{ display: 'block', color: 'var(--text-muted)' }}>
                      Exibe a aba 6. Auditoria para inspecionar métricas e evidências do motor.
                    </small>
                  </div>
                  <button
                    type="button"
                    className={`active-break-pill ${auditModeEnabled ? 'active' : ''}`}
                    aria-pressed={auditModeEnabled}
                    onClick={() => {
                      setAuditModeEnabled((prev) => {
                        const next = !prev;
                        try {
                          localStorage.setItem('ergoai_audit_mode_enabled_v1', String(next));
                        } catch {
                          // Ignora
                        }
                        if (!next && activeTab === 'audit') {
                          setActiveTab('monitor');
                        }
                        return next;
                      });
                    }}
                  >
                    {auditModeEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-toggle-row">
                  <div>
                    <h3>4. Avisos ao Sair da Tela</h3>
                    <small>Ativa miniatura PiP ou notificação quando você muda de aba.</small>
                  </div>
                  <button
                    type="button"
                    className={`control-btn ${awayAlertsEnabled ? 'control-btn-points active' : ''}`}
                    onClick={() => {
                      setAwayAlertsEnabled((v) => {
                        const next = !v;
                        setNotificationsEnabled(next);
                        return next;
                      });
                    }}
                  >
                    {awayAlertsEnabled ? 'Ativado' : 'Desativado'}
                  </button>
                </div>

                <div className="sound-grid">
                  <button
                    type="button"
                    className={`sound-option-btn ${alertMode === 'pip' ? 'active' : ''}`}
                    disabled={!awayAlertsEnabled}
                    onClick={() => handleChangeAlertMode('pip')}
                  >
                    Miniatura flutuante (PiP)
                  </button>
                  <button
                    type="button"
                    className={`sound-option-btn ${alertMode === 'popup' ? 'active' : ''}`}
                    disabled={!awayAlertsEnabled}
                    onClick={() => handleChangeAlertMode('popup')}
                  >
                    Notificação do Sistema
                  </button>
                </div>

                {awayAlertsEnabled && (
                  <div className="settings-range-row">
                    {alertMode === 'pip' ? (
                      <button
                        type="button"
                        className="btn-ink btn-white monitor-back-btn"
                        disabled={!cameraActive}
                        onClick={() => void togglePiP(true)}
                      >
                        {isPiPActive ? 'Fechar Miniatura' : 'Testar Miniatura (PiP)'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn-ink btn-white monitor-back-btn"
                        onClick={() => void requestNotificationPermission()}
                      >
                        {notificationPermission === 'granted'
                          ? 'Notificações liberadas ✓'
                          : 'Permitir aviso no PC'}
                      </button>
                    )}
                    {pipNotice && <small style={{ color: 'var(--coral)' }}>{pipNotice}</small>}
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      )}

      <main
        className={`monitor-layout ${activeTab !== 'calibrar' && (ragSidebarOpen || (activeTab === 'monitor' && breakSidebarOpen)) ? 'with-right-sidebar' : 'no-right-sidebar'}`}
      >
        {/* Centro: Coordenadas acima do vídeo + Câmera + Controles abaixo */}

        {/* Centro: Vídeo + Controles logo abaixo (ou Chat RAG / Dashboard / Pausa Ativa mantendo vídeo montado) */}
        <section className="monitor-center-stage">
          {!browserCompat.supported && (
            <div className="active-break-banner" role="alert">
              <div>
                <strong>Compatibilidade do navegador (RNF05):</strong>{' '}
                <span>
                  {browserCompat.summary}. {browserCompat.guidance[0] ?? ''}
                </span>
              </div>
            </div>
          )}
          {breakDue && activeTab !== 'break' && (
            <div className="active-break-banner" role="status">
              <div>
                <strong>Hora da pausa ativa!</strong>{' '}
                <span>
                  Você atingiu {breakIntervalMinutes} min contínuos em frente à tela (RF21).
                </span>
              </div>
              <div className="active-break-banner-actions">
                <button
                  type="button"
                  className="btn-ink btn-primary"
                  onClick={() => startGuidedBreak(DEFAULT_BREAK_DURATION_MINUTES)}
                >
                  Iniciar Pausa Guiada (2–5 min)
                </button>
                <button
                  type="button"
                  className="btn-ink btn-white"
                  onClick={() => setBreakSnoozeSeconds((s) => s + BREAK_SNOOZE_MINUTES * 60)}
                >
                  Adiar {BREAK_SNOOZE_MINUTES} min
                </button>
              </div>
            </div>
          )}

          {activeTab === 'chat' && <ErgonomicsChatPanel />}

          {activeTab === 'dashboard' && (
            <SessionDashboardPanel
              cameraActive={cameraActive}
              liveStatus={liveStatus}
              currentDurationSeconds={currentDurationSeconds}
              secondsUntilNextBreak={secondsUntilNextBreak}
              breakIntervalMinutes={breakIntervalMinutes}
              onChangeBreakInterval={handleChangeBreakInterval}
              onOpenActiveBreak={() => {
                setAutoStartBreak(true);
                setActiveTab('break');
              }}
              currentPostureScore={currentPostureScore}
              currentAlertsCount={currentAlertsCount}
              currentCompletedBreaks={completedBreaks}
              currentDeviations={currentDeviations}
              currentFeedbacks={currentFeedbacks}
              history={sessionHistory}
              onClearHistory={handleClearHistory}
              isOffline={isOffline}
              offlineAssetStatus={offlineAssetStatus}
            />
          )}

          {activeTab === 'break' && (
            <ActiveBreakPanel
              activeSeatedSeconds={activeSeatedSeconds}
              secondsUntilNextBreak={secondsUntilNextBreak}
              breakIntervalMinutes={breakIntervalMinutes}
              completedBreaksCount={completedBreaks}
              autoStart={autoStartBreak}
              onChangeBreakInterval={handleChangeBreakInterval}
              onComplete={handleCompleteActiveBreak}
              onBackToMonitor={() => setActiveTab('monitor')}
            />
          )}

          {activeTab === 'audit' && (
            <AuditModePanel
              cameraActive={cameraActive}
              liveStatus={liveStatus}
              activeProfile={activeProfile}
              toleranceFactor={toleranceFactor}
              avgConfidence={auditAvgConfidence}
              evaluationLatencyMs={auditLatencyMs}
              activeAlerts={activeAlerts}
              prolongedAbsence={prolongedAbsence}
              measured={measured}
              ratios={ratios}
              snapshotLandmarks={auditLandmarks}
              ragRecommendation={ragRecommendation}
              ragSourceStatus={ragSourceStatus}
            />
          )}

          {(activeTab === 'calibrar' || activeTab === 'monitor') && (
            <div className="coords-top-strip" aria-label="Coordenadas ao vivo">
              <div className={`coord-pill level-${getMetricLevel(ratios?.FORWARD_HEAD)}`}>
                <span>Pescoço</span>
                <strong>
                  {measured ? `${measured.FORWARD_HEAD.toFixed(1)}%` : '--%'}
                </strong>
              </div>
              <div className={`coord-pill level-${getMetricLevel(ratios?.TOO_CLOSE)}`}>
                <span>Distância</span>
                <strong>
                  {measured ? `${measured.TOO_CLOSE.toFixed(1)}%` : '--%'}
                </strong>
              </div>
              <div className={`coord-pill level-${getMetricLevel(ratios?.SHOULDER_TILT)}`}>
                <span>Ombros</span>
                <strong>
                  {measured ? `${measured.SHOULDER_TILT.toFixed(1)}%` : '--%'}
                </strong>
              </div>
              <div className={`coord-pill level-${getMetricLevel(ratios?.HEAD_TILT)}`}>
                <span>Rosto</span>
                <strong>
                  {measured ? `${measured.HEAD_TILT.toFixed(1)}°` : '--°'}
                </strong>
              </div>
              <div className={`coord-pill level-${getMetricLevel(ratios?.ELEVATED_SHOULDERS)}`}>
                <span>Trapézio</span>
                <strong>
                  {measured ? `${measured.ELEVATED_SHOULDERS.toFixed(1)}%` : '--%'}
                </strong>
              </div>
              <div className={`coord-pill level-${getMetricLevel(ratios?.TRUNK_ROTATION)}`}>
                <span>Tronco</span>
                <strong>
                  {measured ? `${measured.TRUNK_ROTATION.toFixed(1)}%` : '--%'}
                </strong>
              </div>
            </div>
          )}

          <div
            className={`monitor-stage-grid ${activeTab === 'calibrar' ? 'split-1x2' : ''}`}
            style={
              activeTab === 'chat' ||
              activeTab === 'dashboard' ||
              activeTab === 'break' ||
              activeTab === 'audit'
                ? { display: 'none' }
                : undefined
            }
          >
            <div
              className={`monitor-video-frame ${
                cameraActive &&
                activeTab === 'monitor' &&
                !guidedBreakActive &&
                (activeAlerts.length > 0 || badPostureSeconds > 0)
                  ? 'is-bad-posture'
                  : ''
              } ${activeTab === 'monitor' && guidedBreakActive ? 'guided-break-mode' : ''}`}
            >
              <video ref={videoRef} autoPlay playsInline muted className="monitor-video" />
              <canvas ref={canvasRef} className="monitor-canvas" />

              {activeTab === 'monitor' && guidedBreakActive && (() => {
                const currentMilestone = GUIDED_BREAK_MILESTONES[guidedBreakStepIdx];
                return (
                  <div className="guided-break-overlay" role="region" aria-label="Pausa ativa guiada pela câmera">
                    <div className="guided-break-topbar">
                      <div className="guided-break-title-group">
                        <span className="guided-break-pill">Pausa Ativa</span>
                        <strong className="guided-break-timer">
                          {formatCountdown(guidedBreakRemainingSeconds)}
                        </strong>
                      </div>
                      <div className="guided-break-durations">
                        {BREAK_DURATION_OPTIONS_MINUTES.map((mins) => (
                          <button
                            key={mins}
                            type="button"
                            className={`guided-break-dur-btn ${guidedBreakDurationMinutes === mins ? 'active' : ''}`}
                            onClick={() => {
                              setGuidedBreakDurationMinutes(mins);
                              setGuidedBreakRemainingSeconds(mins * 60);
                            }}
                          >
                            {mins}m
                          </button>
                        ))}
                        <button
                          type="button"
                          className="guided-break-cancel-btn"
                          onClick={() => setGuidedBreakActive(false)}
                        >
                          ✕ Sair
                        </button>
                      </div>
                    </div>

                    <div className="guided-break-hero" aria-live="polite">
                      <span className="guided-break-hero-title">EM PAUSA</span>
                      <p className="guided-break-hero-sub">
                        {guidedBreakCompleted
                          ? 'Todos os marcos cumpridos! Você já pode concluir a pausa.'
                          : 'Cumpra os marcos abaixo na câmera para concluir sua pausa mais rápido.'}
                      </p>
                    </div>

                    <div className="guided-break-bottom-dock">
                      <div className="guided-break-milestones-row">
                        {GUIDED_BREAK_MILESTONES.map((m, idx) => {
                          const isDone = guidedBreakCompleted || idx < guidedBreakStepIdx;
                          const isCurrent = !guidedBreakCompleted && idx === guidedBreakStepIdx;
                          return (
                            <div
                              key={m.id}
                              className={`guided-milestone-chip ${isDone ? 'done' : isCurrent ? 'current' : ''}`}
                            >
                              <span>{isDone ? '✓' : idx + 1}</span>
                              <small>{m.title.replace(/^\d+\.\s*/, '')}</small>
                            </div>
                          );
                        })}
                      </div>

                      <div className="guided-break-card">
                        {guidedBreakCompleted ? (
                          <div className="guided-break-card-main">
                            <img
                              src={stepHydrateImg}
                              alt="Pausa concluída"
                              className="guided-break-mascot"
                            />
                            <div className="guided-break-card-copy">
                              <h3>Todos os marcos concluídos!</h3>
                              <p>
                                Você se levantou, alongou, hidratou-se e retornou alinhado. Clique
                                abaixo para registrar a pausa.
                              </p>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="guided-break-card-main">
                              <img
                                src={
                                  currentMilestone?.id === 'stand_up'
                                    ? stepStandUpImg
                                    : currentMilestone?.id === 'stretch'
                                      ? stepMobilityImg
                                      : currentMilestone?.id === 'hydrate'
                                        ? stepHydrateImg
                                        : stepEyeRestImg
                                }
                                alt={currentMilestone?.title ?? 'Marco da pausa'}
                                className="guided-break-mascot"
                              />
                              <div className="guided-break-card-copy">
                                <h3>{currentMilestone?.title}</h3>
                                <p>{currentMilestone?.instruction}</p>
                              </div>
                            </div>
                            <div className="guided-break-validation-row">
                              <span className="guided-break-hint">
                                {guidedBreakStepProgress > 0
                                  ? `Câmera validando... ${guidedBreakStepProgress}%`
                                  : currentMilestone?.hint}
                              </span>
                              <div className="guided-break-progress-track">
                                <div
                                  className="guided-break-progress-fill"
                                  style={{ width: `${guidedBreakStepProgress}%` }}
                                />
                              </div>
                            </div>
                          </>
                        )}

                        <div className="guided-break-actions">
                          {!guidedBreakCompleted && (
                            <button
                              type="button"
                              className="btn-ink btn-white"
                              onClick={advanceGuidedMilestone}
                            >
                              Pular marco →
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-ink btn-coral"
                            onClick={() =>
                              handleCompleteActiveBreak(
                                guidedBreakDurationMinutes,
                                guidedBreakDurationMinutes * 60 - guidedBreakRemainingSeconds,
                              )
                            }
                          >
                            ✓ Concluir Pausa
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {cameraActive &&
                activeTab === 'monitor' &&
                !guidedBreakActive &&
                prolongedAbsence && (
                  <div className="auto-absence-overlay" role="status" aria-live="polite">
                    <span className="auto-absence-badge">Pausa Automática · RF21</span>
                    <strong>Você saiu do enquadramento</strong>
                    <p>
                      Pausa contabilizada automaticamente ({String(Math.floor(absenceSeconds / 60)).padStart(2, '0')}:
                      {String(absenceSeconds % 60).padStart(2, '0')}) — contador sentado zerado ✓
                    </p>
                  </div>
                )}

              {cameraActive && activeTab === 'monitor' && badPostureSeconds > 0 && (
                <div className="video-posture-timer" role="timer" aria-live="polite">
                  <span>Desvio:</span>
                  <strong>
                    {String(Math.floor(badPostureSeconds / 60)).padStart(2, '0')}:
                    {String(badPostureSeconds % 60).padStart(2, '0')}
                  </strong>
                </div>
              )}

              {cameraActive &&
                activeTab === 'monitor' &&
                ragAlertsEnabled &&
                primaryCard &&
                activeAlerts[0] &&
                dismissedHudAlert !== activeAlerts[0] && (
                  <div className="video-alert-hud" role="status">
                    <img
                      src={DEVIATION_MEME_IMAGES[activeAlerts[0]].src}
                      alt={primaryCard.titulo}
                      className="video-alert-hud-img"
                    />
                    <div className="video-alert-hud-body">
                      <strong>{primaryCard.titulo}</strong>
                      <span>{DEVIATION_MEME_IMAGES[activeAlerts[0]].caption}</span>
                      <div className="video-alert-hud-actions">
                        <button
                          type="button"
                          className="hud-btn hud-btn-more"
                          onClick={() => {
                            setPinnedAlert({
                              deviation: activeAlerts[0],
                              card: primaryCard,
                              ragRecommendation,
                              ragSourceStatus,
                            });
                            setRagSidebarOpen(true);
                          }}
                        >
                          Ver mais
                        </button>
                        <button
                          type="button"
                          className="hud-btn hud-btn-close"
                          onClick={() => {
                            comparatorRef.current.clearActiveAlerts();
                            setDismissedHudAlert(activeAlerts[0]);
                            setActiveAlerts([]);
                          }}
                        >
                          ✕ Encerrar alerta
                        </button>
                      </div>
                    </div>
                  </div>
                )}

              {!cameraActive && (
                <div className="monitor-video-fallback">
                  <img src={ergoLogo} alt="ErgoAI" className="cam-fallback-logo" />
                  <h2>
                    {activeTab === 'calibrar'
                      ? 'Etapa 1: Ligue a webcam para calibrar'
                      : 'Câmera pronta para iniciar'}
                  </h2>
                  <p>
                    {cameraError ??
                      'Autorize a webcam para visualizar os pontos do MediaPipe em tempo real. Nenhuma imagem sai do navegador.'}
                  </p>
                  <button type="button" className="btn-ink btn-coral" onClick={startCamera}>
                    Ligar Webcam
                  </button>
                </div>
              )}
            </div>

            {activeTab === 'calibrar' && (
              <div className="calib-reference-panel">
                {calibStage === 'questionnaire' ? (
                  questionnaireSaved ? (
                    <div className="calib-saved-card">
                      <span className="calib-ref-badge">Memória do Ergo Atualizada</span>
                      <h2>Respostas salvas na memória do Ergo!</h2>
                      <p>
                        Seu ambiente e rotina de trabalho foram registrados para personalizar as
                        orientações e respostas do Chat RAG.
                      </p>
                      <button
                        type="button"
                        className="btn-ink btn-coral"
                        onClick={() => {
                          setQuestionnaireSaved(false);
                          setCalibStage('camera');
                        }}
                      >
                        Prosseguir para calibragem do vídeo →
                      </button>
                    </div>
                  ) : (
                    <div className="calib-inline-wizard" aria-label="Questionário de calibração completa">
                      <div className="calib-wizard-top">
                        <span className="calib-ref-badge">
                          Calibração Completa · Pergunta {questionIdx + 1} de 8
                        </span>
                        <button
                          type="button"
                          className="monitor-flat-btn"
                          onClick={() => {
                            setQuestionnaireSaved(false);
                            setCalibStage('camera');
                          }}
                        >
                          ← Posição de Referência
                        </button>
                      </div>

                      <div key={questionIdx} className="calib-wizard-body calib-wizard-centered">
                        {questionIdx === 0 && (
                          <>
                            <h2>Quantas horas por dia você passa no computador?</h2>
                            <p>Isso ajuda o Guia RAG a ajustar recomendações de fadiga e pausas.</p>
                            <div className="calib-hours-stepper" role="group" aria-label="Ajustar horas por dia">
                              <button
                                type="button"
                                className="calib-stepper-btn"
                                aria-label="Diminuir horas"
                                onClick={() =>
                                  setRoutineContext((prev) => ({
                                    ...prev,
                                    hoursPerDay: Math.max(1, prev.hoursPerDay - 1),
                                  }))
                                }
                              >
                                −
                              </button>
                              <span className="calib-hours-value">{routineContext.hoursPerDay} h</span>
                              <button
                                type="button"
                                className="calib-stepper-btn"
                                aria-label="Aumentar horas"
                                onClick={() =>
                                  setRoutineContext((prev) => ({
                                    ...prev,
                                    hoursPerDay: Math.min(18, prev.hoursPerDay + 1),
                                  }))
                                }
                              >
                                +
                              </button>
                            </div>
                          </>
                        )}

                        {questionIdx === 1 && (
                          <>
                            <h2>Com o que você trabalha ou estuda?</h2>
                            <p>Usamos sua rotina para mandar dicas práticas ligadas ao seu dia a dia.</p>
                            <div className="calib-chip-group">
                              {[
                                'Programação / TI',
                                'Design / Edição',
                                'Administração / Texto',
                                'Atendimento / Reuniões',
                              ].map((area) => (
                                <button
                                  key={area}
                                  type="button"
                                  className={`calib-choice-chip ${
                                    !customWorkAreaOpen && routineContext.workArea === area
                                      ? 'active'
                                      : ''
                                  }`}
                                  onClick={() => {
                                    setCustomWorkAreaOpen(false);
                                    setRoutineContext((prev) => ({ ...prev, workArea: area }));
                                  }}
                                >
                                  {area}
                                </button>
                              ))}
                              <button
                                type="button"
                                className={`calib-choice-chip ${customWorkAreaOpen ? 'active' : ''}`}
                                onClick={() => {
                                  setCustomWorkAreaOpen(true);
                                  setRoutineContext((prev) => ({ ...prev, workArea: '' }));
                                }}
                              >
                                Outro
                              </button>
                            </div>
                            {customWorkAreaOpen && (
                              <input
                                type="text"
                                className="calib-wizard-input"
                                value={routineContext.workArea ?? ''}
                                placeholder="Ex.: Engenharia, jogos, estudos..."
                                onChange={(e) =>
                                  setRoutineContext((prev) => ({ ...prev, workArea: e.target.value }))
                                }
                              />
                            )}
                          </>
                        )}

                        {questionIdx === 2 && (
                          <>
                            <h2>Qual é a sua estação de trabalho?</h2>
                            <p>Informe o tipo de tela e se você costuma usar duas telas.</p>
                            <select
                              className="calib-wizard-input"
                              value={routineContext.workstation}
                              onChange={(e) =>
                                setRoutineContext((prev) => ({
                                  ...prev,
                                  workstation: e.target.value as WorkstationType,
                                }))
                              }
                            >
                              <option value="notebook">Notebook</option>
                              <option value="monitor_externo">Monitor externo</option>
                              <option value="misto">Notebook + Monitor</option>
                            </select>
                            <div className="calib-chip-group" aria-label="Você usa duas telas?">
                              <button
                                type="button"
                                className={`calib-choice-chip ${
                                  routineContext.dualMonitor === 'nao' ? 'active' : ''
                                }`}
                                onClick={() =>
                                  setRoutineContext((prev) => ({ ...prev, dualMonitor: 'nao' }))
                                }
                              >
                                1 tela apenas
                              </button>
                              <button
                                type="button"
                                className={`calib-choice-chip ${
                                  routineContext.dualMonitor === 'sim' ? 'active' : ''
                                }`}
                                onClick={() =>
                                  setRoutineContext((prev) => ({ ...prev, dualMonitor: 'sim' }))
                                }
                              >
                                Uso duas telas
                              </button>
                            </div>
                          </>
                        )}

                        {questionIdx === 3 && (
                          <>
                            <h2>Como é a sua cadeira de trabalho?</h2>
                            <p>O apoio lombar e dos braços muda a forma como ajustamos suas dicas.</p>
                            <div className="calib-chip-group">
                              {[
                                'Ergonômica com ajustes',
                                'Escritório simples',
                                'Cadeira comum / sem braço',
                                'Sofá ou cama',
                              ].map((chair) => (
                                <button
                                  key={chair}
                                  type="button"
                                  className={`calib-choice-chip ${
                                    routineContext.chairType === chair ? 'active' : ''
                                  }`}
                                  onClick={() =>
                                    setRoutineContext((prev) => ({ ...prev, chairType: chair }))
                                  }
                                >
                                  {chair}
                                </button>
                              ))}
                            </div>
                          </>
                        )}

                        {questionIdx === 4 && (
                          <>
                            <h2>Com que frequência você faz pausas hoje?</h2>
                            <p>Selecione uma opção pronta ou escolha Outro para informar a sua.</p>
                            <div className="calib-chip-group">
                              {[
                                'Raramente',
                                'A cada 30 min',
                                'A cada 60 min',
                                'A cada 2 horas',
                              ].map((preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  className={`calib-choice-chip ${
                                    !customBreakFreqOpen && routineContext.breakFrequency === preset
                                      ? 'active'
                                      : ''
                                  }`}
                                  onClick={() => {
                                    setCustomBreakFreqOpen(false);
                                    setRoutineContext((prev) => ({
                                      ...prev,
                                      breakFrequency: preset,
                                    }));
                                  }}
                                >
                                  {preset}
                                </button>
                              ))}
                              <button
                                type="button"
                                className={`calib-choice-chip ${customBreakFreqOpen ? 'active' : ''}`}
                                onClick={() => {
                                  setCustomBreakFreqOpen(true);
                                  setRoutineContext((prev) => ({
                                    ...prev,
                                    breakFrequency: '',
                                  }));
                                }}
                              >
                                Outro
                              </button>
                            </div>
                            {customBreakFreqOpen && (
                              <input
                                type="text"
                                className="calib-wizard-input"
                                value={routineContext.breakFrequency}
                                placeholder="Digite sua frequência de pausas..."
                                onChange={(e) =>
                                  setRoutineContext((prev) => ({
                                    ...prev,
                                    breakFrequency: e.target.value,
                                  }))
                                }
                              />
                            )}
                          </>
                        )}

                        {questionIdx === 5 && (
                          <>
                            <h2>Você costuma beber água durante o trabalho?</h2>
                            <p>Lembrar de se hidratar também ajuda a quebrar longos períodos sentado.</p>
                            <div className="calib-chip-group">
                              {[
                                'Sim, garrafa sempre por perto',
                                'Às vezes, quando lembro',
                                'Raramente bebo água',
                              ].map((water) => (
                                <button
                                  key={water}
                                  type="button"
                                  className={`calib-choice-chip ${
                                    routineContext.waterHabit === water ? 'active' : ''
                                  }`}
                                  onClick={() =>
                                    setRoutineContext((prev) => ({ ...prev, waterHabit: water }))
                                  }
                                >
                                  {water}
                                </button>
                              ))}
                            </div>
                          </>
                        )}

                        {questionIdx === 6 && (
                          <>
                            <h2>Você sente alguma dor ou desconforto ao trabalhar?</h2>
                            <p>Opcional: marque onde incomoda ou descreva alguma condição do posto.</p>
                            <div className="calib-chip-group">
                              {[
                                'Sem dores',
                                'Pescoço / nuca',
                                'Lombar / costas',
                                'Ombros',
                                'Punhos / mãos',
                              ].map((item) => (
                                <button
                                  key={item}
                                  type="button"
                                  className={`calib-choice-chip ${
                                    routineContext.notes === item ? 'active' : ''
                                  }`}
                                  onClick={() =>
                                    setRoutineContext((prev) => ({ ...prev, notes: item }))
                                  }
                                >
                                  {item}
                                </button>
                              ))}
                            </div>
                            <input
                              type="text"
                              className="calib-wizard-input"
                              value={routineContext.notes}
                              placeholder="Descreva dor, desconforto ou detalhe do local..."
                              onChange={(e) =>
                                setRoutineContext((prev) => ({ ...prev, notes: e.target.value }))
                              }
                            />
                          </>
                        )}

                        {questionIdx === 7 && (
                          <>
                            <h2>Quer anexar uma foto do seu posto de trabalho?</h2>
                            <p>Opcional: fica salva apenas localmente para contextualizar seu setup.</p>
                            <label
                              className={`calib-dropzone-square ${isPhotoDragOver ? 'drag-over' : ''}`}
                              onDragOver={(e) => {
                                e.preventDefault();
                                setIsPhotoDragOver(true);
                              }}
                              onDragLeave={() => setIsPhotoDragOver(false)}
                              onDrop={(e) => {
                                e.preventDefault();
                                setIsPhotoDragOver(false);
                                const file = e.dataTransfer.files?.[0];
                                if (file && file.type.startsWith('image/')) {
                                  setSetupPhotoName(file.name);
                                  setSetupPhotoPreview(URL.createObjectURL(file));
                                }
                              }}
                            >
                              {setupPhotoPreview ? (
                                <img
                                  src={setupPhotoPreview}
                                  alt="Prévia do posto de trabalho"
                                  className="calib-dropzone-preview"
                                />
                              ) : (
                                <div className="calib-dropzone-empty">
                                  <span className="calib-dropzone-icon">📷</span>
                                  <strong>Arraste a foto aqui</strong>
                                  <small>ou clique para escolher um arquivo</small>
                                </div>
                              )}
                              <input
                                type="file"
                                accept="image/*"
                                style={{ display: 'none' }}
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  if (!file) return;
                                  setSetupPhotoName(file.name);
                                  setSetupPhotoPreview(URL.createObjectURL(file));
                                }}
                              />
                            </label>
                            {setupPhotoName && (
                              <small className="calib-dropzone-filename">{setupPhotoName}</small>
                            )}
                          </>
                        )}
                      </div>

                      <div className="calib-wizard-footer">
                        <button
                          type="button"
                          className="btn-ink btn-white"
                          disabled={questionIdx === 0}
                          onClick={() => setQuestionIdx((q) => Math.max(0, q - 1))}
                        >
                          ← Anterior
                        </button>

                        <span className="calib-kbd-hint">Use ← e → para navegar</span>

                        {questionIdx < 7 ? (
                          <button
                            type="button"
                            className="btn-ink btn-primary"
                            onClick={() => setQuestionIdx((q) => Math.min(7, q + 1))}
                          >
                            Próxima →
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn-ink btn-coral"
                            onClick={() => {
                              saveRoutineContext(routineContext);
                              try {
                                localStorage.setItem(COMPLETE_CALIB_DONE_KEY, 'true');
                              } catch {
                                // Ignora
                              }
                              setCompleteCalibDone(true);
                              setQuestionnaireSaved(true);
                            }}
                          >
                            Finalizar e salvar →
                          </button>
                        )}
                      </div>
                    </div>
                  )
                ) : (
                  <>
                    <span className="calib-ref-badge">Posição de Referência</span>
                    <video
                      src={calibrationVideo}
                      autoPlay
                      loop
                      muted
                      playsInline
                      className="calib-ref-gif"
                    />

                    <div key={calibStepIdx} className="calib-step-animated">
                      <span className="calib-step-pill">
                        {CALIB_GUIDE_STEPS[calibStepIdx].badge}
                      </span>
                      <strong>{CALIB_GUIDE_STEPS[calibStepIdx].title}</strong>
                      <p>{CALIB_GUIDE_STEPS[calibStepIdx].text}</p>
                    </div>

                    <div className="calib-step-dots" role="tablist" aria-label="Passos de calibração">
                      {CALIB_GUIDE_STEPS.map((step, idx) => (
                        <button
                          key={step.badge}
                          type="button"
                          className={`calib-dot-btn ${calibStepIdx === idx ? 'active' : ''}`}
                          onClick={() => setCalibStepIdx(idx)}
                        >
                          {idx < 3 ? `Passo ${idx + 1}` : 'Por quê?'}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {activeTab === 'calibrar' && (
            <div className="calib-bottom-bar">
              <div className="calib-bottom-footer">
                <div className="calib-bottom-info">
                  <strong>
                    {calibMode === 'completa'
                      ? 'Calibração Completa (5s)'
                      : calibMode === 'normal'
                        ? 'Calibração Normal (5s)'
                        : 'Calibração Rápida (2s)'}
                  </strong>
                  <span>
                    {isCalibrating
                      ? `Coletando referência... ${calibProgress}%`
                      : calibMessage ??
                        'Fique na mesma posição do vídeo acima e clique para gravar sua referência.'}
                  </span>
                  {isCalibrating && (
                    <div className="preload-track" style={{ marginTop: '0.45rem' }}>
                      <div
                        className="preload-fill"
                        style={{
                          animation: 'none',
                          transform: `scaleX(${calibProgress / 100})`,
                        }}
                      />
                    </div>
                  )}
                </div>

                <div className="calib-bottom-actions">
                  <div className="calib-dropup-anchor">
                    {calibModeMenuOpen && (
                      <div className="calib-dropup-menu" role="menu" aria-label="Tipo de calibração">
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={calibMode === 'completa'}
                          className={`calib-dropup-item ${calibMode === 'completa' ? 'active' : ''}`}
                          onClick={() => {
                            setCalibMode('completa');
                            setCalibModeMenuOpen(false);
                            if (!completeCalibDone) {
                              setQuestionIdx(0);
                              setQuestionnaireSaved(false);
                              setCalibStage('questionnaire');
                            }
                          }}
                        >
                          <div>
                            <strong>Completa (5s + Contexto)</strong>
                            <small>
                              {completeCalibDone
                                ? 'Questionário já salvo — 5s na câmera'
                                : 'Questionário do posto + foto para respostas melhores'}
                            </small>
                          </div>
                          <span className="calib-mode-badge">
                            {completeCalibDone ? '✓ Salva' : 'Recomendada'}
                          </span>
                        </button>

                        {completeCalibDone && (
                          <button
                            type="button"
                            className="calib-dropup-subitem"
                            onClick={() => {
                              setCalibMode('completa');
                              setCalibModeMenuOpen(false);
                              setQuestionIdx(0);
                              setQuestionnaireSaved(false);
                              setCalibStage('questionnaire');
                            }}
                          >
                            ↻ Refazer questionário completo
                          </button>
                        )}

                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={calibMode === 'normal'}
                          className={`calib-dropup-item ${calibMode === 'normal' ? 'active' : ''}`}
                          onClick={() => {
                            setCalibMode('normal');
                            setCalibModeMenuOpen(false);
                          }}
                        >
                          <div>
                            <strong>Normal (5s)</strong>
                            <small>Referência padrão de 5 segundos na câmera</small>
                          </div>
                        </button>

                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={calibMode === 'rapida'}
                          className={`calib-dropup-item ${calibMode === 'rapida' ? 'active' : ''}`}
                          onClick={() => {
                            setCalibMode('rapida');
                            setCalibModeMenuOpen(false);
                          }}
                        >
                          <div>
                            <strong>Rápida (2s)</strong>
                            <small>Calibração expressa em 2 segundos</small>
                          </div>
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      className="btn-ink btn-white"
                      onClick={() => setCalibModeMenuOpen((v) => !v)}
                      disabled={isCalibrating}
                      aria-expanded={calibModeMenuOpen}
                    >
                      Modo:{' '}
                      {calibMode === 'completa'
                        ? 'Completa (5s)'
                        : calibMode === 'normal'
                          ? 'Normal (5s)'
                          : 'Rápida (2s)'}{' '}
                      ▴
                    </button>
                  </div>

                  <button
                    type="button"
                    className="btn-ink btn-primary"
                    onClick={cameraActive ? startCalibration : startCamera}
                    disabled={isCalibrating}
                  >
                    {!cameraActive
                      ? 'Ligar Webcam'
                      : isCalibrating
                        ? `Calibrando (${calibProgress}%)`
                        : `Iniciar Calibração (${calibMode === 'rapida' ? '2s' : '5s'})`}
                  </button>
                  {calibration && (
                    <button
                      type="button"
                      className="btn-ink btn-white"
                      onClick={() => setActiveTab('monitor')}
                    >
                      Ir para Monitoramento →
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Controles abaixo do vídeo (somente no monitoramento) */}
          {activeTab === 'monitor' && (
            <div className="monitor-controls-bar">
            <button
              type="button"
              className={`control-btn control-btn-cam ${cameraActive ? 'active' : ''}`}
              onClick={cameraActive ? stopCamera : startCamera}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M23 7l-7 5 7 5V7z" />
                <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
              </svg>
              <span>{cameraActive ? 'Pausar Webcam' : 'Ligar Webcam'}</span>
            </button>

            <button
              type="button"
              className={`control-btn control-btn-points ${showOverlay ? 'active' : ''}`}
              onClick={() => setShowOverlay((v) => !v)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              <span>Pontos: {showOverlay ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              className={`control-btn control-btn-rag ${ragAlertsEnabled ? 'active' : ''}`}
              onClick={() => {
                setRagAlertsEnabled((prev) => {
                  const next = !prev;
                  if (next) setBreakSidebarOpen(false);
                  setRagSidebarOpen(next);
                  return next;
                });
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              <span>Alertas RAG: {ragAlertsEnabled ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              className={`control-btn control-btn-break ${breakSidebarOpen ? 'active' : ''} ${breakDue ? 'has-due' : ''}`}
              onClick={() => {
                setBreakSidebarOpen((prev) => {
                  const next = !prev;
                  if (next) setRagSidebarOpen(false);
                  return next;
                });
              }}
              title="Abrir painel lateral com configurações e cronômetro de pausa ativa"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <polyline points="12 7 12 12 15 14" />
              </svg>
              <span>{breakDue ? 'Pausa: Agora' : 'Pausa Ativa'}</span>
            </button>

            <button
              type="button"
              className={`control-btn control-btn-mode ${isCalibrating ? 'active' : ''}`}
              onClick={startQuickCalibration}
              disabled={!cameraActive || isCalibrating}
              title="Recalibra rapidamente seus pontos em 2 segundos sem sair do monitoramento"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
              </svg>
              <span>
                {isCalibrating ? `Calibrando (${calibProgress}%)` : 'Calibragem Rápida (2s)'}
              </span>
            </button>
          </div>
          )}

          {/* Elementos ocultos fora da tela (sem display:none) para o Safari/Chrome decodificarem o stream PiP */}
          <canvas
            ref={pipCanvasRef}
            style={{
              position: 'fixed',
              left: '-9999px',
              top: 0,
              width: '2px',
              height: '2px',
              opacity: 0.001,
              pointerEvents: 'none',
            }}
          />
          <video
            ref={pipVideoRef}
            muted
            playsInline
            style={{
              position: 'fixed',
              left: '-9999px',
              top: 0,
              width: '2px',
              height: '2px',
              opacity: 0.001,
              pointerEvents: 'none',
            }}
          />
        </section>

        {/* Barra lateral direita branca: visível no monitoramento ao clicar em "Ver mais", "Alertas RAG" ou "Pausa Ativa" */}
        {activeTab !== 'calibrar' && activeTab === 'monitor' && breakSidebarOpen && (
          <aside className="monitor-sidebar monitor-sidebar-break">
            <div className="sidebar-block" style={{ flex: 1 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '0.5rem',
                }}
              >
                <h3 style={{ margin: 0 }}>Pausa Ativa &amp; Configurações</h3>
                <button
                  type="button"
                  className="monitor-flat-btn"
                  onClick={() => setBreakSidebarOpen(false)}
                >
                  ✕ Fechar
                </button>
              </div>
              <ActiveBreakPanel
                variant="sidebar"
                activeSeatedSeconds={activeSeatedSeconds}
                secondsUntilNextBreak={secondsUntilNextBreak}
                breakIntervalMinutes={breakIntervalMinutes}
                completedBreaksCount={completedBreaks}
                autoStart={autoStartBreak}
                onChangeBreakInterval={handleChangeBreakInterval}
                onStartGuidedBreak={startGuidedBreak}
                onComplete={(mins, secs) => {
                  handleCompleteActiveBreak(mins, secs);
                  setBreakSidebarOpen(false);
                }}
                onBackToMonitor={() => setBreakSidebarOpen(false)}
              />
            </div>
          </aside>
        )}

        {activeTab !== 'calibrar' && !(activeTab === 'monitor' && breakSidebarOpen) && ragSidebarOpen && (() => {
          const sidebarDeviation = pinnedAlert?.deviation ?? activeAlerts[0] ?? null;
          const sidebarCard = pinnedAlert?.card ?? primaryCard;
          const sidebarRagRec = pinnedAlert?.ragRecommendation ?? ragRecommendation;
          const sidebarRagStatus = pinnedAlert ? pinnedAlert.ragSourceStatus : ragSourceStatus;
          return (
        <aside className="monitor-sidebar">
            <div className="sidebar-block" style={{ flex: 1 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '0.5rem',
                }}
              >
                <h3 style={{ margin: 0 }}>Alertas &amp; Dicas de Postura</h3>
                <button
                  type="button"
                  className="monitor-flat-btn"
                  onClick={() => {
                    setPinnedAlert(null);
                    setRagSidebarOpen(false);
                  }}
                >
                  ✕ Fechar
                </button>
              </div>
              {ragAlertsEnabled && sidebarCard && sidebarDeviation && (
                <div className="alert-meme-card">
                  <img
                    src={DEVIATION_MEME_IMAGES[sidebarDeviation].src}
                    alt={sidebarCard.titulo}
                    className="alert-meme-img"
                  />
                  <p className="alert-meme-caption">
                    {DEVIATION_MEME_IMAGES[sidebarDeviation].caption}
                  </p>
                </div>
              )}
              <div className="monitor-rag-box">
                {!ragAlertsEnabled ? (
                  'Alertas e dicas de postura pausados no momento.'
                ) : sidebarCard ? (
                  <>
                    <div className="rag-status-header">
                      <strong style={{ color: 'var(--coral)' }}>{sidebarCard.titulo}</strong>
                      <span className={`rag-status-badge status-${sidebarRagStatus}`}>
                        {sidebarRagStatus === 'online_rag' && sidebarRagRec
                          ? `RAG Online · ${sidebarRagRec.mode === 'rag_llm' ? 'RAG + LLM' : 'RAG Extrativo'}`
                          : sidebarRagStatus === 'loading'
                            ? 'Consultando RAG...'
                            : sidebarRagStatus === 'offline_fallback'
                              ? 'Modo offline · Cartão local validado'
                              : 'Cartão local validado'}
                      </span>
                    </div>

                    {sidebarRagStatus === 'online_rag' && sidebarRagRec ? (
                      <>
                        <div className="rag-online-answer">
                          <strong
                            style={{
                              display: 'block',
                              fontSize: '0.8rem',
                              marginBottom: '0.25rem',
                            }}
                          >
                            Recomendação fundamentada (API RAG)
                          </strong>
                          <p style={{ margin: 0, color: 'var(--ink)' }}>
                            {sidebarRagRec.recommendation}
                          </p>
                        </div>

                        <div className="rag-evidence-block">
                          <strong
                            style={{
                              display: 'block',
                              fontSize: '0.8rem',
                              marginBottom: '0.25rem',
                              color: '#059669',
                            }}
                          >
                            Evidências oficiais ({sidebarRagRec.evidence.length})
                          </strong>
                          {sidebarRagRec.evidence.map((ev, idx) => (
                            <div
                              key={`${ev.document_id}-${idx}`}
                              className="rag-quote-item"
                            >
                              <p style={{ margin: '0 0 0.2rem 0', fontStyle: 'italic' }}>
                                &ldquo;{ev.exact_quote}&rdquo;
                              </p>
                              <small style={{ opacity: 0.8 }}>
                                {ev.source}
                                {ev.section ? ` · ${ev.section}` : ''}
                                {ev.page !== undefined && ev.page !== null
                                  ? ` · p. ${ev.page}`
                                  : ''}
                              </small>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <>
                        <p style={{ marginBottom: '0.5rem' }}>{sidebarCard.orientacaoCurta}</p>
                        <div
                          style={{
                            marginBottom: '0.5rem',
                            padding: '0.45rem 0.6rem',
                            borderLeft: '3px solid var(--coral)',
                            background: 'rgba(255, 107, 74, 0.08)',
                          }}
                        >
                          <strong style={{ display: 'block', fontSize: '0.8rem', marginBottom: '0.2rem' }}>
                            Sugestão prática do sistema
                          </strong>
                          <p style={{ margin: 0, color: 'var(--ink)' }}>{sidebarCard.acaoRecomendada}</p>
                          {sidebarCard.tipoFonte === 'heuristica' && (
                            <small style={{ display: 'block', marginTop: '0.25rem', opacity: 0.8 }}>
                              {sidebarCard.avisoHeuristica ??
                                'Heurística ergonômica do ErgoAI (sem citação normativa direta).'}
                            </small>
                          )}
                        </div>
                        {sidebarCard.tipoFonte === 'oficial' && sidebarCard.trechoEvidencia && (
                          <div
                            style={{
                              padding: '0.45rem 0.6rem',
                              borderLeft: '3px solid #059669',
                              background: 'rgba(5, 150, 105, 0.07)',
                            }}
                          >
                            <strong
                              style={{
                                display: 'block',
                                fontSize: '0.8rem',
                                marginBottom: '0.2rem',
                                color: '#059669',
                              }}
                            >
                              O que a fonte oficial diz
                            </strong>
                            <p style={{ margin: '0 0 0.25rem 0', fontStyle: 'italic' }}>
                              &ldquo;{sidebarCard.trechoEvidencia}&rdquo;
                            </p>
                            {sidebarCard.fonte && (
                              <small style={{ opacity: 0.8 }}>{sidebarCard.fonte}</small>
                            )}
                          </div>
                        )}
                      </>
                    )}

                    <div className="feedback-bar">
                      <span className="feedback-label">Este alerta ajudou?</span>
                      <div className="feedback-actions">
                        <button
                          type="button"
                          className="feedback-btn feedback-btn-helpful"
                          onClick={() => void handleAlertFeedback('helpful')}
                        >
                          Útil
                        </button>
                        <button
                          type="button"
                          className="feedback-btn feedback-btn-false"
                          onClick={() => void handleAlertFeedback('false_alert')}
                        >
                          Falso Alerta
                        </button>
                      </div>
                      {feedbackNotice && (
                        <small className="feedback-confirmation">
                          {feedbackNotice.synced
                            ? 'Feedback registrado na API'
                            : 'Salvo localmente (modo offline)'}{' '}
                          · Tolerância local: {feedbackNotice.toleranceFactor.toFixed(2)}x
                        </small>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <strong style={{ display: 'block', marginBottom: '0.35rem', color: '#059669' }}>
                      Postura alinhada
                    </strong>
                    <p>
                      Seus ombros, pescoço e inclinação estão dentro da referência
                      calibrada. Quando um desvio persistir, os alertas e dicas
                      aparecerão aqui.
                    </p>
                  </>
                )}
              </div>
            </div>
        </aside>
          );
        })()}
      </main>
    </div>
  );
}
