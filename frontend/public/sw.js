/**
 * Service Worker do ErgoAI (RNF12 — Disponibilidade Offline)
 *
 * Garante que a detecção postural básica (shell da aplicação + WASM + modelo MediaPipe)
 * continue operando offline após o primeiro carregamento, sem cachear endpoints de API POST
 * nem qualquer imagem pessoal da webcam (RNF02).
 */

const STATIC_CACHE = 'ergoai-static-v1';
const MEDIAPIPE_CACHE = 'ergoai-mediapipe-v1';
const APP_SHELL_URLS = ['/', '/index.html', '/assets/img/logo.png'];

function isMediaPipeAsset(url) {
  return (
    url.pathname.startsWith('/mediapipe/') ||
    url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('@mediapipe/tasks-vision') ||
    url.hostname === 'storage.googleapis.com' && url.pathname.includes('mediapipe-models')
  );
}

function isStaticAsset(url, origin) {
  if (url.origin !== origin) return false;
  return (
    url.pathname.startsWith('/assets/') ||
    /\.(js|css|png|jpg|jpeg|gif|svg|webp|woff2?|mp4)$/i.test(url.pathname)
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(APP_SHELL_URLS))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  const allowed = new Set([STATIC_CACHE, MEDIAPIPE_CACHE]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => !allowed.has(key)).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Nunca intercepta endpoints da API backend (RAG/feedback)
  if (url.pathname.startsWith('/api/')) return;

  // 1. Cache-First para WASM e modelos do MediaPipe (local ou CDN fallback)
  if (isMediaPipeAsset(url)) {
    event.respondWith(
      caches.open(MEDIAPIPE_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const networkResponse = await fetch(request);
        if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
          cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      }),
    );
    return;
  }

  // 2. Network-First com fallback para index.html em navegações SPA
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match('/index.html');
          return cached || Response.error();
        }),
    );
    return;
  }

  // 3. Stale-While-Revalidate para assets estáticos do frontend
  if (isStaticAsset(url, self.location.origin)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((response) => {
            if (response.ok) {
              cache.put(request, response.clone());
            }
            return response;
          })
          .catch(() => cached);
        return cached || networkPromise;
      }),
    );
  }
});
