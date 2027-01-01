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

  // ───────── 함께하기, 협동하기 기록 (본서버 submitRecord, submitMultiReplay 그대로) ─────────
  // 기록은 검증기를 거치지 않고 표 digitamer_records 에 바로 넣는다. row 는 Lua 가 만든 기록 줄 (user_id, week, season 은 여기서 붙인다)
  async function submitRecord(r, season) {
    if (!API || !API.user() || API.kicked()) return false; // 다른 기기로 넘어간 기기는 기록을 올리지 않는다
    if (!(await API.checkSession())) return false;
    try {
      var c = await API.sb();
      var row = Object.assign({}, r, { user_id: API.user().id, week: weekKey(), season: season });
      // 실패하면 같은 줄 그대로 다시 넣는다. 시즌 칸을 빼고 넣으면 베타 시즌 0 기록이 된다 (2027-01-01 54건)
      // 저장은 됐는데 응답만 못 받은 것일 수 있어, 다시 넣기 전에 같은 판이 있는지 본다
      var error = null;
      for (var i = 0; i < 3; i++) {
        if (i) {
          await new Promise(function (ok) { setTimeout(ok, 1500 * i); });
          var had = await c.from('digitamer_records').select('id').eq('user_id', row.user_id).eq('season', season).eq('difficulty', row.difficulty).eq('mode', row.mode).eq('round', row.round).eq('time_ms', row.time_ms).gte('created_at', new Date(Date.now() - 600000).toISOString()).limit(1);
          if (had.error) { error = had.error; continue; }
          if (had.data && had.data.length) return true;
        }
        error = (await c.from('digitamer_records').insert(row)).error;
        if (!error) return true;
      }
      return !error;
    } catch (e) {
      return false;
    }
  }
  // 같은 판은 팀원 모두가 같은 key 로 올리고, 서버는 가장 긴 것 하나만 남긴다
  async function submitMultiReplay(key, replay) {
    if (!API || !API.user() || API.kicked()) return false;
    try {
      var c = await API.sb();
      var r = await c.rpc('digitamer_mreplay_put', { p_key: key, p_replay: replay });
      return !r.error && r.data === true;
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
  var OFFLINE_KEY = 'digi-tamer.offlineReplays', OFFLINE_MAX = 20;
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
      var week = weekKey(), sent = 0, left = [], marks = [];
      for (var i = 0; i < l.length; i++) {
        var r = l[i];
        // 주간 레이드는 그 주 보스로만 검증: 지난주 판은 버린다
        if (isRaid(r.row.difficulty) && r.row.week !== week) continue;
        var ok = await submitPending(nickname, r.version, r.snap);
        if (!ok) { left.push(r); continue; }
        sent++;
        addMyPending(Object.assign({}, r.row, { week: r.row.difficulty === 'daily' ? r.row.week : week }), r.row.season || SEASON);
        // 로그인 전에 깬 판의 덱이 아직 그대로면 랭킹 반영 덱으로 (본서버 markDeckRanked: Lua 프로필이 한다)
        if (r.row.cleared && r.deckAt) marks.push({ diff: r.diff, at: r.deckAt });
      }
      // 제출하는 사이 새로 보관된 판은 남긴다
      var added = readOffline().filter(function (x) { return !l.some(function (y) { return y.at === x.at && y.row.time_ms === x.row.time_ms; }); });
      writeOffline(left.concat(added));
      // 제출한 판이 있으면 Lua 에 알린다 (덱 랭킹 반영 표시, 검증 중 기록 다시 읽기, 알림). 2분마다 하는 제출도 같은 길
      if (sent && API && API.event) API.event({ kind: 'recflush', sent: sent, marks: marks });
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
  // a[0] = 기록 줄 JSON, a[1] = 시즌 (본서버 seasonOf(version))
  H.crecrec = function (a) {
    var row;
    try { row = JSON.parse(dec(a[0])); } catch (e) { return Promise.resolve({ ok: false }); }
    return submitRecord(row, Number(a[1]) || 0).then(function (ok) { return { ok: ok }; });
  };
  // a[0] = 판 key, a[1] = 리플레이 JSON
  H.crecmrep = function (a) {
    var replay;
    try { replay = JSON.parse(dec(a[1])); } catch (e) { return Promise.resolve({ ok: false }); }
    return submitMultiReplay(dec(a[0]), replay).then(function (ok) { return { ok: ok }; });
  };
  H.crecmy = function () { return Promise.resolve({ json: JSON.stringify(readMyPending()) }); };
  // a[0] = 기록 줄 JSON, a[1] = 지금 시즌
  H.crecmyadd = function (a) {
    try { addMyPending(JSON.parse(dec(a[0])), Number(a[1]) || 0); } catch (e) { /* 잘못된 줄은 버린다 */ }
    return Promise.resolve({ ok: true });
  };
  // a[0] = 리플레이 JSON, a[1] = 기록 줄 JSON, a[2] = 버전, a[3] = 난이도, a[4] = 저장한 클리어 덱 시각 (없으면 "-", 본서버 deckAt)
  H.creckeep = function (a) {
    try {
      var r = { snap: JSON.parse(dec(a[0])), row: JSON.parse(dec(a[1])), version: dec(a[2]), diff: dec(a[3]) };
      var deckAt = Number(a[4]);
      if (a[4] && a[4] !== '-' && Number.isFinite(deckAt)) r.deckAt = deckAt;
      keepOffline(r);
    } catch (e) { return Promise.resolve({ ok: false }); }
    return Promise.resolve({ ok: true });
  };
  // 로그인 확인 뒤 보관한 판 제출: a[0] = 닉네임, a[1] = 지금 시즌. 이 뒤로 2분마다, 다시 연결될 때도 제출한다
  H.crecflush = function (a) {
    nickname = dec(a[0]) || '테이머'; SEASON = Number(a[1]) || 0; armed = true;
    return flushOffline().then(function (n) { return { sent: n }; });
  };
  // ───────── EXP 확인용 리플레이 (2026-12-25: 검증이 끝나야 지급) ─────────
  // 판이 끝나는 순간 여기에 먼저 보관하고, 랭킹 제출이 끝나면 지운다. 비로그인 판과 랭킹에 올리지 않는 판, 제출하지 못한 판은 digitamer_guest_submit 으로 보낸다
  //  { ref, version, seat, replay, uid(보관할 때 계정), sid(이번 접속에서 제출을 기다리는 중이면 그 표시), at }
  var EXPUP = 'digi-tamer.expUp', EXPUP_MAX = 20, SID = String(Date.now()) + Math.random(), expBusy = false, expArmed = false;
  function readUp() { try { var l = JSON.parse(localStorage.getItem(EXPUP) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } }
  function writeUp(l) {
    for (var n = Math.min(l.length, EXPUP_MAX); n >= 0; n--) {
      try { if (n) localStorage.setItem(EXPUP, JSON.stringify(l.slice(l.length - n))); else localStorage.removeItem(EXPUP); return; } catch (e) { /* 저장 공간이 모자라면 오래된 것부터 */ }
    }
  }
  var uidNow = function () { var u = API && API.user(); return u ? u.id : null; };
  async function flushUp() {
    if (expBusy || !API || API.kicked()) return;
    expBusy = true;
    try {
      var l = readUp();
      for (var i = 0; i < l.length; i++) {
        var x = l[i], drop = Date.now() - x.at > 14 * 86400000;
        if (!drop) {
          if (x.sid === SID || (x.uid && x.uid !== uidNow())) continue;
          try {
            var c = await API.sb();
            var r = await c.rpc('digitamer_guest_submit', { p_device: API.deviceId(), p_ref: x.ref, p_version: x.version, p_seat: x.seat, p_replay: Object.assign({}, x.replay, x.fc ? { fc: x.fc } : {}, x.rec ? { rec: x.rec } : {}) });
            drop = !r.error && r.data === true;
          } catch (e) { /* 다음에 다시 */ }
        }
        if (drop) writeUp(readUp().filter(function (y) { return y.ref !== x.ref; }));
      }
    } finally { expBusy = false; }
  }
  window.addEventListener('online', function () { if (expArmed) void flushUp(); });
  window.setInterval(function () { if (expArmed && readUp().length) void flushUp(); }, 120000);
  // a[0] = 판 이름, a[1] = 버전, a[2] = 자리(혼자하기 "-"), a[3] = 리플레이 JSON, a[4] = "1" 바로 보내기, "0" 랭킹 제출을 기다리기, a[5] = 친구 코드 (서버가 같은 코드의 계정에만 잇는다)
  H.crecxhold = function (a) {
    try {
      var ref = dec(a[0]), now = a[4] === '1';
      writeUp(readUp().filter(function (y) { return y.ref !== ref; }).concat([{ ref: ref, version: dec(a[1]), seat: a[2] === '-' ? null : Number(a[2]), replay: JSON.parse(dec(a[3])), fc: a[5] ? dec(a[5]) : undefined, rec: recOf(a[6], a[7]), uid: uidNow(), sid: now ? undefined : SID, at: Date.now() }]));
      if (now) void flushUp();
    } catch (e) { return Promise.resolve({ ok: false }); }
    return Promise.resolve({ ok: true });
  };
  // 함께하기, 협동하기 랭킹 기록 (서버가 검증한 뒤 계정이 이어질 때 랭킹에 올린다)
  function recOf(j, season) { try { var r = j ? JSON.parse(dec(j)) : null; return r ? Object.assign(r, { season: Number(season) || 0 }) : undefined; } catch (e) { return undefined; } }
  // a[0] = 판 이름, a[1] = 기록 JSON, a[2] = 시즌: 보관한 판의 기록을 바꾼다 (클리어 덱을 고른 뒤)
  H.crecxrec = function (a) {
    var ref = dec(a[0]), rec = recOf(a[1], a[2]);
    if (rec) writeUp(readUp().map(function (y) { if (y.ref === ref) y.rec = rec; return y; }));
    return Promise.resolve({ ok: true });
  };
  // a[0] = 판 이름, a[1] = "1" 랭킹으로 제출됨(지움), "0" 제출 실패(이 통로로 보낸다), "2" 기록은 올라갔고 리플레이만 실패(기록 없이 보낸다)
  H.crecxdone = function (a) {
    var ref = dec(a[0]);
    if (a[1] === '1') writeUp(readUp().filter(function (y) { return y.ref !== ref; }));
    else { writeUp(readUp().map(function (y) { if (y.ref === ref) { delete y.sid; if (a[1] === '2') delete y.rec; } return y; })); void flushUp(); }
    return Promise.resolve({ ok: true });
  };
  // 앱 시작: 지난 접속에서 못 보낸 판 보내기
  H.crecxflush = function () { expArmed = true; void flushUp(); return Promise.resolve({ ok: true }); };
  // ───────── 저장 되돌리기 감지 (2026-12-29 사용자 결정, docs/exp_book_design.md 11장) ─────────
  // 혼자하기 이어하기 저장을 30초마다 읽어 "명령 몇 개까지의 지문"을 서버에 적는다. 저장을 되돌리면 앞서 적은 지문과 맞지 않는다
  // 지문 계산은 검증기 tools/verify-pending.ts markHash 와 같아야 한다 (틱과 명령 이름만)
  var MARK_KEY = 'digi-tamer.love.resume', markLast = '';
  function markHash(log) {
    var h = 7;
    for (var i = 0; i < log.length; i++) {
      var s = log[i][0] + ',' + log[i][1] + ';';
      for (var j = 0; j < s.length; j++) h = (h * 131 + s.charCodeAt(j)) % 4294967291;
    }
    return h;
  }
  async function sendMark() {
    if (!expArmed || !API || API.kicked()) return;
    try {
      var s = JSON.parse(localStorage.getItem(MARK_KEY) || 'null');
      if (!s || s.kind !== 'solo' || !Array.isArray(s.log) || !s.log.length) return;
      var h = markHash(s.log), k = s.seed + ':' + s.log.length + ':' + h;
      if (k === markLast) return;
      var c = await API.sb(), r = await c.rpc('digitamer_run_mark', { p_device: API.deviceId(), p_seed: s.seed, p_n: s.log.length, p_h: h });
      if (!r.error) markLast = k;
    } catch (e) { /* 보내지 못한 지문은 다음 차례에 */ }
  }
  window.setInterval(function () { void sendMark(); }, 30000);
  // 검증 결과: a[0] = 기다리는 가장 오래된 판의 시각, a[1] = "1" 비로그인으로 한 판을 이 계정에 잇기
  H.crecxp = function (a) {
    return (async function () {
      var out = [], c = await API.sb(), since = Math.max(0, Math.floor(Number(a[0]) || 0));
      if (API.user() && a[1] === '1') await c.rpc('digitamer_guest_link', { p_device: API.deviceId() });
      var rs = await Promise.all([API.user() ? c.rpc('digitamer_exp_mine', { p_since: since }) : null, c.rpc('digitamer_guest_exp', { p_device: API.deviceId(), p_since: since })]);
      ((rs[0] && rs[0].data) || []).forEach(function (x) { out.push(x); });
      ((rs[1] && rs[1].data) || []).forEach(function (x) { out.push({ run: x.ref, exp_max: x.exp_max, note: x.note }); });
      return { json: JSON.stringify(out) };
    })();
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
  // ───────── 웹판에서 하던 판 (본서버 src/net/record.ts loadResume, clearResume 의 저장 자리 "digi-tamer.resume") ─────────
  // 러브 판 이어하기는 "digi-tamer.love.resume" 에 따로 둔다. 웹판 판은 그 규칙 보관 빌드(v/lh-<지문>/)가 같은 자리를 읽어 이어한다
  var WEB_RESUME = 'digi-tamer.resume';
  H.crecweb = function () {
    var v = null;
    try { v = localStorage.getItem(WEB_RESUME); } catch (e) { /* 저장소를 못 쓰는 브라우저 */ }
    return Promise.resolve({ v: v || '' });
  };
  H.crecwebdel = function () {
    try { localStorage.removeItem(WEB_RESUME); } catch (e) { /* */ }
    return Promise.resolve({ ok: true });
  };

  // ───────── 운영 통계 (본서버 cloud.ts logUsage, logGame, logPractice 그대로) ─────────
  // 테스트 빌드(본서버 TEST_BUILD, 러브 판 records.lua M.SUBMIT = false)에서는 Lua 가 부르지 않는다
  var usageSent = new Set();
  // a[0] = 모드, a[1] = 버전. 접속 통계: 하루, 모드마다 한 번
  H.clogu = function (a) {
    var mode = dec(a[0]), version = dec(a[1]);
    var day = new Date().toDateString() + mode;
    if (usageSent.has(day)) return Promise.resolve({ ok: false });
    usageSent.add(day);
    return (async function () {
      try {
        var c = await API.sb();
        await c.rpc('digitamer_log_usage', { p_device: API.deviceId(), p_mode: mode, p_version: version });
      } catch (e) { /* 통계 실패는 무시 */ }
      return { ok: true };
    })();
  };
  // a[0] = 판 통계 JSON. 판 통계: 승리, 패배, 포기 모두
  H.clogg = function (a) {
    var s;
    try { s = JSON.parse(dec(a[0])); } catch (e) { return Promise.resolve({ ok: false }); }
    return (async function () {
      try {
        var c = await API.sb();
        await c.rpc('digitamer_log_game', { p: Object.assign({}, s, { device: API.deviceId() }) });
      } catch (e) { /* 통계 실패는 무시 */ }
      return { ok: true };
    })();
  };
  // a[0] = 연습 측정 JSON. 측정이 끝날 때마다 한 줄 (기기당 하루 PRACTICE_LOG_DAY 개까지)
  var PRACTICE_LOG_DAY = 200;
  H.clogp = function (a) {
    var s;
    try { s = JSON.parse(dec(a[0])); } catch (e) { return Promise.resolve({ ok: false }); }
    return (async function () {
      try {
        var k = 'digi-tamer.practiceLog', day = new Date().toDateString();
        var cnt = { day: day, n: 0 };
        try { var v = JSON.parse(localStorage.getItem(k) || 'null'); if (v && v.day === day) cnt = v; } catch (e) { /* */ }
        if (cnt.n >= PRACTICE_LOG_DAY) return { ok: false };
        cnt.n++;
        try { localStorage.setItem(k, JSON.stringify(cnt)); } catch (e) { /* */ }
        var cl = await API.sb();
        await cl.rpc('digitamer_log_practice', { p: Object.assign({}, s, { device: API.deviceId() }) });
      } catch (e) { /* 통계 실패는 무시 */ }
      return { ok: true };
    })();
  };
})();
