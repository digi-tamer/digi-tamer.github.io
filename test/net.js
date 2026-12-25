// 여럿이 하는 판(함께하기, 협동하기, 채팅) 통신 다리
// 본서버 src/net/peer.ts, room.ts, lobby.ts, supaLobby.ts, presence.ts 와 src/ui/online.ts 의 화면 밖 부분을 그대로 옮긴 것.
//   연결 방식은 본서버와 같다: 방과 판 진행은 PeerJS(브라우저끼리 직접 연결), 대기실 목록은 Supabase 실시간 Presence, 안 되면 PeerJS 대기실.
//   화면과 락스텝(판 진행 맞추기)은 Lua 쪽(game/netplay.lua, game/m_together.lua)에 있다.
// Lua → 여기: 한 줄 출력 "@@NET 명령 [JSON 배열 인자]"
// 여기 → Lua: /bridge/n<번호>.txt 에 한 줄에 JSON 하나씩 쓴다. Lua 가 읽고 "@@NET ack 번호" 를 내면 다음 묶음을 쓴다.
(function () {
  'use strict';
  // 러브 판 방과 대기실은 본서버와 따로 둔다 (본서버 시험 빌드 규칙 digitamer1-<표시>- 그대로, 표시는 src/testmode 의 TEST_TAG = "love")
  var PREFIX = 'digitamer1-test-';
  var APP_VERSION = '0';
  var NET_VER = '0';
  var ROOM_MAX = 4;
  var roomMax = function (s) { return s.coop ? 2 : ROOM_MAX; };
  var HOST_SILENT_MS = 8000, HOST_SILENT_PLAY_MS = 12000;
  var LOBBY_CH_SIZE = 200, LOBBY_CH_MAX = 1;

  // ───────────── Lua 와 주고받기 ─────────────
  var pending = [], seq = 0, acked = 0, flight = [];
  function flush() {
    if (!pending.length || acked !== seq) return;
    var lines = pending.map(function (o) { return JSON.stringify(o); }).join('\n');
    flight = pending;
    pending = [];
    seq++;
    var name = 'n' + seq + '.txt';
    try { Module.FS_createPath('/', 'bridge', true, true); } catch (e) {}
    try { Module.FS_unlink('/bridge/' + name); } catch (e) {}
    try { Module.FS_createDataFile('/bridge', name, new TextEncoder().encode(lines), true, true); }
    catch (e) { console.error('통신 다리 쓰기 실패', e); }
  }
  function emit(o) {
    // 방장 대신 보낸 빈 턴은 한 줄로 합친다 (화면이 내려가 있는 동안 쌓이므로)
    var last = pending[pending.length - 1];
    if (o.e === 'ht' && last && last.e === 'ht') { last.n = o.n; if (o.c) last.c = (last.c || []).concat(o.c); return; }
    pending.push(o);
    flush();
  }
  // Lua 가 아직 읽지 않은 묶음을 도로 가져온다 (Lua 는 읽자마자 ack 를 내므로, ack 가 없으면 안 읽은 것)
  function recall() {
    if (acked === seq) return;
    try { Module.FS_unlink('/bridge/n' + seq + '.txt'); } catch (e) { return; }
    seq--;
    pending = flight.concat(pending);
    flight = [];
  }
  var CMD = {};
  function netIn(line) {
    var sp = line.indexOf(' ', 6), cmd = sp < 0 ? line.slice(6) : line.slice(6, sp), rest = sp < 0 ? '' : line.slice(sp + 1);
    if (cmd === 'ack') { acked = Number(rest) || acked; flush(); return; }
    var f = CMD[cmd];
    if (!f) { console.error('알 수 없는 통신 명령 ' + cmd); return; }
    var args = [];
    try { if (rest) args = JSON.parse(rest); } catch (e) { console.error('통신 명령 해석 실패 ' + cmd, e); return; }
    try { var r = f.apply(null, args); if (r && r.catch) r.catch(function (e) { console.error('통신 명령 오류 ' + cmd, e); }); }
    catch (e) { console.error('통신 명령 오류 ' + cmd, e); }
  }
  var print0 = Module.print;
  Module.print = function (t) { if (typeof t === 'string' && t.indexOf('@@NET ') === 0) netIn(t); else print0(t); };

  function loadScript(src) {
    return new Promise(function (ok, no) {
      var s = document.createElement('script');
      s.src = src; s.onload = function () { ok(); }; s.onerror = function () { no(new Error(src + ' 불러오기 실패')); };
      document.head.appendChild(s);
    });
  }
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var toast = function (text, tone) { emit({ e: 'toast', text: text, tone: tone || 'info' }); };
  var sfx = function (key) { emit({ e: 'sfx', key: key }); };

  // ───────────── peer.ts ─────────────
  var ICE = [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];
  function peerOptions() {
    var o = { debug: 0, config: { iceServers: ICE } };
    var custom = new URLSearchParams(location.search).get('peer');
    if (!custom) return o;
    var hp = custom.split(':'), host = hp[0], port = hp[1];
    return Object.assign({}, o, { host: host, port: Number(port) || 9000, path: '/', secure: location.protocol === 'https:' && host !== 'localhost' && host !== '127.0.0.1' });
  }
  var peerLib = null;
  async function newPeer(id) {
    if (!window.Peer) { if (!peerLib) { peerLib = loadScript('peerjs.min.js'); peerLib.catch(function () { peerLib = null; }); } await peerLib; } // 받지 못했으면 다음에 다시 받는다
    return id ? new window.Peer(id, peerOptions()) : new window.Peer(peerOptions());
  }
  function whenOpen(p, ms) {
    return new Promise(function (res) {
      var done = false;
      var fin = function (v) { if (!done) { done = true; clearTimeout(t); res(v); } };
      var t = setTimeout(function () { fin('error'); }, ms || 12000);
      p.on('open', function () { fin('open'); });
      p.on('error', function (e) { fin(e.type === 'unavailable-id' ? 'taken' : 'error'); });
    });
  }
  function keepAlive(p) {
    var t = 0;
    p.on('disconnected', function () {
      clearTimeout(t);
      t = setTimeout(function () { if (!p.destroyed && p.disconnected) try { p.reconnect(); } catch (e) { /* 다음에 */ } }, 1000);
    });
  }
  function connect(p, id) { return p.connect(id, { reliable: true, serialization: 'json' }); }
  function request(p, id, msg, ms) {
    return new Promise(function (res) {
      if (!p || p.destroyed || !p.open) return res(null);
      var done = false;
      var c = connect(p, id);
      var onErr = function (e) { if (e.type === 'peer-unavailable' && String(e.message).includes(id)) fin(null); };
      var fin = function (v) {
        if (done) return;
        done = true;
        clearTimeout(t);
        p.off('error', onErr);
        try { c.close(); } catch (e) { /* 이미 닫힘 */ }
        res(v);
      };
      var t = setTimeout(function () { fin(null); }, ms || 7000);
      p.on('error', onErr);
      c.on('open', function () { c.send(msg); });
      c.on('data', function (d) { fin(d); });
      c.on('error', function () { fin(null); });
    });
  }
  function netErrorText(e) {
    var t = typeof e === 'string' ? e : e.type;
    if (t === 'peer-unavailable') return '방을 찾지 못했습니다. 코드와 방장 화면을 확인하십시오.';
    if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') return '연결 서버에 접속하지 못했습니다. 잠시 후 다시 시도하십시오.';
    if (t === 'browser-incompatible') return '이 브라우저는 함께하기를 지원하지 않습니다.';
    if (t === 'ice' || t === 'timeout') return '방에 연결하지 못했습니다. 와이파이와 모바일 데이터를 전환한 뒤 다시 시도하십시오.';
    return '연결 오류가 발생했습니다.' + (t ? ' (' + t + ')' : '');
  }
  function randomCode4() { return String(1000 + Math.floor(Math.random() * 9000)); }
  var userPeerId = function (code) { return PREFIX + 'u-' + code.replace(/-/g, '').toLowerCase(); };
  var roomPeerId = function (code) { return PREFIX + 'room-' + NET_VER + '-' + code; };
  var lobbyPeerId = function () { return PREFIX + 'lobby-' + NET_VER; };

  // ───────────── room.ts ─────────────
  function cleanLook(l) {
    if (!l || typeof l !== 'object') return undefined;
    var s = function (v) { return typeof v === 'string' ? v.slice(0, 40) : undefined; };
    return { avatar: s(l.avatar), frame: s(l.frame), backdrop: s(l.backdrop) };
  }
  function cleanRelics(r) {
    var out = {};
    if (r && typeof r === 'object') for (var k in r) if (Object.prototype.hasOwnProperty.call(r, k) && typeof r[k] === 'number') out[k.slice(0, 16)] = Math.max(0, Math.min(35, Math.floor(r[k])));
    return out;
  }

  /** 방장 */
  class RoomHost {
    constructor(opts, ev) {
      this.ev = ev;
      this.peer = null;
      this.conns = new Map();
      this.pw = opts.pw;
      this.invited = new Set();
      this.me = 'host';
      this.startMsg = null;
      this.away = new Set();
      this.gone = new Set();
      this.pinger = 0;
      for (const f of opts.invited || []) this.invited.add(f);
      this.state = Object.assign({
        code: '', name: opts.name, priv: opts.priv, diff: opts.diff, playing: false, chat: (opts.chat || []).slice(-30),
      }, opts.coop ? { coop: true } : {}, {
        players: [{ pid: 'host', name: opts.host.name, fcode: opts.host.fcode, ready: true, relics: opts.host.relics, exp: opts.host.exp, hexp: opts.host.hexp || 0, grade: opts.host.grade, look: opts.host.look, hackNew: !!opts.host.hackNew, stay: !!opts.host.stay }],
      });
    }
    /** 방 열기. code 를 주면 그 코드로 (방장 위임: 예전 방장 연결이 풀릴 때까지 몇 번 다시 시도) */
    async open(fixed, tries) {
      tries = tries || 12;
      for (let i = 0; i < (fixed ? tries : 6); i++) {
        const code = fixed || randomCode4();
        const p = await newPeer(roomPeerId(code));
        const r = await whenOpen(p);
        if (r === 'open') {
          this.peer = p;
          this.state.code = code;
          keepAlive(p);
          p.on('connection', (c) => this.accept(c));
          this.pinger = setInterval(() => { for (const c of this.conns.values()) if (c.open) try { c.send({ t: 'ping' }); } catch (e) { /* */ } }, 2000);
          this.changed();
          return true;
        }
        p.destroy();
        if (fixed) { await sleep(1500); continue; }
        if (r === 'error') return false;
      }
      return false;
    }
    accept(c) {
      let joined = false;
      c.on('data', (m) => {
        if (!m || typeof m !== 'object') return;
        if (!joined && m.t === 'rejoin') {
          // 이어하기: 이 판의 참가자이고 아직 탈락 처리 전이면 같은 자리로
          const pid = String(m.pid);
          const ok = this.state.playing && !!(this.startMsg && this.startMsg.order.includes(pid)) && pid !== 'host' && !this.gone.has(pid) && m.ver === APP_VERSION;
          if (!ok) { c.send({ t: 'reject', reason: m.ver !== APP_VERSION ? '게임 버전이 달라 다시 들어갈 수 없습니다' : '이미 끝났거나 탈락 처리된 판입니다' }); setTimeout(() => c.close(), 300); return; }
          const old = this.conns.get(pid);
          if (old && old !== c) { old.pid = undefined; try { old.close(); } catch (e) { /* */ } }
          joined = true;
          this.conns.set(pid, c);
          c.pid = pid;
          this.away.delete(pid);
          c.send({ t: 'rejoined', you: pid, state: this.state, start: this.startMsg });
          const pl = this.state.players.find((x) => x.pid === pid);
          this.say((pl ? pl.name : '참가자') + ' 님이 다시 들어왔습니다');
          if (this.ev.onRejoin) this.ev.onRejoin(pid);
          return;
        }
        if (!joined) {
          if (m.t !== 'join') return;
          const reason =
            m.ver !== APP_VERSION ? '게임 버전이 다릅니다. 방은 v' + APP_VERSION + ', 내 게임은 v' + m.ver + '입니다. 새로고침한 뒤 다시 입장하십시오.'
            : this.state.playing ? '이미 게임이 시작된 방입니다'
            : this.state.players.length >= roomMax(this.state) ? '방이 꽉 찼습니다'
            : this.state.priv && m.pw !== this.pw && !this.invited.has(m.fcode) ? (m.pw ? '비밀번호가 틀렸습니다' : '비밀번호가 필요한 방입니다')
            : '';
          if (reason) { c.send({ t: 'reject', reason: reason }); setTimeout(() => c.close(), 300); return; }
          joined = true;
          // 같은 사람(친구 코드)이 또 들어오면 예전 자리는 지우고 새 연결로 (여러 번 눌러 두 명이 되던 문제)
          const fc = String(m.fcode);
          for (const old of this.state.players.filter((x) => x.pid !== 'host' && x.fcode === fc)) {
            const oc = this.conns.get(old.pid);
            this.conns.delete(old.pid);
            if (oc && oc !== c) { oc.pid = undefined; try { oc.close(); } catch (e) { /* */ } }
          }
          this.state.players = this.state.players.filter((x) => x.pid === 'host' || x.fcode !== fc);
          const pid = c.peer + ':' + Math.random().toString(36).slice(2, 6);
          this.conns.set(pid, c);
          this.state.players.push({ pid: pid, name: String(m.name).slice(0, 8), fcode: String(m.fcode), ready: false, relics: cleanRelics(m.relics), exp: Math.max(0, Number(m.exp) || 0), hexp: Math.max(0, Number(m.hexp) || 0), grade: Math.max(0, Number(m.grade) || 0), look: cleanLook(m.look), hackNew: !!m.hackNew, stay: !!m.stay });
          c.send({ t: 'welcome', you: pid, state: this.state });
          c.pid = pid;
          this.say(String(m.name).slice(0, 8) + ' 님이 들어왔습니다');
          return;
        }
        const pid = c.pid;
        const pl = this.state.players.find((x) => x.pid === pid);
        if (!pl) return;
        if (m.t === 'ready') { pl.ready = !!m.v; this.changed(); }
        else if (m.t === 'chat') this.addChat(pl.name, String(m.text).slice(0, 80));
        else if (m.t === 'game') this.ev.onGame(m.d, pid);
      });
      const drop = () => {
        const pid = c.pid;
        if (!pid || !this.conns.has(pid)) return;
        if (this.conns.get(pid) !== c) return;
        this.conns.delete(pid);
        const pl = this.state.players.find((x) => x.pid === pid);
        if (this.state.playing) {
          // 게임 중: 자리는 남겨 두고 다시 들어오기를 기다린다 (탈락 처리는 forget)
          this.away.add(pid);
          if (this.ev.onLeave) this.ev.onLeave(pid);
          if (pl) this.say(pl.name + ' 님의 연결이 끊겼습니다');
          return;
        }
        this.state.players = this.state.players.filter((x) => x.pid !== pid);
        if (pl) this.say(pl.name + ' 님이 나갔습니다');
      };
      c.on('close', drop);
      c.on('error', drop);
    }
    say(text) { this.addChat('', text); }
    addChat(name, text) {
      if (!String(text).trim()) return;
      this.state.chat = this.state.chat.concat([{ name: name, text: text }]).slice(-30);
      this.changed();
    }
    changed() {
      for (const c of this.conns.values()) if (c.open) c.send({ t: 'state', state: this.state });
      // 다음 방장(두 번째로 들어온 사람)에게 비밀번호를 미리 (방장이 갑자기 끊겨도 같은 방으로 이어 가게)
      const heir = this.state.players.find((x) => x.pid !== 'host');
      const hc = heir && this.conns.get(heir.pid);
      if (hc && hc.open && this.state.priv) hc.send({ t: 'heir', pw: this.pw });
      this.ev.onState(this.state);
    }
    setDiff(d) {
      this.state.diff = d;
      for (const p of this.state.players) if (p.pid !== 'host') p.ready = false;
      this.changed();
    }
    setInfo(name, priv, pw) {
      this.state.name = name;
      this.state.priv = priv;
      this.pw = pw;
      this.changed();
    }
    get password() { return this.pw; }
    kick(pid) {
      const c = this.conns.get(pid);
      if (!c) return;
      c.send({ t: 'kicked' });
      const pl = this.state.players.find((x) => x.pid === pid);
      this.conns.delete(pid);
      this.state.players = this.state.players.filter((x) => x.pid !== pid);
      setTimeout(() => c.close(), 300);
      if (pl) this.say(pl.name + ' 님을 내보냈습니다');
    }
    get canStart() {
      // 협동하기: 2명이 모이고 파트너가 준비하면
      if (this.state.coop) return !this.state.playing && this.state.players.length === 2 && this.state.players.every((p) => p.ready);
      return !this.state.playing && this.state.players.every((p) => p.ready);
    }
    /** 끊긴 참가자를 끝내 탈락 처리 (다시 못 들어온다) */
    forget(pid) {
      this.away.delete(pid);
      this.gone.add(pid);
      this.state.players = this.state.players.filter((x) => x.pid !== pid);
      this.changed();
    }
    start(seed, day) {
      this.state.playing = true;
      this.away.clear();
      this.gone.clear();
      const msg = { t: 'start', seed: seed, diff: this.state.diff, order: this.state.players.map((p) => p.pid), day: day };
      this.startMsg = { seed: msg.seed, diff: msg.diff, order: msg.order.slice(), day: msg.day };
      for (const c of this.conns.values()) if (c.open) c.send(msg);
      this.changed();
      this.ev.onStart(msg);
    }
    /** 게임 데이터: 모두에게 / 한 명에게 */
    broadcast(d) { for (const c of this.conns.values()) if (c.open) c.send({ t: 'game', d: d }); }
    sendTo(pid, d) {
      const c = this.conns.get(pid);
      if (c && c.open) c.send({ t: 'game', d: d });
    }
    /** 게임 중 방장 위임: 이어받은 판을 진행 중인 방으로 (다른 참가자는 rejoin 으로 같은 자리에 들어온다) */
    resumePlaying(start, players, myOldPid) {
      this.state.playing = true;
      this.startMsg = { seed: start.seed, diff: start.diff, order: start.order.slice(), day: start.day };
      this.state.players = players.filter((x) => x.pid !== 'host').map((x) => (x.pid === myOldPid ? Object.assign({}, x, { pid: 'host', ready: true }) : Object.assign({}, x, { ready: false })));
      this.away = new Set(this.state.players.filter((x) => x.pid !== 'host').map((x) => x.pid));
      this.gone.clear();
      this.gone.add('host');
      this.changed();
    }
    backToRoom() {
      this.state.playing = false;
      // 판이 끝났는데 돌아오지 않은 참가자는 방에서 뺀다
      this.state.players = this.state.players.filter((x) => !this.away.has(x.pid));
      this.away.clear();
      this.startMsg = null;
      for (const p of this.state.players) if (p.pid !== 'host') p.ready = false;
      this.changed();
    }
    close() {
      // 다른 사람이 있으면 방장 위임 (대기실, 게임 중 모두)
      const msg = this.state.players.length > 1 ? { t: 'handover' } : { t: 'closed' };
      for (const c of this.conns.values()) { try { if (c.open) c.send(msg); } catch (e) { /* */ } }
      clearInterval(this.pinger);
      const p = this.peer;
      setTimeout(() => { if (p) p.destroy(); }, 300);
      this.peer = null;
      this.conns.clear();
    }
  }

  /** 참가자 */
  class RoomGuest {
    constructor(ev) {
      this.ev = ev;
      this.state = null;
      this.me = '';
      this.c = null;
      this.ended = false;
      this.heirPw = '';
      this.start = null;
      this.lastSeen = 0;
      this.watch = 0;
    }
    /** 대기실에서 방장 신호가 끊기면 위임 (게임 중에는 기존 처리) */
    startWatch() {
      this.lastSeen = Date.now();
      clearInterval(this.watch);
      this.watch = setInterval(() => {
        if (this.ended) { clearInterval(this.watch); return; }
        if (this.state && Date.now() - this.lastSeen > (this.state.playing ? HOST_SILENT_PLAY_MS : HOST_SILENT_MS)) this.hostGone('방장과 연결이 끊겼습니다');
      }, 1000);
    }
    /** 방장이 사라짐: 대기실이면 방장 위임, 게임 중이면 끝 */
    hostGone(reason) {
      if (this.ended) return;
      const s = this.state;
      if (!s || !this.ev.onHostLost || (s.playing && !this.start)) { this.end(reason); return; }
      this.ended = true;
      clearInterval(this.watch);
      try { if (this.c) this.c.close(); } catch (e) { /* */ }
      this.c = null;
      this.ev.onHostLost({ state: s, me: this.me, pw: this.heirPw, start: s.playing ? this.start || undefined : undefined });
    }
    onMsg(m, fin, rejoining) {
      this.lastSeen = Date.now();
      switch (m.t) {
        case 'welcome': if (!rejoining) { this.me = m.you; this.state = m.state; fin(null); this.startWatch(); this.ev.onState(m.state); } break;
        case 'rejoined': if (rejoining) { this.me = m.you; this.state = m.state; this.start = Object.assign({}, m.start, { order: m.start.order.slice() }); fin(null); this.startWatch(); this.ev.onStart(Object.assign({}, m.start, { resume: true })); } break;
        case 'reject': fin(m.reason); this.c = null; break;
        case 'state': this.state = m.state; this.ev.onState(m.state); break;
        case 'kicked': this.end('방장이 내보냈습니다'); break;
        case 'closed': this.end('방장이 방을 닫았습니다'); break;
        case 'handover': this.hostGone('방장이 나갔습니다'); break;
        case 'heir': this.heirPw = String(m.pw == null ? '' : m.pw).slice(0, 12); break;
        case 'start': this.start = { seed: m.seed, diff: m.diff, order: m.order.slice(), day: m.day }; this.ev.onStart(m); break;
        case 'game': this.ev.onGame(m.d, 'host'); break;
      }
    }
    /** 입장. 실패하면 이유 문자열, 성공하면 null */
    join(peer, code, who, pw) {
      return new Promise((res) => {
        let settled = false;
        const fin = (v) => { if (!settled) { settled = true; clearTimeout(t); peer.off('error', onErr); res(v); } };
        const id = roomPeerId(code);
        const onErr = (e) => { if (e.type === 'peer-unavailable' && String(e.message).includes(id)) fin('해당 코드의 방을 찾지 못했습니다'); };
        peer.on('error', onErr);
        const t = setTimeout(() => fin('연결 시간이 초과되어 방에 연결하지 못했습니다'), 15000);
        const c = connect(peer, id);
        this.c = c;
        c.on('open', () => c.send({ t: 'join', name: who.name, fcode: who.fcode, ver: APP_VERSION, pw: pw, relics: who.relics, exp: who.exp, hexp: who.hexp || 0, grade: who.grade, look: who.look, hackNew: !!who.hackNew, stay: !!who.stay }));
        c.on('data', (m) => { if (m && typeof m === 'object') this.onMsg(m, fin, false); });
        c.on('close', () => { if (settled) this.hostGone('방장과 연결이 끊겼습니다'); else fin('방에 연결하지 못했습니다'); });
        c.on('error', () => { if (!settled) fin('방에 연결하지 못했습니다'); });
      });
    }
    /** 이어하기: 같은 자리로 다시 들어간다. 성공하면 null (곧 onStart 로 게임이 열린다) */
    rejoin(peer, code, pid) {
      return new Promise((res) => {
        let settled = false;
        const fin = (v) => { if (!settled) { settled = true; clearTimeout(t); peer.off('error', onErr); res(v); } };
        const id = roomPeerId(code);
        const onErr = (e) => { if (e.type === 'peer-unavailable' && String(e.message).includes(id)) fin('방장이 나갔거나 게임이 끝나 방이 사라졌습니다'); };
        peer.on('error', onErr);
        const t = setTimeout(() => fin('연결 시간이 초과되어 방에 다시 연결하지 못했습니다'), 15000);
        const c = connect(peer, id);
        this.c = c;
        c.on('open', () => c.send({ t: 'rejoin', pid: pid, ver: APP_VERSION }));
        c.on('data', (m) => { if (m && typeof m === 'object') this.onMsg(m, fin, true); });
        c.on('close', () => { if (settled) this.hostGone('방장과 연결이 끊겼습니다'); else fin('방에 다시 연결하지 못했습니다'); });
        c.on('error', () => { if (!settled) fin('방에 다시 연결하지 못했습니다'); });
      });
    }
    end(reason) {
      if (this.ended) return;
      this.ended = true;
      clearInterval(this.watch);
      try { if (this.c) this.c.close(); } catch (e) { /* */ }
      this.c = null;
      this.ev.onEnd(reason);
    }
    send(m) { if (this.c && this.c.open) this.c.send(m); }
    ready(v) { this.send({ t: 'ready', v: v }); }
    chat(text) { this.send({ t: 'chat', text: text }); }
    game(d) { this.send({ t: 'game', d: d }); }
    leave() {
      this.ended = true;
      clearInterval(this.watch);
      try { if (this.c) this.c.close(); } catch (e) { /* */ }
      this.c = null;
    }
  }

  // ───────────── lobby.ts (예비 대기실: PeerJS 허브) ─────────────
  class Lobby {
    constructor(user, me, onChange) {
      this.user = user; this.me = me; this.onChange = onChange;
      this.kind = 'p2p';
      this.state = { members: [], rooms: [] };
      this.status = 'off';
      this.hub = null;
      this.hubConns = new Map();
      this.toHub = null;
      this.myRoom = null;
      this.closed = false;
      this.retry = 0;
      this.sendTimer = 0;
    }
    async open() {
      this.closed = false;
      this.status = 'connecting';
      this.onChange();
      // 1) 허브 자리가 비었으면 내가 허브
      const hub = await newPeer(lobbyPeerId());
      const r = await whenOpen(hub, 8000);
      if (this.closed) { hub.destroy(); return; }
      if (r === 'open') { this.becomeHub(hub); return; }
      hub.destroy();
      // 2) 아니면 허브에 붙는다
      const up = this.user();
      if (!up || up.destroyed) { this.later(); return; }
      const c = connect(up, lobbyPeerId());
      this.toHub = c;
      c.on('open', () => {
        this.status = 'on';
        this.retry = 0;
        c.send({ t: 'me', me: this.me });
        if (this.myRoom) c.send({ t: 'room', room: this.myRoom });
        this.onChange();
      });
      c.on('data', (m) => { if (m && m.t === 'state') { this.state = m.state; this.onChange(); } });
      c.on('close', () => { if (this.toHub === c) { this.toHub = null; this.later(); } });
      c.on('error', () => { if (this.toHub === c) { this.toHub = null; this.later(); } });
      setTimeout(() => { if (this.toHub === c && !c.open) { try { c.close(); } catch (e) { /* */ } this.toHub = null; this.later(); } }, 8000);
    }
    /** 허브가 사라졌을 때 조금 기다렸다 다시 (동시에 몰리지 않게 무작위) */
    later() {
      if (this.closed) return;
      this.status = 'connecting';
      this.onChange();
      this.retry++;
      setTimeout(() => { if (!this.closed && !this.hub && !this.toHub) this.open(); }, 300 + Math.random() * 1200 * Math.min(4, this.retry));
    }
    becomeHub(hub) {
      this.hub = hub;
      keepAlive(hub);
      this.status = 'on';
      hub.on('connection', (c) => {
        this.hubConns.set(c, { me: null, room: null });
        c.on('data', (m) => {
          const e = this.hubConns.get(c);
          if (!e || !m) return;
          if (m.t === 'me') e.me = { name: String((m.me && m.me.name) || '').slice(0, 8), code: String((m.me && m.me.code) || ''), room: (m.me && m.me.room) || null };
          else if (m.t === 'room') e.room = m.room ? Object.assign({}, m.room, { name: String(m.room.name).slice(0, 20) }) : null;
          this.hubChanged();
        });
        const drop = () => { if (this.hubConns.delete(c)) this.hubChanged(); };
        c.on('close', drop);
        c.on('error', drop);
      });
      this.hubChanged();
    }
    hubChanged() {
      const members = [this.me];
      const rooms = this.myRoom ? [this.myRoom] : [];
      for (const e of this.hubConns.values()) {
        if (e.me) members.push(e.me);
        if (e.room) rooms.push(e.room);
      }
      this.state = { members: members, rooms: rooms };
      this.onChange();
      clearTimeout(this.sendTimer);
      this.sendTimer = setTimeout(() => {
        for (const c of this.hubConns.keys()) if (c.open) c.send({ t: 'state', state: this.state });
      }, 150);
    }
    setMe(me) {
      this.me = me;
      if (this.hub) this.hubChanged();
      else if (this.toHub && this.toHub.open) this.toHub.send({ t: 'me', me: me });
    }
    /** 방장일 때 내 방 정보 올리기 (null 이면 내리기) */
    setRoom(room) {
      this.myRoom = room;
      if (this.hub) this.hubChanged();
      else if (this.toHub && this.toHub.open) this.toHub.send({ t: 'room', room: room });
    }
    close() {
      this.closed = true;
      this.status = 'off';
      try { if (this.toHub) this.toHub.close(); } catch (e) { /* */ }
      this.toHub = null;
      if (this.hub) this.hub.destroy();
      this.hub = null;
      this.hubConns.clear();
    }
  }

  // ───────────── supaLobby.ts (대기실: Supabase 실시간 Presence) ─────────────
  // 본서버 cloud.ts realtimeClient (= sb()) 처럼 로그인과 같은 클라이언트 하나를 같이 쓴다 (cloud.js window.CLOUD_API.sb).
  // 클라이언트를 따로 만들면 브라우저 콘솔에 "Multiple GoTrueClient" 경고가 난다. cloud.js 가 없을 때만 따로 만든다
  var sbClient = null, sbLib = null;
  async function realtimeClient() {
    if (window.CLOUD_API && window.CLOUD_API.sb) return window.CLOUD_API.sb();
    if (!sbClient) {
      if (!window.supabase) { if (!sbLib) sbLib = loadScript('supabase.js'); await sbLib; }
      sbClient = window.supabase.createClient(window.SB_URL, window.SB_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
    }
    return sbClient;
  }
  var chBase = function () { return (PREFIX + NET_VER).replace(/[^A-Za-z0-9_-]/g, '_'); };
  /** 구독 결과: 붙으면 true, 거절이나 시간 초과나 오류면 false */
  function subscribe(ch, ms, onRejoin) {
    return new Promise(function (res) {
      var done = false;
      var fin = function (v) { if (!done) { done = true; clearTimeout(t); res(v); } };
      var t = setTimeout(function () { fin(false); }, ms || 8000);
      ch.subscribe(function (st) {
        if (st === 'SUBSCRIBED') { if (done && onRejoin) onRejoin(); fin(true); }
        else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT' || st === 'CLOSED') fin(false);
      });
    });
  }
  class SupaLobby {
    constructor(me, onChange, onFallback) {
      this.kind = 'supa';
      this.me = me; this.onChange = onChange; this.onFallback = onFallback;
      this.state = { members: [], rooms: [] };
      this.status = 'off';
      this.channel = 0;
      this.total = 0;
      this.myRoom = null;
      this.lobbyCh = null;
      this.roomsCh = null;
      this.closed = false;
      this.beat = 0;
      this.rejoining = false;
      this.roomSig = 'null';
      this.roomTimer = 0;
      this.roomSent = 0;
    }
    async open() {
      this.closed = false;
      this.status = 'connecting';
      this.onChange();
      try {
        const c = await realtimeClient();
        // 방 목록 (공유)
        const rooms = c.channel(chBase() + '-rooms', { config: { presence: { key: 'r-' + this.me.code } } });
        rooms.on('presence', { event: 'sync' }, () => this.syncRooms());
        const okRooms = await subscribe(rooms, 8000, () => this.retrack());
        if (this.closed) { c.removeChannel(rooms); return; }
        if (!okRooms) { c.removeChannel(rooms); return this.fallback('rooms'); }
        this.roomsCh = rooms;
        await rooms.track({ code: this.me.code, room: this.myRoom });
        // 접속자 채널: 앞 채널부터 빈자리 찾기
        for (let n = 1; n <= LOBBY_CH_MAX; n++) {
          const ch = c.channel(chBase() + '-lobby-' + n, { config: { presence: { key: this.me.code } } });
          let synced = false;
          ch.on('presence', { event: 'sync' }, () => { if (Object.keys(ch.presenceState()).includes(this.me.code)) synced = true; if (this.lobbyCh === ch) this.syncMembers(); });
          const ok = await subscribe(ch, 8000, () => this.retrack());
          if (this.closed) { c.removeChannel(ch); return; }
          if (!ok) { c.removeChannel(ch); return this.fallback('lobby'); }
          // 올리고 나서 인원 목록이 올 때까지 잠깐 (먼저 와 있던 사람 수가 정원이면 다음 채널로)
          await ch.track(this.me);
          for (let i = 0; i < 20 && !synced; i++) await sleep(100);
          if (this.closed) { c.removeChannel(ch); return; }
          const others = Object.keys(ch.presenceState()).filter((k) => k !== this.me.code).length;
          if (others >= LOBBY_CH_SIZE) { ch.untrack(); c.removeChannel(ch); continue; }
          this.lobbyCh = ch;
          this.channel = n;
          this.status = 'on';
          this.syncMembers();
          clearInterval(this.beat);
          // 접속 표시 다시 올리기: 60초마다, 화면이 보일 때만
          this.beat = setInterval(() => { if (document.visibilityState === 'visible') this.retrack(); }, 60000);
          return;
        }
        this.fallback('full');
      } catch (e) {
        this.fallback('error');
      }
    }
    /** 내 자리와 방 정보를 다시 올린다 */
    retrack() {
      if (this.closed) return;
      if (this.lobbyCh) this.lobbyCh.track(this.me);
      // 방 목록 채널이 끊긴 채로 남으면(오류, 닫힘) 내 방이 목록에서 사라진다 → 다시 붙는다
      const st = this.roomsCh && this.roomsCh.state;
      if (this.roomsCh && st && st !== 'joined' && st !== 'joining') this.rejoinRooms();
      else if (this.roomsCh) this.roomsCh.track({ code: this.me.code, room: this.myRoom });
    }
    async rejoinRooms() {
      if (this.rejoining || this.closed) return;
      this.rejoining = true;
      try {
        const c = await realtimeClient();
        if (this.roomsCh) c.removeChannel(this.roomsCh);
        const rooms = c.channel(chBase() + '-rooms', { config: { presence: { key: 'r-' + this.me.code } } });
        rooms.on('presence', { event: 'sync' }, () => this.syncRooms());
        this.roomsCh = rooms;
        if (await subscribe(rooms, 8000, () => this.retrack()) && !this.closed) await rooms.track({ code: this.me.code, room: this.myRoom });
      } catch (e) { /* 다음에 다시 */ } finally { this.rejoining = false; }
    }
    fallback(why) {
      if (this.closed) return;
      this.close();
      this.onFallback(why);
    }
    syncMembers() {
      const st = (this.lobbyCh && this.lobbyCh.presenceState()) || {};
      const members = [];
      for (const metas of Object.values(st)) {
        const m = metas[0];
        if (m && m.code) members.push({ name: String(m.name || '').slice(0, 8), code: String(m.code), room: m.room || null });
      }
      if (!members.some((m) => m.code === this.me.code)) members.unshift(this.me);
      this.state = Object.assign({}, this.state, { members: members });
      this.onChange();
    }
    syncRooms() {
      const st = (this.roomsCh && this.roomsCh.presenceState()) || {};
      this.total = Object.keys(st).length;
      const rooms = [];
      for (const metas of Object.values(st)) {
        const r = metas[0] && metas[0].room;
        if (r && r.code) rooms.push(Object.assign({}, r, { name: String(r.name || '').slice(0, 20) }));
      }
      this.state = Object.assign({}, this.state, { rooms: rooms });
      this.onChange();
    }
    setMe(me) {
      const same = JSON.stringify(me) === JSON.stringify(this.me);
      this.me = me;
      if (!same && this.lobbyCh) this.lobbyCh.track(me); // 같은 내용은 다시 올리지 않는다
    }
    /** 방장일 때 내 방 정보 올리기 (null 이면 내리기) */
    setRoom(room) {
      // 같은 내용이면 건너뛰고, 올리기는 2초에 한 번만 (너무 자주 올리면 실시간 서버가 그 채널 연결을 끊는다)
      const sig = JSON.stringify(room);
      if (sig === this.roomSig) return;
      this.roomSig = sig;
      this.myRoom = room;
      if (this.roomTimer) return;
      const wait = Math.max(0, 2000 - (Date.now() - this.roomSent));
      this.roomTimer = setTimeout(() => {
        this.roomTimer = 0;
        this.roomSent = Date.now();
        if (this.roomsCh && !this.closed) this.roomsCh.track({ code: this.me.code, room: this.myRoom });
      }, wait);
    }
    close() {
      this.closed = true;
      this.status = 'off';
      clearInterval(this.beat);
      const chs = [this.lobbyCh, this.roomsCh].filter((x) => !!x);
      this.lobbyCh = null;
      this.roomsCh = null;
      if (chs.length) realtimeClient().then((c) => { for (const ch of chs) c.removeChannel(ch); });
    }
  }

  // ───────────── presence.ts (내 사용자 피어: 상태 확인, 친구 요청, 초대 받기) ─────────────
  var WHO = { name: '테이머', fcode: '', relics: {}, exp: 0, hexp: 0, grade: 0 };
  var inGame = false;
  var meOf = function () { return { code: WHO.fcode, name: WHO.name || '테이머' }; };
  var presence = {
    peer: null, status: 'off',
    async start() {
      if (this.peer && !this.peer.destroyed) return;
      this.status = 'connecting';
      const p = await newPeer(userPeerId(meOf().code));
      this.peer = p;
      keepAlive(p);
      p.on('connection', (c) => {
        c.on('data', (raw) => {
          const reply = this.handle(raw);
          if (c.open) c.send(reply);
          setTimeout(() => c.close(), 500);
        });
      });
      const r = await whenOpen(p);
      this.status = r === 'open' ? 'on' : r === 'taken' ? 'dup' : 'off';
      if (r !== 'open') {
        // 같은 프로필이 다른 탭에서 열려 있거나 서버 문제: 받는 쪽만 꺼 두고, 보내기는 익명 피어로
        p.destroy();
        this.peer = await newPeer();
        keepAlive(this.peer);
        await whenOpen(this.peer);
      }
    },
    handle(m) {
      const me = meOf();
      switch (m && m.t) {
        case 'ping':
          return { t: 'pong', ver: APP_VERSION, busy: inGame, room: !inGame && !!(online.host || online.guest), name: me.name };
        case 'freq':
          emit({ e: 'freq', code: String(m.code), name: String(m.name).slice(0, 8) });
          return { t: 'ok', name: me.name };
        case 'facc':
          emit({ e: 'facc', code: String(m.code), name: String(m.name).slice(0, 8) });
          return { t: 'ok' };
        case 'inv':
          if (m.ver !== APP_VERSION) return { t: 'version' };
          if (inGame) return { t: 'busy' };
          emit({ e: 'inv', from: { code: String(m.from && m.from.code), name: String(m.from && m.from.name).slice(0, 8) }, room: String(m.room), roomName: String(m.roomName), pw: String(m.pw || ''), diff: String(m.diff) });
          return { t: 'ok' };
      }
      return { t: '?' };
    },
    async status_of(code) {
      if (!this.peer) return 'off';
      const r = await request(this.peer, userPeerId(code), { t: 'ping', ver: APP_VERSION }, 5000);
      if (!r) return 'off';
      if (r.ver !== APP_VERSION) return 'version';
      return r.busy ? 'busy' : r.room ? 'room' : 'on';
    },
    async friendRequest(code) {
      if (!this.peer) return { ok: false };
      const r = await request(this.peer, userPeerId(code), Object.assign({ t: 'freq' }, meOf()));
      return { ok: !!r && r.t === 'ok', name: r && r.name };
    },
    async acceptFriend(code) {
      if (!this.peer) return false;
      const r = await request(this.peer, userPeerId(code), Object.assign({ t: 'facc' }, meOf()));
      return !!r && r.t === 'ok';
    },
    async invite(code, inv) {
      if (!this.peer) return 'off';
      const r = await request(this.peer, userPeerId(code), Object.assign({ t: 'inv', ver: APP_VERSION, from: meOf() }, inv));
      if (!r) return 'off';
      return r.t === 'ok' ? 'ok' : r.t === 'busy' ? 'busy' : r.t === 'version' ? 'version' : 'off';
    },
  };

  // ───────────── online.ts 의 화면 밖 부분 ─────────────
  var online = {
    lobby: null, host: null, guest: null, view: 'off', coopMode: false, joining: false, lobbyRetry: 0,
    get active() { return this.view !== 'off'; },
    setView(v) { this.view = v; this.pushUi(); },
    pushUi() { emit({ e: 'ui', view: this.view, coop: this.coopMode }); },
    pushRoom() {
      const r = this.host || this.guest;
      emit({ e: 'room', state: r && r.state ? r.state : null, me: r ? r.me : '', host: !!this.host });
    },
    pushLobby() {
      const l = this.lobby;
      emit({ e: 'lobby', status: l ? l.status : 'off', kind: l ? l.kind : '', channel: (l && l.channel) || 0, total: (l && l.total) || 0, rooms: l ? l.state.rooms : [], members: l ? l.state.members : [] });
    },
    meMember() {
      const r = this.host || this.guest;
      return { name: WHO.name || '테이머', code: WHO.fcode, room: (r && r.state && r.state.code) || null };
    },
    async openLobby() {
      this.setView('lobby');
      // 접속 표시(PeerJS)는 기다리지 않는다: 그 서버가 늦으면 대기실(다른 서버)까지 최대 24초 동안 시작하지 못했다
      if (presence.status === 'off') void presence.start().catch(function () {});
      if (!this.lobby) this.startLobby();
      this.pushLobby();
    },
    /** 대기실: 채널 1(Supabase 실시간), 꽉 차거나 연결이 안 되면 예비 채널(PeerJS 대기실), 예비 채널에서는 1분마다 채널 1 재시도 */
    startLobby() {
      const changed = () => this.pushLobby();
      const sl = new SupaLobby(this.meMember(), changed, () => {
        if (this.lobby !== sl) return;
        const p2p = new Lobby(() => presence.peer, this.meMember(), changed);
        this.lobby = p2p;
        p2p.open();
        this.publishRoom();
        changed();
        this.scheduleLobbyRetry();
      });
      this.lobby = sl;
      sl.open();
    },
    scheduleLobbyRetry() {
      clearTimeout(this.lobbyRetry);
      this.lobbyRetry = setTimeout(() => this.retryChannel1(false), 60000);
    },
    /** 채널 2(예비, PeerJS)로 직접 옮기기 */
    toChannel2() {
      const cur = this.lobby;
      if (!cur || !(cur instanceof SupaLobby)) return;
      clearTimeout(this.lobbyRetry);
      cur.close();
      const changed = () => this.pushLobby();
      const p2p = new Lobby(() => presence.peer, this.meMember(), changed);
      this.lobby = p2p;
      p2p.open();
      this.publishRoom();
      changed();
    },
    /** 예비 채널 → 채널 1 */
    async retryChannel1(manual) {
      const cur = this.lobby;
      if (!cur || cur instanceof SupaLobby) return;
      clearTimeout(this.lobbyRetry);
      const changed = () => this.pushLobby();
      let failed = false;
      const sl = new SupaLobby(this.meMember(), () => { if (this.lobby === sl) changed(); }, () => { failed = true; });
      await sl.open();
      if (this.lobby !== cur) { sl.close(); return; }
      if (failed || sl.status !== 'on') {
        if (manual) toast('채널 1에 들어갈 수 없습니다. 정원 ' + LOBBY_CH_SIZE + '명이 찼거나 연결에 실패했습니다.', 'warn');
        else this.scheduleLobbyRetry();
        return;
      }
      cur.close();
      this.lobby = sl;
      this.publishRoom();
      if (manual) toast('채널 1로 이동했습니다.');
      changed();
    },
    /** 함께하기 화면 닫기 (방에서도 나감) */
    leaveAll() {
      clearTimeout(this.lobbyRetry);
      this.coopMode = false;
      this.leaveRoom(true);
      if (this.lobby) this.lobby.close();
      this.lobby = null;
      this.setView('off');
    },
    /** 협동하기: 메인 화면 "협동하기" → 바로 내 협동 방 */
    async openCoop() {
      this.coopMode = true;
      const cur = this.host || this.guest;
      if (cur && cur.state && cur.state.coop) { this.setView('room'); this.pushRoom(); return; }
      this.leaveRoom(true);
      this.view = 'room';
      emit({ e: 'ui', view: 'room', coop: true, loading: true });
      if (presence.status === 'off') void presence.start().catch(function () {}); // 방은 자기 연결을 따로 열므로 기다리지 않는다
      if (!(await this.createRoom((WHO.name || '테이머') + '의 협동', false, '', WHO.diff || 'file', true))) { this.leaveAll(); return; }
      // 협동 방도 방 목록에 보이게 (보이기만, 들어가기는 초대나 방 코드): 대기실에 붙어 방 정보를 올린다
      if (!this.lobby) { this.startLobby(); this.publishRoom(); }
    },
    async createRoom(name, priv, pw, diff, coop) {
      const host = new RoomHost(Object.assign({ name: name, priv: priv, pw: pw, diff: diff, host: WHO }, coop ? { coop: true } : {}), this.roomEvents());
      if (!(await host.open())) { toast(netErrorText('network'), 'warn'); return false; }
      this.host = host;
      this.view = 'room';
      this.publishRoom();
      if (this.lobby) this.lobby.setMe(this.meMember());
      sfx('start');
      this.pushUi();
      this.pushRoom();
      return true;
    },
    async peerForJoin() {
      if (!presence.peer || presence.peer.destroyed) await presence.start();
      let peer = presence.peer;
      if (!peer || !peer.open) { peer = await newPeer(); await whenOpen(peer); }
      return peer;
    },
    /** 이어하기: 함께하던 방의 내 자리로 다시. 실패하면 이유 */
    async rejoinRoom(code, pid, quiet) {
      if (this.host || this.guest) this.leaveRoom(false);
      const peer = await this.peerForJoin();
      const g = new RoomGuest(this.roomEvents());
      this.guest = g;
      if (!quiet) toast('함께하던 방에 다시 들어가는 중입니다…');
      const err = await g.rejoin(peer, code, pid);
      if (err) { this.guest = null; return err; }
      return null;
    },
    /** 입장. 실패하면 이유 */
    async joinRoom(code, pw) {
      // 여러 번 눌러도 한 번만 (들어가는 중에 또 누르면 무시)
      if (this.joining) return null;
      this.joining = true;
      try { return await this.joinRoomOnce(code, pw); } finally { this.joining = false; }
    },
    async joinRoomOnce(code, pw) {
      if (this.host || this.guest) this.leaveRoom(false);
      const peer = await this.peerForJoin();
      const g = new RoomGuest(this.roomEvents());
      toast('방에 들어가는 중입니다…');
      const err = await g.join(peer, code, WHO, pw);
      if (err) { toast(err, 'warn'); return err; }
      this.guest = g;
      this.view = 'room';
      if (this.lobby) this.lobby.setMe(this.meMember());
      sfx('start');
      this.pushUi();
      this.pushRoom();
      return null;
    },
    roomEvents() {
      return {
        onState: () => { this.publishRoom(); this.pushRoom(); },
        onEnd: (reason) => {
          this.guest = null;
          emit({ e: 'lost', reason: reason });
          toast(reason, 'warn');
          sfx('error');
          if (this.coopMode && !this.host) { this.openCoop(); return; }
          if (this.view === 'room') this.setView('lobby');
          this.pushRoom();
          if (this.lobby) this.lobby.setMe(this.meMember());
        },
        onStart: (m) => {
          const room = this.host || this.guest;
          this.pushRoom();
          emit({ e: 'start', seed: m.seed, diff: m.diff, order: m.order, day: m.day || '', me: room.me, host: !!this.host, resume: !!m.resume });
        },
        onGame: (d, from) => emit({ e: 'game', d: d, from: from }),
        onLeave: (pid) => emit({ e: 'left', pid: pid }),
        onRejoin: (pid) => emit({ e: 'rejoin', pid: pid }),
        onHostLost: (info) => { this.takeOver(info); },
      };
    },
    /** 대기실 방장 위임: 남은 사람 중 가장 먼저 들어온 사람이 같은 코드, 이름, 난이도로 방을 다시 열고, 나머지는 다시 들어간다 */
    async takeOver(info) {
      if (info.start) { await this.takeOverGame(info, info.start); return; }
      const s = info.state;
      const oh = s.players.find((x) => x.pid === 'host');
      const oldHost = oh ? oh.name : '방장';
      const rest = s.players.filter((x) => x.pid !== 'host');
      const heir = rest[0];
      this.guest = null;
      const fail = (reason) => {
        toast(reason, 'warn');
        sfx('error');
        if (this.view === 'room') this.setView('lobby');
        this.pushRoom();
        if (this.lobby) this.lobby.setMe(this.meMember());
      };
      if (!heir) { fail('방장이 나갔습니다.'); return; }
      if (heir.pid === info.me) {
        toast('방장을 넘겨받았습니다. 방을 다시 여는 중입니다…');
        const host = new RoomHost({
          name: s.name, priv: s.priv, pw: info.pw, diff: s.diff, chat: s.chat, coop: s.coop,
          // 원래 있던 사람은 비밀번호 없이 다시 들어온다 (비밀번호를 못 받았어도)
          invited: rest.map((x) => x.fcode),
          host: WHO,
        }, this.roomEvents());
        if (!(await host.open(s.code))) { fail('방장 위임에 실패했습니다. 방이 닫혔습니다.'); return; }
        // 비공개인데 비밀번호를 못 받았으면 공개로 (원래 사람들은 초대 목록으로 들어온다)
        if (s.priv && !info.pw) host.setInfo(s.name, false, '');
        host.say(oldHost + ' 님이 퇴장하여 ' + (WHO.name || '테이머') + ' 님이 방장이 되었습니다.');
        this.host = host;
        this.publishRoom();
        if (this.lobby) this.lobby.setMe(this.meMember());
        sfx('start');
        this.pushRoom();
        return;
      }
      // 새 방장이 방을 다시 열 때까지 몇 번 다시 들어가 본다
      toast('방장이 ' + heir.name + ' 님에게 넘어갔습니다. 새 방으로 다시 들어가는 중입니다…');
      const peer = await this.peerForJoin();
      for (let i = 0; i < 10; i++) {
        await sleep(i === 0 ? 2500 : 2000);
        if (this.host || this.guest) return; // 그사이 다른 방에 들어갔으면 그만
        const g = new RoomGuest(this.roomEvents());
        const err = await g.join(peer, s.code, WHO, '');
        if (!err) {
          this.guest = g;
          if (this.lobby) this.lobby.setMe(this.meMember());
          this.pushRoom();
          return;
        }
        if (!/찾지 못|연결하지 못/.test(err)) { fail(err); return; }
      }
      fail('방장이 나갔습니다. 방을 다시 열지 못했습니다.');
    },
    /** 게임 중 방장 위임: 시작 순서상 다음 사람이 같은 코드로 진행 중인 방을 다시 열고 자기 턴 기록으로 이어 진행,
     *  나머지는 재접속(rejoin)으로 같은 자리에 들어와 새 방장의 기록으로 따라잡는다 */
    async takeOverGame(info, start) {
      const s = info.state;
      this.guest = null;
      const alive = new Set(s.players.map((x) => x.pid));
      const heir = start.order.find((pid) => pid !== 'host' && alive.has(pid));
      const lost = (reason) => { toast(reason, 'warn'); sfx('error'); emit({ e: 'lost', reason: reason }); };
      if (!heir) { lost('방장과 연결이 끊겼습니다.'); return; }
      if (heir === info.me) {
        toast('방장과 연결이 끊겼습니다. 방장을 넘겨받아 게임을 이어서 진행할 준비 중입니다…');
        const host = new RoomHost({
          name: s.name, priv: s.priv, pw: info.pw, diff: s.diff, chat: s.chat, coop: s.coop, invited: s.players.map((x) => x.fcode),
          host: WHO,
        }, this.roomEvents());
        if (await host.open(s.code, 25)) {
          host.resumePlaying(start, s.players, info.me);
          host.say('방장과 연결이 끊겨 ' + (WHO.name || '테이머') + ' 님이 방장이 되었습니다.');
          this.host = host;
          this.publishRoom();
          if (this.lobby) this.lobby.setMe(this.meMember());
          this.pushRoom();
          emit({ e: 'becomeHost', old: 'host' });
          return;
        }
        // 코드를 못 잡음: 예전 방장이 아직 살아 있다 → 그대로 다시 들어간다
      } else {
        const hp = s.players.find((x) => x.pid === heir);
        toast('방장과 연결이 끊겼습니다. ' + (hp ? hp.name : '다음 방장') + ' 님의 방에서 이어서 진행할 준비 중입니다…');
      }
      for (let i = 0; i < 20; i++) {
        await sleep(3000);
        if (this.host || this.guest) return;
        const err = await this.rejoinRoom(s.code, info.me, true);
        if (!err) return;
        if (!/사라졌|연결하지 못|시간 초과/.test(err)) { lost(err); return; }
      }
      lost('방장과 연결이 끊겼습니다. 게임을 이어서 진행하지 못했습니다.');
    },
    publishRoom() {
      const h = this.host;
      if (!h || !this.lobby) return;
      const s = h.state;
      // 협동 방도 목록에 올린다: 보이기만 하고 목록에서 들어가지는 못한다 (친구 초대나 방 코드로)
      const info = Object.assign({ code: s.code, name: s.name, host: (s.players[0] && s.players[0].name) || '', priv: s.priv, diff: s.diff, count: s.players.length, max: roomMax(s), playing: s.playing }, s.coop ? { coop: true, hostCode: WHO.fcode } : {});
      this.lobby.setRoom(info);
    },
    leaveRoom(silent) {
      if (this.host) { this.host.close(); this.host = null; if (this.lobby) this.lobby.setRoom(null); }
      if (this.guest) { this.guest.leave(); this.guest = null; }
      if (this.lobby) this.lobby.setMe(this.meMember());
      this.pushRoom();
      if (!silent && this.view === 'room') this.setView('lobby');
    },
    /** 게임이 끝나고 방으로 돌아오기 */
    backToRoom() {
      if (!this.host && !this.guest) { this.pushUi(); return; }
      if (this.host) this.host.backToRoom();
      this.setView('room');
      this.pushRoom();
    },
  };

  // ───────────── 방장 대신 턴 보내기 ─────────────
  // 러브 판은 화면 갱신에 맞춰 도는데, 화면을 내리면 브라우저가 갱신을 멈춰 방장이 턴을 못 보낸다.
  // 본서버는 이때 Worker 타이머로 판을 계속 돌린다. 여기서는 Lua 가 0.3초 넘게 턴을 안 보내면 빈 턴을 대신 보내고
  // 그 번호를 Lua 에 알려 준다 (Lua 는 돌아왔을 때 그 턴들을 받아 따라잡고 다음 번호부터 다시 보낸다).
  //  그동안 참가자가 누른 명령도 대신 턴에 담는다. 담지 않으면 방장이 돌아올 때까지 참가자의 소환 같은 명령이 모두 멈춘다.
  var keeper = { on: false, n: -1, at: 0, map: {} };
  // 아직 Lua 가 못 읽은 참가자 명령을 꺼낸다 → [[번호, 이름, 인자], …]
  function takeCmds() {
    recall();
    var out = [], rest = [];
    pending.forEach(function (o) {
      var d = o.e === 'game' && o.d, pi = d && d.k === 'c' && Array.isArray(d.c) ? keeper.map[o.from] : undefined;
      if (pi === undefined) rest.push(o); else out.push([pi, String(d.c[0]), Array.isArray(d.c[1]) ? d.c[1] : []]);
    });
    pending = rest;
    return out;
  }
  function keeperTick() {
    if (!keeper.on || !online.host || keeper.n < 0) return;
    var now = performance.now();
    if (now - keeper.at < 300) return;
    var sent = 0, cmds = takeCmds(), log = [];
    while (now - keeper.at >= 100 && sent < 50) {
      keeper.at += 100; keeper.n++; sent++;
      online.host.broadcast({ k: 't', n: keeper.n, c: cmds });
      if (cmds.length) { log.push([keeper.n, cmds]); cmds = []; }
    }
    if (now - keeper.at >= 100) keeper.at = now;
    emit(log.length ? { e: 'ht', n: keeper.n, c: log } : { e: 'ht', n: keeper.n });
    flush();
  }
  try {
    var ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 33);'], { type: 'text/javascript' })));
    ticker.onmessage = keeperTick;
  } catch (e) { setInterval(keeperTick, 100); }

  // ───────────── 글자 입력칸 (채팅, 방 이름, 비밀번호, 방 코드) ─────────────
  // 러브 판 캔버스는 한글 조합 입력을 받지 못해서, 입력할 때만 페이지 입력칸을 화면 위에 띄운다.
  // 휴대폰은 자판이 올라오면 창이 줄어들어 게임 화면까지 작아지고 입력칸이 위쪽 정보줄을 가렸다. 입력하는 동안에는
  // 게임 화면 크기를 묶어 두고, 입력칸은 자판 바로 위에 붙인다. 자판을 내리거나 게임 화면을 누르면 입력칸도 닫는다.
  var inputEl = null, inputId = '', inputWrap = null, pin = null;
  var TOUCH = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  var VV = window.visualViewport;
  function viewBottom() { return VV ? Math.min(window.innerHeight, VV.offsetTop + VV.height) : window.innerHeight; }
  // 묶은 동안에는 창 크기 변경을 게임(love.js)에 알리지 않는다. 이 처리기가 love.js 보다 먼저 등록된다
  window.addEventListener('resize', function (e) {
    if (!pin) return;
    if (window.innerWidth !== pin.w) { unpin(false); return; } // 화면을 돌리면 바로 푼다
    e.stopImmediatePropagation();
    layoutInput();
  }, true);
  if (VV) { VV.addEventListener('resize', layoutInput); VV.addEventListener('scroll', layoutInput); }
  function pinCanvas() {
    clearTimeout(pin && pin.timer);
    if (pin) return;
    var cv = document.getElementById('canvas'), h = cv.getBoundingClientRect().height;
    pin = { w: window.innerWidth, h: window.innerHeight, css: h, timer: 0 };
    cv.style.height = h + 'px';
  }
  function unpin(tell) {
    if (!pin) return;
    var same = window.innerHeight === pin.h;
    clearTimeout(pin.timer); pin = null;
    document.getElementById('canvas').style.height = '';
    if (tell && !same) window.dispatchEvent(new Event('resize'));
  }
  // 자판이 다 내려가 창 높이가 돌아오면 묶은 것을 푼다 (돌아오지 않아도 1초 뒤에는 푼다)
  function releasePin() {
    if (!pin) return;
    var t0 = performance.now();
    (function wait() {
      if (!pin || inputEl) return;
      if (viewBottom() >= pin.h - 2 || performance.now() - t0 > 1000) { unpin(true); return; }
      pin.timer = setTimeout(wait, 50);
    })();
  }
  var kbSeen = false, kbSent = -1;
  function layoutInput() {
    if (!inputWrap || !pin) return;
    var b = viewBottom(), up = pin.h - b > 120;
    if (up) kbSeen = true;
    else if (kbSeen) { closeInput(inputId !== 'gchat' && inputId !== 'rchat'); return; } // 자판을 내림
    var top = b - inputWrap.offsetHeight;
    inputWrap.style.top = top + 'px';
    // 입력칸 위 끝이 게임 화면의 몇 할 높이인지 알려, 채팅 기록을 자판 위로 올려 그리게 한다
    var f = Math.max(0, Math.min(1, top / pin.css));
    if (Math.abs(f - kbSent) > 0.002) { kbSent = f; emit({ e: 'kb', f: f }); }
  }
  function closeInput(send) {
    if (!inputEl) return;
    var el = inputEl, id = inputId;
    inputEl = null; inputId = '';
    var v = el.value;
    inputWrap.remove(); inputWrap = null;
    if (kbSent >= 0) { kbSent = -1; emit({ e: 'kb', f: -1 }); }
    emit({ e: 'input', id: id, text: send ? v : null });
    var cv = document.getElementById('canvas'); if (cv) cv.focus({ preventScroll: true });
    releasePin();
  }
  // 게임 화면을 누르면 입력을 끝낸다. 러브가 손가락 누름의 기본 동작을 막아 입력칸이 초점을 잃지 않으므로 직접 닫는다
  ['touchstart', 'mousedown'].forEach(function (t) {
    document.addEventListener(t, function (e) {
      if (inputEl && e.target && e.target.id === 'canvas') closeInput(inputId !== 'gchat' && inputId !== 'rchat');
    }, true);
  });
  CMD.input = function (id, value, maxLen, placeholder, numeric, live) {
    closeInput(false);
    var chat = id === 'gchat' || id === 'rchat';
    var wrap = document.createElement('div');
    wrap.style.cssText = 'position:fixed;left:0;right:0;top:0;padding:8px 10px;background:rgba(5,12,30,.96);border-top:1px solid #1e466e;border-bottom:1px solid #1e466e;z-index:50;display:flex;gap:8px;box-sizing:border-box';
    var el = document.createElement('input');
    el.id = 'net-input'; el.maxLength = maxLen || 80; el.value = value || ''; el.placeholder = placeholder || ''; el.autocomplete = 'off';
    if (numeric) el.inputMode = 'numeric';
    el.enterKeyHint = chat ? 'send' : 'done';
    el.style.cssText = 'flex:1;min-width:0;font:16px monospace;padding:10px;color:#eaf4ff;background:#0b1730;border:1px solid #74c6da;outline:none;border-radius:0';
    var ok = document.createElement('button');
    ok.id = 'net-input-ok'; ok.textContent = chat ? '보내기' : '확인';
    ok.style.cssText = 'font:bold 15px monospace;padding:0 16px;color:#3e260c;background:#e6c466;border:0;white-space:nowrap';
    wrap.appendChild(el); wrap.appendChild(ok);
    document.body.appendChild(wrap);
    inputEl = el; inputId = id; inputWrap = wrap; kbSeen = false; kbSent = -1;
    if (TOUCH) { pinCanvas(); layoutInput(); }
    ['keydown', 'keyup', 'keypress'].forEach(function (t) { el.addEventListener(t, function (e) { e.stopPropagation(); }); });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); closeInput(true); }
      else if (e.key === 'Escape') { e.preventDefault(); closeInput(false); }
    });
    ok.addEventListener('click', function () { closeInput(true); });
    // 치는 동안의 글자 (이름 검색이 바로 걸러지게). 한글은 조합 중인 글자까지 보낸다
    if (live) el.addEventListener('input', function () { if (inputEl === el) emit({ e: 'inputLive', id: id, text: el.value }); });
    // 다른 곳을 눌러 끝낸 경우: 이름, 코드 칸은 그대로 받고, 채팅은 치던 글을 보내지 않는다
    el.addEventListener('blur', function () { setTimeout(function () { if (inputEl === el && document.activeElement !== ok && document.activeElement !== el) closeInput(!chat); }, 150); });
    setTimeout(function () { if (inputEl === el) { el.focus({ preventScroll: true }); el.select(); } }, 30);
  };
  CMD.inputClose = function () { closeInput(false); };

  // ───────────── Lua 가 부르는 명령 ─────────────
  CMD.hello = function (ver) {
    APP_VERSION = String(ver);
    NET_VER = APP_VERSION.split('.').slice(0, 2).join('_');
    emit({ e: 'hello', prefix: PREFIX });
  };
  CMD.who = function (w) { WHO = w || WHO; if (online.lobby) online.lobby.setMe(online.meMember()); };
  CMD.busy = function (v) { inGame = !!v; };
  CMD.openLobby = function () { return online.openLobby(); };
  CMD.openCoop = function () { return online.openCoop(); };
  CMD.leaveAll = function () { online.leaveAll(); };
  CMD.leaveRoom = function (silent) { online.leaveRoom(!!silent); };
  CMD.hide = function () { /* 창만 닫음 (방은 그대로): 초대 참가처럼 화면 밖에서 방에 들어갈 때 */ };
  CMD.create = async function (name, priv, pw, diff) { emit({ e: 'created', ok: await online.createRoom(name, !!priv, pw || '', diff, false) }); };
  CMD.join = async function (code, pw, tag) { emit({ e: 'joined', err: await online.joinRoom(String(code), pw || ''), tag: tag || '', coop: !!(online.guest && online.guest.state && online.guest.state.coop) }); };
  CMD.rejoin = async function (code, pid) { emit({ e: 'rejoined', err: await online.rejoinRoom(String(code), String(pid), false) }); };
  CMD.ready = function (v) { if (online.guest) online.guest.ready(!!v); };
  CMD.chat = function (text) {
    if (online.host) online.host.addChat(WHO.name || '방장', String(text).slice(0, 80));
    else if (online.guest) online.guest.chat(String(text));
  };
  CMD.setDiff = function (d) { if (online.host) online.host.setDiff(String(d)); };
  CMD.kick = function (pid) { if (online.host) online.host.kick(String(pid)); };
  CMD.start = function (seed, day) { if (online.host && online.host.canStart) online.host.start(Number(seed), day || ''); };
  CMD.forget = function (pid) { if (online.host) online.host.forget(String(pid)); };
  CMD.backToRoom = function () { keeper.on = false; online.backToRoom(); };
  CMD.channel = function (n) { if (Number(n) === 1) return online.retryChannel1(true); online.toChannel2(); };
  // 게임 데이터: 방장은 모두에게(bc) 또는 한 명에게(to), 참가자는 방장에게(g)
  // 시험과 점검용 집계: 종류별로 보낸 수, 마지막 상태 요약
  var stat = { bc: {}, g: {}, lastH: null, hostH: {}, guestH: {} };
  CMD.dbgh = function (n, h) { stat.hostH[n] = h; };
  CMD.bc = function (d) {
    if (!online.host) return;
    if (d && d.k) stat.bc[d.k] = (stat.bc[d.k] || 0) + 1;
    if (d && d.k === 't') { keeper.n = d.n; keeper.at = performance.now(); }
    online.host.broadcast(d);
  };
  CMD.to = function (pid, d) { if (online.host) online.host.sendTo(String(pid), d); };
  CMD.g = function (d) { if (d && d.k) { stat.g[d.k] = (stat.g[d.k] || 0) + 1; if (d.k === 'h') { stat.lastH = d; stat.guestH[d.n] = d.h; } } if (online.guest) online.guest.game(d); };
  // 방장 대신 턴 보내기 켜고 끄기 (n = 마지막으로 보낸 턴)
  // 연결 id → 플레이어 번호 (대신 보내는 턴에 참가자 명령을 담을 때)
  CMD.pmap = function (m) { keeper.map = m || {}; };
  CMD.kalive = function () { keeper.at = performance.now(); };
  CMD.keeper = function (on, n) { keeper.on = !!on; if (typeof n === 'number') keeper.n = n; keeper.at = performance.now(); };
  // 친구 (PeerJS 로 직접): 상태 확인, 요청, 수락, 초대
  // 친구 상태 (online.ts statusOfFriends): 서버 접속 상태 먼저 (P2P 가 막혀도 보임) → 서버에 없으면 P2P 로 직접 확인
  CMD.fstatus = async function (codes) {
    codes = codes || [];
    if (presence.status === 'off') await presence.start();
    const srv = await onlineOf(codes);
    await Promise.all(codes.map(async function (code) {
      const o = srv && srv.get(code);
      emit({ e: 'fstatus', code: code, st: o ? (o.ver !== APP_VERSION ? 'version' : o.status) : await presence.status_of(code) });
    }));
  };
  CMD.freq = async function (code) { if (presence.status === 'off') await presence.start(); const r = await presence.friendRequest(String(code)); const mail = !r.ok && await mailSend(String(code), 'freq'); emit({ e: 'freqRes', code: code, ok: r.ok, mail: mail, name: r.name || '' }); };
  CMD.facc = async function (code) { if (presence.status === 'off') await presence.start(); if (!(await presence.acceptFriend(String(code)))) void mailSend(String(code), 'facc'); };
  CMD.invite = async function (code) {
    const r = online.host || online.guest, s = r && r.state;
    if (!s) return;
    if (online.host) online.host.invited.add(String(code));
    const inv = { room: s.code, roomName: s.name, pw: online.host ? online.host.password : '', diff: s.diff };
    let res = await presence.invite(String(code), inv);
    // P2P 로 안 닿으면 서버 우편
    if (res === 'off' && (await mailSend(String(code), 'inv', inv, MAIL_VER()))) res = 'ok';
    emit({ e: 'inviteRes', code: code, r: res });
  };
  CMD.presence = function () { if (presence.status === 'off') return presence.start(); };

  // ───────────── 내 접속 표시 (online.ts start, ping, pingNow, mail.ts heartbeat, onlinePing, onlineBye, onlineOf) ─────────────
  // 본서버처럼 앱이 켜져 있는 동안 내 사용자 피어(P2P 상태 확인, 친구 요청, 초대)를 열어 두고, 서버에 접속 신호를 2분마다 올린다.
  // 친구 목록의 접속 표시는 서버 표(digitamer_online_of, 90초 안에 신호가 있었던 사람)를 먼저 보고 없으면 P2P 로 묻는다.
  // 친구 우편도 같은 신호로 꺼낸다 (아래 checkMail, handleMail).
  // Lua 가 pres 로 알려 주는 것: 친구 코드, 우편함 비밀값, 판 진행 중인지 (본서버 hooks.inGame = 판이 준비나 전투 중)
  var PRES = { code: '', secret: '', playing: false, started: false, pending: [] };
  var myStatus = function () { return (PRES.playing || inGame) ? 'busy' : (online.host || online.guest) ? 'room' : 'on'; };
  async function rpc(name, args) {
    const c = await realtimeClient();
    return c.rpc(name, args);
  }
  // 시험 배포(/test/)에서는 접속 신호를 올리지 않는다
  async function heartbeat(takeMail) {
    if (window.DT_MODE === 'test') return null;
    try {
      const r = await rpc('digitamer_heartbeat', { p_code: PRES.code, p_secret: PRES.secret, p_ver: APP_VERSION, p_status: myStatus(), p_mail: takeMail });
      if (r.error || !r.data) return null;
      return { ok: !!r.data.ok, mail: r.data.mail || [] };
    } catch (e) { return null; }
  }
  async function onlinePing() {
    if (window.DT_MODE === 'test') return false;
    try { const r = await rpc('digitamer_ping', { p_code: PRES.code, p_secret: PRES.secret, p_ver: APP_VERSION, p_status: myStatus() }); return !r.error && r.data === true; }
    catch (e) { return false; }
  }
  function onlineBye() {
    if (window.DT_MODE === 'test' || !PRES.code || !PRES.secret) return;
    // 본서버 onlineBye 와 같다: 창을 닫을 때 한 번 (실패하면 90초 뒤 저절로 오프라인)
    rpc('digitamer_bye', { p_code: PRES.code, p_secret: PRES.secret }).catch(function () {});
  }
  /** 친구들 상태 (90초 안에 소식이 있었던 사람만), 함수가 없거나 실패하면 null */
  async function onlineOf(codes) {
    if (!codes.length) return new Map();
    // 시험 배포는 접속 신호를 올리지 않아 서버 표에는 본서버에 접속한 상태와 버전만 있다: 읽지 않고 친구에게 직접 묻는다
    if (window.DT_MODE === 'test') return null;
    try {
      const r = await rpc('digitamer_online_of', { codes: codes });
      if (r.error) return null;
      return new Map((r.data || []).map(function (x) { return [x.code, { ver: x.ver, status: x.status }]; }));
    } catch (e) { return null; }
  }
  // ───────────── 친구 우편 (mail.ts, mailWake.ts, online.ts checkMail, handleMail) ─────────────
  // 상대가 꺼져 있거나 P2P 가 안 닿으면 요청, 수락, 초대를 서버에 맡기고, 받는 쪽은 "우편 왔음" 신호가 오면 꺼낸다.
  // 방은 배포 자리마다 이름(PREFIX)이 달라 서로 못 들어가므로, 초대의 버전 값에 배포 자리를 붙여 다른 자리의 초대는 버린다.
  // 시험 배포(/test/)는 서버에 쓰지 않으므로 우편도 쓰지 않는다.
  var MAIL_VER = function () { return PREFIX === 'digitamer1-' ? APP_VERSION : APP_VERSION + ' ' + PREFIX; };
  var mailBusy = false, mailResent = false, mailWaiting = false, mailCh = null, mailCode = '', mailLive = false;
  var mailChName = function (code) { return (PREFIX + 'mail-' + code).replace(/[^A-Za-z0-9_-]/g, '_'); };
  async function mailSend(to, kind, payload, ver) {
    if (window.DT_MODE === 'test') return false;
    try {
      const me = meOf();
      const r = await rpc('digitamer_mail_send', { p_to: to, p_from: me.code, p_name: me.name, p_kind: kind, p_payload: payload || {}, p_ver: ver || '' });
      const ok = !r.error && r.data === true;
      if (ok) void wakeMail(to);
      return ok;
    } catch (e) { return false; }
  }
  async function wakeMail(to) {
    try {
      const c = await realtimeClient(), t = c.channel(mailChName(to));
      await t.send({ type: 'broadcast', event: 'wake', payload: {} });
      void c.removeChannel(t);
    } catch (e) { /* 상대는 접속 신호나 10초 꺼내기로 받는다 */ }
  }
  async function listenMail(code) {
    if (window.DT_MODE === 'test' || !code || (code === mailCode && mailCh)) return;
    try {
      const c = await realtimeClient();
      if (mailCh) { void c.removeChannel(mailCh); mailCh = null; mailLive = false; }
      mailCode = code;
      const wake = function () { if (myStatus() === 'busy') mailWaiting = true; else void checkMail(); };
      const ch = c.channel(mailChName(code), { config: { broadcast: { self: false } } });
      ch.on('broadcast', { event: 'wake' }, wake);
      ch.subscribe(function (st) { mailLive = st === 'SUBSCRIBED'; if (mailLive) wake(); });
      mailCh = ch;
    } catch (e) { mailLive = false; }
  }
  // 처음 한 번: 수락 대기 중인 친구 요청을 서버로 다시 보내 둔다
  function resendPending() {
    if (mailResent) return;
    mailResent = true;
    PRES.pending.forEach(function (code) { void mailSend(code, 'freq'); });
  }
  async function checkMail() {
    if (window.DT_MODE === 'test' || mailBusy || !PRES.code || !PRES.secret) return;
    mailBusy = true;
    try {
      resendPending();
      const r = await rpc('digitamer_mail_take', { p_code: PRES.code, p_secret: PRES.secret });
      if (!r.error) handleMail(r.data);
    } catch (e) { /* 다음에 다시 */ } finally { mailBusy = false; }
  }
  function handleMail(list) {
    (list || []).forEach(function (m) {
      const from = { code: String(m.from_code), name: String(m.from_name || '').slice(0, 8) };
      if (m.kind === 'freq' || m.kind === 'facc') emit({ e: m.kind, code: from.code, name: from.name });
      else if (m.kind === 'inv') {
        if (m.ver !== MAIL_VER() || myStatus() === 'busy') return;
        const pl = m.payload || {};
        emit({ e: 'inv', from: from, room: String(pl.room || ''), roomName: String(pl.roomName || ''), pw: String(pl.pw || ''), diff: String(pl.diff || '') });
      }
    });
  }
  var lastPing = 0, hbOk = null;
  async function ping() {
    if (!PRES.code || !PRES.secret) return;
    const gap = hbOk === false ? 55000 : 115000;
    if (lastPing && Date.now() - lastPing < gap) return;
    lastPing = Date.now();
    const takeMail = myStatus() !== 'busy' && !mailBusy;
    resendPending();
    if (hbOk !== false) {
      if (takeMail) mailBusy = true;
      try {
        const r = await heartbeat(takeMail);
        if (r) { hbOk = true; if (takeMail) handleMail(r.mail); return; }
        if (hbOk === null) hbOk = false; // 함수가 아직 없음: 예전 방식
      } finally { if (takeMail) mailBusy = false; }
    }
    await onlinePing();
    if (takeMail) void checkMail();
  }
  function pingNow() { if (Date.now() - lastPing > 5000) { lastPing = 0; void ping(); } }
  CMD.pres = function (code, secret, playing, pending) {
    PRES.pending = String(pending || '').split(',').filter(Boolean);
    PRES.code = String(code || ''); PRES.secret = String(secret || ''); PRES.playing = !!playing;
    if (PRES.started) return;
    PRES.started = true;
    if (presence.status === 'off') void presence.start().catch(function () {});
    setInterval(function () { if (document.visibilityState === 'visible') void ping(); }, 60000);
    setTimeout(function () { void ping(); }, 2000);
    void listenMail(PRES.code);
    setInterval(function () {
      void listenMail(PRES.code); // 친구 코드가 바뀌었으면 다시 연결
      if (document.visibilityState !== 'visible' || myStatus() === 'busy') return;
      if (!mailLive || mailWaiting) { mailWaiting = false; void checkMail(); }
    }, 10000);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') pingNow(); });
    window.addEventListener('pagehide', onlineBye);
  };

  // 방장이 창을 닫거나 새로 고칠 때: 바로 위임 메시지 (안 가도 참가자가 알아챈다)
  window.addEventListener('pagehide', function () { if (online.host) online.host.close(); });
  // 시험용 손잡이
  window.__net = { online: online, presence: presence, keeper: keeper, emit: emit, stat: stat, PRES: PRES, myStatus: myStatus };
})();
