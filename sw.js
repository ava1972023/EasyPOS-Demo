/**
 * EasyPOS by TORBLOOM — Offline-First PWA Service Worker
 * Manages versioned static asset precaching and old-cache cleanup.
 */
const CACHE_VERSION = 'easypos-pwa-v1.3.0';

const PRECACHE_ASSETS = [
    './',
    './index.html',
    './manifest.json',
    './favicon.ico',
    './db/easypos-db.js',
    './db/portable-file-adapter.js',
    './db/master-hub-sync.js',
    './assets/css/tailwind-easypos.css',
    './assets/fonts/fonts.css',
    './assets/fonts/Sarabun-Light.ttf',
    './assets/fonts/Sarabun-Regular.ttf',
    './assets/fonts/Sarabun-Medium.ttf',
    './assets/fonts/Sarabun-SemiBold.ttf',
    './assets/fonts/Sarabun-Bold.ttf',
    './assets/fonts/LiberationSans-Regular.ttf',
    './assets/fonts/LiberationSans-Bold.ttf',
    './assets/vendor/lucide.local.js',
    './assets/vendor/chart.local.js',
    './assets/vendor/qrcode.local.js',
    './assets/vendor/xlsx.local.js',
    './assets/icons/icon.svg',
    './assets/icons/icon-32.png',
    './assets/icons/icon-192.png',
    './assets/icons/icon-512.png',
    './assets/images/menu-1.svg',
    './assets/images/menu-2.svg',
    './assets/images/menu-3.svg',
    './assets/images/menu-4.svg',
    './assets/images/menu-5.svg',
    './assets/images/menu-6.svg',
    './assets/images/menu-placeholder.svg'
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_VERSION)
            .then((cache) => cache.addAll(PRECACHE_ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys
                    .filter((key) => key !== CACHE_VERSION)
                    .map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/')) return;

    event.respondWith(
        caches.match(req, { ignoreSearch: true }).then((cached) => {
            if (cached) return cached;
            return fetch(req).then((networkRes) => {
                if (networkRes && networkRes.status === 200 && networkRes.type === 'basic') {
                    const copy = networkRes.clone();
                    caches.open(CACHE_VERSION).then((cache) => cache.put(req, copy));
                }
                return networkRes;
            }).catch(() => {
                if (req.mode === 'navigate') {
                    return caches.match('./index.html');
                }
                return new Response('', { status: 503, statusText: 'Offline' });
            });
        })
    );
});
