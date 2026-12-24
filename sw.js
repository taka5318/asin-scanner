// オフライン用に画面を保存する。オンライン時は古い画面を返さず最新版を優先する。
const CACHE = 'asin-scanner-v1.14.0';

const SHELL = [
  './',
  './index.html',
  './app.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/candidates.js',
  './js/chart.js',
  './js/count.js',
  './js/dom.js',
  './js/format.js',
  './js/history.js',
  './js/kaitori.js',
  './js/keepa.js',
  './js/lookup.js',
  './js/model.js',
  './js/parts.js',
  './js/profit.js',
  './js/reader.js',
  './js/recent.js',
  './js/result.js',
  './js/scan.js',
  './js/scanner.js',
  './js/settings.js',
  './js/state.js',
  './js/stock.js',
  './js/store.js',
  './js/tally.js',
  './js/theme.js',
  './js/view.js',
  './vendor/zxing.min.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
];
const STATIC_PATHS = ['vendor/', 'icons/'].map((dir) => new URL(dir, self.registration.scope).pathname);

self.addEventListener('install', (ev) => {
  ev.waitUntil(
    caches.open(CACHE)
      // Firefox の HTTP キャッシュから旧版を新しい CacheStorage に写さない。
      .then((c) => c.addAll(SHELL.map((path) => new Request(path, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('asin-scanner-v') && k !== CACHE)
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Keepa/GASへの問い合わせは毎回ネットに行く。キャッシュすると古い相場を見てしまう
  if (url.origin !== self.location.origin) return;

  // ZXing(330KB)とアイコンは版の中で変わらない。版ごとに入れ直しているので保存版を先に使い、
  // 店内の弱い電波で毎回ダウンロードし直さない
  if (STATIC_PATHS.some((dir) => url.pathname.startsWith(dir))) {
    ev.respondWith(caches.open(CACHE).then(async (cache) => {
      const saved = await cache.match(req);
      if (saved) return saved;
      const res = await fetch(req, { cache: 'no-store' });
      if (res.ok) ev.waitUntil(cache.put(req, res.clone()));
      return res;
    }));
    return;
  }

  // ?gas= を含むURLを端末のキャッシュキーに保存しない。
  // ラベル印刷（label.html）は別の画面なので、スキャナの画面を代わりに返さない
  const page = url.pathname.endsWith('/label.html') ? 'label.html' : '';
  const cacheKey = req.mode === 'navigate' ? new Request(new URL(page, self.registration.scope).href) : req;
  const networkRequest = req.mode === 'navigate' ? cacheKey : req;
  ev.respondWith(
    fetch(networkRequest, { cache: 'no-store' }).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        ev.waitUntil(caches.open(CACHE).then((c) => c.put(cacheKey, copy)));
      }
      return res;
    }).catch(async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(cacheKey)) || Response.error();
    })
  );
});
