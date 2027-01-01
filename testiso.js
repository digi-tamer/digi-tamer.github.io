// /test/ 시험 배포 전용 (inject.py --mode test 만 index.html 맨 앞에 넣는다): 본서버 기록과 완전히 나눈다.
// 웹 테스트판 src/testmode.ts, src/net/cloud.ts TEST_BUILD 와 같은 규칙이다.
//   1) 이 기기 저장(localStorage)은 "test:" 칸에 따로 쓴다. 처음에는 원래 값을 읽어 오고, 원래 저장은 바꾸지 않는다. 로그인 세션(sb-…)만 같이 쓴다.
//   2) 러브 판 저장 폴더(IndexedDB)도 이름을 나눈다. /love2d/ 와 같은 주소라 나누지 않으면 두 판이 서로 덮어쓴다.
//   3) 서버에는 읽기 요청만 보낸다. 쓰기 요청은 여기서 막는다.
(function () {
  'use strict';
  window.DT_MODE = 'test';
  var P = 'test:', S = Storage.prototype, get = S.getItem, set = S.setItem, del = S.removeItem;
  var own = function (k) { return String(k).indexOf('sb-') !== 0; };
  // 진행 중인 판, 제출 대기 기록, 저장 맞춤 값은 원래 칸에서 가져오지 않는다 (규칙과 저장 폴더가 달라서)
  var NOCOPY = /resume$|offlineReplays$|myPending$|love\.mig$|sessionId$/;
  S.getItem = function (k) {
    if (!own(k)) return get.call(this, k);
    var v = get.call(this, P + k);
    if (v !== null) return v;
    return NOCOPY.test(k) || get.call(this, P + '-' + k) === '1' ? null : get.call(this, k);
  };
  S.setItem = function (k, v) { return own(k) ? set.call(this, P + k, v) : set.call(this, k, v); };
  S.removeItem = function (k) {
    if (!own(k)) return del.call(this, k);
    del.call(this, P + k);
    set.call(this, P + '-' + k, '1'); // 지운 것도 기억한다 (원래 값이 다시 보이지 않게)
  };

  if (window.IDBFactory) {
    var open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name) {
      var a = Array.prototype.slice.call(arguments);
      if (String(name).indexOf('/home/web_user') === 0) a[0] = P + name;
      return open.apply(this, a);
    };
  }

  // 서버 읽기 함수와 오류 모으기(env = test 로 따로 적힘)만 통과 (이름이 없는 것은 모두 막는다)
  var READ = /^(digitamer_board2|digitamer_daily_clear_ranking|digitamer_champion_boards2|digitamer_daily_firsts|digitamer_online_of|digitamer_board|digitamer_boss_stats|digitamer_clear_ranking|digitamer_codex_ranking|digitamer_codex_ranking_s|digitamer_deck_stats|digitamer_exp_ranking_s|digitamer_profile_card|digitamer_replay|digitamer_replay_ids|digitamer_start_stats|digitamer_syn_stats|digitamer_tags|digitamer_tags_by_code|digitamer_tags_by_name|digitamer_tamer_ranking|digitamer_user_by_code|digitamer_find_tamer|digitamer_rank_get|digitamer_online_count|digitamer_aug_stats|digitamer_log_error)$/;
  var raw = window.fetch;
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && (input.url || input.href)) || String(input);
    var m = /\.supabase\.co\/rest\/v1\/(rpc\/)?([A-Za-z0-9_]+)/.exec(url);
    if (m) {
      var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      var ok = m[1] ? READ.test(m[2]) : method === 'GET' || method === 'HEAD';
      if (!ok) {
        window.DT_BLOCKED = (window.DT_BLOCKED || 0) + 1;
        return Promise.resolve(new Response(JSON.stringify({ message: '시험 배포에서는 서버에 저장하지 않습니다.', code: 'TEST' }), { status: 403, headers: { 'Content-Type': 'application/json' } }));
      }
    }
    return raw.apply(this, arguments);
  };
})();
