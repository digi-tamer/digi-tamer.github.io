// 본서버(웹판) 브라우저 저장소와 러브 판 저장 폴더 맞추기
//   본서버는 기록과 설정을 localStorage 에, 러브 판은 같은 열쇠 이름의 파일(저장 폴더 ls/ 아래, game/jsshim.lua localStorage 흉내)에 둔다.
//   두 판은 같은 주소(digi-tamer.github.io)라 localStorage 를 같이 본다.
//   1) 러브 판이 처음 열릴 때(Lua 가 시작하기 전, 저장 폴더를 IndexedDB 에서 다 읽은 뒤): 본서버 쪽이 바뀌었으면 가져온다.
//      프로필은 본서버 src/profile.ts merge3 규칙으로 합친다 (누적 값은 "마지막으로 맞춘 값" 기준으로 차이만 더해 두 번 더하지 않는다).
//   2) 러브 판이 저장한 것은 2초마다, 앱을 내리거나 닫을 때 localStorage 의 본서버 열쇠에 같은 형식으로 써 둔다.
//   마지막으로 맞춘 값(양쪽 글 그대로)은 localStorage "digi-tamer.love.mig" 에 둔다.
//   이어하기 판(digi-tamer.resume)은 규칙 지문이 달라 여기서 옮기지 않는다 (이어하기 호환 작업에서 다룬다).
(function () {
  'use strict';
  var SAVE_DIR = '/home/web_user/love/digitamer_love'; // game/conf.lua t.identity
  var MIG_KEY = 'digi-tamer.love.mig';
  var PROFILE = 'digi-tamer.profile', GUEST = 'digi-tamer.guestProfile';
  // 본서버와 러브 판이 같은 형식으로 쓰는 열쇠 (러브 판 Lua 가 localStorage 흉내로 읽고 쓰는 것만)
  var KEYS = [
    PROFILE, GUEST, 'digi-tamer.villageTutorial',
    'digi-tamer.volume', 'digi-tamer.evoBgm', 'digi-tamer.fxLite', 'digi-tamer.flip', 'digi-tamer.gfx', 'digi-tamer.dotStyle',
    'digi-tamer.skipConfirm', 'digi-tamer.showDps', 'digi-tamer.storyAuto', 'digi-tamer.bossReturn', 'digi-tamer.synChipsOpen',
    'digi-tamer.keymap', 'digi-tamer.orient', 'digi-tamer.hackTut', 'digi-tamer.dailySeen', 'digi-tamer.patchSeen'
  ];
  var JSON_KEYS = {}; JSON_KEYS[PROFILE] = 1; JSON_KEYS[GUEST] = 1;

  // ───────── 저장소 읽고 쓰기 ─────────
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) {
    try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); return true; } catch (e) { return false; }
  }
  // game/jsshim.lua lsPath 와 같은 파일 이름
  function filePath(k) { return SAVE_DIR + '/ls/' + k.replace(/[^A-Za-z0-9\-_.]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'); }); }
  function fs() { return window.Module && Module.FS; }
  function fGet(k) {
    try { return fs().readFile(filePath(k), { encoding: 'utf8' }); } catch (e) { return null; }
  }
  function fStamp(k) { try { var s = fs().stat(filePath(k)); return s.mtime.getTime() + ':' + s.size; } catch (e) { return 'x'; } }
  function fSet(k, v) {
    var F = fs();
    try {
      if (v === null) { try { F.unlink(filePath(k)); } catch (e) { /* 없음 */ } return true; }
      try { F.mkdir(SAVE_DIR); } catch (e) { /* 있음 */ }
      try { F.mkdir(SAVE_DIR + '/ls'); } catch (e) { /* 있음 */ }
      F.writeFile(filePath(k), v);
      return true;
    } catch (e) { console.error('저장 폴더 쓰기 실패 ' + k, e); return false; }
  }
  function loadMig() {
    try { var m = JSON.parse(lsGet(MIG_KEY) || 'null'); if (m && m.v === 1 && m.base) return m; } catch (e) { /* 깨짐 */ }
    return { v: 1, base: {} };
  }
  function saveMig(m) { lsSet(MIG_KEY, JSON.stringify(m)); }
  function parse(s) { try { var v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch (e) { return null; } }

  // ───────── 형식 맞추기 ─────────
  // 러브 판 JSON(Lua 표)은 빈 객체를 [] 로 쓸 수 있다. 본서버는 이 칸을 객체로 쓰므로 (배열에 키를 넣으면 저장할 때 사라짐) {} 로 바꾼다
  var OBJ_PATHS = ['relics', 'relics2', 'talents2', 'stats.best', 'decks', 'codex', 'xmas', 'dailyRes', 'seasons', 'startPick', 'account'];
  function fixShape(p) {
    if (!p || typeof p !== 'object') return p;
    OBJ_PATHS.forEach(function (path) {
      var ks = path.split('.'), o = p;
      for (var i = 0; i < ks.length - 1; i++) { o = o && o[ks[i]]; if (!o || typeof o !== 'object') return; }
      var last = ks[ks.length - 1];
      if (Array.isArray(o[last]) && o[last].length === 0) o[last] = {};
    });
    if (p.seasons && typeof p.seasons === 'object') {
      Object.keys(p.seasons).forEach(function (sid) {
        var s = p.seasons[sid];
        if (!s || typeof s !== 'object') return;
        if (Array.isArray(s.best) && !s.best.length) s.best = {};
        if (Array.isArray(s.decks) && !s.decks.length) s.decks = {};
      });
    }
    if (p.decks && typeof p.decks === 'object') {
      Object.keys(p.decks).forEach(function (d) { var x = p.decks[d]; if (x && Array.isArray(x.relics) && !x.relics.length) x.relics = {}; if (x && Array.isArray(x.sf) && !x.sf.length) x.sf = {}; });
    }
    return p;
  }
  // 러브 판 글 → 본서버 글 (JSON 은 본서버 JSON.stringify 와 같은 모양으로, 그 밖은 글 그대로)
  function toWeb(k, v) {
    if (v === null || !JSON_KEYS[k]) return v;
    var o = parse(v);
    return o ? JSON.stringify(fixShape(o)) : v;
  }

  // ───────── 프로필 합치기 (본서버 src/profile.ts merge3 그대로) ─────────
  var COUNTERS = new Set(['exp', 'hexp', 'powerSpent', 'hexpSpent', 'stats.games', 'stats.wins', 'stats.kills', 'stats.bossKills', 'stats.crafts', 'stats.expEarned', 's2Exp', 's2HExp', 's2Spent', 's2HSpent', 's2Shop', 's2HShop']);
  var MAXES = new Set(['round', 'bestRound', 'rushBest', 'raidBest', 'rushBestH', 'raidBestH']);
  var isObj = function (v) { return !!v && typeof v === 'object' && !Array.isArray(v); };
  function merge3(s, b, m, path) {
    var last = path.slice(path.lastIndexOf('.') + 1);
    if (path === 'codex') {
      var out = Object.assign({}, isObj(s) ? s : {});
      if (isObj(m)) Object.keys(m).forEach(function (k) { var v = m[k]; if (!out[k] || v < out[k]) out[k] = v; });
      return out;
    }
    if (path === 'savedAt') return m;
    if (path === 'dailyStarted') return String(s != null ? s : '') > String(m != null ? m : '') ? s : m;
    if (path === 'dailyWins') return Array.from(new Set([].concat(Array.isArray(s) ? s : [], Array.isArray(m) ? m : []))).sort();
    if (path === 'doneRuns') return Array.from(new Set([].concat(Array.isArray(s) ? s : [], Array.isArray(m) ? m : []))).slice(-300);
    if (path === 'expDone') return Array.from(new Set([].concat(Array.isArray(s) ? s : [], Array.isArray(m) ? m : []))).slice(-300);
    if (COUNTERS.has(path) && typeof m === 'number') return (typeof s === 'number' ? s : 0) + m - (typeof b === 'number' ? b : 0);
    if (MAXES.has(last) && (typeof m === 'number' || typeof s === 'number')) return Math.max(Number(s != null ? s : 0), Number(m != null ? m : 0));
    if (last === 'cleared' && (typeof m === 'boolean' || typeof s === 'boolean')) return !!s || !!m;
    if (isObj(m) && isObj(s)) {
      var o = {};
      new Set(Object.keys(s).concat(Object.keys(m))).forEach(function (key) {
        var mv = merge3(s[key], isObj(b) ? b[key] : undefined, m[key], path ? path + '.' + key : key);
        if (mv !== undefined) o[key] = mv;
      });
      return o;
    }
    return JSON.stringify(m) === JSON.stringify(b) ? s : m;
  }
  var accId = function (p) { return p && p.account && p.account.id ? p.account.id : ''; };
  var played = function (p) { return !!p && ((p.stats && p.stats.games) > 0 || p.exp > 0 || Object.keys(p.codex || {}).length > 0 || !!p.nickname); };
  /**
   * 두 프로필 합치기. base = 마지막으로 맞춘 것 (없으면 둘 가운데 먼저 저장한 것을 기준으로 봐서 누적 값을 두 번 더하지 않는다).
   * 계정이 다르면(한쪽만 로그인, 다른 계정) 섞지 않고 나중에 저장한 쪽을 쓴다. 버려지는 쪽이 로그인 전 기록이면
   * 본서버 로그인 전 기록 보관(digi-tamer.guestProfile, 로그아웃하면 되돌림)에 둔다. 계정 기록은 계정 서버에 남아 있다.
   */
  function mergeProfiles(L, W, B) {
    var newerW = (Number(W.savedAt) || 0) >= (Number(L.savedAt) || 0);
    if (accId(L) !== accId(W)) {
      var keep = newerW ? W : L, drop = newerW ? L : W;
      if (!accId(drop) && played(drop) && !lsGet(GUEST)) {
        var g = Object.assign({}, drop); delete g.account;
        return { p: keep, guest: JSON.stringify(fixShape(g)) };
      }
      return { p: keep };
    }
    if (!B || accId(B) !== accId(W)) B = newerW ? L : W; // 기준이 없으면 먼저 저장한 쪽
    var older = B === L || B === W;
    var merged = older ? merge3(newerW ? L : W, B, newerW ? W : L, '') : merge3(L, B, W, '');
    merged.account = (newerW ? W : L).account;
    if (merged.account === undefined) delete merged.account;
    merged.savedAt = Math.max(Number(L.savedAt) || 0, Number(W.savedAt) || 0);
    return { p: fixShape(merged) };
  }

  // ───────── 1) 처음 열릴 때: 가져오기 ─────────
  var mig = null, stamps = {}, importedKeys = [];
  function startImport() {
    if (!fs()) return;
    mig = loadMig();
    var pendingBase = {};
    KEYS.forEach(function (k) {
      var L = fGet(k), W = lsGet(k), b = mig.base[k] || null;
      var res = decide(k, L, W, b);
      if (res.L !== undefined && res.L !== L) { fSet(k, res.L); importedKeys.push(k); }
      if (res.W !== undefined && res.W !== W) lsSet(k, res.W);
      if (res.guest && !lsGet(GUEST)) { lsSet(GUEST, res.guest); fSet(GUEST, res.guest); }
      var nl = res.L !== undefined ? res.L : L, nw = res.W !== undefined ? res.W : W;
      pendingBase[k] = { l: nl, w: nw };
      stamps[k] = fStamp(k);
    });
    if (importedKeys.length) console.log('본서버 기록 가져옴: ' + importedKeys.join(', '));
    // 가져오지 않은 열쇠는 바로, 가져온 열쇠는 그 파일이 IndexedDB 에 내려써진 뒤에 기준을 바꾼다
    // (그 전에 앱이 꺼지면 다음에 열 때 다시 가져온다)
    Object.keys(pendingBase).forEach(function (k) { if (importedKeys.indexOf(k) < 0) mig.base[k] = pendingBase[k]; });
    saveMig(mig);
    if (!importedKeys.length) return;
    try {
      fs().syncfs(false, function (err) {
        if (err) { console.log('가져온 기록 내려쓰기 실패 ' + err); return; }
        importedKeys.forEach(function (k) { mig.base[k] = pendingBase[k]; });
        saveMig(mig);
      });
    } catch (e) { /* 다음에 다시 */ }
  }
  /** 열쇠 하나 판단: 돌려주는 L = 저장 폴더에 쓸 값, W = localStorage 에 쓸 값 (undefined 는 그대로) */
  function decide(k, L, W, b) {
    if (L === W) return {};
    var wChanged = !b || W !== b.w, lChanged = !b || L !== b.l;
    if (k === PROFILE || k === GUEST) {
      var Wp = W === null ? null : parse(W), Lp = L === null ? null : parse(L);
      if (!Wp && !Lp) return {};
      if (!Wp) return b && b.w !== null && W === null && !lChanged ? { L: null } : { W: toWeb(k, L) };
      if (!Lp) return b && b.l !== null && L === null && !wChanged ? { W: null } : { L: W };
      var Bp = b && b.w ? parse(b.w) : null;
      // 앱이 저장 폴더를 내려쓰기 전에 꺼져 러브 판 파일이 마지막으로 맞춘 것보다 예전 것이면 바뀐 것이 아니다
      if (b && lChanged && Bp && (Number(Lp.savedAt) || 0) < (Number(Bp.savedAt) || 0)) lChanged = false;
      if (b && !wChanged && !lChanged) return { L: W };
      if (b && wChanged && !lChanged) return { L: W };
      if (b && !wChanged && lChanged) return { W: toWeb(k, L) };
      if (k === GUEST) return (Number(Wp.savedAt) || 0) >= (Number(Lp.savedAt) || 0) ? { L: W } : { W: toWeb(k, L) };
      var r = mergeProfiles(Lp, Wp, b ? Bp : null);
      var s = JSON.stringify(r.p);
      return { L: s, W: s, guest: r.guest };
    }
    // 설정 같은 글 하나짜리
    if (W === null) return b && b.w !== null && !lChanged ? { L: null } : { W: L };
    if (L === null) return { L: W };
    if (b && !wChanged && lChanged) return { W: L };
    if (!b) return {}; // 처음 맞출 때 둘 다 있으면 각자 설정을 그대로 둔다
    return { L: W };
  }

  // ───────── 2) 러브 판이 저장한 것을 본서버 열쇠에 ─────────
  function exportNow() {
    if (!mig || !fs()) return;
    var changed = false;
    KEYS.forEach(function (k) {
      var st = fStamp(k);
      if (st === stamps[k]) return;
      stamps[k] = st;
      var L = fGet(k), b = mig.base[k] || { l: null, w: null };
      if (L === b.l) return;
      var W = lsGet(k), nw = toWeb(k, L);
      if (W !== b.w && W !== nw && (k === PROFILE || k === GUEST)) {
        // 그사이 본서버 창에서도 저장했다: 덮어쓰지 않고 다음에 러브 판을 열 때 합친다
        return;
      }
      if (W !== nw) lsSet(k, nw);
      mig.base[k] = { l: L, w: nw };
      changed = true;
    });
    if (changed) saveMig(mig);
  }

  // Lua 가 시작하기 직전 (저장 폴더를 다 읽은 뒤)
  var prevInit = Module.onRuntimeInitialized;
  Module.onRuntimeInitialized = function () {
    try { startImport(); } catch (e) { console.error('본서버 기록 가져오기 실패', e); }
    // 난수 씨앗: Lua 는 main.lua 의 math.randomseed 전에(모듈을 읽을 때) 새 프로필의 친구 코드를 만든다.
    // 씨앗이 없으면 모든 새 이용자가 같은 친구 코드를 받으므로 브라우저 난수를 /bridge/seed 에 두고 conf.lua 가 읽는다
    try {
      var a = new Uint32Array(1); crypto.getRandomValues(a);
      try { Module.FS_createPath('/', 'bridge', true, true); } catch (e) { /* 있음 */ }
      try { Module.FS_unlink('/bridge/seed'); } catch (e) { /* 없음 */ }
      Module.FS_createDataFile('/bridge', 'seed', new TextEncoder().encode(String(a[0] % 2147483647 + 1)), true, true);
    } catch (e) { /* conf.lua 는 시각으로 */ }
    if (prevInit) prevInit.apply(this, arguments);
  };
  setInterval(exportNow, 2000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') exportNow(); });
  window.addEventListener('pagehide', exportNow);
  window.addEventListener('beforeunload', exportNow);
  // 시험용 손잡이
  window.__lsmig = { exportNow: exportNow, merge3: merge3, mergeProfiles: mergeProfiles, decide: decide, KEYS: KEYS, filePath: filePath };
})();
