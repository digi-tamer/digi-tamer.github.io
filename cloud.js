// 구글 로그인, 프로필 클라우드 저장 (러브 판)
// 본서버 src/net/cloud.ts 의 로그인, 프로필 불러오기와 저장, 한 계정 한 기기, 우편함, 읽기 함수를 그대로 옮긴 것이다.
// 여러 기기 저장 합치기(mergeProfiles)는 본서버 src/profile.ts merge3 를 그대로 옮겼다.
// 저장 대기, 0.8초 모으기, 판 도중 모으기, 앱을 내릴 때 바로 보내기는 Lua 가 멈춰 있어도(탭이 숨겨짐) 돌아야 해서 여기서 한다.
// Lua 쪽(game/cloudnet.lua)은 다리(index.html HANDLERS 의 c* 요청)로 부르고, 이쪽에서 생긴 일(합친 프로필, 친구 코드,
// 계정 초기화, 운영 되돌리기, 다른 기기 접속, 로그인 상태 바뀜)은 /bridge/cev<번호>.lua 파일로 알린다.
// 판 기록 제출(digitamer_pending)은 records.js 가 한다 (아래 window.CLOUD_API 로 로그인과 접속 확인을 같이 쓴다).
(function () {
  'use strict';
  var SB_URL = window.SB_URL, KEY = window.SB_KEY;
  var client = null, clientP = null, user = null;
  // 시험 배포(/test/): 서버에 저장하지 않고, 기기 접속도 차지하지 않는다 (웹 cloud.ts TEST_BUILD 와 같은 자리)
  var TEST = window.DT_MODE === 'test';

  // ───────── 첫 방문 정보 (본서버 src/net/firstVisit.ts 그대로) ─────────
  var FIRST_VISIT_KEY = 'first_visit_info', REF_MAX = 300, PROFILE_KEY = 'digi-tamer.profile';
  (function recordFirstVisit() {
    try {
      if (localStorage.getItem(FIRST_VISIT_KEY)) return;
      var before = localStorage.getItem(PROFILE_KEY) !== null;
      var ref = document.referrer.trim().slice(0, REF_MAX);
      var v = before ? { referrer: 'before', at: null } : { referrer: ref || 'direct', at: new Date().toISOString() };
      localStorage.setItem(FIRST_VISIT_KEY, JSON.stringify(v));
    } catch (e) { /* 저장소를 못 쓰는 브라우저 */ }
  })();
  function firstVisit() {
    try {
      var v = JSON.parse(localStorage.getItem(FIRST_VISIT_KEY) || 'null');
      if (!v || typeof v.referrer !== 'string') return null;
      var at = typeof v.at === 'string' && !Number.isNaN(Date.parse(v.at)) ? v.at : null;
      return { referrer: v.referrer.slice(0, REF_MAX) || 'direct', at: at };
    } catch (e) { return null; }
  }

  // ───────── Lua 에 알리기 ─────────
  var evN = 0;
  function luaEvent(obj) {
    evN++;
    var bytes = new TextEncoder().encode('return ' + window.toLua(obj));
    try { Module.FS_createPath('/', 'bridge', true, true); } catch (e) {}
    try { Module.FS_unlink('/bridge/cev' + evN + '.lua'); } catch (e) {}
    try { Module.FS_createDataFile('/bridge', 'cev' + evN + '.lua', bytes, true, true); } catch (e) { console.error('클라우드 알림 실패', e); }
  }
  function userOut(u) { return u ? { id: u.id, email: u.email || '' } : null; }

  // ───────── 클라이언트 (본서버 sb) ─────────
  function loadLib() {
    if (window.supabase) return Promise.resolve();
    return new Promise(function (ok, no) {
      var s = document.createElement('script');
      s.src = 'supabase.js';
      s.onload = function () { ok(); };
      s.onerror = function () { no(new Error('supabase.js 를 받지 못했습니다.')); };
      document.head.appendChild(s);
    });
  }
  /** 서버가 멈췄을 때 로그인이 풀리지 않게 한다 (2026-12-30).
   *  로그인 갱신 요청에 서버가 402(사용량 초과로 정지), 429, 500 같은 답을 주면 supabase-js 는 로그인이 만료된 것으로 보고
   *  저장된 로그인을 지운다. 갱신 토큰이 정말 거절된 답(400, 401, 403)만 그대로 넘기고, 나머지는 "잠시 뒤 다시"(503)로 바꾼다 */
  function authFetch(base) {
    return function (url, opt) {
      return base(url, opt).then(function (r) {
        var u = String((url && url.url) || url);
        if (u.indexOf('/auth/v1/token') < 0 || u.indexOf('grant_type=refresh_token') < 0) return r;
        if (r.ok || r.status === 400 || r.status === 401 || r.status === 403 || r.status === 503) return r;
        return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } });
      });
    };
  }
  function sb() {
    if (!clientP) {
      clientP = loadLib().then(function () {
        client = window.supabase.createClient(SB_URL, KEY, { global: { fetch: authFetch(window.fetch.bind(window)) }, auth: { flowType: 'pkce', persistSession: true, detectSessionInUrl: true, autoRefreshToken: true } });
        client.auth.onAuthStateChange(function (_e, s) {
          var nu = (s && s.user) || null;
          if ((nu && nu.id) !== (user && user.id)) { user = nu; if (inited) luaEvent({ kind: 'user', user: userOut(user) }); }
        });
        return client;
      });
      clientP.catch(function () { clientP = null; });
    }
    return clientP;
  }

  /** 앱 시작 때: 저장된 로그인, 구글에서 돌아온 경우 처리 (본서버 initCloud) */
  var inited = false;
  async function initCloud() {
    try {
      var c = await sb();
      // 서버가 멈춰 있으면 갱신을 되풀이하느라 오래 걸리므로 8초만 기다린다. 늦게 되살아난 로그인은 onAuthStateChange 가 알린다
      var r = await Promise.race([c.auth.getSession(), new Promise(function (ok) { setTimeout(function () { ok({}); }, 8000); })]);
      if (!r.data && user) r = { data: { session: { user: user } } };
      user = (r.data && r.data.session && r.data.session.user) || null;
      // 주소창의 로그인 코드 정리 (뒤로 버튼 지킴 칸 history.state 는 그대로 둔다)
      if (location.search.includes('code=')) {
        var u = new URL(location.href);
        u.searchParams.delete('code');
        history.replaceState(history.state, '', u.pathname + (u.search ? u.search : '') + u.hash);
      }
    } catch (e) {
      user = null;
    }
    inited = true;
    return user;
  }
  // 페이지를 열자마자 시작한다 (게임 파일을 받는 동안 구글에서 받은 코드를 세션으로 바꾼다)
  var initP = initCloud();

  async function signInGoogle() {
    var c = await sb();
    var r = await c.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.pathname === '/' ? location.origin : location.origin + location.pathname } });
    if (r.error) throw r.error;
  }
  async function signOut() {
    var c = await sb();
    await c.auth.signOut().catch(function () {});
    user = null;
  }

  /** 이번 로그인에서 처음 만든 계정인가 */
  var newAccount = false;
  async function sendFirstVisit(c, uid) {
    var v = firstVisit();
    if (!v) { newAccount = false; return; }
    var r = await c.from('digitamer_profiles').update({ first_referrer: v.referrer, first_visit_at: v.at }).eq('user_id', uid).is('first_referrer', null);
    if (!r.error) newAccount = false;
  }
  async function loadCloudProfile() {
    if (!user) return null;
    try {
      var c = await sb();
      var r = await c.from('digitamer_profiles').select('nickname,friend_code,data,updated_at').eq('user_id', user.id).maybeSingle();
      if (r.error) return 'error';
      if (!r.data) newAccount = true;
      if (r.data && r.data.data && r.data.data.version) tellSrv(r.data.data);
      return r.data ? Object.assign({}, r.data, { base: sentAs(r.data.data && r.data.data.savedAt) || storedBase() }) : null;
    } catch (e) {
      return 'error';
    }
  }

  // ───────── 한 계정 한 기기 (본서버와 같은 저장 키: 같은 주소의 본서버 창과 같은 기기로 본다) ─────────
  var SESSION_ID = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  var kicked = false, claimed = false;
  var SESSION_KEY = 'digi-tamer.sessionId';
  var prevSession = (function () { try { return localStorage.getItem(SESSION_KEY); } catch (e) { return null; } })();
  var OPENED_AT = Date.now();
  function judge(s, at) {
    if (!s || s === SESSION_ID) { if (s) claimed = true; else void claimSession(); return; }
    if (!claimed && prevSession && s === prevSession && at !== undefined && at < OPENED_AT) { void claimSession(); return; }
    kick();
  }
  function kick() { if (kicked) return; kicked = true; pending = null; clearTimeout(saveTimer); luaEvent({ kind: 'kick' }); }
  async function claimSession() {
    if (TEST || !user) return false;
    try {
      var c = await sb();
      var r = await c.from('digitamer_sessions').upsert({ user_id: user.id, session: SESSION_ID, updated_at: new Date().toISOString() });
      if (!r.error) { claimed = true; try { localStorage.setItem(SESSION_KEY, SESSION_ID); } catch (e) { /* */ } }
      return !r.error;
    } catch (e) { return false; }
  }
  var sessionAt = 0;
  async function checkSession(maxAge) {
    maxAge = maxAge || 0;
    if (TEST || !user || kicked) return !kicked;
    if (maxAge && Date.now() - sessionAt < maxAge) return true;
    sessionAt = Date.now();
    try {
      var c = await sb();
      var r = await c.from('digitamer_sessions').select('session,updated_at').eq('user_id', user.id).maybeSingle();
      if (r.error) return true;
      var row = r.data;
      judge(row ? row.session : null, row && row.updated_at ? Date.parse(row.updated_at) : undefined);
    } catch (e) { /* 확인 실패는 끊지 않는다 */ }
    return !kicked;
  }

  // ───────── 여러 기기 저장 합치기 (본서버 src/profile.ts merge3 그대로) ─────────
  var COUNTERS = new Set(['exp', 'hexp', 'powerSpent', 'hexpSpent', 'stats.games', 'stats.wins', 'stats.kills', 'stats.bossKills', 'stats.crafts', 'stats.expEarned', 's2Exp', 's2HExp', 's2Spent', 's2HSpent', 's2Shop', 's2HShop']);
  var MAXES = new Set(['round', 'bestRound', 'rushBest', 'raidBest', 'rushBestH', 'raidBestH']);
  var isObj = function (v) { return !!v && typeof v === 'object' && !Array.isArray(v); };
  function merge3(s, b, m, path) {
    var last = path.slice(path.lastIndexOf('.') + 1);
    if (path === 'codex') {
      var out = Object.assign({}, isObj(s) ? s : {});
      if (isObj(m)) for (var e of Object.entries(m)) { var k = e[0], v = e[1]; if (!out[k] || v < out[k]) out[k] = v; }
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
      for (var key of new Set(Object.keys(s).concat(Object.keys(m)))) {
        var mv = merge3(s[key], isObj(b) ? b[key] : undefined, m[key], path ? path + '.' + key : key);
        if (mv !== undefined) o[key] = mv;
      }
      return o;
    }
    return JSON.stringify(m) === JSON.stringify(b) ? s : m;
  }
  /** 유물에 쓴 EXP 는 합친 유물 단계로 다시 계산한다 (값 식은 src/data/powerups.ts 와 같다).
   *  쓴 EXP 를 기기별로 더하고 빼면 유물 단계와 어긋날 수 있다 (유물은 비었는데 쓴 EXP 만 남던 것, 2027-01-02) */
  var RELIC_BASE = { atk: 400, spd: 150, mana: 150, boss: 450, gold: 150, growth: 150, luck: 400, sell: 100, wisp: 400, wood: 200 };
  function relicSpent(p) {
    var r = isObj(p.relics2) ? p.relics2 : {}, n = 0, h = 0;
    Object.keys(RELIC_BASE).forEach(function (k) {
      var lv = Math.min(20, Math.max(0, Number(r[k]) || 0));
      for (var l = 0; l < lv; l++) { var j = l % 10, c = Math.round((RELIC_BASE[k] * (j + 1) * (1 + 0.1 * j)) / 10) * 10; if (l < 10) n += c; else h += c; }
    });
    p.s2Spent = n; p.s2HSpent = h;
    return p;
  }
  /** 기준 없이 합치기 (본서버 src/profile.ts mergeNoBase 그대로): 누적 값은 큰 쪽, 유물은 EXP 를 더 많이 쓴 쪽 */
  function mergeNoBase(a, b) {
    var num = function (v) { return Number(v) || 0; };
    var n = num(a.savedAt) > num(b.savedAt) ? a : b, o = n === a ? b : a;
    if (n.season !== o.season) return Object.assign({}, n);
    // 기준이 없으니 한쪽에만 있는 것은 지운 것으로 보지 않고 남긴다 (오래된 기기로 접속하면 덱과 클리어 표시가 지워지던 것)
    var r = merge3(o, undefined, n, ''), os = o.stats || {}, ns = n.stats || {};
    // 같은 난이도 덱이 양쪽에 있으면 나중에 저장한 덱
    var late = function (x, y) {
      var out = Object.assign({}, x, y);
      Object.keys(x || {}).forEach(function (k) { if (num(x[k] && x[k].at) > num(out[k] && out[k].at)) out[k] = x[k]; });
      return out;
    };
    if (r.decks) r.decks = late(o.decks, n.decks);
    Object.keys(r.seasons || {}).forEach(function (k) {
      if (r.seasons[k] && r.seasons[k].decks) r.seasons[k].decks = late(((o.seasons || {})[k] || {}).decks, ((n.seasons || {})[k] || {}).decks);
    });
    r.stats = Object.assign({}, r.stats);
    ['games', 'wins', 'kills', 'bossKills', 'crafts', 'expEarned'].forEach(function (k) { r.stats[k] = Math.max(num(os[k]), num(ns[k])); });
    var w = num(o.exp) + num(o.powerSpent) > num(n.exp) + num(n.powerSpent) ? o : n;
    r.exp = num(w.exp); r.powerSpent = num(w.powerSpent);
    var h = num(o.hexp) + num(o.hexpSpent) > num(n.hexp) + num(n.hexpSpent) ? o : n;
    r.hexp = num(h.hexp); r.hexpSpent = num(h.hexpSpent);
    ['s2Exp', 's2HExp', 's2Shop', 's2HShop'].forEach(function (k) { r[k] = Math.max(num(o[k]), num(n[k])); });
    var q = num(o.s2Spent) + num(o.s2HSpent) > num(n.s2Spent) + num(n.s2HSpent) ? o : n;
    r.relics2 = Object.assign({}, q.relics2); r.s2Spent = num(q.s2Spent); r.s2HSpent = num(q.s2HSpent);
    return r;
  }
  /** 본서버 setProfileMerger 에 넣는 함수: 합친 것을 이 기기 프로필로 (계정 정보는 이 기기 것), Lua 의 current 는 알림으로 바꾼다 */
  function merger(server, base, mine) {
    var merged = relicSpent(base ? merge3(server, base, mine, '') : mergeNoBase(server, mine));
    merged.account = mine.account;
    return merged;
  }

  // ───────── 저장 (본서버 saveCloudProfile, flush 그대로) ─────────
  var saveTimer = 0;
  var pending = null;
  var base = null;
  var lastLoaded = null;
  var lastSent = null;
  function sentKey(row) { return JSON.stringify([row.nickname, row.friend_code, Object.assign({}, row.data, { savedAt: undefined })]); }
  function setCloudBase(d) { base = d && typeof d === 'object' ? JSON.parse(JSON.stringify(d)) : null; lastSent = null; keepBase(); }
  // 마지막으로 서버와 맞춘 프로필을 기기에도 남긴다 (본서버 cloud.ts keepBase, 같은 열쇠)
  var BASE_KEY = 'digi-tamer.cloudBase';
  function keepBase() {
    if (TEST) return;
    try {
      if (!base) localStorage.removeItem(BASE_KEY);
      else if (user) localStorage.setItem(BASE_KEY, JSON.stringify({ id: user.id, data: base }));
    } catch (e) { /* 저장소 없음 */ }
  }
  function storedBase() {
    if (TEST || !user) return null;
    try {
      var v = JSON.parse(localStorage.getItem(BASE_KEY) || 'null');
      return v && v.id === user.id && v.data && typeof v.data === 'object' ? v.data : null;
    } catch (e) { return null; }
  }
  // 서버로 보낸 저장본 (본서버 cloud.ts keepSent, sentAs 그대로): 서버 것이 이 기기가 보낸 것이면 그것을 기준으로 써서 같은 EXP 를 두 번 더하지 않는다
  var SENT_KEY = 'digi-tamer.cloudSent';
  var sentList = [];
  if (!TEST) {
    try { var sv = JSON.parse(localStorage.getItem(SENT_KEY) || 'null'); if (sv && sv.id && sv.data) sentList.push(sv); } catch (e) { /* 깨짐 */ }
    try { var sd = JSON.parse(localStorage.getItem('digi-tamer.profile') || 'null'); if (sd && sd.account && sd.account.id && sd.savedAt) sentList.push({ id: sd.account.id, data: sd }); } catch (e) { /* 깨짐 */ }
  }
  function keepSent(data) {
    if (!user) return;
    var v = { id: user.id, data: JSON.parse(JSON.stringify(data)) };
    sentList.push(v);
    if (sentList.length > 5) sentList.shift();
    try { localStorage.setItem(SENT_KEY, JSON.stringify(v)); } catch (e) { /* 저장소 없음 */ }
  }
  function sentAs(at) {
    if (at == null || !user) return null;
    for (var i = sentList.length - 1; i >= 0; i--) if (sentList[i].id === user.id && sentList[i].data.savedAt === at) return sentList[i].data;
    return null;
  }
  var fixFired = false;
  // ───────── 서버가 확인한 EXP (2027-01-01 사용자 결정: 기기 EXP 가 서버보다 많으면 서버 값으로 맞춘 뒤 시작) ─────────
  // 저장할 때 서버가 장부에 맞춰 깎은 값을 응답으로 받아 이 기기 프로필과 저장 기준(base)에도 반영한다
  var EXP_COLS = 'friend_code,saved:data->savedAt,fix:data->fixAt,exp:data->exp,powerSpent:data->powerSpent,hexp:data->hexp,hexpSpent:data->hexpSpent,s2Exp:data->s2Exp,s2HExp:data->s2HExp,relics2:data->relics2';
  function numOf(v) { return Number(v) || 0; }
  function expTotals(d) { return { n: numOf(d.exp) + numOf(d.powerSpent), h: numOf(d.hexp) + numOf(d.hexpSpent) }; }
  function tellSrv(d) { try { var t = expTotals(d); luaEvent({ kind: 'srv', n: t.n, h: t.h, relics: JSON.stringify(d.relics2 || {}) }); } catch (e) { console.error('EXP 알림 실패', e); } }
  /** 서버가 깎은 칸만 {칸: 줄어든 양}. 깎인 것이 없으면 null (서버가 더 많은 것은 지급 대기 판이라 그대로 둔다) */
  function expCut(sent, srv) {
    var a = expTotals(sent), b = expTotals(srv), cut = null;
    [[a.n > b.n, ['exp', 'powerSpent', 's2Exp']], [a.h > b.h, ['hexp', 'hexpSpent', 's2HExp']]].forEach(function (x) {
      if (x[0]) x[1].forEach(function (k) { var v = numOf(sent[k]) - numOf(srv[k]); if (v) { cut = cut || {}; cut[k] = v; } });
    });
    return cut;
  }
  async function resetCloudProfile() {
    if (TEST || !user) return false;
    try {
      var c = await sb();
      // 완전 삭제 (docs/supabase_digitamer_reset_account.sql): 프로필, 랭킹 기록, 덱. 이 기기에 남은 그 계정의 판도 지운다
      var r1 = await c.rpc('digitamer_reset_account');
      if (r1.error) return false;
      clearTimeout(saveTimer); pending = null; base = null; lastSent = null;
      ['digi-tamer.offlineReplays', 'digi-tamer.expUp', 'digi-tamer.myPending', 'digi-tamer.resume', 'digi-tamer.love.resume'].forEach(function (k) { try { localStorage.removeItem(k); } catch (e) { /* */ } });
      return true;
    } catch (e) { return false; }
  }
  var lazy = false;
  function setCloudLazy(on) {
    if (lazy === on) return;
    lazy = on;
    if (!on && pending) { clearTimeout(saveTimer); saveTimer = window.setTimeout(function () { void flush(); }, 800); }
  }
  function saveCloudNow() {
    if (!pending) return;
    clearTimeout(saveTimer);
    void flush();
  }
  function saveCloudProfile(row) {
    if (TEST || !user || kicked) return;
    pending = row;
    if (lazy) { clearTimeout(saveTimer); return; }
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(function () { void flush(); }, 800);
  }
  async function flush() {
    var row = pending;
    pending = null;
    if (!row || !user || kicked) return;
    var key = sentKey(row);
    if (key === lastSent) return;
    if (!(await checkSession(60000))) return;
    var ok = false;
    try {
      var c = await sb();
      var data = JSON.parse(JSON.stringify(row.data));
      var merged = false;
      if (!base) base = storedBase();
      {
        var r1 = await c.from('digitamer_profiles').select('saved:data->savedAt, reset:data->resetAt, fix:data->fixAt').eq('user_id', user.id).maybeSingle();
        var at = r1.data, e1 = r1.error;
        var srvAt = at ? at.saved : undefined;
        var resetAt = Number(at ? at.reset : undefined) || 0;
        if (!e1 && resetAt && resetAt > (Number(data.account ? data.account.since : undefined) || 0)) { luaEvent({ kind: 'reset' }); return; }
        var fixAt = Number(at ? at.fix : undefined) || 0;
        if (!e1 && fixAt && fixAt > (Number(data.fixSeen) || 0)) { if (!fixFired) { fixFired = true; luaEvent({ kind: 'fix' }); } return; }
        if (!e1 && srvAt != null && srvAt !== (base ? base.savedAt : undefined)) { var own = sentAs(srvAt); if (own) { base = own; keepBase(); } }
        if (!e1 && srvAt != null && srvAt !== (base ? base.savedAt : undefined)) {
          var r0 = await c.from('digitamer_profiles').select('data').eq('user_id', user.id).maybeSingle();
          var srv = r0.data ? r0.data.data : undefined;
          if (r0.error) throw r0.error; // 서버 기록을 못 받았으면 덮지 않고 다시 시도한다
          if (srv && srv.savedAt !== (base ? base.savedAt : undefined)) {
            data = merger(srv, base, data); merged = true;
            base = srv; keepBase(); // 저장이 실패해 다시 보낼 때 같은 EXP 를 두 번 더하지 않게
            row = Object.assign({}, row, { data: data });
          }
        }
      }
      data.dev = deviceId();
      keepSent(data);
      var r = await c.from('digitamer_profiles').upsert({ user_id: user.id, nickname: row.nickname, friend_code: row.friend_code, data: data, updated_at: new Date().toISOString() }).select(EXP_COLS).maybeSingle();
      ok = !r.error;
      // 이 저장이 그대로 들어간 응답일 때만 (저장 시각이 같음) 깎인 값을 본다
      var same = ok && r.data && r.data.saved === data.savedAt, cut = same ? expCut(data, r.data) : null;
      var kept = data;
      if (cut) { kept = JSON.parse(JSON.stringify(data)); Object.keys(cut).forEach(function (k) { kept[k] = numOf(kept[k]) - cut[k]; }); keepSent(kept); }
      if (ok) { base = kept; keepBase(); lastSent = key; } // 아래 알림이 실패해도 기준은 남게 먼저
      var srvCode = r.data ? r.data.friend_code : null;
      // 합친 프로필은 본서버처럼 이 기기 프로필이 된다 (Lua current 를 바꾼다)
      if (merged) luaEvent({ kind: 'merged', json: JSON.stringify(data) });
      if (cut) luaEvent({ kind: 'trim', cut: cut });
      if (same) tellSrv(r.data);
      if (ok && srvCode && srvCode !== row.friend_code) { data.friendCode = srvCode; luaEvent({ kind: 'code', code: srvCode }); }
      if (ok && newAccount) await sendFirstVisit(c, user.id).catch(function () {});
    } catch (e) { /* 아래에서 다시 */ }
    if (!ok && !pending) { pending = row; clearTimeout(saveTimer); saveTimer = window.setTimeout(function () { void flush(); }, 10000); }
  }
  // 앱을 내리거나 닫을 때 모아 둔 저장을 바로 보낸다
  var now = function () { if (pending) { clearTimeout(saveTimer); void flush(); } };
  window.addEventListener('pagehide', now);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') now(); });

  // ───────── 우편함, 읽기 (본서버 그대로) ─────────
  async function claimGrants() {
    if (TEST || !user) return [];
    try {
      var c = await sb();
      var r = await c.rpc('digitamer_claim_grants2');
      if (r.error) r = await c.rpc('digitamer_claim_grants');
      if (r.error || !Array.isArray(r.data)) return [];
      return r.data.filter(function (g) { return (g.kind === 'exp' || g.kind === 'hexp') && Number.isFinite(Number(g.amount)); })
        .map(function (g) { return Object.assign({}, g, { amount: Math.round(Number(g.amount)) }); });
    } catch (e) { return []; }
  }
  async function fetchMyCoopClears() {
    if (!user) return null;
    try {
      var c = await sb();
      var r = await c.from('digitamer_records').select('difficulty,created_at,deck').eq('user_id', user.id).eq('mode', 'coop').eq('cleared', true).limit(200);
      return r.error || !r.data ? null : r.data;
    } catch (e) { return null; }
  }
  async function fetchVerifiedDeck(difficulty, season) {
    if (!user) return null;
    try {
      var c = await sb();
      var r = await c.from('digitamer_decks').select('deck,updated_at').eq('user_id', user.id).eq('difficulty', difficulty).limit(1);
      var row = !r.error && r.data && r.data[0];
      if (!row || !row.deck || !row.deck.units || !row.deck.units.length || (row.deck.season || 0) !== season) return null;
      return { units: row.deck.units, upg: row.deck.upg || [], upl: row.deck.upl || undefined, aug: row.deck.aug || undefined, stk: row.deck.stk || undefined, at: Date.parse(row.updated_at) || Date.now() };
    } catch (e) { return null; }
  }
  async function hasDarkClear(season) {
    if (!user) return false;
    try {
      var c = await sb();
      var r = await c.from('digitamer_records').select('user_id').eq('user_id', user.id).eq('difficulty', 'dark').eq('cleared', true).eq('season', season).limit(1);
      return !r.error && !!(r.data && r.data.length);
    } catch (e) { return false; }
  }
  async function fetchChampionBoards(season) {
    if (!user) return null;
    try {
      var c = await sb();
      var r = await c.rpc('digitamer_champion_boards2', { p_season: season });
      return r.error ? null : (r.data || []);
    } catch (e) { return null; }
  }
  async function fetchDailyFirsts() {
    if (!user) return null;
    try {
      var c = await sb();
      var r = await c.rpc('digitamer_daily_firsts');
      return r.error ? null : (r.data || []);
    } catch (e) { return null; }
  }

  var DEVICE_KEY = 'digi-tamer.device';
  var device = '';
  function deviceId() {
    if (device) return device;
    try { device = localStorage.getItem(DEVICE_KEY) || ''; } catch (e) { /* */ }
    if (!/^[0-9a-f]{32}$/.test(device)) {
      var b = new Uint8Array(16);
      crypto.getRandomValues(b);
      device = Array.from(b).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      try { localStorage.setItem(DEVICE_KEY, device); } catch (e) { /* */ }
    }
    return device;
  }

  // 기록 제출(records.js), 여럿이 하는 판 대기실(net.js)이 같이 쓰는 것: 클라이언트 하나(본서버 sb, realtimeClient 와 같이 하나만 만든다),
  // 로그인한 사용자, 다른 기기 접속, 접속 확인, 기기 번호(본서버 deviceId), Lua 에 알리기
  window.CLOUD_API = { sb: sb, user: function () { return user; }, kicked: function () { return kicked; }, checkSession: checkSession, deviceId: deviceId, event: luaEvent };

  // ───────── 다리 요청 (index.html HANDLERS 에 붙인다) ─────────
  // 인자 a[0] 은 Lua 가 %, 빈칸, 줄바꿈만 %XX 로 바꾼 글이다 (solorun.lua esc 와 같은 방식)
  var dec = function (s) { return decodeURIComponent(s || ''); };
  var json = function (v) { return { json: JSON.stringify(v === undefined ? null : v) }; };
  window.CLOUD_HANDLERS = {
    cinit: function () { return initP.then(function (u) { return { user: userOut(u) }; }); },
    // 구글로 넘어가기 전에 저장 폴더(로그인 전 기록)를 IndexedDB 로 내려쓰고, 끝나기를 기다린 뒤 이동한다 (index.html LOVE_FLUSH)
    clogin: function () {
      var flush = window.LOVE_FLUSH ? window.LOVE_FLUSH(4000) : Promise.resolve(false);
      return flush.then(function () { return signInGoogle(); }).then(function () { return { ok: true }; });
    },
    cout: function () { return signOut().then(function () { return { ok: true }; }); },
    cload: function () {
      return loadCloudProfile().then(function (row) {
        if (row === 'error') return { state: 'error' };
        if (!row) return { state: 'none' };
        lastLoaded = row.data;
        return { state: 'row', nickname: row.nickname, friend_code: row.friend_code, updated_at: row.updated_at, data: JSON.stringify(row.data === undefined ? null : row.data), base: row.base ? JSON.stringify(row.base) : '' };
      });
    },
    // 기준: N = 없음, L = 방금 불러온 서버 것, 그 밖은 JSON
    cbase: function (a) {
      var v = a[0] || 'N';
      if (v === 'N') setCloudBase(null);
      else if (v === 'L') setCloudBase(lastLoaded);
      else setCloudBase(JSON.parse(dec(v)));
      return Promise.resolve({ ok: true });
    },
    csave: function (a) { saveCloudProfile(JSON.parse(dec(a[0]))); return Promise.resolve({ ok: true }); },
    cnow: function () { saveCloudNow(); return Promise.resolve({ ok: true }); },
    clazy: function (a) { setCloudLazy(a[0] === '1'); return Promise.resolve({ ok: true }); },
    creset: function () { return resetCloudProfile().then(function (ok) { return { ok: ok }; }); },
    cclaim: function () { return claimSession().then(function (ok) { return { ok: ok }; }); },
    ccheck: function (a) { return checkSession(Number(a[0]) || 0).then(function (ok) { return { ok: ok }; }); },
    cgrants: function () { return claimGrants().then(json); },
    ccoop: function () { return fetchMyCoopClears().then(json); },
    cvdeck: function (a) { return fetchVerifiedDeck(dec(a[0]), Number(a[1])).then(json); },
    cdark: function (a) { return hasDarkClear(Number(a[0])).then(function (ok) { return { ok: ok }; }); },
    cchamp: function (a) { return fetchChampionBoards(Number(a[0])).then(json); },
    cdfirst: function () { return fetchDailyFirsts().then(json); },
    // 다른 기기 접속 뒤 "이 기기로 다시 접속" (본서버 location.reload)
    creload: function () { location.reload(); return Promise.resolve({ ok: true }); }
  };
})();
