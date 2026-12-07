/**
 * Detecção de compatibilidade de navegador, sistema operacional e APIs Web (RNF05, RNF13).
 *
 * Verifica requisitos obrigatórios para o monitoramento postural local no navegador
 * (getUserMedia, WebAssembly, Canvas 2D e contexto seguro HTTPS/localhost) e
 * recursos opcionais (Service Worker para RNF12, Notification para RF08 e localStorage).
 */

export type SupportedBrowserName = 'Chrome' | 'Edge' | 'Firefox' | 'Safari' | 'Desconhecido';
export type SupportedOSName = 'Windows' | 'macOS' | 'Linux' | 'Desconhecido';

export interface BrowserCapabilitiesInput {
  userAgent: string;
  isSecureContext: boolean;
  hasMediaDevices: boolean;
  hasWebAssembly: boolean;
  hasCanvas2D: boolean;
  hasLocalStorage: boolean;
  hasServiceWorker: boolean;
  hasNotification: boolean;
}

export interface BrowserCompatibilityReport {
  browser: SupportedBrowserName;
  os: SupportedOSName;
  isRecommendedBrowser: boolean;
  isSecureContext: boolean;
  supported: boolean;
  missingRequired: string[];
  missingOptional: string[];
  summary: string;
  guidance: string[];
}

export function detectBrowserName(userAgent: string): SupportedBrowserName {
  const ua = userAgent || '';
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/Firefox\//i.test(ua)) return 'Firefox';
  if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) return 'Safari';
  return 'Desconhecido';
}

export function detectOSName(userAgent: string): SupportedOSName {
  const ua = userAgent || '';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS';
  if (/Linux|X11/i.test(ua) && !/Android/i.test(ua)) return 'Linux';
  return 'Desconhecido';
}

export function evaluateBrowserCompatibility(
  input: BrowserCapabilitiesInput,
): BrowserCompatibilityReport {
  const browser = detectBrowserName(input.userAgent);
  const os = detectOSName(input.userAgent);
  const isRecommendedBrowser = browser === 'Chrome' || browser === 'Edge' || browser === 'Firefox';

  const missingRequired: string[] = [];
  const missingOptional: string[] = [];
  const guidance: string[] = [];

  if (!input.isSecureContext) {
    missingRequired.push('Contexto seguro (HTTPS ou localhost)');
    guidance.push('Acesse o ErgoAI via HTTPS ou localhost para liberar o acesso à webcam.');
  }
  if (!input.hasMediaDevices) {
    missingRequired.push('API navigator.mediaDevices.getUserMedia');
    guidance.push('Use uma versão atualizada de Chrome, Edge ou Firefox com suporte à câmera.');
  }
  if (!input.hasWebAssembly) {
    missingRequired.push('WebAssembly (WASM)');
    guidance.push('Habilite WebAssembly no navegador para executar o MediaPipe localmente.');
  }
  if (!input.hasCanvas2D) {
    missingRequired.push('Canvas 2D');
    guidance.push('Ative a renderização Canvas 2D para exibir os pontos corporais.');
  }

  if (!input.hasLocalStorage) {
    missingOptional.push('localStorage (histórico e calibração local)');
  }
  if (!input.hasServiceWorker) {
    missingOptional.push('Service Worker (modo offline RNF12)');
  }
  if (!input.hasNotification) {
    missingOptional.push('Notification API (alertas em segundo plano RF08)');
  }

  if (!isRecommendedBrowser) {
    guidance.push(
      'Para melhor compatibilidade com o MediaPipe Pose, recomendamos Chrome, Edge ou Firefox atuais (Windows, macOS ou Linux).',
    );
  }

  const supported = missingRequired.length === 0;
  const summary = supported
    ? `${browser} (${os}) compatível com monitoramento local`
    : `${browser} (${os}) sem requisitos obrigatórios: ${missingRequired.join(', ')}`;

  return {
    browser,
    os,
    isRecommendedBrowser,
    isSecureContext: input.isSecureContext,
    supported,
    missingRequired,
    missingOptional,
    summary,
    guidance,
  };
}

export function collectRuntimeCapabilities(): BrowserCapabilitiesInput {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      userAgent: '',
      isSecureContext: false,
      hasMediaDevices: false,
      hasWebAssembly: false,
      hasCanvas2D: false,
      hasLocalStorage: false,
      hasServiceWorker: false,
      hasNotification: false,
    };
  }

  let hasCanvas2D = false;
  try {
    const canvas = document.createElement('canvas');
    hasCanvas2D = Boolean(canvas && typeof canvas.getContext === 'function' && canvas.getContext('2d'));
  } catch {
    hasCanvas2D = false;
  }

  let hasLocalStorage = false;
  try {
    hasLocalStorage = typeof window.localStorage !== 'undefined';
  } catch {
    hasLocalStorage = false;
  }

  return {
    userAgent: navigator.userAgent || '',
    isSecureContext: Boolean(window.isSecureContext),
    hasMediaDevices: Boolean(
      navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function',
    ),
    hasWebAssembly: typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function',
    hasCanvas2D,
    hasLocalStorage,
    hasServiceWorker: 'serviceWorker' in navigator,
    hasNotification: 'Notification' in window,
  };
}

export function checkBrowserCompatibility(): BrowserCompatibilityReport {
  return evaluateBrowserCompatibility(collectRuntimeCapabilities());
}
