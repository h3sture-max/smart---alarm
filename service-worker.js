/* Smart Alarm Service Worker
   비유: 앱과 인터넷 사이에 서 있는 '비서'. 처음 방문 때 필요한 파일을
   서랍(Cache Storage)에 넣어 두었다가, 오프라인이면 서랍에서 꺼내 줍니다. */
'use strict';
const VERSION = 'v1.1.0';
const CACHE = 'smart-alarm-' + VERSION;
const ASSETS = [
  './', './index.html', './style.css', './script.js', './manifest.json',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-192.png', './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png', './icons/favicon-64.png',
  './sounds/classic.wav', './sounds/digital.wav', './sounds/bell.wav', './sounds/emergency.wav',
  './sounds/gentle.wav', './sounds/chime.wav', './sounds/pulse.wav',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('smart-alarm-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 음원·아이콘: 캐시 우선 (용량이 크고 거의 바뀌지 않음)
  if (/\/(sounds|icons)\//.test(url.pathname)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(res => {
        if (res.ok && res.status === 200) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      }))
    );
    return;
  }

  // 앱 화면(HTML/CSS/JS): 네트워크 우선, 실패하면 캐시 (오프라인에서도 기본 화면 표시)
  event.respondWith(
    fetch(req).then(res => {
      if (res.ok && res.status === 200) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => {
      if (hit) return hit;
      if (req.mode === 'navigate') return caches.match('./index.html');
      return new Response('', { status: 504, statusText: 'offline' });
    }))
  );
});

// 알림 클릭: 열려 있는 앱 창을 앞으로 가져오고, 버튼(스누즈 등) 동작을 전달
self.addEventListener('notificationclick', event => {
  const { action } = event;
  const tag = event.notification.tag;
  event.notification.close();
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = list.find(c => c.url.startsWith(self.registration.scope)) || list[0];
    if (client) {
      client.postMessage({ type: 'notification-click', action, tag });
      try { await client.focus(); } catch (e) { /* 포커스 불가 */ }
      return;
    }
    await self.clients.openWindow('./');
  })());
});
