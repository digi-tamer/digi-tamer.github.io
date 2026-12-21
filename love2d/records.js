// 판 기록 제출, 옛 규칙 보관 빌드 연결 (러브 판 자바스크립트 쪽)
// 본서버 src/net/cloud.ts submitPending, addMyPending 과 src/pwa.ts archiveUrl 을 옮긴 것이다.
// Lua 쪽(game/records.lua)이 다리 요청 crec* 으로 부른다. 로그인과 접속 확인은 cloud.js 의 것(window.CLOUD_API)을 쓴다.
(function () {
  'use strict';
  var API = window.CLOUD_API;
  var dec = function (s) { return decodeURIComponent(s || ''); };

  // ───────── 검증 대기에 올리기 (본서버 submitPending) ─────────
  async function submitPending(nickname, version, replay) {
    if (!API || !API.user() || API.kicked()) return false; // 다른 기기로 넘어간 기기는 기록을 올리지 않는다
    if (!(await API.checkSession())) return false;
    try {
      var c = await API.sb();
      var r = await c.from('digitamer_pending').insert({ user_id: API.user().id, nickname: nickname, version: version, replay: replay });
      return !r.error;
    } catch (e) {
      return false;
    }
  }

  // ───────── 검증 중인 내 기록 (이 기기, 본서버 readMyPending, addMyPending 그대로) ─────────
  var MY_PENDING = 'digi-tamer.myPending';
  function readMyPending() {
    try { return JSON.parse(localStorage.getItem(MY_PENDING) || '[]').filter(function (x) { return Date.now() - x.at < 3 * 3600000; }); } catch (e) { return []; }
  }
  function addMyPending(r, season) {
    try { localStorage.setItem(MY_PENDING, JSON.stringify(readMyPending().concat([Object.assign({ season: season }, r, { at: Date.now() })]).slice(-20))); } catch (e) { /* 저장 못 하면 표시만 안 함 */ }
  }

  // ───────── 옛 규칙 보관 빌드 (본서버 archiveUrl) ─────────
  // 보관 빌드는 본서버 자리 첫 화면 아래 v/ 에만 있다: 규칙 지문 폴더 v/lh-<지문>/ 먼저, 없으면 예전 방식 버전 폴더 v/<버전>/
  async function archiveUrl(v, lh) {
    var dirs = [];
    if (/^[0-9a-f]{12}$/.test(lh)) dirs.push('/v/lh-' + lh + '/');
    if (/^\d+\.\d+\.\d+$/.test(v)) dirs.push('/v/' + v + '/');
    for (var i = 0; i < dirs.length; i++) {
      try {
        var r = await fetch(dirs[i] + 'version.json?' + Date.now(), { cache: 'no-store' });
        if (r.status === 404) continue;
        if (!r.ok) return { state: 'unknown' };
        var j = await r.json();
        if (j && j.v) return { state: 'ok', url: dirs[i] };
      } catch (e) { return { state: 'unknown' }; }
    }
    return { state: 'none' };
  }

  // ───────── 로그인 전에 끝난 판 보관 (본서버 main.ts keepOffline, flushOffline 그대로, 같은 저장 자리) ─────────
  var OFFLINE_KEY = 'digi-tamer.offlineReplays', OFFLINE_MAX = 8;
  function readOffline() {
    try { var l = JSON.parse(localStorage.getItem(OFFLINE_KEY) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; }
  }
  function writeOffline(l) {
    // 저장 공간이 모자라면 오래된 것부터 버린다
    for (var n = l.length; n >= 0; n--) {
      try { if (n) localStorage.setItem(OFFLINE_KEY, JSON.stringify(l.slice(l.length - n))); else localStorage.removeItem(OFFLINE_KEY); return; } catch (e) { /* 하나 줄여서 다시 */ }
    }
  }
  function keepOffline(r) {
    var l = readOffline().concat([Object.assign({}, r, { at: Date.now() })]);
    // 넘치면 클리어 아닌 것(무한, 도전)부터, 그다음 오래된 것부터
    while (l.length > OFFLINE_MAX) {
      var i = l.findIndex(function (x) { return !x.row.cleared; });
      l.splice(i >= 0 ? i : 0, 1);
    }
    writeOffline(l);
  }
  // 주간 시즌 키 (본서버 src/net/week.ts weekKey)
  function weekKey(d) {
    var kst = new Date((d || new Date()).getTime() + 9 * 3600000);
    var day = (kst.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() - day)).toISOString().slice(0, 10);
  }
  var isRaid = function (d) { return d === 'raid' || d === 'raid_h'; };
  var flushing = false, armed = false, nickname = '테이머';
  // 구글 로그인 직후: 보관한 판을 순서대로 제출 (클리어가 먼저 들어가야 그 덱으로 한 도전 기록도 검증된다). 반환: 제출한 수
  async function flushOffline() {
    if (flushing) return 0; // 겹쳐도 한 번만 (두 번 제출하지 않게)
    var l = readOffline();
    if (!l.length || !API || !API.user() || API.kicked()) return 0;
    flushing = true;
    try {
      var week = weekKey(), sent = 0, left = [];
      for (var i = 0; i < l.length; i++) {
        var r = l[i];
        // 주간 레이드는 그 주 보스로만 검증: 지난주 판은 버린다
        if (isRaid(r.row.difficulty) && r.row.week !== week) continue;
        var ok = await submitPending(nickname, r.version, r.snap);
        if (!ok) { left.push(r); continue; }
        sent++;
        addMyPending(Object.assign({}, r.row, { week: r.row.difficulty === 'daily' ? r.row.week : week }), r.row.season || SEASON);
      }
      // 제출하는 사이 새로 보관된 판은 남긴다
      var added = readOffline().filter(function (x) { return !l.some(function (y) { return y.at === x.at && y.row.time_ms === x.row.time_ms; }); });
      writeOffline(left.concat(added));
      return sent;
    } finally { flushing = false; }
  }
  var SEASON = 0;
  window.addEventListener('online', function () { if (armed) void flushOffline(); });
  window.setInterval(function () { if (armed && readOffline().length && API && API.user() && !API.kicked()) void flushOffline(); }, 120000);

  var H = window.CLOUD_HANDLERS || (window.CLOUD_HANDLERS = {});
  // a[0] = 닉네임, a[1] = 버전, a[2] = 리플레이 JSON (모두 %, 빈칸, 줄바꿈만 %XX 로 바꾼 글)
  H.crecup = function (a) {
    var replay;
    try { replay = JSON.parse(dec(a[2])); } catch (e) { return Promise.resolve({ ok: false }); }
    return submitPending(dec(a[0]), dec(a[1]), replay).then(function (ok) { return { ok: ok }; });
  };
  H.crecmy = function () { return Promise.resolve({ json: JSON.stringify(readMyPending()) }); };
  // a[0] = 기록 줄 JSON, a[1] = 지금 시즌
  H.crecmyadd = function (a) {
    try { addMyPending(JSON.parse(dec(a[0])), Number(a[1]) || 0); } catch (e) { /* 잘못된 줄은 버린다 */ }
    return Promise.resolve({ ok: true });
  };
  // a[0] = 리플레이 JSON, a[1] = 기록 줄 JSON, a[2] = 버전, a[3] = 난이도
  H.creckeep = function (a) {
    try { keepOffline({ snap: JSON.parse(dec(a[0])), row: JSON.parse(dec(a[1])), version: dec(a[2]), diff: dec(a[3]) }); } catch (e) { return Promise.resolve({ ok: false }); }
    return Promise.resolve({ ok: true });
  };
  // 로그인 확인 뒤 보관한 판 제출: a[0] = 닉네임, a[1] = 지금 시즌. 이 뒤로 2분마다, 다시 연결될 때도 제출한다
  H.crecflush = function (a) {
    nickname = dec(a[0]) || '테이머'; SEASON = Number(a[1]) || 0; armed = true;
    return flushOffline().then(function (n) { return { sent: n }; });
  };
  H.crecarch = function (a) { return archiveUrl(dec(a[0]), dec(a[1])); };
  // 보관 빌드로 가기: a[0] = 주소(/v/ 아래만), a[1] = 이어할 판 JSON (없으면 "-"). 판은 본서버 이어하기 자리에 둔다 (보관 빌드가 읽는다)
  H.crecgo = function (a) {
    var url = dec(a[0]);
    if (!/^\/v\/(lh-[0-9a-f]{12}|\d+\.\d+\.\d+)\/(\?[A-Za-z0-9_=&%.~\-]*)?$/.test(url)) return Promise.reject(new Error('허용하지 않는 주소입니다.'));
    if (a[1] && a[1] !== '-') {
      try { localStorage.setItem('digi-tamer.resume', JSON.stringify(JSON.parse(dec(a[1])))); } catch (e) { return Promise.reject(e); }
    }
    location.href = url;
    return Promise.resolve({ ok: true });
  };
})();
