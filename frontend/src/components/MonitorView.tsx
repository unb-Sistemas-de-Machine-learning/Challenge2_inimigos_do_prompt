import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { useEffect, useRef, useState } from 'react';
import calibrationVideo from '../../assets/img/calibration.mp4';
import ergoGif from '../../assets/img/ergo.gif';
import ergoLogo from '../../assets/img/ergoAI-fundo.jpeg';
import typeTooClose from '../../assets/img/types/type-1.jpg';
import typeHeadTilt from '../../assets/img/types/type-3.jpg';
import typeShoulderTilt from '../../assets/img/types/type-5.jpg';
import typeForwardHead from '../../assets/img/types/type-7.jpg';
import { KNOWLEDGE_CARDS } from '../data/knowledgeCards';
import { fetchRecommendation, submitFeedback } from '../services/api';
import type {
  DeviationType,
  FeedbackType,
  KnowledgeCardType,
  RecommendationResponse,
} from '../types/contracts';
import { ActiveBreakPanel } from './ActiveBreakPanel';
import {
  BREAK_SNOOZE_MINUTES,
  DEFAULT_BREAK_INTERVAL_MINUTES,
  buildBreakDueNotification,
  formatMinutesLabel,
  getSecondsUntilNextBreak,
  isBreakDue,
  shouldNotifyBreakDue,
  type BreakDurationMinutes,
} from './activeBreak.helpers';
import { ErgonomicsChatPanel } from './ErgonomicsChatPanel';
import { PostureTopPopup } from './PostureTopPopup';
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
const CALIBRATION_PROFILES_STORAGE_KEY = 'ergoai_calibration_profiles_v1';
const ACTIVE_PROFILE_STORAGE_KEY = 'ergoai_active_profile_v1';
const BREAK_INTERVAL_STORAGE_KEY = 'ergoai_break_interval_minutes_v1';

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
  if (ratio >= 0.6) return 'warn';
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
  const comparatorRef = useRef(new PostureComparator());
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
    setActiveTab('monitor');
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
    setCalibMessage(null);
    setCalibProgress(0);
    collectorRef.current.start(performance.now(), activeProfile);
    calibratingRef.current = true;
    setIsCalibrating(true);
    setActiveTab('calibrar');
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

      const evaluation = comparatorRef.current.evaluate(features);
      lastConfidenceRef.current = features.avgConfidence;
      setAuditAvgConfidence(features.avgConfidence);
      setAuditLatencyMs(evaluation.evaluationLatencyMs);
      setAuditLandmarks(features.snapshotLandmarks ?? null);
      const nowEpochMs = Date.now();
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
      setProlongedAbsence(Boolean(evaluation.prolongedAbsence));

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

      const ctx = canvas.getContext('2d');
      if (ctx) {
        if (showOverlayRef.current) {
          drawPoseOverlay(
            ctx,
            canvas.width,
            canvas.height,
            landmarks,
            calibrationRef.current,
            evaluation.activeAlerts.length > 0,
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

          if (evaluation.activeAlerts.length > 0) {
            const topAlert = evaluation.activeAlerts[0];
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
      {topPopupDeviation && (
        <PostureTopPopup
          deviation={topPopupDeviation}
          recommendationText={
            topPopupUseOnlineRag ? ragRecommendation?.recommendation : null
          }
          sourceLabel={
            topPopupUseOnlineRag && ragRecommendation?.evidence[0]
              ? `${ragRecommendation.evidence[0].source}${
                  ragRecommendation.evidence[0].section
                    ? ` · ${ragRecommendation.evidence[0].section}`
                    : ''
                }`
              : null
          }
          onDismiss={handleDismissTopPopup}
          onFalseAlert={(dev) => {
            handleDismissTopPopup(dev);
            void handleAlertFeedback('false_alert');
          }}
        />
      )}
      <header className="monitor-topbar">
        <div className="monitor-topbar-left">
          <button
            type="button"
            className="btn-ink btn-white monitor-back-btn"
            onClick={() => {
              stopCamera();
              onBack();
            }}
          >
            ← Voltar
          </button>
          <div className="monitor-brand">
            <img src={ergoLogo} alt="ErgoAI" className="brand-logo" />
            <span>ErgoAI Monitor</span>
          </div>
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
          <button
            type="button"
            className={`monitor-seg-btn ${activeTab === 'audit' ? 'active' : ''}`}
            onClick={() => setActiveTab('audit')}
          >
            6. Auditoria
          </button>
        </div>

        <div className={`monitor-status-pill ${cameraActive ? 'online' : ''}`}>
          <i className="dot-status" />
          <span>{cameraActive ? liveStatus : 'Aguardando webcam'}</span>
        </div>
      </header>

      <main className="monitor-layout">
        {/* Barra lateral esquerda branca: Coordenadas ao Vivo */}
        <aside className="monitor-sidebar">
          <div className="sidebar-block">
            <h3>Coordenadas ao Vivo</h3>
            <div className="monitor-metrics-list">
              <div
                className={`monitor-metric-item level-${getMetricLevel(ratios?.FORWARD_HEAD)}`}
              >
                <span>Pescoço / Anteriorização</span>
                <strong>
                  {measured ? `${measured.FORWARD_HEAD.toFixed(1)} %` : '-- %'}
                </strong>
              </div>
              <div
                className={`monitor-metric-item level-${getMetricLevel(ratios?.TOO_CLOSE)}`}
              >
                <span>Distância da Tela</span>
                <strong>
                  {measured ? `${measured.TOO_CLOSE.toFixed(1)} %` : '-- %'}
                </strong>
              </div>
              <div
                className={`monitor-metric-item level-${getMetricLevel(ratios?.SHOULDER_TILT)}`}
              >
                <span>Inclinação dos Ombros</span>
                <strong>
                  {measured ? `${measured.SHOULDER_TILT.toFixed(1)} %` : '-- %'}
                </strong>
              </div>
              <div
                className={`monitor-metric-item level-${getMetricLevel(ratios?.HEAD_TILT)}`}
              >
                <span>Inclinação do Rosto</span>
                <strong>
                  {measured ? `${measured.HEAD_TILT.toFixed(1)} °` : '-- °'}
                </strong>
              </div>
              <div
                className={`monitor-metric-item level-${getMetricLevel(ratios?.ELEVATED_SHOULDERS)}`}
              >
                <span>Ombros Elevados (Trapézio)</span>
                <strong>
                  {measured ? `${measured.ELEVATED_SHOULDERS.toFixed(1)} %` : '-- %'}
                </strong>
              </div>
              <div
                className={`monitor-metric-item level-${getMetricLevel(ratios?.TRUNK_ROTATION)}`}
              >
                <span>Rotação de Tronco</span>
                <strong>
                  {measured ? `${measured.TRUNK_ROTATION.toFixed(1)} %` : '-- %'}
                </strong>
              </div>
            </div>
          </div>

          <div className="sidebar-block">
            <h3>Perfil de Calibração</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              {(Object.keys(CALIBRATION_PROFILES) as CalibrationProfileId[]).map(
                (profId) => {
                  const prof = CALIBRATION_PROFILES[profId];
                  const isCalibrated = Boolean(calibrationProfiles[profId]);
                  return (
                    <button
                      key={profId}
                      type="button"
                      className={`btn-ink ${activeProfile === profId ? 'btn-primary' : 'btn-white'}`}
                      style={{
                        width: '100%',
                        fontSize: '0.78rem',
                        padding: '0.45rem 0.65rem',
                        textAlign: 'left',
                      }}
                      onClick={() => setActiveProfile(profId)}
                    >
                      {prof.label} {isCalibrated ? '✓' : '· Pendente'}
                    </button>
                  );
                },
              )}
            </div>
          </div>

          <div className="sidebar-block">
            <h3>Status do Motor</h3>
            <div className="sidebar-chips">
              <span>{modelReady ? 'MediaPipe OK' : 'Carregando IA'}</span>
              <span>{calibration ? `Calibrado (${activeProfile === 'notebook' ? 'Notebook' : 'Monitor Ext.'})` : 'Sem referência'}</span>
              <span>Tolerância {toleranceFactor.toFixed(2)}x</span>
              <span>
                Próx. pausa:{' '}
                {secondsUntilNextBreak === 0 ? 'Agora' : formatMinutesLabel(secondsUntilNextBreak)}
              </span>
              <span>{isOffline ? 'Modo Offline (RNF12)' : mediaPipeAssets?.offlineReady ? 'Assets Locais' : '100% Local'}</span>
              <span>{browserCompat.browser} · {browserCompat.os}</span>
            </div>
          </div>
        </aside>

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
                  onClick={() => {
                    setAutoStartBreak(true);
                    setActiveTab('break');
                  }}
                >
                  Iniciar Pausa (2–5 min)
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
            <div className="monitor-video-frame">
              <video ref={videoRef} autoPlay playsInline muted className="monitor-video" />
              <canvas ref={canvasRef} className="monitor-canvas" />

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
                <span className="calib-ref-badge">Posição de Referência</span>
                <video
                  src={calibrationVideo}
                  autoPlay
                  loop
                  muted
                  playsInline
                  className="calib-ref-gif"
                />
                <p className="calib-ref-caption">
                  Fique alinhado como o personagem: costas apoiadas, olhar reto para a
                  webcam e ombros relaxados.
                </p>
              </div>
            )}
          </div>

          {/* Controles abaixo do vídeo */}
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
              onClick={() => setRagAlertsEnabled((v) => !v)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              <span>Alertas RAG: {ragAlertsEnabled ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              className={`control-btn control-btn-mode ${activeTab === 'calibrar' ? 'active' : ''}`}
              onClick={() => setActiveTab(activeTab === 'calibrar' ? 'monitor' : 'calibrar')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
              </svg>
              <span>{activeTab === 'calibrar' ? 'Ir para Monitorar' : 'Calibrar Postura'}</span>
            </button>

            <div
              className="alert-mode-group"
              role="group"
              aria-label="Modo de aviso de postura"
            >
              <div className="alert-mode-switch">
                <button
                  type="button"
                  className={`alert-mode-btn ${alertMode === 'pip' ? 'active' : ''}`}
                  aria-pressed={alertMode === 'pip'}
                  onClick={() => handleChangeAlertMode('pip')}
                  title="Avisa pela miniatura de vídeo flutuante (Picture-in-Picture)"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="2" y="4" width="20" height="16" rx="2" />
                    <rect x="11" y="11" width="9" height="7" rx="1" />
                  </svg>
                  <span>Miniatura (PiP)</span>
                </button>
                <button
                  type="button"
                  className={`alert-mode-btn ${alertMode === 'popup' ? 'active' : ''}`}
                  aria-pressed={alertMode === 'popup'}
                  onClick={() => handleChangeAlertMode('popup')}
                  title="Mostra um pop-up no topo da tela (e notificação do sistema em outras abas)"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="4" width="18" height="14" rx="2" ry="2" />
                    <path d="M7 8h10" />
                  </svg>
                  <span>Pop-up no topo</span>
                </button>
              </div>

              {alertMode === 'pip' ? (
                <>
                  <button
                    type="button"
                    className={`control-btn control-btn-pip ${isPiPActive ? 'active' : ''}`}
                    onClick={() => void togglePiP(true)}
                    disabled={!cameraActive}
                    title="Abre ou fecha a miniatura de vídeo flutuante"
                  >
                    <span>{isPiPActive ? 'Fechar Miniatura' : 'Abrir Miniatura'}</span>
                  </button>
                  {pipNotice && <span className="alert-mode-hint">{pipNotice}</span>}
                </>
              ) : notificationPermission === 'default' ? (
                <button
                  type="button"
                  className="control-btn"
                  onClick={() => void requestNotificationPermission()}
                  title="Autoriza notificações do sistema operacional para avisar em outras abas (Firefox/Chrome/Safari)"
                >
                  <span>Permitir aviso no PC</span>
                </button>
              ) : (
                (notificationPermission === 'denied' ||
                  notificationPermission === 'unsupported') && (
                  <span
                    className="alert-mode-hint"
                    title="Pop-up na aba do ErgoAI continua ativo; notificações fora da aba estão bloqueadas ou indisponíveis neste navegador"
                  >
                    {notificationPermission === 'denied'
                      ? 'SO bloqueado · ativo na aba'
                      : 'Ativo na aba'}
                  </span>
                )
              )}
            </div>
          </div>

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

        {/* Barra lateral direita branca: Somente Alertas e Dicas de Postura */}
        <aside className="monitor-sidebar">
          <SetupPhotoDialog />
          {activeTab === 'calibrar' ? (
            <>
              <div className="sidebar-block">
                <h3>Guia para Calibrar</h3>
                <div className="calib-guide-box">
                  <ol className="calib-guide-steps">
                    <li>Apoie as costas confortavelmente na cadeira.</li>
                    <li>Olhe reto para a tela na altura dos olhos.</li>
                    <li>Mantenha ombros relaxados e alinhados por 3s.</li>
                  </ol>
                </div>

                {isCalibrating && (
                  <div style={{ marginTop: '0.75rem' }}>
                    <div className="preload-track">
                      <div
                        className="preload-fill"
                        style={{
                          animation: 'none',
                          transform: `scaleX(${calibProgress / 100})`,
                        }}
                      />
                    </div>
                    <small style={{ color: 'var(--text-muted)', fontWeight: 700 }}>
                      Coletando referência... {calibProgress}%
                    </small>
                  </div>
                )}

                {calibMessage && (
                  <p className="calib-feedback-msg">{calibMessage}</p>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                <button
                  type="button"
                  className="btn-ink btn-primary"
                  style={{ width: '100%' }}
                  onClick={cameraActive ? startCalibration : startCamera}
                  disabled={isCalibrating}
                >
                  {!cameraActive
                    ? 'Ligar Webcam'
                    : isCalibrating
                      ? 'Calibrando (3s)...'
                      : 'Iniciar Calibração (3s)'}
                </button>
                {calibration && (
                  <button
                    type="button"
                    className="btn-ink btn-white"
                    style={{ width: '100%' }}
                    onClick={() => setActiveTab('monitor')}
                  >
                    Ir para Monitoramento
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="sidebar-block" style={{ flex: 1 }}>
              <h3>Alertas &amp; Dicas de Postura</h3>
              {ragAlertsEnabled && primaryCard && activeAlerts[0] && (
                <div className="alert-meme-card">
                  <img
                    src={DEVIATION_MEME_IMAGES[activeAlerts[0]].src}
                    alt={primaryCard.titulo}
                    className="alert-meme-img"
                  />
                  <p className="alert-meme-caption">
                    {DEVIATION_MEME_IMAGES[activeAlerts[0]].caption}
                  </p>
                </div>
              )}
              <div className="monitor-rag-box">
                {!ragAlertsEnabled ? (
                  'Alertas e dicas de postura pausados no momento.'
                ) : primaryCard ? (
                  <>
                    <div className="rag-status-header">
                      <strong style={{ color: 'var(--coral)' }}>{primaryCard.titulo}</strong>
                      <span className={`rag-status-badge status-${ragSourceStatus}`}>
                        {ragSourceStatus === 'online_rag' && ragRecommendation
                          ? `RAG Online · ${ragRecommendation.mode === 'rag_llm' ? 'RAG + LLM' : 'RAG Extrativo'}`
                          : ragSourceStatus === 'loading'
                            ? 'Consultando RAG...'
                            : ragSourceStatus === 'offline_fallback'
                              ? 'Modo offline · Cartão local validado'
                              : 'Cartão local validado'}
                      </span>
                    </div>

                    {ragSourceStatus === 'online_rag' && ragRecommendation ? (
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
                            {ragRecommendation.recommendation}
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
                            Evidências oficiais ({ragRecommendation.evidence.length})
                          </strong>
                          {ragRecommendation.evidence.map((ev, idx) => (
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
                        <p style={{ marginBottom: '0.5rem' }}>{primaryCard.orientacaoCurta}</p>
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
                          <p style={{ margin: 0, color: 'var(--ink)' }}>{primaryCard.acaoRecomendada}</p>
                          {primaryCard.tipoFonte === 'heuristica' && (
                            <small style={{ display: 'block', marginTop: '0.25rem', opacity: 0.8 }}>
                              {primaryCard.avisoHeuristica ??
                                'Heurística ergonômica do ErgoAI (sem citação normativa direta).'}
                            </small>
                          )}
                        </div>
                        {primaryCard.tipoFonte === 'oficial' && primaryCard.trechoEvidencia && (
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
                              &ldquo;{primaryCard.trechoEvidencia}&rdquo;
                            </p>
                            {primaryCard.fonte && (
                              <small style={{ opacity: 0.8 }}>{primaryCard.fonte}</small>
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
          )}
        </aside>
      </main>
    </div>
  );
}
