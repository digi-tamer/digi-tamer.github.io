// 소리 엔진 켜기와 쉬기 (본서버 src/audio.ts unlockAudio, syncSilence, onHide, onShow)
//   러브 판 소리는 love.js(OpenAL)가 만든 AudioContext 하나로 나온다. 브라우저는 사용자 입력 전에는 소리를 막는데,
//   love.js 는 첫 keydown, mousedown, touchstart 한 번에만 다시 켜 보고 그만둔다 (touchstart 는 브라우저가 입력으로 쳐 주지 않아 휴대폰에서 실패할 수 있음).
//   본서버처럼 입력이 올 때마다 다시 켜고, 앱을 내리면 쉬고 돌아오면 다시 켜며,
//   효과음과 배경음이 모두 0이면 소리 엔진을 쉬게 해 휴대폰의 다른 앱 음악을 끊지 않는다.
//   (본서버는 배경음이 따로(<audio>)라 효과음만 0이어도 효과음 엔진을 쉰다. 러브 판은 엔진이 하나라 둘 다 0일 때만 쉰다)
(function () {
  'use strict';
  var VOL_FILE = '/home/web_user/love/digitamer_love/ls/digi-tamer.volume'; // game/sound.lua 볼륨 (localStorage 흉내 파일)
  var ctxs = [];
  var Base = window.AudioContext || window.webkitAudioContext;
  if (!Base) return;
  // love.js 가 만드는 AudioContext 를 붙잡아 둔다 (love.js 보다 먼저 읽어야 한다)
  var Wrapped = function (opts) {
    // 안드로이드: 기본값(interactive)은 저지연 통로라 이어폰을 꽂아도 본체 스피커로 같이 나오는 기기가 있다는 제보 (2026-12-23).
    //   배경음까지 이 엔진 하나로 나오므로 일반 재생 통로(playback)로 연다. 효과음은 조금 늦어질 수 있다
    if (/Android/i.test(navigator.userAgent)) opts = Object.assign({ latencyHint: 'playback' }, opts);
    var c = opts === undefined ? new Base() : new Base(opts);
    ctxs.push(c);
    setTimeout(sync, 0);
    return c;
  };
  Wrapped.prototype = Base.prototype;
  window.AudioContext = Wrapped;
  if (window.webkitAudioContext) window.webkitAudioContext = Wrapped;

  var unlocked = false;
  function volume() {
    var v = { sfx: 50, bgm: 50 };
    try {
      var F = window.Module && Module.FS;
      if (F) { var t = JSON.parse(F.readFile(VOL_FILE, { encoding: 'utf8' })); if (t && typeof t === 'object') { if (isFinite(t.sfx)) v.sfx = +t.sfx; if (isFinite(t.bgm)) v.bgm = +t.bgm; } }
    } catch (e) { /* 파일 없음: 기본값 */ }
    return v;
  }
  function sync() {
    var v = volume(), silent = v.sfx <= 0 && v.bgm <= 0, hidden = document.hidden;
    ctxs.forEach(function (c) {
      try {
        if ((silent || hidden) && c.state === 'running') c.suspend();
        else if (unlocked && !silent && !hidden && c.state === 'suspended') c.resume();
      } catch (e) { /* */ }
    });
  }
  // 사용자 입력 직후에만 브라우저가 소리를 허용한다: 입력마다 다시 시도 (본서버 titleBgm, unlockAudio)
  ['pointerdown', 'pointerup', 'mousedown', 'touchend', 'click', 'keydown'].forEach(function (t) {
    window.addEventListener(t, function () { unlocked = true; sync(); }, true);
  });
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', function () { ctxs.forEach(function (c) { try { if (c.state === 'running') c.suspend(); } catch (e) { /* */ } }); });
  window.addEventListener('pageshow', function () { if (!document.hidden) sync(); });
  // 설정에서 볼륨을 바꾸면 (0 ↔ 0 아님) 따라간다
  setInterval(sync, 1000);
  window.__webaudio = { ctxs: ctxs, sync: sync, get unlocked() { return unlocked; } };
})();
