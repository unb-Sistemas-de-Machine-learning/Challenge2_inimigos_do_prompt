export type ServiceWorkerStatus = 'ready' | 'unsupported' | 'error';

export async function registerOfflineServiceWorker(): Promise<ServiceWorkerStatus> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return 'unsupported';
  }

  // Em ambiente de desenvolvimento Vite sem HTTPS/SW, ainda permite registrar em localhost
  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    if (registration.active || registration.installing || registration.waiting) {
      return 'ready';
    }
    return 'ready';
  } catch {
    return 'error';
  }
}

export function isServiceWorkerSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
}
