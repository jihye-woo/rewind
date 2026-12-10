/**
 * 앱 화면. 서버의 /api 를 호출해 항목과 세션 로그를 읽고 쓴다.
 * 세션 구성·간격 계산·등록 형식 검사는 shared/core.js 에 있고 서버와 같은 코드를 쓴다.
 * 빌드(scripts/build.mjs)가 이 파일과 core.js 를 묶어 index.html 안에 넣는다.
 */
import { Core as C } from '../shared/core.js';
import EXAMPLE from './example.json';

(function () {
  'use strict';
  var DAY = C.DAY;
  var KEY_LS = 'rewind-key';
  var VIEWS = ['study', 'items', 'add', 'nuance', 'stats', 'settings'];
  var S = {
    mode: 'loading', note: '', warn: '', view: 'study', items: [], byId: {}, sessions: [],
    sess: null, filter: 'all', detail: null, confirmDel: false, delAsk: null,
    draftJson: '', preview: null, pick: {}, busy: false, flash: '', key: '', ro: false, nu: null, nuMsg: '', nsess: null, nuDelAsk: null, me: { role: 'guest', name: '' }, traffic: null, trafficMsg: '', people: null, peopleMsg: '', invite: null, mcpPath: '', revokeAsk: null
  };

  var GPT_PROMPT = [
    '내가 "등록"이라고 하면, 영어 단어·표현을 아래 형식의 JSON 하나로 정리해서 코드 블록으로만 출력해 줘.',
    '',
    '무엇을 등록할지',
    '- 내가 단어·표현을 직접 짚었거나(예: "keep one\'s head down 등록") 방금 대화에서 그 표현을 물어봤다면, 그것만 등록하고 picked_by를 "user"로 한다',
    '- 문장만 붙여 넣고 무엇을 등록할지 말하지 않았다면, JSON을 바로 만들지 말고 먼저 후보를 번호 목록으로 보여 준다. 후보마다 기본형과 한 줄 뜻을 붙이고, 어느 것을 등록할지 묻는다. 내가 고른 것만 picked_by "user"로 등록한다',
    '- 내가 "알아서 골라 줘"라고 하면 고른 항목의 picked_by를 "assistant"로 한다. 이 항목은 앱에서 후보로 들어가고, 내가 앱에서 확인해야 학습에 나온다',
    '- 쉬운 단어(work hard 같은 것)는 후보에 넣지 않는다',
    '',
    '규칙',
    '- kind: 단어 하나면 "word", 두 단어 이상의 표현·패턴이면 "phrase"',
    '- text: 사전에 실리는 기본형. 패턴은 someone / something 으로 자리를 표시 (예: set someone up with something)',
    '- meaning_ko: 한국어 뜻 한 줄. 뉘앙스와 주의점은 note에 한두 문장',
    '- examples: 단어는 2개 이상, 표현은 3개 이상. 서로 다른 상황으로. 문장 안에서 해당 단어·표현에 해당하는 부분을 [ ]로 감싼다',
    '  예: "Can you [set] me [up with] a drink?"',
    '- synonyms / antonyms: 있으면 넣고, note에 차이를 한 줄로',
    '- wrong_meanings_ko: 헷갈릴 만한 틀린 뜻 3개',
    '- wrong_fills: 예문 빈칸에 넣으면 틀리는 비슷한 말 3개. [ ] 안과 같은 모양으로 (예: "put … up with")',
    '- priority: 특히 자주 쓰일 표현이면 true',
    '- 원문 문장이 있으면 source에 넣는다',
    '',
    '{',
    '  "picked_by": "user",',
    '  "source": { "text": "원문 영어 문장", "ko": "자연스러운 해석", "origin": "작품 이름(모르면 빈 문자열)" },',
    '  "items": [',
    '    {',
    '      "kind": "phrase", "text": "", "ipa": "", "meaning_ko": "", "note": "", "priority": false,',
    '      "examples": [ { "en": "", "ko": "" } ],',
    '      "synonyms": [ { "text": "", "note": "" } ], "antonyms": [ { "text": "", "note": "" } ],',
    '      "wrong_meanings_ko": [ "", "", "" ], "wrong_fills": [ "", "", "" ]',
    '    }',
    '  ]',
    '}'
  ].join('\n');

  /* ---------- helpers ---------- */
  function $(s) { return document.querySelector(s); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function lineHtml(en, blank) {
    var e = esc(en);
    return blank ? e.replace(/\[[^\]]+\]/g, '<span class="blank"></span>') : e.replace(/\[([^\]]+)\]/g, '<mark>$1</mark>');
  }
  function kindKo(k) { return k === 'phrase' ? '표현' : '단어'; }
  /** 뜻이 여럿인 표현이면 몇 번째 뜻인지 (예: 뜻 2/3) */
  function senseTag(it) { return it.senseCount > 1 ? ' <span class="sense-no">뜻 ' + it.senseNo + '/' + it.senseCount + '</span>' : ''; }
  function stageKo(s) { return { queued: '대기', learning: '익히는 중', familiar: '익숙함' }[s]; }
  function fmtDay(ms) { var d = new Date(ms); return (d.getMonth() + 1) + '/' + d.getDate(); }
  function fmtTime(ms) { var d = new Date(ms); return fmtDay(ms) + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function dueText(it, now) {
    var t = C.nextDue(it.st); if (t == null) return '';
    var d = Math.ceil((t - now) / DAY);
    return t <= now ? '복습할 때' : (d <= 1 ? '내일쯤 복습' : d + '일 뒤 복습');
  }
  function dots(st) {
    var r = (st && st.recent) || '', h = '';
    for (var i = 0; i < 5; i++) h += '<i class="' + (r[i] === '1' ? 'o' : r[i] === '0' ? 'x' : '') + '"></i>';
    return '<span class="dots" aria-label="최근 퀴즈 ' + r.length + '회">' + h + '</span>';
  }
  function reindex() { S.byId = {}; S.items.forEach(function (i) { S.byId[i.id] = i; }); }

  /* ---------- 서버와 주고받기 ---------- */
  /**
   * 로그인은 서버가 내려 주는 HttpOnly 쿠키로 유지한다. 화면의 JS 는 키를 들고 있지 않는다.
   * 키를 받는 곳은 두 군데: 주소 끝의 #key=... (배포 때 받은 app_url), 예전 버전이 브라우저 저장소에 넣어 둔 키.
   * 받은 키는 POST api/session 으로 한 번 보내 쿠키로 바꾸고, 주소와 저장소에서는 지운다.
   */
  function readKey() {
    var m = (location.hash || '').match(/key=([^&]+)/);
    if (m) {
      S.key = decodeURIComponent(m[1]);
      history.replaceState(null, '', location.pathname + '#study');
      return;
    }
    try { S.key = localStorage.getItem(KEY_LS) || ''; } catch (e) { S.key = ''; }
  }
  /** Google 로그인에서 돌아왔을 때 (#google=결과) 안내를 정한다 */
  var GOOGLE_MSG = {
    unregistered: '이 Google 계정은 아직 연결되지 않았습니다. 받은 초대 코드를 위 칸에 넣으면 이 계정이 연결되고, 다음부터는 Google 로그인만으로 들어옵니다. (10분 안에)',
    revoked: '접속이 끊긴 계정입니다. 주인에게 새 초대 코드를 받아 주세요.',
    cancelled: 'Google 로그인을 취소했습니다.',
    unverified: '이메일 인증이 끝나지 않은 Google 계정입니다.',
    state: 'Google 로그인이 시간이 지나 끊겼습니다. 다시 눌러 주세요.',
    token: 'Google 로그인을 확인하지 못했습니다. 다시 눌러 주세요.',
    off: '이 서버에는 Google 로그인이 설정되어 있지 않습니다.'
  };
  function readGoogleResult() {
    var m = (location.hash || '').match(/google=([a-z]+)/);
    if (!m) return;
    history.replaceState(null, '', location.pathname + '#study');
    if (m[1] === 'ok') { S.note = 'Google 계정으로 로그인했습니다.'; return; }
    S.googleMsg = GOOGLE_MSG[m[1]] || GOOGLE_MSG.token;
  }
  function googleBtn(cls) { return S.me.google ? '<a class="btn ' + (cls || '') + ' google-btn" href="auth/google/start">Google로 로그인</a>' : ''; }
  function forgetStoredKey() { try { localStorage.removeItem(KEY_LS); } catch (e) { /* 무시 */ } }
  /** 키를 쿠키로 바꾼다. 성공하면 키를 잊는다. */
  async function login(key) {
    try { await api('POST', 'api/session', undefined, key); }
    finally { S.key = ''; }
    forgetStoredKey();
  }
  async function api(method, path, body, bearer) {
    var res = await fetch(path, {
      method: method,
      credentials: 'same-origin',
      headers: Object.assign(bearer ? { authorization: 'Bearer ' + bearer } : {}, body === undefined ? {} : { 'content-type': 'application/json' }),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (res.status === 401) { var e = new Error('unauthorized'); e.code = 401; throw e; }
    if (res.status === 204) return null;
    var data = await res.json().catch(function () { return null; });
    if (!res.ok) { var err = new Error((data && data.error) || ('HTTP ' + res.status)); err.code = res.status; throw err; }
    return data;
  }

  // 쓰기 대기열. 같은 대상에 대한 쓰기는 마지막 것만 남기고, 한 번에 하나씩 보낸다.
  var queue = [], latest = {}, pumping = false;
  function isGuest() { return S.ro; } // 손님 = 읽기 전용 (서버가 readOnly 로 알려 준다)
  function qwrite(key, job) {
    if (isGuest()) return; // 손님: 화면에서만 바뀌고 저장하지 않는다
    if (!(key in latest)) queue.push(key);
    latest[key] = job;
    if (!pumping) pump();
  }
  function busyWriting() { return pumping || queue.length > 0; }
  async function pump() {
    pumping = true;
    while (queue.length) {
      var key = queue[0], job = latest[key], tries = 0;
      for (;;) {
        try { await job(); break; }
        catch (err) {
          if (err.code === 401) { S.mode = 'nokey'; S.flash = '접속이 끊겼습니다. 새 초대 코드를 받아 입력하세요.'; render(); break; }
          if (err.code === 403) { S.warn = err.message; showWarn(); break; }
          if (!err.code && tries < 1) { tries++; await sleep(1500); continue; } // 네트워크 오류는 한 번 더
          S.warn = '저장하지 못했습니다. 연결을 확인한 뒤 화면을 새로 고치면 마지막으로 저장된 상태부터 이어집니다.';
          showWarn(); break;
        }
      }
      if (latest[key] === job) { delete latest[key]; queue.shift(); } // 그 사이 새 내용이 들어왔으면 한 번 더 보낸다
    }
    pumping = false;
  }

  /** 학습 상태·켜짐/꺼짐만 바꾼다. 등록 내용은 서버의 add-items 만 바꾼다. */
  function setItemState(id, patch) {
    var it = S.byId[id]; if (!it) return; // 읽기 전용이면 화면에서만 바뀌고 qwrite 가 서버로 보내지 않는다
    var next = Object.assign({}, it, patch);
    S.items[S.items.indexOf(it)] = next; S.byId[id] = next;
    var merged = Object.assign({}, (latest['item:' + id] && latest['item:' + id].patch) || {}, patch);
    var job = function () { return api('PATCH', 'api/items/' + encodeURIComponent(id), merged); };
    job.patch = merged;
    qwrite('item:' + id, job);
  }
  function removeItem(id) {
    if (S.ro) return;
    S.items = S.items.filter(function (x) { return x.id !== id; }); delete S.byId[id];
    qwrite('item:' + id, function () { return api('DELETE', 'api/items/' + encodeURIComponent(id)); });
  }
  function setSession(doc, id) {
    var i = S.sessions.findIndex(function (x) { return x.id === id; });
    var row = Object.assign({ id: id }, doc);
    if (i === -1) S.sessions.push(row); else S.sessions[i] = row;
    qwrite('sess:' + id, function () { return api('PUT', 'api/sessions/' + encodeURIComponent(id), doc); });
  }
  async function load() {
    try {
      var both = await Promise.all([api('GET', 'api/me'), api('GET', 'api/state')]), d = both[1];
      S.me = both[0];
      S.items = d.items || []; S.sessions = d.sessions || []; reindex();
      S.ro = !!d.readOnly; S.mode = S.googleMsg ? 'nokey' : 'ready'; if (S.googleMsg) { S.flash = S.googleMsg; S.googleMsg = ''; }
    } catch (e) {
      if (e.code === 401) { S.mode = 'nokey'; S.flash = '로그인이 끊겼거나 이 서버는 읽기 전용 보기를 허용하지 않습니다. 초대 코드나 키를 넣어 주세요.'; }
      else { S.mode = S.mode === 'ready' ? 'ready' : 'error'; S.note = '서버에서 데이터를 불러오지 못했습니다. 연결을 확인한 뒤 다시 시도하세요.'; }
    }
    render();
  }
  /** GPT가 MCP로 넣은 항목이 보이도록, 화면으로 돌아올 때 다시 읽는다. 세션 중이거나 쓰는 중이면 건너뛴다. */
  function refreshIfIdle() {
    if (S.mode !== 'ready' || busyWriting() || (S.sess && !S.sess.done) || S.preview || S.busy) return;
    load();
  }
  function init() {
    // /english 로 열렸으면 /english/ 로 바꿔 둔다. 그래야 #study 같은 링크가 페이지를 다시 불러오지 않는다
    var bp = new URL(document.baseURI).pathname;
    if (location.pathname + '/' === bp) history.replaceState(null, '', bp + location.search + location.hash);
    readGoogleResult(); readKey(); route(); render();
    if (!S.key) { load(); return; } // 쿠키가 있으면 그 사람으로, 없으면 손님(읽기 전용)으로 연다
    login(S.key).then(load, function (e) {
      if (e.code === 401) { forgetStoredKey(); S.mode = 'nokey'; S.flash = '키가 맞지 않습니다. 키가 바뀌었다면 새 키를 넣거나 초대 코드를 받아 주세요.'; render(); }
      else load(); // 연결 문제: 쿠키가 이미 있을 수 있으니 그대로 읽어 본다. 저장소의 키는 다음에 다시 바꾼다
    });
  }

  /* ---------- pieces ---------- */
  function relsHtml(it) {
    function row(lab, list) {
      if (!list || !list.length) return '';
      return '<div><span class="lab">' + lab + '</span> ' + list.map(function (x) {
        return '<span class="w">' + esc(x.text) + '</span>' + (x.note ? ' <span class="n">' + esc(x.note) + '</span>' : '');
      }).join(' · ') + '</div>';
    }
    var h = row('유의어', it.synonyms) + row('반의어', it.antonyms);
    return h ? '<div class="rels">' + h + '</div>' : '';
  }
  function captionHtml(src, tag) {
    if (!src || !src.text) return '';
    var line = esc(src.text);
    S.items.forEach(function (it) {
      if (it.kind === 'word' && it.src && it.src.text === src.text) {
        line = line.replace(new RegExp('\\b(' + it.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')\\b', 'i'), '<mark>$1</mark>');
      }
    });
    return '<div class="caption"><div class="tag">' + esc(tag || '원문') + (src.origin ? ' · ' + esc(src.origin) : '') + '</div>' +
      '<div class="line">' + line + '</div>' + (src.ko ? '<div class="ko">' + esc(src.ko) + '</div>' : '') + '</div>';
  }
  function detailHtml(it, ex) {
    return '<div class="meaning">' + esc(it.meaning_ko) + '</div>' +
      (ex ? '<div><div class="en">' + lineHtml(ex.en) + '</div>' + (ex.ko ? '<div class="ko">' + esc(ex.ko) + '</div>' : '') + '</div>' : '') +
      (it.note ? '<div class="note">' + esc(it.note) + '</div>' : '') + relsHtml(it);
  }
  function optsHtml(q, en) {
    var a = S.sess.answered;
    return '<div class="opts">' + q.options.map(function (o, i) {
      var cls = 'opt' + (en ? ' en-opt' : '');
      if (a != null) cls += o.ok ? ' right' : (a === i ? ' wrong' : '');
      return '<button class="' + cls + '" data-act="answer" data-i="' + i + '"' + (a != null ? ' disabled' : '') + '><span class="k">' + (i + 1) + '</span><span>' + esc(o.label) + '</span></button>';
    }).join('') + '</div>';
  }

  /* ---------- study ---------- */
  function startSession() {
    var now = Date.now(), plan = C.buildSession(S.items, S.sessions, now);
    if (!plan.cards.length) return;
    S.sess = { id: 's' + now, startedAt: now, cards: plan.cards, idx: 0, ev: [], retryCount: 0, newIds: plan.newIds, phase: 'front', answered: null, cur: null, done: false };
    prepare(); render(); window.scrollTo(0, 0);
  }
  function prepare() {
    var s = S.sess;
    while (s.idx < s.cards.length && (!S.byId[s.cards[s.idx].id] || S.byId[s.cards[s.idx].id].off)) s.idx++; // 지웠거나 끈 항목은 건너뛴다
    if (s.idx >= s.cards.length) { finish(); return; }
    var c = s.cards[s.idx], it = S.byId[c.id];
    if (c.type === 'quiz') s.cur = C.resolveQuiz(it, S.items, Math.random, c.prefer);
    // 객관식 보기를 만들 재료가 없으면 그 차례는 보고 익히기로 보여 준다
    if (c.type !== 'quiz' || !s.cur) s.cur = { type: c.type === 'intro' ? 'intro' : 'expose', ex: C.pickExample(it, (it.st && it.st.seen) || 0) };
    s.phase = 'front'; s.answered = null;
  }
  function persistSession() {
    var s = S.sess;
    setSession({ startedAt: s.startedAt, endedAt: s.endedAt || null, n: s.ev.length, ev: s.ev.slice() }, s.id);
  }
  function record(kind, extra) {
    var s = S.sess, c = s.cards[s.idx], it = S.byId[c.id], now = Date.now();
    setItemState(it.id, { st: C.applyResult(it.st, c.retry ? 'retry' : kind, now) });
    var e = { i: it.id, t: s.cur.type, at: now };
    if (extra && extra.r != null) e.r = extra.r;
    if (extra && extra.v) e.v = extra.v;
    if (c.retry) e.x = 1;
    if (s.cur.ex && s.cur.ex.en) e.ex = C.exKey(s.cur.ex.en); // 어느 예문을 보여 줬는지 (정제할 때 너무 많이 본 예문을 바꾼다)
    s.ev.push(e); persistSession();
    if (extra && extra.r === 0 && !c.retry && s.retryCount < C.CFG.retryMax) {
      s.cards.push({ id: it.id, type: 'quiz', prefer: s.cur.type, retry: true }); s.retryCount++;
    }
  }
  function advance() {
    var s = S.sess; s.idx++;
    if (s.idx >= s.cards.length) finish(); else prepare();
    render(); window.scrollTo(0, 0);
  }
  function finish() { var s = S.sess; if (s.done) return; s.done = true; s.endedAt = Date.now(); if (s.ev.length) persistSession(); }

  function studyHome() {
    var now = Date.now(), st = C.computeStats(S.items, S.sessions, now);
    if (!S.items.length) {
      if (S.ro) return '<div class="card empty"><p>아직 등록한 항목이 없습니다.</p></div>';
      return '<div class="card empty"><p>아직 등록한 항목이 없습니다.</p><p class="small">등록 화면에서 GPT가 정리한 JSON을 붙여 넣거나 예시를 불러오세요.</p>' +
        '<a class="btn primary" href="#add" style="text-decoration:none;display:inline-block">등록 화면으로</a></div>';
    }
    var quota = C.planNew(S.items, S.sessions, now).length;
    var cand = st.by.pending && !S.ro ? '<div class="card ctl-card"><div><b>확인을 기다리는 후보 ' + st.by.pending + '개</b><div class="small">GPT가 문장에서 고른 항목입니다. 학습에 넣을 것을 골라 주세요.</div></div><button class="btn sm" data-act="go-pending">고르기</button></div>' : '';
    var latestSrc = null;
    S.items.filter(C.active).sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); }).some(function (i) { if (i.src && i.src.text) { latestSrc = i.src; return true; } return false; });
    var learnedN = st.by.learning + st.by.familiar, plan;
    if (!learnedN) plan = '새 항목 ' + quota + '개로 시작합니다';
    else {
      plan = st.due ? '복습할 항목 ' + st.due + '개를 먼저 봅니다' : '복습 시점이 된 항목이 없어, 본 횟수가 적은 표현부터 다시 봅니다';
      if (quota) plan += '. 새 항목 ' + quota + '개도 시작합니다';
    }
    if (st.recent) plan += '. 최근 넣은 항목 ' + st.recent + '개는 일주일 동안 매 세션에 나옵니다';
    if (!learnedN && !quota) {
      return cand + '<div class="card empty"><p>학습에 포함된 항목이 없습니다.</p><p class="small">항목 화면에서 끈 항목을 다시 켜거나 새 항목을 등록하세요.</p>' +
        '<a class="btn primary" href="#items" style="text-decoration:none;display:inline-block">항목 화면으로</a></div>';
    }
    return cand + captionHtml(latestSrc, '가장 최근에 넣은 원문') +
      '<div class="tiles">' +
      '<div class="tile"><b>' + st.due + '</b><span>복습할 항목</span></div>' +
      '<div class="tile"><b>' + st.by.queued + '</b><span>대기 중인 새 항목</span></div>' +
      '<div class="tile"><b>' + st.streak + '</b><span>연속 학습 일수</span></div>' +
      '</div>' +
      '<div class="card"><h2>오늘의 세션</h2><p class="small">' + esc(plan) + '. 한 번에 항목 ' + (st.recent ? C.CFG.target + '~' + C.CFG.targetRecent : C.CFG.target) + '개 안팎입니다.</p>' +
      (S.ro ? '<p class="small">읽기 전용이라 <b>체험 세션</b>으로 진행합니다. 풀어 볼 수 있지만 결과는 학습 기록에 남지 않고, 세션을 닫으면 원래 상태로 돌아갑니다.</p><button class="btn primary" data-act="start">체험 세션 시작</button></div>'
        : '<button class="btn primary" data-act="start">세션 시작</button></div>');
  }

  function sessionView() {
    var s = S.sess;
    if (s.done) return summaryView();
    var c = s.cards[s.idx], it = S.byId[c.id], q = s.cur, back = s.phase === 'back', h = '';
    h += '<div class="progress"><span>' + (s.idx + 1) + ' / ' + s.cards.length + '</span><div class="bar"><i style="width:' + Math.round(s.idx / s.cards.length * 100) + '%"></i></div>' +
      (S.ro ? '<span class="pill">체험 · 기록 안 됨</span>' : '') + '<button class="btn quiet" data-act="quit">그만하기</button></div>';
    var k = kindKo(it.kind);
    if (q.type === 'intro') {
      h += captionHtml(it.src, '이 장면에서 나온 말');
      h += '<div class="card"><div class="kind">새 항목 · ' + k + '</div><div class="target">' + esc(it.text) + senseTag(it) + '</div>' +
        (it.ipa ? '<div class="ipa">' + esc(it.ipa) + '</div>' : '') +
        '<div class="meaning">' + esc(it.meaning_ko) + '</div>' + (it.note ? '<div class="note">' + esc(it.note) + '</div>' : '') +
        (it.examples.length ? '<hr><div class="exlist">' + it.examples.slice(0, 5).map(function (e) {
          return '<div><div class="en">' + lineHtml(e.en) + '</div>' + (e.ko ? '<div class="ko">' + esc(e.ko) + '</div>' : '') + '</div>';
        }).join('') + '</div>' : '') + relsHtml(it) + '</div>' +
        '<button class="btn primary" data-act="intro-next" data-primary>다음</button>';
    } else if (q.type === 'expose') {
      h += '<div class="card"><div class="kind">보고 익히기 · ' + k + '</div>' +
        (q.ex ? '<div class="en">' + lineHtml(q.ex.en) + '</div>' : '<div class="target">' + esc(it.text) + '</div>');
      if (back) {
        h += (q.ex && q.ex.ko ? '<div class="ko">' + esc(q.ex.ko) + '</div>' : '') + '<hr><div class="target" style="font-size:20px">' + esc(it.text) + '</div>' + detailHtml(it, null);
      }
      h += '</div>';
      h += back ? '<button class="btn primary" data-act="seen" data-primary>다음</button>'
        : '<button class="btn primary" data-act="flip" data-primary>뜻 보기</button>';
    } else {
      var title = { meaning: '뜻 고르기', cloze: '빈칸 채우기', synonym: q.rel === 'ant' ? '반의어 고르기' : '유의어 고르기' }[q.type];
      h += '<div class="card"><div class="kind">' + title + ' · ' + k + (c.retry ? ' · 다시 풀기' : '') + '</div>';
      if (q.type === 'meaning') {
        h += '<div class="target">' + esc(it.text) + '</div>' + (q.ex ? '<div class="en">' + lineHtml(q.ex.en) + '</div>' : '') + '<div class="q">이 말의 뜻은?</div>' + optsHtml(q, false);
      } else if (q.type === 'cloze') {
        h += '<div class="en">' + lineHtml(q.ex.en, s.answered == null) + '</div>' + (q.ex.ko ? '<div class="ko">' + esc(q.ex.ko) + '</div>' : '') + '<div class="q">빈칸에 들어갈 말은?</div>' + optsHtml(q, true);
      } else {
        h += '<div class="target">' + esc(it.text) + '</div><div class="q">' + (q.rel === 'ant' ? '뜻이 반대인 말은?' : '뜻이 가까운 말은?') + '</div>' + optsHtml(q, true);
      }
      if (s.answered != null) {
        var ok = q.options[s.answered].ok;
        h += '<hr><div class="verdict ' + (ok ? 'ok' : 'no') + '">' + (ok ? '맞았습니다' : '틀렸습니다' + (c.retry ? '' : '. 세션 끝에 한 번 더 나옵니다')) + '</div>' +
          detailHtml(it, q.type === 'synonym' ? C.pickExample(it, 0) : (q.type === 'meaning' && q.ex ? { en: q.ex.en, ko: q.ex.ko } : null));
      }
      h += '</div>';
      if (s.answered != null) h += '<button class="btn primary" data-act="next" data-primary>다음</button>';
    }
    return h;
  }

  function summaryView() {
    var s = S.sess, q = 0, r = 0, wrong = {};
    s.ev.forEach(function (e) { if ((e.r === 1 || e.r === 0) && !e.x) { q++; r += e.r; if (!e.r) wrong[e.i] = 1; } });
    function names(ids) { return ids.map(function (id) { return S.byId[id] ? '<span class="w en" style="font-size:16px">' + esc(S.byId[id].text) + '</span>' : ''; }).filter(Boolean).join(' · '); }
    var started = s.newIds.filter(function (id) { return S.byId[id] && C.learned(S.byId[id]); });
    return '<div class="card"><h2>' + (S.ro ? '체험 세션을 마쳤습니다' : '세션을 마쳤습니다') + '</h2>' +
      (S.ro ? '<p class="small">읽기 전용이라 이 결과는 학습 기록에 남지 않았습니다. "처음 화면으로"를 누르면 원래 상태로 돌아갑니다.</p>' : '') +
      '<div class="tiles"><div class="tile"><b>' + s.ev.length + '</b><span>본 카드</span></div>' +
      '<div class="tile"><b>' + (q ? r + ' / ' + q : '없음') + '</b><span>퀴즈 정답</span></div>' +
      '<div class="tile"><b>' + started.length + '</b><span>새로 시작한 항목</span></div></div>' +
      (started.length ? '<div><div class="sec">새로 시작</div>' + names(started) + '</div>' : '') +
      (Object.keys(wrong).length ? '<div><div class="sec">틀린 항목' + (S.ro ? '' : ' · 다음 세션에 먼저 나옵니다') + '</div>' + names(Object.keys(wrong)) + '</div>' : '') +
      '</div><div class="row2"><button class="btn" data-act="close-sess">처음 화면으로</button><button class="btn primary" data-act="start" data-primary>한 세션 더</button></div>';
  }

  /* ---------- items ---------- */
  function itemsView() {
    var now = Date.now();
    if (S.detail && S.byId[S.detail]) return itemDetail(S.byId[S.detail], now);
    var f = S.filter, list = S.items.filter(function (i) {
      if (f === 'pending') return !!i.pending;
      if (f === 'off') return !!i.off && !i.pending;
      if (f === 'recent') return !i.off && C.isRecent(i, now);
      return f === 'all' || i.kind === f || (!i.off && C.stage(i) === f);
    }).sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0) || a.text.localeCompare(b.text); });
    var chips = [['all', '전체'], ['word', '단어'], ['phrase', '표현'], ['recent', '최근 7일'], ['queued', '대기'], ['learning', '익히는 중'], ['familiar', '익숙함'], ['off', '꺼짐'], ['pending', '후보']];
    var h = '<div class="chips">' + chips.map(function (c) {
      return '<button class="chip" data-act="filter" data-f="' + c[0] + '" aria-pressed="' + (f === c[0]) + '">' + c[1] + '</button>';
    }).join('') + '</div>';
    if (!list.length) return h + '<div class="card empty">' + (S.items.length ? '이 조건에 맞는 항목이 없습니다.' : '아직 등록한 항목이 없습니다.') + '</div>';
    return h + '<div class="small">' + list.length + '개' + (S.ro ? '' : ' · 스위치를 끄면 세션에 나오지 않고 기록은 남습니다') + '</div><div class="list">' + list.map(function (i) {
      var st = i.st || {}, sg = C.stage(i), id = esc(i.id), left = C.recentLeft(i, now);
      var ctl = S.ro ? '' : S.delAsk === i.id
        ? '<span class="small">기록까지 삭제할까요?</span><button class="btn sm" data-act="row-del-cancel">취소</button><button class="btn sm danger" data-act="row-del-yes" data-id="' + id + '">삭제</button>'
        : (i.pending ? '<button class="btn sm primary" data-act="toggle" data-id="' + id + '">학습에 넣기</button>' : switchHtml(i)) + '<button class="btn sm quiet danger" data-act="row-del" data-id="' + id + '">삭제</button>';
      return '<div class="row item-row' + (i.off ? ' is-off' : '') + '"><button class="row-main" data-act="open" data-id="' + id + '"><div class="t"><b>' + esc(i.text) + senseTag(i) + '</b>' +
        '<span class="pill ' + (i.off ? '' : sg) + '">' + (i.pending ? '후보' : i.off ? '꺼짐' : stageKo(sg)) + '</span></div>' +
        '<div class="m">' + esc(i.meaning_ko) + '</div><div class="s"><span>' + kindKo(i.kind) + '</span>' +
        (C.learned(i) ? '<span>본 ' + st.seen + '회</span><span>맞힘 ' + st.right + ' · 틀림 ' + st.wrong + '</span>' + dots(st) + (i.off ? '' : '<span>' + dueText(i, now) + '</span>') : '<span>아직 시작 전</span>') +
        (!i.off && left ? '<span class="tag">매 세션 노출 ' + left + '일 남음</span>' : '') +
        '</div></button>' + (ctl ? '<div class="row-ctl">' + ctl + '</div>' : '') + '</div>';
    }).join('') + '</div>';
  }
  function switchHtml(i) {
    return '<button class="switch" role="switch" aria-checked="' + (!i.off) + '" aria-label="' + esc(i.text) + ' 학습에 포함" data-act="toggle" data-id="' + esc(i.id) + '"><i></i><span>' + (i.off ? '꺼짐' : '학습 중') + '</span></button>';
  }
  /** rewinds 가 채운 칸: 뉘앙스 대비, 요즘 활용 문장, 자주 같이 쓰는 말 */
  function refinedHtml(it) {
    var h = '';
    if (it.contrasts && it.contrasts.length) {
      h += '<div class="card"><h2>헷갈리는 표현과 구분</h2><div class="exlist">' + it.contrasts.map(function (c) {
        return '<div><div><b class="en" style="font-size:16px">' + esc(c.text) + '</b></div><div class="small">' + esc(c.when_ko) + '</div>' +
          (c.en ? '<div class="en" style="font-size:15.5px">' + esc(c.en) + '</div>' + (c.ko ? '<div class="ko">' + esc(c.ko) + '</div>' : '') : '') + '</div>';
      }).join('') + '</div></div>';
    }
    if (it.trends && it.trends.length) {
      h += '<div class="card"><h2>요즘 이렇게 써요</h2><div class="exlist">' + it.trends.map(function (t) {
        var meta = [t.topic, t.source, t.date].filter(Boolean).map(esc).join(' · ');
        return '<div><div class="en">' + lineHtml(t.en) + '</div>' + (t.ko ? '<div class="ko">' + esc(t.ko) + '</div>' : '') +
          (meta ? '<div class="small">' + (t.url ? '<a href="' + esc(t.url) + '" target="_blank" rel="noopener noreferrer">' + meta + '</a>' : meta) + '</div>' : '') + '</div>';
      }).join('') + '</div></div>';
    }
    if (it.collocations && it.collocations.length) {
      h += '<div class="card"><h2>자주 같이 쓰는 말</h2><div class="chips">' + it.collocations.map(function (c) { return '<span class="chip" style="cursor:default">' + esc(c) + '</span>'; }).join('') + '</div></div>';
    }
    return h;
  }
  function itemDetail(it, now) {
    var st = it.st || {}, sg = C.stage(it);
    return '<button class="btn quiet" data-act="back" style="align-self:flex-start">← 목록으로</button>' + captionHtml(it.src, '원문') +
      '<div class="card"><div class="kind">' + kindKo(it.kind) + ' · <span class="pill ' + (it.off ? '' : sg) + '">' + (it.pending ? '후보' : it.off ? '꺼짐' : stageKo(sg)) + '</span></div>' +
      '<div class="target">' + esc(it.text) + senseTag(it) + '</div>' + (it.ipa ? '<div class="ipa">' + esc(it.ipa) + '</div>' : '') +
      ((it.register || (it.forms && it.forms.length)) ? '<div class="small">' + [it.register ? '톤: ' + esc(it.register) : '', it.forms && it.forms.length ? '활용: ' + it.forms.map(esc).join(', ') : ''].filter(Boolean).join(' · ') + '</div>' : '') +
      '<div class="meaning">' + esc(it.meaning_ko) + '</div>' + (it.note ? '<div class="note">' + esc(it.note) + '</div>' : '') +
      (it.examples.length ? '<hr><div class="exlist">' + it.examples.map(function (e) { return '<div><div class="en">' + lineHtml(e.en) + '</div>' + (e.ko ? '<div class="ko">' + esc(e.ko) + '</div>' : '') + '</div>'; }).join('') + '</div>' : '') +
      relsHtml(it) + '</div>' + refinedHtml(it) +
      '<div class="tiles"><div class="tile"><b>' + (st.seen || 0) + '</b><span>본 횟수</span></div><div class="tile"><b>' + (st.right || 0) + ' / ' + (st.wrong || 0) + '</b><span>맞힘 / 틀림</span></div>' +
      '<div class="tile"><b>' + (C.learned(it) ? (st.h < 1 ? '1일 미만' : Math.round(st.h) + '일') : '없음') + '</b><span>기억 반감기</span></div></div>' +
      (C.learned(it) ? '<div class="small">최근 퀴즈 ' + dots(st) + (it.off ? '' : ' · ' + dueText(it, now)) + ' · 처음 본 날 ' + fmtDay(st.intro || st.last) + '</div>' : '') +
      (!it.off && C.recentLeft(it, now) ? '<div class="small">최근 넣은 항목이라 앞으로 ' + C.recentLeft(it, now) + '일 동안 매 세션에 나옵니다.</div>' : '') +
      (S.ro ? '' : '<div class="card ctl-card"><div><b>학습에 포함</b><div class="small">' + (it.pending ? 'GPT가 고른 후보입니다. 켜면 학습에 들어가고, 필요 없으면 삭제하세요.' : '끄면 세션에 나오지 않습니다. 기록은 남고, 다시 켜면 이어서 학습합니다.') + '</div></div>' + switchHtml(it) + '</div>' +
      (S.confirmDel ? '<div class="row2"><button class="btn" data-act="del-cancel">취소</button><button class="btn danger" data-act="del-yes">기록까지 삭제</button></div>'
        : '<button class="btn danger" data-act="del" style="align-self:flex-start">이 항목 삭제</button>'));
  }

  /* ---------- add ---------- */
  function addView() {
    var h = '<div class="notice">평소에는 GPT가 <b>add_items</b> 도구로 직접 등록합니다. 여기서는 같은 형식의 JSON을 붙여 넣어 등록할 수 있습니다.</div>';
    h += '<label class="small" for="add-json">add_items 형식의 JSON</label><textarea id="add-json" spellcheck="false" placeholder="{ &quot;source&quot;: {…}, &quot;items&quot;: […] }">' + esc(S.draftJson) + '</textarea>' +
      '<div class="row2"><button class="btn" data-act="example">예시 불러오기</button><button class="btn primary" data-act="check">확인하기</button></div>';
    if (S.flash) h += '<div class="notice">' + esc(S.flash) + '</div>';
    var p = S.preview;
    if (p) {
      if (p.errors.length || p.warnings.length) h += '<div class="msgs">' + p.errors.map(function (e) { return '<div class="e">' + esc(e) + '</div>'; }).join('') + p.warnings.map(function (w) { return '<div class="w">' + esc(w) + '</div>'; }).join('') + '</div>';
      if (p.items.length) {
        var n = p.items.filter(function (i) { return S.pick[i.id]; }).length;
        h += '<div class="small">학습에 넣을 항목을 고르세요. 체크하지 않은 항목은 저장하지 않습니다.</div><div class="list">' + p.items.map(function (i) {
          var old = S.byId[i.id];
          return '<label class="row pick-row"><input type="checkbox" id="pick-' + esc(i.id) + '" data-pick="' + esc(i.id) + '"' + (S.pick[i.id] ? ' checked' : '') + '>' +
            '<span class="pick-body"><span class="t"><b>' + esc(i.text) + '</b><span class="pill ' + (old ? '' : 'learning') + '">' + (old ? (old.pending ? '후보에서 학습으로' : '기존 항목에 합침') : '새 항목') + '</span></span><span class="m">' + esc(i.meaning_ko) + '</span>' +
            '<span class="s"><span>' + kindKo(i.kind) + '</span><span>예문 ' + i.examples.length + '</span><span>유의어 ' + i.synonyms.length + ' · 반의어 ' + i.antonyms.length + '</span>' + (i.pending ? '<span class="tag">GPT가 고른 후보</span>' : '') + (i.priority ? '<span>우선</span>' : '') + '</span></span></label>';
        }).join('') + '</div><button class="btn primary" data-act="save"' + (n && !S.busy ? '' : ' disabled') + '>' + (S.busy ? '저장하는 중…' : n ? '선택한 ' + n + '개 저장' : '저장할 항목을 고르세요') + '</button>';
      }
    }
    h += '<div class="card"><h2>붙여넣기용 GPT 지시문</h2><p class="small">MCP 연결을 쓸 수 없을 때(폰 등) ChatGPT의 맞춤 지침이나 대화 첫머리에 넣어 두면, "등록"이라고 말할 때 이 형식의 JSON을 출력합니다.</p>' +
      '<pre class="code" id="gpt-prompt">' + esc(GPT_PROMPT) + '</pre><button class="btn" data-act="copy">지시문 복사</button></div>';
    return h;
  }
  function check() {
    S.flash = '';
    S.preview = C.normalizePayload(S.draftJson, Date.now());
    setPicks(); render();
  }
  /** 사용자가 지목한 항목은 체크된 채로, GPT가 고른 후보는 체크를 푼 채로 보여 준다. */
  function setPicks() { S.pick = {}; if (S.preview) S.preview.items.forEach(function (i) { S.pick[i.id] = !i.pending; }); }
  /** 고른 항목을 서버에 등록한다. 서버가 같은 검사와 병합을 한 번 더 하고, 저장된 항목을 돌려준다. */
  async function save() {
    var p = S.preview; if (!p || !p.items.length || S.busy) return;
    var chosen = p.items.filter(function (i) { return S.pick[i.id]; });
    if (!chosen.length) return;
    var payload = {
      picked_by: 'user', // 이 화면에서 체크한 것은 사용자가 고른 것이다
      items: chosen.map(function (i) {
        return { kind: i.kind, text: i.text, ipa: i.ipa, meaning_ko: i.meaning_ko, note: i.note, examples: i.examples, synonyms: i.synonyms,
          antonyms: i.antonyms, wrong_meanings_ko: i.wrong_meanings_ko, wrong_fills: i.wrong_fills, priority: i.priority, source: i.src || undefined };
      })
    };
    S.busy = true; S.flash = ''; render();
    try {
      var r = await api('POST', 'api/add-items', payload);
      (r.items || []).forEach(function (it) {
        var k = S.items.findIndex(function (x) { return x.id === it.id; });
        if (k === -1) S.items.push(it); else S.items[k] = it;
        S.byId[it.id] = it;
      });
      var added = r.results.filter(function (x) { return x.status === 'created'; }).length, merged = r.results.length - added;
      S.preview = null; S.draftJson = '';
      S.flash = '새 항목 ' + added + '개를 등록했습니다' + (merged ? ', 기존 항목 ' + merged + '개에 내용을 합쳤습니다' : '') + '. 새 항목은 다음 세션부터 조금씩 나옵니다.';
    } catch (e) {
      if (e.code === 401) S.mode = 'nokey';
      else S.flash = '등록하지 못했습니다. ' + (e.code ? e.message : '연결을 확인한 뒤 다시 시도하세요.');
    }
    S.busy = false; render();
  }

  /* ---------- stats ---------- */
  var WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];
  /** 최근 7일, 날마다 본 카드 수 (오늘이 맨 오른쪽) */
  function lastWeek(now) {
    var out = [], byDay = {};
    S.sessions.forEach(function (s) { var k = C.dayKey(s.startedAt); byDay[k] = (byDay[k] || 0) + ((s.ev && s.ev.length) || 0); });
    for (var i = 6; i >= 0; i--) { var t = now - i * DAY; out.push({ t: t, n: byDay[C.dayKey(t)] || 0, today: i === 0 }); }
    return out;
  }
  function statsView() {
    var now = Date.now(), st = C.computeStats(S.items, S.sessions, now), h = '';
    // 1. 핵심 숫자 세 개를 크게
    h += '<section class="hero"><div class="hero-n"><b>' + st.today + '</b><span>오늘 본 카드</span></div>' +
      '<div class="hero-n"><b>' + st.streak + '<small>일</small></b><span>연속 학습</span></div>' +
      '<div class="hero-n"><b>' + (st.weekAcc == null ? '–' : Math.round(st.weekAcc * 100) + '<small>%</small>') + '</b><span>7일 정답률' + (st.weekQuiz ? ' · ' + st.weekQuiz + '문제' : '') + '</span></div></section>';
    if (st.due) h += '<button class="btn primary cta" data-act="go-study">복습할 항목 ' + st.due + '개 · 지금 복습하기</button>';
    // 2. 진도를 막대 하나로
    var parts = [['familiar', '익숙함', st.by.familiar], ['learning', '익히는 중', st.by.learning], ['queued', '대기', st.by.queued], ['off', '꺼짐', st.by.off]];
    var total = parts.reduce(function (a, x) { return a + x[2]; }, 0) || 1;
    h += '<section class="panel"><div class="panel-h"><h2>진도</h2><span class="small">전체 ' + st.total + '개</span></div>' +
      '<div class="stack" role="img" aria-label="' + parts.map(function (x) { return x[1] + ' ' + x[2] + '개'; }).join(', ') + '">' +
      parts.map(function (x) { return x[2] ? '<i class="s-' + x[0] + '" style="flex:' + x[2] + '"></i>' : ''; }).join('') + '</div>' +
      '<div class="legend">' + parts.map(function (x) { return '<span><i class="s-' + x[0] + '"></i>' + x[1] + ' <b>' + x[2] + '</b></span>'; }).join('') + '</div>' +
      (st.by.pending ? '<button class="btn sm" data-act="go-pending" style="align-self:flex-start">확인을 기다리는 후보 ' + st.by.pending + '개 보기</button>' : '') + '</section>';
    // 3. 최근 7일 활동
    var week = lastWeek(now), max = Math.max.apply(null, week.map(function (d) { return d.n; }).concat([1]));
    h += '<section class="panel"><div class="panel-h"><h2>최근 7일</h2><span class="small">하루에 본 카드</span></div><div class="week">' +
      week.map(function (d) {
        return '<div class="day' + (d.today ? ' today' : '') + (d.n ? '' : ' none') + '"><span class="n">' + (d.n || '') + '</span><i style="height:' + Math.max(d.n ? 8 : 3, Math.round(d.n / max * 72)) + 'px"></i><span class="d">' + (d.today ? '오늘' : WEEKDAY[new Date(d.t).getDay()]) + '</span></div>';
      }).join('') + '</div></section>';
    // 4. 자주 틀리는 항목
    h += '<section class="panel"><div class="panel-h"><h2>자주 틀리는 항목</h2></div>';
    h += st.weak.length ? '<div class="chips">' + st.weak.map(function (i) {
      return '<button class="chip weak" data-act="open-from-stats" data-id="' + esc(i.id) + '"><b>' + esc(i.text) + senseTag(i) + '</b> <span>틀림 ' + i.st.wrong + '</span></button>';
    }).join('') + '</div>' + (S.ro ? '' : '<button class="btn" data-act="review-weak" style="align-self:flex-start">이 항목들만 복습하기</button>')
      : '<div class="small">아직 틀린 항목이 없습니다.</div>';
    h += '</section>';
    // 최근 세션은 짧게
    var recent = S.sessions.filter(function (s) { return s.ev && s.ev.length; }).sort(function (a, b) { return b.startedAt - a.startedAt; }).slice(0, 5);
    if (recent.length) {
      h += '<section class="panel"><div class="panel-h"><h2>최근 세션</h2></div><div class="sess">' + recent.map(function (s) {
        var q = 0, r = 0; s.ev.forEach(function (e) { if ((e.r === 1 || e.r === 0) && !e.x) { q++; r += e.r; } });
        return '<div><span>' + fmtTime(s.startedAt) + '</span><span>카드 ' + s.ev.length + '장 · 퀴즈 ' + (q ? r + '/' + q : '없음') + '</span></div>';
      }).join('') + '</div></section>';
    }
    return h;
  }

  /* ---------- 뉘앙스 퀴즈 (별도 기능) ---------- */
  // 같은 한국어 뜻의 영어 표현들 중, 장면에 맞는 것을 고른다. 단어장·학습 세션과 따로 진도를 쌓는다
  function loadNuance() {
    S.nuMsg = '';
    return api('GET', 'api/nuance').then(function (d) { S.nu = d.groups || []; render(); },
      function (e) { if (e.code === 401) { S.mode = 'nokey'; } else { S.nu = S.nu || []; S.nuMsg = '뉘앙스 묶음을 불러오지 못했습니다.'; } render(); });
  }
  function nuDue(g, now) { return !g.st || C.recallP(g.st, now) < C.CFG.dueP; }
  function nuPlan(now) {
    var pool = (S.nu || []).filter(function (g) { return g.scenarios.length; });
    var due = pool.filter(function (g) { return nuDue(g, now); })
      .sort(function (a, b) { return (a.st ? 1 : 0) - (b.st ? 1 : 0) || (a.st && b.st ? C.recallP(a.st, now) - C.recallP(b.st, now) : 0); });
    var order = due.length ? due : C.shuffle(pool); // 복습할 때가 된 묶음이 없으면 그냥 연습
    var groups = order.slice(0, 6), cards = [], round = 0;
    // 묶음마다 장면 하나씩, 자리가 남으면 정답이 다른 장면을 하나 더
    while (cards.length < 6 && round < 3) {
      groups.forEach(function (g) {
        if (cards.length >= 6) return;
        var start = ((g.st && g.st.seen) || 0) + round, used = cards.filter(function (c) { return c.gid === g.id; }).map(function (c) { return c.sc.answer; });
        for (var i = 0; i < g.scenarios.length; i++) {
          var sc = g.scenarios[(start + i) % g.scenarios.length];
          if (used.indexOf(sc.answer) === -1) { cards.push({ gid: g.id, sc: sc }); return; }
        }
      });
      round++;
    }
    return C.shuffle(cards);
  }
  function nuGroup(id) { return (S.nu || []).filter(function (g) { return g.id === id; })[0]; }
  function nuStart() {
    var cards = nuPlan(Date.now());
    if (!cards.length) return;
    S.nsess = { cards: cards.map(function (c) { var g = nuGroup(c.gid); return { gid: c.gid, sc: c.sc, options: C.shuffle(g.members.map(function (m) { return m.text; })) }; }), idx: 0, answered: null, right: 0, total: 0, retried: {} };
    render(); window.scrollTo(0, 0);
  }
  function nuAnswer(i) {
    var s = S.nsess, c = s.cards[s.idx]; if (s.answered != null) return;
    s.answered = i;
    var ok = c.options[i] === c.sc.answer, g = nuGroup(c.gid), now = Date.now();
    if (!c.retry) {
      s.total++; if (ok) s.right++;
      g.st = C.applyResult(g.st, ok ? 'right' : 'wrong', now);
      var st = g.st, gid = g.id;
      qwrite('nu:' + gid, function () { return api('PATCH', 'api/nuance/' + encodeURIComponent(gid), { st: st }); }); // 손님이면 저장하지 않는다
      if (!ok && !s.retried[c.sc.key]) { s.retried[c.sc.key] = 1; s.cards.push({ gid: c.gid, sc: c.sc, options: C.shuffle(c.options), retry: true }); }
    }
    render();
  }
  function nuCompare(g, hl) {
    return '<div class="nu-table">' + g.members.map(function (m) {
      return '<div class="nu-row' + (m.text === hl ? ' hl' : '') + '"><b>' + esc(m.text) + '</b><span>' + esc(m.nuance_ko) + '</span>' +
        (m.example && m.example.en ? '<i>' + esc(m.example.en) + (m.example.ko ? ' — ' + esc(m.example.ko) : '') + '</i>' : '') + '</div>';
    }).join('') + '</div>';
  }
  function nuQuizView() {
    var s = S.nsess;
    if (s.idx >= s.cards.length) {
      return '<div class="card"><h2>뉘앙스 퀴즈를 마쳤습니다</h2><div class="tiles"><div class="tile"><b>' + s.right + ' / ' + s.total + '</b><span>맞힌 장면</span></div></div>' +
        (S.ro ? '<p class="small">읽기 전용이라 결과는 저장되지 않았습니다.</p>' : '') +
        '<div class="row2"><button class="btn" data-act="nu-close">목록으로</button><button class="btn primary" data-act="nu-start">한 번 더</button></div></div>';
    }
    var c = s.cards[s.idx], g = nuGroup(c.gid), a = s.answered, h = '';
    h += '<div class="progress"><span>' + (s.idx + 1) + ' / ' + s.cards.length + '</span><div class="bar"><i style="width:' + Math.round(s.idx / s.cards.length * 100) + '%"></i></div>' +
      (S.ro ? '<span class="pill">체험 · 기록 안 됨</span>' : '') + '<button class="btn quiet" data-act="nu-close">그만하기</button></div>';
    h += '<div class="card"><div class="kind">뉘앙스 · ' + esc(g.ko) + (c.retry ? ' · 다시 풀기' : '') + '</div>' +
      (c.sc.situation_ko ? '<div class="nu-situation">' + esc(c.sc.situation_ko) + '</div>' : '') +
      '<div class="en">' + lineHtml(c.sc.en, a == null) + '</div>' + (a != null && c.sc.ko ? '<div class="ko">' + esc(c.sc.ko) + '</div>' : '') +
      '<div class="q">빈칸에 가장 자연스러운 말은?</div><div class="opts">' + c.options.map(function (o, i) {
        var cls = 'opt en-opt'; if (a != null) cls += o === c.sc.answer ? ' right' : (a === i ? ' wrong' : '');
        return '<button class="' + cls + '" data-act="nu-answer" data-i="' + i + '"' + (a != null ? ' disabled' : '') + '><span class="k">' + (i + 1) + '</span><span>' + esc(o) + '</span></button>';
      }).join('') + '</div>';
    if (a != null) {
      var ok = c.options[a] === c.sc.answer;
      h += '<hr><div class="verdict ' + (ok ? 'ok' : 'no') + '">' + (ok ? '맞았습니다' : '정답은 ' + esc(c.sc.answer) + (c.retry ? '' : ' · 마지막에 한 번 더 나옵니다')) + '</div>' +
        (c.sc.why_ko ? '<div class="note">' + esc(c.sc.why_ko) + '</div>' : '') + nuCompare(g, c.sc.answer);
    }
    h += '</div>' + (a != null ? '<button class="btn primary" data-act="nu-next" data-primary>다음</button>' : '');
    return h;
  }
  function nuanceView() {
    if (S.nu == null) { loadNuance(); return '<div class="card empty">불러오는 중…</div>'; }
    if (S.nsess) return nuQuizView();
    var now = Date.now(), groups = S.nu, due = groups.filter(function (g) { return g.scenarios.length && nuDue(g, now); }).length, h = '';
    h += '<div class="card"><h2>뉘앙스 퀴즈</h2><p class="small">뜻이 같은 영어 표현들 중에서, 장면에 가장 자연스러운 것을 고릅니다. 단어 학습과 따로 진도가 쌓입니다.</p>' +
      (groups.length ? '<div class="small">묶음 ' + groups.length + '개 · 복습할 묶음 ' + due + '개</div><button class="btn primary" data-act="nu-start">뉘앙스 퀴즈 시작</button>' : '') + '</div>';
    if (S.nuMsg) h += '<div class="notice warn">' + esc(S.nuMsg) + '</div>';
    if (!groups.length) {
      return h + '<div class="card empty"><p>아직 뉘앙스 묶음이 없습니다.</p><p class="small">ChatGPT에서 "합리적인: reasonable, rational, sensible 뉘앙스 퀴즈로 등록해 줘"처럼 말하면 GPT가 장면과 함께 등록합니다.</p></div>';
    }
    h += '<div class="sec">묶음</div>';
    h += groups.map(function (g) {
      var st = g.st, del = S.ro ? '' : S.nuDelAsk === g.id
        ? '<div class="row2"><button class="btn sm" data-act="nu-del-cancel">취소</button><button class="btn sm danger" data-act="nu-del-yes" data-id="' + esc(g.id) + '">이 묶음 삭제</button></div>'
        : '<button class="btn sm quiet" data-act="nu-del" data-id="' + esc(g.id) + '" style="align-self:flex-start">삭제</button>';
      return '<div class="card"><div class="panel-h"><h2>' + esc(g.ko) + '</h2><span class="small">장면 ' + g.scenarios.length + '개' + (st ? ' · 맞힘 ' + st.right + ' / 틀림 ' + st.wrong : ' · 아직 안 풂') + '</span></div>' +
        (g.note ? '<div class="note">' + esc(g.note) + '</div>' : '') + nuCompare(g) + del + '</div>';
    }).join('');
    return h;
  }

  /* ---------- 설정: 백업, 사람과 기기, ChatGPT, 접속 기록 ---------- */
  function settingsView() {
    if (isGuest()) return '<div class="card"><h2>설정</h2><p class="small">읽기 전용으로 보는 중입니다. 초대받으면 백업, 기기 추가, ChatGPT 연결을 할 수 있습니다.</p><button class="btn primary" data-act="key-open" style="align-self:flex-start">초대 코드 입력</button></div>';
    var h = peopleView();
    h += '<div class="sec">백업</div><div class="card"><div class="small">공유 단어장과 내 진도·세션 기록을 JSON 파일로 받습니다.</div><button class="btn" data-act="backup" style="align-self:flex-start">전체 기록 백업 받기 (JSON)</button></div>';
    if (S.me.role === 'owner') h += trafficView();
    return h;
  }

  /* ---------- 사람·초대·ChatGPT 연결 ---------- */
  function peopleView() {
    if (isGuest()) return '';
    var owner = S.me.role === 'owner', h = '<div class="sec">' + (owner ? '사람과 기기' : '내 기기와 ChatGPT') + '</div><div class="card">';
    h += '<div class="small">' + (owner ? '친구를 초대하면 같은 단어장을 같이 쓰고, 학습 진도는 사람마다 따로 쌓입니다. 친구도 등록·삭제를 할 수 있습니다.' :
      esc(S.me.name) + ' 님으로 접속했습니다. 단어장은 같이 쓰고 학습 진도는 따로 쌓입니다.') + '</div>';
    if (owner) {
      h += '<label class="small" for="invite-name">초대할 친구 이름</label><input id="invite-name" class="key-input" maxlength="30" autocomplete="off">' +
        '<div class="row2"><button class="btn" data-act="invite-self">내 새 기기용 코드</button><button class="btn primary" data-act="invite-friend">친구 초대 코드 만들기</button></div>';
    } else {
      h += '<button class="btn" data-act="invite-self" style="align-self:flex-start">내 새 기기용 코드 만들기</button>';
    }
    if (S.invite) {
      h += '<div class="notice"><b>' + esc(S.invite.self ? '내 새 기기용' : S.invite.name + ' 님 초대') + '</b> 코드: <b style="font-family:var(--font-line);font-size:20px;letter-spacing:.12em">' +
        esc(S.invite.code.slice(0, 4) + '-' + S.invite.code.slice(4)) + '</b><div class="small">' + fmtTime(S.invite.expiresAt) + '까지 한 번만 쓸 수 있습니다. 이 앱 주소(' + esc(new URL(document.baseURI).href) + ')를 열고 "초대 코드 입력"에 넣으면 됩니다. 이 코드는 지금만 보입니다.</div></div>';
    }
    if (S.peopleMsg) h += '<div class="msgs"><div class="e">' + esc(S.peopleMsg) + '</div></div>';
    h += '<div class="small"><b>내 ChatGPT 연결 주소</b> · 이 주소로 ChatGPT에 커넥터를 등록하면 GPT가 단어를 등록하고, 검색 결과에 내 진도가 보입니다. 새로 만들면 예전 주소는 바로 못 쓰게 됩니다.</div>';
    h += S.mcpPath ? '<div class="notice" style="overflow-wrap:anywhere">' + esc(new URL(S.mcpPath, document.baseURI).href) + '<div class="small">이 주소는 지금만 보입니다. 다른 사람에게 보내지 마세요.</div></div>' : '';
    h += '<button class="btn sm" data-act="mcp-new" style="align-self:flex-start">' + (S.mcpPath ? '다시 만들기' : '연결 주소 만들기') + '</button></div>';
    if (owner) {
      var p = S.people;
      if (!p) h += '<button class="btn sm" data-act="people-load" style="align-self:flex-start">초대한 사람 보기</button>';
      else {
        h += '<div class="sec">초대한 사람</div>' + (p.users.length ? '<div class="list">' + p.users.map(function (u) {
          var ctl = u.revokedAt ? '<span class="pill">끊김 · ' + fmtTime(u.revokedAt) + '</span>'
            : S.revokeAsk === u.uid ? '<span class="small">접속을 끊을까요? 학습 기록은 남습니다.</span><button class="btn sm" data-act="revoke-cancel">취소</button><button class="btn sm danger" data-act="revoke-yes" data-uid="' + esc(u.uid) + '">끊기</button>'
            : '<button class="btn sm" data-act="revoke" data-uid="' + esc(u.uid) + '">접속 끊기</button>';
          return '<div class="row"><div class="t"><b>' + esc(u.name) + '</b><span class="s">' + ctl + '</span></div><div class="s"><span>' + fmtTime(u.createdAt) + ' 가입' + (u.mcp ? ' · ChatGPT 연결함' : '') + '</span></div></div>';
        }).join('') + '</div>' : '<div class="card empty">아직 초대한 사람이 없습니다.</div>');
        if (p.invites.length) {
          h += '<div class="sec">최근 초대 코드 · 30일</div><div class="list">' + p.invites.map(function (i) {
            var st = i.usedAt ? '썼음 · ' + fmtTime(i.usedAt) : i.expiresAt < Date.now() ? '기한 지남' : '기다리는 중 · ' + fmtTime(i.expiresAt) + '까지';
            return '<div class="row"><div class="t"><span>' + esc(i.self ? '내 새 기기' : i.name) + '</span><span class="s">' + esc(st) + '</span></div></div>';
          }).join('') + '</div>';
        }
        h += '<button class="btn sm" data-act="people-load" style="align-self:flex-start">새로 고침</button>';
      }
    }
    return h;
  }
  function peopleAct(promise, ok) {
    S.peopleMsg = '';
    promise.then(function (r) { ok(r); render(); }, function (e) {
      if (e.code === 401) { S.mode = 'nokey'; render(); return; }
      S.peopleMsg = e.code ? e.message : '서버에 연결하지 못했습니다. 다시 눌러 주세요.'; render();
    });
  }

  /* ---------- 접속 기록 ---------- */
  function trafficView() {
    var h = '<div class="sec">접속 기록 · IP별, 최근 90일</div>', t = S.traffic;
    if (!t) {
      return h + '<div class="card"><div class="small">어느 IP에서 언제 접속했는지 봅니다. 앱 키나 MCP 키를 처음 쓴 지 7일이 안 된 IP는 따로 표시합니다.' +
        (S.trafficMsg ? ' ' + esc(S.trafficMsg) : '') + '</div><button class="btn sm" data-act="traffic-load" style="align-self:flex-start">접속 기록 보기</button></div>';
    }
    if (!t.enabled) return h + '<div class="card empty">이 서버에서는 접속 기록을 남기지 않습니다.</div>';
    var now = Date.now(), week = now - 7 * DAY;
    var keyed = t.visits.filter(function (v) { return v.n_app || v.n_mcp; });
    var outside = t.visits.filter(function (v) { return !v.n_app && !v.n_mcp; }); // 손님(보기 전용)과 키가 틀린 접속
    var newApp = keyed.filter(function (v) { return v.firstKey_app > week; });
    var outsideWeek = outside.filter(function (v) { return v.lastSeen > week; });
    h += '<div class="tiles">' +
      '<div class="tile"><b>' + newApp.length + '</b><span>최근 7일 처음 열쇠를 쓴 IP</span></div>' +
      '<div class="tile"><b>' + keyed.length + '</b><span>키를 쓴 IP (90일)</span></div>' +
      '<div class="tile"><b>' + outsideWeek.length + '</b><span>최근 7일 초대 없이 온 IP</span></div></div>';
    h += '<div class="small">지금 이 기기의 IP: <b>' + esc(t.you || '알 수 없음') + '</b>. 모르는 IP가 친구 이름으로 접속했다면 그 사람의 접속을 끊고 새로 초대하세요. 이름 없이 앱 키로 접속했다면 앱 키를 바꾸세요(README의 "데이터" 절). ChatGPT 서버는 IP가 자주 바뀌므로 MCP 키만 쓴 IP는 주의 표시를 하지 않습니다.</div>';
    function row(v) {
      var pills = '';
      if (v.who) pills += '<span class="pill">' + esc(v.who) + '</span>';
      if (v.ip === t.you) pills += '<span class="pill">지금 이 기기</span>';
      if (v.firstKey_app > week) pills += '<span class="pill alert">새 IP · 앱 키</span>';
      if (v.firstKey_mcp > week && !v.n_app) pills += '<span class="pill">MCP</span>';
      var n = [['앱', v.n_app], ['MCP', v.n_mcp], ['화면', v.n_page], ['보기 전용', v.n_guest], ['거절', v.n_denied], ['없는 경로', v.n_other]]
        .filter(function (x) { return x[1]; }).map(function (x) { return x[0] + ' ' + x[1]; }).join(' · ');
      return '<div class="row"><div class="t"><b>' + esc(v.ip) + '</b><span class="s">' + pills + '</span></div>' +
        '<div class="s"><span>' + esc(n) + '</span><span>처음 ' + fmtTime(v.firstSeen) + ' · 마지막 ' + fmtTime(v.lastSeen) + '</span></div>' +
        (v.lastPath ? '<div class="m">마지막 경로: ' + esc(v.lastPath) + '</div>' : '') +
        (v.ua ? '<div class="m">' + esc(v.ua) + '</div>' : '') + '</div>';
    }
    h += '<div class="sec">열쇠를 쓴 IP (나와 초대한 사람)</div>' + (keyed.length ? '<div class="list">' + keyed.map(row).join('') + '</div>' : '<div class="card empty">없습니다.</div>');
    h += '<div class="sec">초대 없이 온 IP (보기 전용·거절) · 최근 ' + Math.min(outside.length, 30) + '곳</div>' +
      (outside.length ? '<div class="list">' + outside.slice(0, 30).map(row).join('') + '</div>' : '<div class="card empty">없습니다.</div>');
    h += '<button class="btn sm" data-act="traffic-load" style="align-self:flex-start">새로 고침</button>';
    return h;
  }

  /* ---------- 접속 키 ---------- */
  function keyView() {
    return '<div class="card"><h2>초대 코드를 입력하세요</h2><p class="small">초대받은 사람은 단어장을 같이 쓰고, 학습 진도는 따로 쌓입니다. 받은 8자리 코드를 넣으면 이 기기에 열쇠가 저장됩니다. 접속 키가 있으면 그것을 넣어도 됩니다.</p>' +
      '<label class="small" for="key-input">초대 코드 또는 접속 키</label><input id="key-input" class="key-input" autocomplete="off" spellcheck="false" autocapitalize="characters">' +
      (S.flash ? '<div class="msgs"><div class="e">' + esc(S.flash) + '</div></div>' : '') +
      '<div class="row2"><button class="btn" data-act="key-cancel">읽기 전용으로 보기</button><button class="btn primary" data-act="key-save">확인</button></div>' +
      (S.me.google ? '<div class="small" style="text-align:center">또는</div>' + googleBtn('wide') : '') + '</div>';
  }

  /* ---------- render & events ---------- */
  function showWarn() { var el = $('#warn'); if (el) { el.hidden = !S.warn; el.textContent = S.warn; } }
  function render() {
    document.querySelectorAll('.nav a').forEach(function (a) { if (a.getAttribute('href') === '#' + S.view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    var m = $('#main'), h = '';
    if (S.note) h += '<div class="notice">' + esc(S.note) + '</div>';
    h += '<div class="notice warn" id="warn"' + (S.warn ? '' : ' hidden') + '>' + esc(S.warn) + '</div>';
    var addLink = document.querySelector('.nav a[href="#add"]'); if (addLink) addLink.hidden = S.ro && S.mode === 'ready';
    if (S.ro && S.mode === 'ready') h += '<div class="notice ro-bar"><span>읽기 전용으로 보는 중입니다. 초대받으면 같이 쓸 수 있습니다.</span> <span class="ro-acts">' + googleBtn('sm') + '<button class="btn sm" data-act="key-open">초대 코드 입력</button></span></div>';
    if (S.mode === 'loading') h += '<div class="card empty">불러오는 중…</div>';
    else if (S.mode === 'nokey') h += keyView();
    else if (S.mode === 'error') h += '<button class="btn primary" data-act="reload">다시 시도</button>';
    else if (S.view === 'study') h += S.sess ? sessionView() : studyHome();
    else if (S.view === 'items') h += itemsView();
    else if (S.view === 'add') h += S.ro ? '<div class="card empty"><p>등록은 초대받은 사람만 할 수 있습니다.</p></div>' : addView();
    else if (S.view === 'settings') h += settingsView();
    else if (S.view === 'nuance') h += nuanceView();
    else h += statsView();
    m.innerHTML = h;
  }
  function route() {
    var v = (location.hash || '').replace('#', '');
    S.view = VIEWS.indexOf(v) !== -1 ? v : 'study';
    if (S.view !== 'items') { S.detail = null; S.confirmDel = false; S.delAsk = null; }
  }

  var ACT = {
    start: function () { startSession(); },
    'go-study': function () { location.hash = '#study'; },
    'review-weak': function () {
      // 자주 틀리는 항목만 퀴즈로. 결과는 평소 세션처럼 진도와 기록에 남는다
      var now = Date.now(), weak = C.computeStats(S.items, S.sessions, now).weak;
      if (!weak.length) return;
      S.sess = { id: 's' + now, startedAt: now, cards: weak.map(function (i) { return { id: i.id, type: 'quiz' }; }), idx: 0, ev: [], retryCount: 0, newIds: [], phase: 'front', answered: null, cur: null, done: false };
      location.hash = '#study'; prepare(); render(); window.scrollTo(0, 0);
    },
    'key-open': function () { S.flash = ''; S.mode = 'nokey'; render(); var el = $('#key-input'); if (el) el.focus(); },
    'key-cancel': function () {
      // 로그인 쿠키를 지우고 키 없이 다시 읽는다. 서버가 읽기 전용을 막아 두었으면 다시 이 화면으로 온다.
      S.key = ''; forgetStoredKey();
      S.mode = 'loading'; render();
      api('POST', 'api/logout').catch(function () { /* 연결 문제여도 다시 읽어 본다 */ }).then(load)
        .then(function () { if (S.mode === 'nokey') { S.flash = '이 서버는 읽기 전용 보기를 허용하지 않습니다.'; render(); } });
    },
    flip: function () { S.sess.phase = 'back'; render(); },
    'intro-next': function () { record('intro'); advance(); },
    seen: function () { record('seen'); advance(); }, // 아는지 묻지 않는다. 본 것만 기록한다
    answer: function (el) {
      var s = S.sess; if (s.answered != null) return;
      var i = +el.getAttribute('data-i'); s.answered = i;
      var ok = s.cur.options[i].ok; record(ok ? 'right' : 'wrong', { r: ok ? 1 : 0 }); render();
    },
    next: function () { advance(); },
    quit: function () { finish(); render(); },
    'nu-start': function () { nuStart(); },
    'nu-answer': function (el) { nuAnswer(+el.getAttribute('data-i')); },
    'nu-next': function () { S.nsess.idx++; S.nsess.answered = null; render(); window.scrollTo(0, 0); },
    'nu-close': function () { S.nsess = null; if (S.ro) { S.nu = null; } render(); }, // 체험: 화면에서만 바뀐 진도를 버린다
    'nu-del': function (el) { S.nuDelAsk = el.getAttribute('data-id'); render(); },
    'nu-del-cancel': function () { S.nuDelAsk = null; render(); },
    'nu-del-yes': function (el) {
      var id = el.getAttribute('data-id'); S.nuDelAsk = null;
      S.nu = S.nu.filter(function (g) { return g.id !== id; }); render();
      qwrite('nu-del:' + id, function () { return api('DELETE', 'api/nuance/' + encodeURIComponent(id)); });
    },
    'close-sess': function () {
      S.sess = null;
      if (S.ro) { load(); return; } // 체험 세션: 화면에서 바뀐 진도·세션을 버리고 서버의 상태로 되돌린다
      render();
    },
    filter: function (el) { S.filter = el.getAttribute('data-f'); S.delAsk = null; render(); },
    open: function (el) { S.detail = el.getAttribute('data-id'); S.confirmDel = false; render(); window.scrollTo(0, 0); },
    'open-from-stats': function (el) { S.detail = el.getAttribute('data-id'); location.hash = '#items'; if (S.view === 'items') render(); },
    back: function () { S.detail = null; S.confirmDel = false; render(); },
    toggle: function (el) { var it = S.byId[el.getAttribute('data-id')]; if (!it) return; setItemState(it.id, { off: !it.off, pending: false }); render(); },
    'go-pending': function () { S.filter = 'pending'; S.detail = null; location.hash = '#items'; },
    'row-del': function (el) { S.delAsk = el.getAttribute('data-id'); render(); },
    'row-del-cancel': function () { S.delAsk = null; render(); },
    'row-del-yes': function (el) { removeItem(el.getAttribute('data-id')); S.delAsk = null; render(); },
    del: function () { S.confirmDel = true; render(); },
    'del-cancel': function () { S.confirmDel = false; render(); },
    'del-yes': function () { removeItem(S.detail); S.detail = null; S.confirmDel = false; render(); },
    reload: function () { S.mode = 'loading'; S.note = ''; render(); load(); },
    'key-save': function () {
      var v = ($('#key-input').value || '').trim().replace(/^.*key=/, '');
      if (!v) { S.flash = '초대 코드나 키를 입력하세요.'; render(); return; }
      var code = v.toUpperCase().replace(/[^A-Z0-9]/g, '');
      S.flash = ''; S.mode = 'loading'; render();
      var fail = function (msg) { S.mode = 'nokey'; S.flash = msg; render(); };
      if (code.length === 8 && v.length <= 12) { // 초대 코드: 서버가 바로 로그인 쿠키를 내려 준다
        api('POST', 'api/invites/redeem', { code: code }).then(function (r) { S.flash = ''; if (r && r.google) S.note = 'Google 계정(' + r.google + ')을 연결했습니다. 다음부터는 Google 로그인만으로 들어옵니다.'; load(); },
          function (e) { fail(e.code ? e.message : '서버에 연결하지 못했습니다.'); });
        return;
      }
      login(v).then(function () { S.flash = ''; load(); },
        function (e) { fail(e.code === 401 ? '키가 맞지 않습니다.' : '서버에 연결하지 못했습니다.'); });
    },
    backup: function (el) {
      api('GET', 'api/export').then(function (d) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }));
        a.download = 'rewind-backup-' + C.dayKey(Date.now()) + '.json'; a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      }, function () { el.textContent = '백업을 받지 못했습니다. 다시 눌러 주세요'; });
    },
    'invite-friend': function () {
      var name = ($('#invite-name').value || '').trim();
      if (!name) { S.peopleMsg = '초대할 친구 이름을 넣으세요.'; render(); return; }
      peopleAct(api('POST', 'api/invites', { name: name }), function (r) { S.invite = r; S.people = null; });
    },
    'invite-self': function () { peopleAct(api('POST', 'api/invites', { self: true }), function (r) { S.invite = r; S.people = null; }); },
    'mcp-new': function () { peopleAct(api('POST', 'api/me/mcp'), function (r) { S.mcpPath = r.path; }); },
    'people-load': function () { peopleAct(api('GET', 'api/people'), function (r) { S.people = r; }); },
    revoke: function (el) { S.revokeAsk = el.getAttribute('data-uid'); render(); },
    'revoke-cancel': function () { S.revokeAsk = null; render(); },
    'revoke-yes': function (el) {
      var uid = el.getAttribute('data-uid'); S.revokeAsk = null;
      peopleAct(api('DELETE', 'api/users/' + encodeURIComponent(uid)).then(function () { return api('GET', 'api/people'); }), function (r) { S.people = r; });
    },
    'traffic-load': function () {
      api('GET', 'api/traffic').then(function (d) { S.traffic = d; S.trafficMsg = ''; render(); }, function (e) {
        if (e.code === 401) { S.mode = 'nokey'; render(); return; }
        S.trafficMsg = '불러오지 못했습니다. 다시 눌러 주세요.'; S.traffic = null; render();
      });
    },
    example: function () { S.draftJson = JSON.stringify(EXAMPLE, null, 2); S.preview = null; check(); },
    check: check, save: save,
    copy: function (el) {
      var done = function (ok) { el.textContent = ok ? '복사했습니다' : '복사하지 못했습니다. 위 글을 직접 선택해 복사하세요'; };
      try { navigator.clipboard.writeText(GPT_PROMPT).then(function () { done(true); }, function () { done(false); }); } catch (e) { done(false); }
    }
  };
  // 손님은 읽기만 한다. 등록·삭제·켜기/끄기·백업 버튼을 누르면 안내만 한다
  ['toggle', 'row-del', 'del', 'save', 'backup', 'go-pending', 'nu-del'].forEach(function (name) {
    var fn = ACT[name];
    ACT[name] = function (el) {
      if (isGuest() && name !== 'go-pending') { S.warn = '보기 전용입니다. 초대 코드를 받아 입력하면 등록·삭제·켜기/끄기를 할 수 있습니다.'; showWarn(); return; }
      return fn(el);
    };
  });
  document.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-act]'); if (!el || el.disabled) return;
    var fn = ACT[el.getAttribute('data-act')]; if (fn) fn(el);
  });
  document.addEventListener('change', function (ev) {
    var id = ev.target.getAttribute && ev.target.getAttribute('data-pick');
    if (id) { S.pick[id] = ev.target.checked; render(); }
  });
  document.addEventListener('input', function (ev) {
    if (ev.target.id === 'add-json') S.draftJson = ev.target.value;
  });
  document.addEventListener('keydown', function (ev) {
    if (S.view !== 'study' || !S.sess || /^(TEXTAREA|INPUT)$/.test(ev.target.tagName) || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (/^[1-4]$/.test(ev.key)) { var o = document.querySelector('.opt[data-i="' + (ev.key - 1) + '"]:not([disabled])'); if (o) { o.click(); ev.preventDefault(); } }
    else if (ev.key === 'Enter' && ev.target.tagName !== 'BUTTON' && ev.target.tagName !== 'A') { var p = document.querySelector('[data-primary]'); if (p) { p.click(); ev.preventDefault(); } }
  });
  window.addEventListener('hashchange', function () { var d = S.detail; route(); if (S.view === 'items' && d) S.detail = d; render(); window.scrollTo(0, 0); });

  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') refreshIfIdle(); });
  window.__app = { S: S, render: render, load: load, busyWriting: busyWriting };
  init();
})();
