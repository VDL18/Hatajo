/**
 * Hatajo (Control Ganadero) — Service Worker Offline-First
 * Estrategia: Cache-First para archivos estáticos locales + limpieza automática de versiones previas.
 * Rutas estrictamente relativas compatibles con subruta GitHub Pages (./).
 */
'use strict';

const CACHE_VERSION = 'control-ganadero-static-v2.18.0';

const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './db.js',
  './fotos.js',
  './hato.js',
  './termo.js',
  './repro_analytics.js',
  './iatf.js',
  './reproduccion.js',
  './pesajes.js',
  './sanidad.js',
  './potreros.js',
  './informes.js',
  './fotos_backup.js',
  './app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) =>
        Promise.all(
          STATIC_ASSETS.map((url) =>
            fetch(new Request(url, { cache: 'reload' })).then((response) => {
              if (!response || !response.ok) {
                throw new Error(
                  `Error precargando recurso estático "${url}" (HTTP ${response ? response.status : 'sin respuesta'})`
                );
              }
              return cache.put(url, response);
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_VERSION)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
      .then(() =>
        self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      )
      .then((clients) => {
        clients.forEach((client) => {
          client.postMessage({
            type: 'SW_ACTIVATED',
            version: CACHE_VERSION
          });
        });
      })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'PING_SW') {
    const reply = {
      type: 'SW_STATUS',
      version: CACHE_VERSION,
      ready: true
    };
    if (event.source && typeof event.source.postMessage === 'function') {
      event.source.postMessage(reply);
    }
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  // Solo interceptar peticiones GET del mismo origen
  if (request.method !== 'GET') {
    return;
  }

  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(request)
        .then((networkResponse) => {
          if (
            networkResponse &&
            networkResponse.status === 200 &&
            networkResponse.type === 'basic'
          ) {
            const responseClone = networkResponse.clone();
            caches.open(CACHE_VERSION).then((cache) => {
              cache.put(request, responseClone);
            });
          }
          return networkResponse;
        })
        .catch(() => {
          if (request.mode === 'navigate') {
            return caches
              .match('./index.html', { ignoreSearch: true })
              .then((fallback) => fallback || caches.match('./', { ignoreSearch: true }));
          }
          return new Response('Recurso no disponible sin conexión.', {
            status: 503,
            statusText: 'Offline',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        });
    })
  );
});
