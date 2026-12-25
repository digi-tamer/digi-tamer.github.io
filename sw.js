// 서비스 워커 (러브 판 첫 화면, love2d_deploy/deploy_root.sh 가 빌드 번호와 미리 받기 목록을 채운다)
// - 이미지, 소리 같은 에셋(assets/): 웹판과 같다. 캐시 먼저 보여 주고 뒤에서 새로 받아 갱신 (보관 빌드 v/ 도 같은 캐시를 쓴다)
// - 러브 판 실행 파일(love.js, love.wasm, game.js, game.data 등): 설치할 때 이 빌드 것을 미리 받아 두고, 주소에 빌드 번호(?b=)가 있어 캐시 먼저
// - 페이지, 그 밖의 코드, version.json: 항상 네트워크에서 새로 받고(no-cache), 오프라인일 때만 캐시
const BUILD = "1798163190481";
const CACHE = "digi-tamer";
const LOVE_CACHE = "digi-tamer-love-" + BUILD;
const PRECACHE = ["./", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png", "game.js?b=1798163190481", "game.data?b=1798163190481", "love.js?b=1798163190481", "love.wasm?b=1798163190481", "net.js?b=1798163190481", "cloud.js?b=1798163190481", "peerjs.min.js", "supabase.js", "records.js", "lsmig.js", "webaudio.js", "testiso.js"];
const ASSET = /\/assets\/.+\.(png|webp|jpg|jpeg|gif|woff2?|ttf|ogg|mp3|wav|m4a)(\?|$)/;
const PINNED = /[?&]b=\d+/;

self.addEventListener("install", (e) => {
  self.skipWaiting();
  // 하나라도 못 받으면 설치를 실패시키지 않는다 (다음 방문 때 다시)
  e.waitUntil(caches.open(LOVE_CACHE).then((c) => Promise.all(PRECACHE.map((u) => c.add(new Request(u, { cache: "no-cache" })).catch(() => {})))));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith("digi-tamer-love-") && k !== LOVE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  if (ASSET.test(req.url)) {
    e.respondWith(
      caches.open(CACHE).then((cache) =>
        cache.match(req).then((hit) => {
          const net = () => fetch(req)
            .then((res) => (res.ok && cache.put(req, res.clone()), res))
            .catch(() => hit || Response.error());
          if (hit) { if (!/[?&]h=/.test(req.url)) e.waitUntil(net().catch(() => {})); return hit; }
          return net();
        }),
      ),
    );
    return;
  }
  // 빌드 번호가 붙은 러브 판 실행 파일: 내용이 바뀌면 주소가 바뀐다 → 캐시에 있으면 그대로
  if (PINNED.test(req.url)) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(LOVE_CACHE).then((c) => c.put(req, copy)); }
        return res;
      })),
    );
    return;
  }
  let fresh = req;
  try {
    fresh = req.mode === "navigate" ? new Request(req.url, { cache: "no-cache", credentials: "same-origin" }) : new Request(req, { cache: "no-cache" });
  } catch {}
  e.respondWith(
    fetch(fresh)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(req.mode === "navigate" ? LOVE_CACHE : CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      // 오프라인: 같은 주소 캐시, 첫 화면 이동이면 주소 뒤 ?code= 같은 것을 무시하고 첫 화면 캐시
      .catch(() => caches.match(req).then((hit) => hit || (req.mode === "navigate" ? caches.match(req, { ignoreSearch: true }) : null)).then((hit) => hit || Response.error())),
  );
});
