/* ==========================================================================
   한입보드 — 이유식 냉동 재료·큐브 기록 시스템
   - 서버 없음 · localStorage 전용 · 외부 전송 0건
   - 꺼낸 개수(재고 차감)와 실제 섭취량(다 먹음/절반/조금/거부) 분리
   - D-2 빨강 / D-4 주황 / 여유 초록 신호등 + 선입선출(FIFO) 정렬
   - 3일 알레르기 테스트 · 소아과 제출용 요약/CSV · JSON 백업/복원
   ========================================================================== */
(function () {
  'use strict';

  var CFG = window.BABY_FOOD_CONFIG || {};
  var STORAGE_KEY = CFG.storageKey || 'hanipcube.v1.state';
  var TODAY_TZ = 'Asia/Seoul';

  var CATS = {
    grain: { label: '곡류', emoji: '🌾' },
    protein: { label: '단백질', emoji: '🍗' },
    veggie: { label: '채소', emoji: '🥦' },
    fruit: { label: '과일', emoji: '🍎' },
    snack: { label: '간식', emoji: '🍪' }
  };
  var CAT_ORDER = ['grain', 'protein', 'veggie', 'fruit', 'snack'];
  var INTAKE = {
    all: { label: '다 먹음', emoji: '😋' },
    half: { label: '절반', emoji: '🙂' },
    little: { label: '조금', emoji: '😐' },
    refused: { label: '거부', emoji: '🙅' }
  };
  var INTAKE_KEYS = ['all', 'half', 'little', 'refused'];
  var REACTIONS = {
    none: '이상 없음', rash: '발진', redness: '입 주변 붉어짐',
    diarrhea: '설사', vomit: '구토', other: '기타'
  };
  var PREFS = { like: '좋아해요', ok: '보통', dislike: '싫어해요' };
  var DISCLAIMER = '보관 기한은 질병관리청 기본 위생 수칙(냉동 7일 이내 권장, 해동 후 재냉동 금지, 남은 이유식 폐기)을 참고해 구성했습니다. 의학적 진단이나 처방이 아닙니다.';

  /* ------------------------------ helpers ------------------------------ */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function kstTodayISO(base) {
    var d = base instanceof Date ? base : new Date();
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: TODAY_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    } catch (e) {
      var y = d.getFullYear(), m = d.getMonth() + 1, dd = d.getDate();
      return y + '-' + String(m).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
    }
  }
  function kstTime(base) {
    var d = base instanceof Date ? base : new Date();
    try {
      return new Intl.DateTimeFormat('en-GB', { timeZone: TODAY_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
    } catch (e) {
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }
  }
  function parseISO(iso) {
    var p = String(iso || '').split('-').map(Number);
    return Date.UTC(p[0] || 1970, (p[1] || 1) - 1, p[2] || 1);
  }
  function addDays(iso, n) {
    var dt = new Date(parseISO(iso) + n * 86400000);
    return dt.toISOString().slice(0, 10);
  }
  function diffDays(fromIso, toIso) {
    return Math.round((parseISO(toIso) - parseISO(fromIso)) / 86400000);
  }
  function fmtMD(iso) {
    var p = String(iso || '').split('-');
    if (p.length < 3) return iso || '';
    return Number(p[1]) + '/' + Number(p[2]);
  }
  var WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  function fmtKoDate(iso) {
    var p = String(iso || '').split('-');
    if (p.length < 3) return iso || '';
    var wd = WEEKDAYS[new Date(parseISO(iso)).getUTCDay()];
    return Number(p[1]) + '월 ' + Number(p[2]) + '일 (' + wd + ')';
  }
  function isISO(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }

  /* ------------------------------ state ------------------------------ */

  function defaultState() {
    return {
      version: 1,
      settings: { shelfLife: (CFG.shelfLife && CFG.shelfLife.defaultMode) === 'home14' ? 'home14' : 'cdc7', babyName: '' },
      items: [], logs: [], pendings: [], tests: [], shopping: []
    };
  }

  function normalize(raw) {
    var base = defaultState();
    if (!raw || typeof raw !== 'object') return base;
    var st = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
    base.settings.shelfLife = st.shelfLife === 'home14' ? 'home14' : 'cdc7';
    base.settings.babyName = typeof st.babyName === 'string' ? st.babyName.slice(0, 12) : '';
    base.items = (Array.isArray(raw.items) ? raw.items : []).filter(function (it) {
      return it && typeof it === 'object' && typeof it.id === 'string' && typeof it.name === 'string' && CATS[it.category];
    }).map(function (it) {
      var total = Math.max(1, parseInt(it.total, 10) || 1);
      var remaining = Math.max(0, Math.min(total, parseInt(it.remaining, 10)));
      if (isNaN(remaining)) remaining = total;
      return {
        id: it.id, name: String(it.name).slice(0, 20), category: it.category,
        kind: it.kind === 'direct' ? 'direct' : 'cube',
        total: total, remaining: remaining,
        frozenDate: isISO(it.frozenDate) ? it.frozenDate : kstTodayISO(),
        shelfDays: it.kind === 'direct' ? (Number(it.shelfDays) || 3) : null,
        memo: typeof it.memo === 'string' ? it.memo.slice(0, 40) : '',
        createdAt: it.createdAt || new Date().toISOString(),
        consumedAt: it.consumedAt || null,
        deletedAt: it.deletedAt || null,
        deletedRemaining: typeof it.deletedRemaining === 'number' ? it.deletedRemaining : null
      };
    });
    base.logs = (Array.isArray(raw.logs) ? raw.logs : []).filter(function (l) {
      return l && typeof l === 'object' && INTAKE[l.intake];
    }).map(function (l) {
      return {
        id: l.id || uid(), date: isISO(l.date) ? l.date : kstTodayISO(), time: l.time || '',
        takenAt: l.takenAt || '', itemId: l.itemId || '', itemName: String(l.itemName || ''),
        category: CATS[l.category] ? l.category : 'grain',
        takenQty: Math.max(1, parseInt(l.takenQty, 10) || 1), intake: l.intake,
        createdAt: l.createdAt || new Date().toISOString()
      };
    });
    base.pendings = (Array.isArray(raw.pendings) ? raw.pendings : []).filter(function (p) {
      return p && typeof p === 'object' && typeof p.id === 'string';
    }).map(function (p) {
      return {
        id: p.id, itemId: p.itemId || '', itemName: String(p.itemName || ''),
        category: CATS[p.category] ? p.category : 'grain',
        qty: Math.max(1, parseInt(p.qty, 10) || 1),
        date: isISO(p.date) ? p.date : kstTodayISO(), time: p.time || '', takenAt: p.takenAt || ''
      };
    });
    base.tests = (Array.isArray(raw.tests) ? raw.tests : []).filter(function (t) {
      return t && typeof t === 'object' && typeof t.id === 'string' && typeof t.ingredient === 'string';
    }).map(function (t) {
      var days = { '1': blankDay(), '2': blankDay(), '3': blankDay() };
      [1, 2, 3].forEach(function (d) {
        var rec = t.days && t.days[String(d)];
        if (rec && typeof rec === 'object') {
          days[String(d)] = {
            intake: INTAKE[rec.intake] ? rec.intake : '',
            reaction: REACTIONS[rec.reaction] ? rec.reaction : '',
            pref: PREFS[rec.pref] ? rec.pref : '',
            memo: typeof rec.memo === 'string' ? rec.memo.slice(0, 80) : ''
          };
        }
      });
      return {
        id: t.id, ingredient: String(t.ingredient).slice(0, 20),
        startDate: isISO(t.startDate) ? t.startDate : kstTodayISO(),
        days: days, createdAt: t.createdAt || new Date().toISOString()
      };
    });
    base.shopping = (Array.isArray(raw.shopping) ? raw.shopping : []).filter(function (s) {
      return s && typeof s === 'object' && typeof s.text === 'string';
    }).map(function (s) { return { id: s.id || uid(), text: s.text.slice(0, 30), createdAt: s.createdAt || '' }; });
    return base;
  }

  function blankDay() { return { intake: '', reaction: '', pref: '', memo: '' }; }

  function seedState() {
    var t = kstTodayISO();
    var now = Date.now();
    function iso(offsetMs) { return new Date(now + offsetMs).toISOString(); }
    function mk(name, category, kind, total, remaining, frozenDate, extra) {
      var it = {
        id: uid(), name: name, category: category, kind: kind, total: total, remaining: remaining,
        frozenDate: frozenDate, shelfDays: kind === 'direct' ? 3 : null, memo: '', createdAt: iso(0),
        consumedAt: null, deletedAt: null, deletedRemaining: null
      };
      if (extra) Object.keys(extra).forEach(function (k) { it[k] = extra[k]; });
      return it;
    }
    var items = [
      mk('감자', 'grain', 'cube', 6, 4, addDays(t, -6), { memo: '무염, 곱게 갈기', createdAt: iso(1000) }),
      mk('소고기', 'protein', 'cube', 4, 4, addDays(t, -3), { memo: '한우 안심', createdAt: iso(2000) }),
      mk('브로콜리', 'veggie', 'cube', 5, 4, t, { memo: '15g 소분', createdAt: iso(3000) }),
      mk('사과', 'fruit', 'cube', 3, 1, addDays(t, -1), { memo: '', createdAt: iso(4000) }),
      mk('바나나', 'fruit', 'direct', 2, 2, t, { memo: '포크로 으깨서', createdAt: iso(5000) })
    ];
    var logs = [
      { id: uid(), date: addDays(t, -1), time: '08:20', takenAt: iso(-86400000), itemId: items[0].id, itemName: '감자', category: 'grain', takenQty: 1, intake: 'all', createdAt: iso(-86400000) },
      { id: uid(), date: addDays(t, -1), time: '12:10', takenAt: iso(-86000000), itemId: items[1].id, itemName: '소고기', category: 'protein', takenQty: 1, intake: 'half', createdAt: iso(-86000000) },
      { id: uid(), date: t, time: '08:05', takenAt: iso(-3600000), itemId: items[3].id, itemName: '사과', category: 'fruit', takenQty: 1, intake: 'all', createdAt: iso(-3600000) }
    ];
    var pendings = [
      { id: uid(), itemId: items[2].id, itemName: '브로콜리', category: 'veggie', qty: 1, date: t, time: '09:10', takenAt: iso(-1800000) }
    ];
    function testDays(records) {
      var out = { '1': blankDay(), '2': blankDay(), '3': blankDay() };
      records.forEach(function (rec, i) { out[String(i + 1)] = rec; });
      return out;
    }
    var tests = [
      {
        id: uid(), ingredient: '감자', startDate: addDays(t, -5), createdAt: iso(-432000000),
        days: testDays([
          { intake: 'all', reaction: 'none', pref: 'like', memo: '차지게 으깨니 잘 먹어요' },
          { intake: 'all', reaction: 'none', pref: 'like', memo: '' },
          { intake: 'half', reaction: 'none', pref: 'ok', memo: '양을 조금 줄여봤어요' }
        ])
      },
      {
        id: uid(), ingredient: '소고기', startDate: addDays(t, -1), createdAt: iso(-86400000),
        days: testDays([
          { intake: 'half', reaction: 'none', pref: 'ok', memo: '처음엔 낯설어했지만 잘 먹었어요' },
          { intake: '', reaction: '', pref: '', memo: '' },
          { intake: '', reaction: '', pref: '', memo: '' }
        ])
      }
    ];
    return normalize({
      version: 1,
      settings: { shelfLife: 'cdc7', babyName: '' },
      items: items, logs: logs, pendings: pendings, tests: tests, shopping: []
    });
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw !== null) return normalize(JSON.parse(raw));
    } catch (e) { /* corrupted → seed */ }
    return seedState();
  }
  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* storage full/blocked */ }
  }

  var state = loadState();

  /* ------------------------------ ui state ------------------------------ */

  var currentTab = 'freezer';
  var catFilter = 'all';
  var logRange = '7d';
  var addKind = 'cube';
  var addCat = 'grain';
  var detailItemId = null;
  var dayEdit = { testId: null, day: null };
  var dayPick = { intake: '', reaction: '', pref: '' };
  var toastTimer = null;
  var toastUndoFn = null;

  /* ------------------------------ toast ------------------------------ */

  function toast(msg, opts) {
    opts = opts || {};
    var el = $('#toast'), msgEl = $('#toastMsg'), undoBtn = $('#toastUndo');
    msgEl.textContent = msg;
    toastUndoFn = typeof opts.undo === 'function' ? opts.undo : null;
    undoBtn.hidden = !toastUndoFn;
    el.hidden = false;
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, opts.duration || 3000);
  }
  function hideToast() {
    var el = $('#toast');
    el.classList.remove('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (!el.classList.contains('show')) el.hidden = true;
    }, 220);
  }

  /* ------------------------------ domain ------------------------------ */

  function activeItems() {
    return state.items.filter(function (i) { return !i.deletedAt && i.remaining > 0; });
  }
  function shelfDaysFor(item) {
    if (item.kind === 'direct') return Number(item.shelfDays) || 3;
    return state.settings.shelfLife === 'home14' ? 14 : 7;
  }
  function expiryInfo(item, today) {
    var shelf = shelfDaysFor(item);
    var expire = addDays(item.frozenDate, shelf);
    var daysLeft = diffDays(today || kstTodayISO(), expire);
    var level = 'green';
    if (daysLeft <= 2) level = 'red';
    else if (daysLeft <= 4) level = 'orange';
    var badge;
    if (daysLeft < 0) badge = 'D+' + Math.abs(daysLeft) + ' 지남';
    else if (daysLeft === 0) badge = 'D-DAY';
    else badge = 'D-' + daysLeft;
    var levelLabel = level === 'red' ? '빨강' : level === 'orange' ? '주황' : '여유';
    return { expire: expire, daysLeft: daysLeft, level: level, badge: badge, levelLabel: levelLabel, shelf: shelf };
  }
  function fifoSort(items) {
    return items.slice().sort(function (a, b) {
      if (a.frozenDate !== b.frozenDate) return a.frozenDate < b.frozenDate ? -1 : 1;
      return String(a.createdAt).localeCompare(String(b.createdAt));
    });
  }
  function disposedISO(it) { return it.deletedAt || it.consumedAt || ''; }

  function takeOne(itemId) {
    var it = state.items.filter(function (i) { return i.id === itemId; })[0];
    if (!it || it.deletedAt || it.remaining <= 0) return;
    it.remaining -= 1;
    var isLast = it.remaining === 0;
    if (isLast) it.consumedAt = new Date().toISOString();
    var now = new Date();
    var p = {
      id: uid(), itemId: it.id, itemName: it.name, category: it.category, qty: 1,
      date: kstTodayISO(now), time: kstTime(now), takenAt: now.toISOString()
    };
    state.pendings.push(p);
    saveState();
    renderAll();
    toast(isLast ? (it.name + ' 마지막 1개를 꺼냈어요 · 소진 목록으로 이동') : (it.name + ' 1개를 꺼냈어요'), {
      undo: function () {
        var i = state.pendings.map(function (x) { return x.id; }).indexOf(p.id);
        if (i >= 0) state.pendings.splice(i, 1);
        it.remaining += 1;
        if (isLast) it.consumedAt = null;
        saveState(); renderAll();
      }
    });
  }

  function setPendingIntake(pendingId, intake) {
    if (!INTAKE[intake]) return;
    var idx = -1;
    state.pendings.forEach(function (p, i) { if (p.id === pendingId) idx = i; });
    if (idx < 0) return;
    var p = state.pendings[idx];
    state.pendings.splice(idx, 1);
    state.logs.push({
      id: uid(), date: p.date, time: p.time, takenAt: p.takenAt, itemId: p.itemId,
      itemName: p.itemName, category: p.category, takenQty: p.qty, intake: intake,
      createdAt: new Date().toISOString()
    });
    saveState(); renderAll();
    toast(p.itemName + ' · ' + INTAKE[intake].label + '(으)로 기록했어요');
  }

  function updateLogIntake(logId, intake) {
    if (!INTAKE[intake]) return;
    var log = state.logs.filter(function (l) { return l.id === logId; })[0];
    if (!log) return;
    log.intake = intake;
    saveState(); renderLog(kstTodayISO());
  }

  function deleteItem(id) {
    var it = state.items.filter(function (i) { return i.id === id; })[0];
    if (!it || it.deletedAt) return;
    var prevRemaining = it.remaining, prevConsumedAt = it.consumedAt;
    it.deletedRemaining = it.remaining;
    it.deletedAt = new Date().toISOString();
    var removedPendings = [];
    state.pendings = state.pendings.filter(function (p) {
      if (p.itemId === id) { removedPendings.push(p); return false; }
      return true;
    });
    saveState(); closeAllSheets(); renderAll();
    toast(it.name + '을(를) 삭제했어요', {
      undo: function () {
        it.deletedAt = null; it.deletedRemaining = null;
        it.remaining = prevRemaining; it.consumedAt = prevConsumedAt;
        removedPendings.forEach(function (p) { state.pendings.push(p); });
        saveState(); renderAll();
      }
    });
  }

  function restoreItem(id) {
    var it = state.items.filter(function (i) { return i.id === id; })[0];
    if (!it) return;
    if (it.deletedAt) {
      it.deletedAt = null;
      if (it.deletedRemaining != null) it.remaining = it.deletedRemaining;
      it.deletedRemaining = null;
      if (it.remaining <= 0) { it.remaining = 1; it.consumedAt = null; }
    } else if (it.consumedAt) {
      it.consumedAt = null;
      it.remaining = Math.max(1, it.remaining);
    } else {
      return;
    }
    saveState(); renderAll();
    toast(it.name + '을(를) 냉동고에 다시 넣었어요');
  }

  function addItemFromForm(e) {
    e.preventDefault();
    var nameEl = $('#addName');
    var name = nameEl.value.trim();
    var errEl = $('#addError');
    if (!name) {
      errEl.textContent = '재료 이름을 적어 주세요.';
      errEl.hidden = false; nameEl.focus(); return;
    }
    errEl.hidden = true;
    var count = parseInt($('#addCount').value, 10);
    if (!count || count < 1) count = 1;
    if (count > 99) count = 99;
    var date = isISO($('#addDate').value) ? $('#addDate').value : kstTodayISO();
    var memo = $('#addMemo').value.trim().slice(0, 40);
    var shelfDays = addKind === 'direct' ? (Number($('#addShelfDays').value) || 3) : null;
    state.items.push({
      id: uid(), name: name.slice(0, 20), category: addCat, kind: addKind,
      total: count, remaining: count, frozenDate: date, shelfDays: shelfDays, memo: memo,
      createdAt: new Date().toISOString(), consumedAt: null, deletedAt: null, deletedRemaining: null
    });
    saveState(); closeSheet('addSheet'); renderAll();
    toast(addKind === 'cube' ? (name + ' 큐브 ' + count + '개를 냉동고에 넣었어요') : (name + ' ' + count + '개를 직접 재료로 추가했어요'));
  }

  function startTest(e) {
    e.preventDefault();
    var name = $('#testName').value.trim();
    var start = isISO($('#testStart').value) ? $('#testStart').value : kstTodayISO();
    if (!name) { toast('테스트할 재료 이름을 적어 주세요.'); $('#testName').focus(); return; }
    state.tests.push({
      id: uid(), ingredient: name.slice(0, 20), startDate: start,
      days: { '1': blankDay(), '2': blankDay(), '3': blankDay() },
      createdAt: new Date().toISOString()
    });
    saveState();
    $('#testName').value = '';
    $('#testStart').value = kstTodayISO();
    renderAll();
    toast(name + ' 3일 테스트를 시작했어요');
  }

  function moveTest(id, dir) {
    var i = -1;
    state.tests.forEach(function (t, idx) { if (t.id === id) i = idx; });
    var j = i + dir;
    if (i < 0 || j < 0 || j >= state.tests.length) return;
    var tmp = state.tests[i]; state.tests[i] = state.tests[j]; state.tests[j] = tmp;
    saveState(); renderTests(kstTodayISO());
    toast('테스트 순서를 바꿨어요');
  }

  function deleteTest(id) {
    var i = -1;
    state.tests.forEach(function (t, idx) { if (t.id === id) i = idx; });
    if (i < 0) return;
    var removed = state.tests.splice(i, 1)[0];
    saveState(); renderAll();
    toast(removed.ingredient + ' 테스트를 삭제했어요', {
      undo: function () { state.tests.splice(i, 0, removed); saveState(); renderAll(); }
    });
  }

  function saveDay() {
    var t = state.tests.filter(function (x) { return x.id === dayEdit.testId; })[0];
    if (!t) return;
    if (!dayPick.intake || !dayPick.reaction) {
      toast('섭취량과 이상 반응을 모두 골라 주세요.');
      return;
    }
    t.days[String(dayEdit.day)] = {
      intake: dayPick.intake, reaction: dayPick.reaction, pref: dayPick.pref,
      memo: $('#dayMemo').value.trim().slice(0, 80)
    };
    saveState(); closeSheet('daySheet'); renderAll();
    toast(t.ingredient + ' ' + dayEdit.day + '일차 기록을 저장했어요');
  }

  function testStatus(t) {
    var done = 0, alertDay = 0, alertReaction = '';
    [1, 2, 3].forEach(function (d) {
      var rec = t.days[String(d)] || blankDay();
      if (rec.intake && rec.reaction) {
        done++;
        if (rec.reaction !== 'none' && !alertDay) { alertDay = d; alertReaction = rec.reaction; }
      }
    });
    if (alertDay) return { key: 'alert', label: '이상 반응 기록', done: done, alertDay: alertDay, alertReaction: alertReaction };
    if (done >= 3) return { key: 'done', label: '3일 완료', done: done };
    return { key: 'progress', label: '진행 중 ' + done + '/3일', done: done };
  }
  function testConclusion(t) {
    var st = testStatus(t);
    if (st.key === 'alert') {
      return { text: st.alertDay + '일차에 \'' + REACTIONS[st.alertReaction] + '\' 반응이 기록됐어요. 이 재료는 잠시 멈추고 소아과 선생님과 상담해 주세요.', cls: 'is-alert' };
    }
    if (st.key === 'done') {
      return { text: '3일 동안 이상 반응이 없었어요. 보호자 판단으로 다음 재료로 넘어가도 좋아요.', cls: 'is-done' };
    }
    return { text: st.label + ' · 하루 기록을 마치면 3일간의 반응을 한 화면으로 정리해 드려요.', cls: '' };
  }

  function addShopping(e) {
    e.preventDefault();
    var input = $('#shopInput');
    var v = input.value.trim();
    if (!v) return;
    state.shopping.push({ id: uid(), text: v.slice(0, 30), createdAt: new Date().toISOString() });
    input.value = '';
    saveState(); renderShare(kstTodayISO());
    toast('장보기 메모에 추가했어요');
  }
  function removeShopping(id) {
    state.shopping = state.shopping.filter(function (s) { return s.id !== id; });
    saveState(); renderShare(kstTodayISO());
  }

  function buildTodayMenuText(today) {
    today = today || kstTodayISO();
    var lines = ['🍼 ' + fmtKoDate(today) + ' 식단 기록 (한입보드)'];
    var baby = state.settings.babyName.trim();
    if (baby) lines.push('아이: ' + baby);
    var todayLogs = state.logs.filter(function (l) { return l.date === today; })
      .sort(function (a, b) { return String(a.takenAt).localeCompare(String(b.takenAt)); });
    todayLogs.forEach(function (l) {
      lines.push('• ' + (l.time ? l.time + ' ' : '') + l.itemName + ' ' + l.takenQty + '개 — ' + INTAKE[l.intake].label);
    });
    state.pendings.filter(function (p) { return p.date === today; }).forEach(function (p) {
      lines.push('• ' + (p.time ? p.time + ' ' : '') + p.itemName + ' ' + p.qty + '개 — 섭취량 미기록');
    });
    if (!todayLogs.length && !state.pendings.some(function (p) { return p.date === today; })) {
      lines.push('• 오늘 기록이 아직 없어요.');
    }
    var urgent = fifoSort(activeItems()).map(function (it) {
      return { it: it, info: expiryInfo(it, today) };
    }).filter(function (x) { return x.info.level === 'red'; });
    if (urgent.length) {
      lines.push('');
      lines.push('🚦 오늘 안에 먹이면 좋은 큐브: ' + urgent.map(function (x) { return x.it.name + '(' + x.info.badge + ')'; }).join(', '));
    }
    lines.push('');
    lines.push('— 한입보드');
    return lines.join('\n');
  }

  function buildShoppingText(today) {
    today = today || kstTodayISO();
    var lines = ['🛒 이번 주 장보기 리스트 (한입보드)'];
    var need = {};
    state.items.filter(function (it) { return !it.deletedAt; }).forEach(function (it) {
      if (it.remaining <= 1) {
        var note = it.remaining <= 0 ? '소진' : it.remaining + '개 남음';
        if (!need[it.category]) need[it.category] = [];
        if (need[it.category].indexOf(it.name + '(' + note + ')') < 0) need[it.category].push(it.name + '(' + note + ')');
      }
    });
    CAT_ORDER.forEach(function (cat) {
      if (need[cat] && need[cat].length) lines.push(CATS[cat].emoji + ' ' + CATS[cat].label + ': ' + need[cat].join(', '));
    });
    var stockNames = state.items.filter(function (i) { return !i.deletedAt && i.remaining > 0; }).map(function (i) { return i.name; });
    var testNames = state.tests.map(function (t) { return t.ingredient; }).filter(function (n, i, arr) {
      return arr.indexOf(n) === i && stockNames.indexOf(n) < 0;
    });
    if (testNames.length) lines.push('🩺 테스트 재료: ' + testNames.join(', '));
    if (state.shopping.length) lines.push('📝 직접 추가: ' + state.shopping.map(function (s) { return s.text; }).join(', '));
    if (lines.length === 1) lines.push('• 부족한 재료가 없어요. 장보기 메모를 추가해 보세요.');
    lines.push('');
    lines.push('— 한입보드');
    return lines.join('\n');
  }

  function copyText(text, okMsg) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (e) { /* ignore */ }
      ta.remove();
    }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(function () { toast(okMsg); }, function () { fallback(); toast(okMsg); });
      } else {
        fallback(); toast(okMsg);
      }
    } catch (e) { fallback(); toast(okMsg); }
  }

  function csvCell(v) {
    return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  }
  function buildAllergyCSV() {
    var header = ['순서', '재료', '시작일', '최종 상태'];
    [1, 2, 3].forEach(function (d) {
      header.push(d + '일차 날짜', d + '일차 섭취량', d + '일차 이상 반응', d + '일차 선호도', d + '일차 메모');
    });
    var rows = [header];
    state.tests.forEach(function (t, idx) {
      var st = testStatus(t);
      var finalStatus;
      if (st.key === 'alert') finalStatus = '이상 반응 있음: ' + st.alertDay + '일차 ' + REACTIONS[st.alertReaction];
      else if (st.key === 'done') finalStatus = '3일 완료 · 이상 없음';
      else finalStatus = '진행 중 (' + st.done + '/3일)';
      var row = [idx + 1, t.ingredient, t.startDate, finalStatus];
      [1, 2, 3].forEach(function (d) {
        var rec = t.days[String(d)] || blankDay();
        row.push(
          addDays(t.startDate, d - 1),
          rec.intake ? INTAKE[rec.intake].label : '',
          rec.reaction ? REACTIONS[rec.reaction] : '',
          rec.pref ? PREFS[rec.pref] : '',
          rec.memo || ''
        );
      });
      rows.push(row);
    });
    return '\ufeff' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  }
  function downloadBlob(filename, content, type) {
    var blob = new Blob([content], { type: type || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }
  function downloadAllergyCSV() {
    if (!state.tests.length) { toast('내려받을 알레르기 테스트 기록이 없어요.'); return; }
    downloadBlob('한입보드_알레르기_테스트_' + kstTodayISO() + '.csv', buildAllergyCSV(), 'text/csv;charset=utf-8');
    toast('알레르기 테스트 CSV를 내려받았어요');
  }
  function doBackup() {
    var payload = { app: 'hanipcube', version: 1, exportedAt: new Date().toISOString(), state: state };
    downloadBlob('한입보드_백업_' + kstTodayISO() + '.json', JSON.stringify(payload, null, 2), 'application/json');
    toast('JSON 백업 파일을 내려받았어요');
  }
  function handleRestoreFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(String(reader.result));
        var next = parsed && parsed.app === 'hanipcube' && parsed.state ? parsed.state : (parsed && Array.isArray(parsed.items) ? parsed : null);
        if (!next || !Array.isArray(next.items)) throw new Error('invalid');
        state = normalize(next);
        saveState(); renderAll();
        toast('백업 파일을 복원했어요');
      } catch (e) {
        toast('한입보드 백업 파일이 아니에요. 파일을 확인해 주세요.');
      }
    };
    reader.onerror = function () { toast('파일을 읽지 못했어요.'); };
    reader.readAsText(file, 'utf-8');
  }

  function replaceWith(factory, msg) {
    var snapshot = JSON.parse(JSON.stringify(state));
    state = factory();
    saveState(); renderAll();
    toast(msg, {
      undo: function () { state = normalize(snapshot); saveState(); renderAll(); }
    });
  }
  function clearAll() { replaceWith(function () { return defaultState(); }, '모든 기록을 지웠어요'); }
  function reseed() { replaceWith(function () { return seedState(); }, '예시 데이터로 되돌렸어요'); }

  /* ------------------------------ render: freezer ------------------------------ */

  function renderStats(today) {
    var active = activeItems();
    var cubes = active.filter(function (i) { return i.kind === 'cube'; }).reduce(function (s, i) { return s + i.remaining; }, 0);
    var urgent = active.filter(function (i) { return expiryInfo(i, today).level === 'red'; }).length;
    var todayTaken = state.pendings.filter(function (p) { return p.date === today; }).reduce(function (s, p) { return s + p.qty; }, 0);
    $('#statCubes').textContent = String(cubes);
    $('#statUrgent').textContent = String(urgent);
    $('#statToday').textContent = String(todayTaken);
  }

  function renderShelf() {
    $$('.shelf-seg .seg-btn').forEach(function (b) {
      var on = b.dataset.shelf === state.settings.shelfLife;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function pendingRowHTML(p) {
    var cat = CATS[p.category] ? p.category : 'grain';
    var today = kstTodayISO();
    var when = (p.date === today ? '오늘 ' : fmtMD(p.date) + ' ') + (p.time || '');
    return '<div class="pending-row" data-pending-id="' + esc(p.id) + '">' +
      '<div class="pending-info"><span class="cat-dot cat-' + cat + '"></span><strong>' + esc(p.itemName) + '</strong>' +
      '<span class="meta">' + p.qty + '개 · ' + esc(when.trim()) + '</span></div>' +
      '<div class="intake-btns" role="group" aria-label="' + esc(p.itemName) + ' 실제 섭취량">' +
      INTAKE_KEYS.map(function (k) {
        return '<button type="button" class="intake-btn intake-' + k + '" data-intake="' + k + '" data-id="' + esc(p.id) + '" aria-label="' + esc(p.itemName) + ' ' + INTAKE[k].label + '">' +
          INTAKE[k].emoji + '<span>' + INTAKE[k].label + '</span></button>';
      }).join('') +
      '</div></div>';
  }

  function renderPending() {
    var today = kstTodayISO();
    var box = $('#pendingBox'), list = $('#pendingList');
    var logBox = $('#logPendingBox'), logList = $('#logPendingList');
    var sorted = state.pendings.slice().sort(function (a, b) { return String(a.takenAt).localeCompare(String(b.takenAt)); });
    if (sorted.length) {
      var html = sorted.map(pendingRowHTML).join('');
      list.innerHTML = html; box.hidden = false;
      logList.innerHTML = html; logBox.hidden = false;
    } else {
      list.innerHTML = ''; box.hidden = true;
      logList.innerHTML = ''; logBox.hidden = true;
    }
  }

  function itemCardHTML(it, today) {
    var info = expiryInfo(it, today);
    var cat = CATS[it.category];
    var pct = it.total > 0 ? Math.round((it.remaining / it.total) * 100) : 0;
    var kindLabel = it.kind === 'cube' ? '큐브' : '직접 재료';
    return '<article class="item-card cat-' + it.category + '" data-item-id="' + esc(it.id) + '" data-kind="' + it.kind + '">' +
      '<div class="item-main">' +
        '<div class="item-top">' +
          '<span class="cat-badge">' + cat.emoji + ' ' + cat.label + '</span>' +
          (it.kind === 'direct' ? '<span class="kind-badge">비큐브 · 직접 재료</span>' : '') +
          '<span class="dday dday-' + info.level + '" data-level="' + info.level + '">' + info.badge + ' · ' + info.levelLabel + '</span>' +
        '</div>' +
        '<h3 class="item-name">' + esc(it.name) + '</h3>' +
        '<div class="item-meta">' +
          '<span>' + (it.kind === 'cube' ? '냉동 ' : '받은 날 ') + fmtMD(it.frozenDate) + '</span>' +
          '<span>기한 ' + fmtMD(info.expire) + ' (' + info.shelf + '일 기준)</span>' +
          '<span>남은 <strong>' + it.remaining + '</strong>/' + it.total + '개</span>' +
          (it.memo ? '<span>메모: ' + esc(it.memo) + '</span>' : '') +
        '</div>' +
        '<div class="bar" role="img" aria-label="남은 ' + it.remaining + '개 / ' + it.total + '개"><span style="width:' + pct + '%"></span></div>' +
      '</div>' +
      '<div class="item-actions">' +
        '<button type="button" class="btn-take" data-action="take" data-id="' + esc(it.id) + '" aria-label="' + esc(it.name) + ' 1개 꺼내기">−1 ' + (it.kind === 'cube' ? '꺼내기' : '기록') + '</button>' +
        '<button type="button" class="btn-more" data-action="detail" data-id="' + esc(it.id) + '" aria-label="' + esc(it.name) + ' 상세 · 삭제">⋯</button>' +
      '</div>' +
      '</article>';
  }

  function renderFreezer(today) {
    var active = fifoSort(activeItems());
    var filtered = catFilter === 'all' ? active : active.filter(function (i) { return i.category === catFilter; });
    var list = $('#freezerList'), empty = $('#freezerEmpty');
    list.innerHTML = filtered.map(function (it) { return itemCardHTML(it, today); }).join('');
    if (!filtered.length) {
      empty.hidden = false;
      empty.innerHTML = active.length
        ? '이 카테고리에는 냉동 중인 재료가 없어요. 다른 카테고리를 눌러 보세요.'
        : '냉동고가 비었어요. <strong>＋ 재료 추가</strong>로 첫 큐브를 넣어 보세요.';
    } else {
      empty.hidden = true;
    }
    $$('#catFilter .mini-chip').forEach(function (b) {
      var on = b.dataset.cat === catFilter;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function renderConsumed(today) {
    var disposed = state.items.filter(function (i) { return i.consumedAt || i.deletedAt; })
      .sort(function (a, b) { return disposedISO(b).localeCompare(disposedISO(a)); });
    var sec = $('#consumedSec'), list = $('#consumedList');
    if (!disposed.length) { sec.hidden = true; list.innerHTML = ''; return; }
    sec.hidden = false;
    list.innerHTML = disposed.map(function (it) {
      var isDeleted = !!it.deletedAt;
      var iso = disposedISO(it);
      var dateStr = iso ? kstTodayISO(new Date(iso)) : today;
      var stateLabel = isDeleted ? '삭제' : '소진';
      return '<div class="consumed-row" data-item-id="' + esc(it.id) + '">' +
        '<span class="cat-dot cat-' + it.category + '"></span>' +
        '<span class="c-name">' + esc(it.name) + '</span>' +
        '<span class="c-state' + (isDeleted ? ' is-deleted' : '') + '">' + stateLabel + '</span>' +
        '<span class="c-date">' + fmtMD(dateStr) + '</span>' +
        '<button type="button" class="btn-restore" data-restore="' + esc(it.id) + '" aria-label="' + esc(it.name) + ' 복구">↩ 복구</button>' +
        '</div>';
    }).join('');
  }

  /* ------------------------------ render: log ------------------------------ */

  function logEntryHTML(l) {
    var cat = CATS[l.category] ? l.category : 'grain';
    var info = INTAKE[l.intake] || { label: '미기록', emoji: '❔' };
    return '<div class="log-entry" data-log-id="' + esc(l.id) + '">' +
      '<div class="log-main"><span class="cat-dot cat-' + cat + '"></span>' +
      '<strong>' + esc(l.itemName) + '</strong><span class="qty">' + l.takenQty + '개</span>' +
      '<span class="log-time">' + esc(l.time || '') + '</span></div>' +
      '<span class="intake-tag intake-' + l.intake + '">' + info.emoji + ' ' + info.label + '</span>' +
      '<select class="log-edit" data-log-edit="' + esc(l.id) + '" aria-label="' + esc(l.itemName) + ' 섭취량 수정">' +
      INTAKE_KEYS.map(function (k) {
        return '<option value="' + k + '"' + (k === l.intake ? ' selected' : '') + '>' + INTAKE[k].label + '</option>';
      }).join('') +
      '</select></div>';
  }

  function renderLog(today) {
    var from = logRange === 'today' ? today : (logRange === '7d' ? addDays(today, -6) : null);
    var logs = state.logs.filter(function (l) {
      if (!from) return true;
      return l.date >= from && l.date <= today;
    }).slice().sort(function (a, b) { return String(a.takenAt).localeCompare(String(b.takenAt)); });

    var byDate = {};
    logs.forEach(function (l) { if (!byDate[l.date]) byDate[l.date] = []; byDate[l.date].push(l); });
    var dates = Object.keys(byDate).sort(function (a, b) { return a < b ? 1 : -1; });

    var list = $('#logList'), empty = $('#logEmpty');
    list.innerHTML = dates.map(function (d) {
      return '<div class="log-day" data-date="' + d + '">' +
        '<h3 class="log-day-title">' + fmtKoDate(d) + (d === today ? '<span class="today-mark">오늘</span>' : '') + '</h3>' +
        byDate[d].map(logEntryHTML).join('') +
        '</div>';
    }).join('');

    if (!logs.length) {
      empty.hidden = false;
      empty.innerHTML = '이 기간에는 식단 기록이 없어요. 냉동고에서 <strong>−1 꺼내기</strong> 후 섭취량을 골라 보세요.';
    } else {
      empty.hidden = true;
    }
    $$('#rangeRow .mini-chip').forEach(function (b) {
      var on = b.dataset.range === logRange;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  /* ------------------------------ render: tests ------------------------------ */

  function dayBtnHTML(t, d, today) {
    var rec = t.days[String(d)] || blankDay();
    var dayDate = addDays(t.startDate, d - 1);
    var isToday = dayDate === today;
    var isFuture = dayDate > today;
    var done = !!(rec.intake && rec.reaction);
    var cls = 'day-btn';
    if (done) cls += rec.reaction !== 'none' ? ' day-btn-alert' : ' day-btn-done';
    if (isToday) cls += ' day-btn-today';
    if (isFuture && !done) cls += ' day-btn-upcoming';
    var val, react;
    if (rec.intake) {
      val = INTAKE[rec.intake].emoji + ' ' + INTAKE[rec.intake].label;
    } else {
      val = isFuture ? '예정' : '기록 전';
    }
    if (rec.reaction) {
      react = '<span class="d-react">' + (rec.reaction === 'none' ? '✅ ' : '⚠️ ') + REACTIONS[rec.reaction] + '</span>';
    } else {
      react = '';
    }
    return '<button type="button" class="' + cls + '" data-test-day="' + d + '" data-test-id="' + esc(t.id) + '" aria-label="' + esc(t.ingredient) + ' ' + d + '일차 기록">' +
      '<span class="d-label">' + d + '일차</span>' +
      '<span class="d-date">' + fmtMD(dayDate) + (isToday ? ' · 오늘' : '') + '</span>' +
      '<span class="d-val">' + val + '</span>' + react +
      '</button>';
  }

  function testCardHTML(t, idx, total, today) {
    var st = testStatus(t);
    var c = testConclusion(t);
    return '<article class="test-card" data-test-id="' + esc(t.id) + '">' +
      '<div class="test-top">' +
        '<span class="test-order">' + (idx + 1) + '순위</span>' +
        '<h3 class="test-title">' + esc(t.ingredient) + '</h3>' +
        '<span class="test-status st-' + st.key + '">' + st.label + '</span>' +
      '</div>' +
      '<p class="test-meta">1일차 ' + fmtKoDate(addDays(t.startDate, 0)) + ' 시작 · 3일간 기록</p>' +
      '<div class="test-days">' + [1, 2, 3].map(function (d) { return dayBtnHTML(t, d, today); }).join('') + '</div>' +
      '<p class="test-conclusion ' + c.cls + '">' + esc(c.text) + '</p>' +
      '<div class="test-foot">' +
        '<button type="button" class="order-btn" data-order="-1" data-test-id="' + esc(t.id) + '" aria-label="' + esc(t.ingredient) + ' 위로 이동"' + (idx === 0 ? ' disabled' : '') + '>▲</button>' +
        '<button type="button" class="order-btn" data-order="1" data-test-id="' + esc(t.id) + '" aria-label="' + esc(t.ingredient) + ' 아래로 이동"' + (idx === total - 1 ? ' disabled' : '') + '>▼</button>' +
        '<button type="button" class="test-del" data-del-test="' + esc(t.id) + '">테스트 삭제</button>' +
      '</div>' +
      '</article>';
  }

  function renderTests(today) {
    var list = $('#testList'), empty = $('#testEmpty');
    list.innerHTML = state.tests.map(function (t, i) { return testCardHTML(t, i, state.tests.length, today); }).join('');
    $('#testCount').textContent = String(state.tests.length);
    empty.hidden = state.tests.length > 0;
  }

  function buildSummaryHTML(today) {
    var baby = state.settings.babyName.trim();
    var html = '<div class="summary-head"><h3>' + (baby ? esc(baby) + '의 ' : '') + '이유식 알레르기 테스트 요약</h3>' +
      '<p>정리일 ' + fmtKoDate(today) + ' · 보호자 기록 정리용 · 한입보드</p></div>';
    if (!state.tests.length) {
      html += '<p class="summary-empty">아직 기록한 알레르기 테스트가 없어요.</p>';
    } else {
      state.tests.forEach(function (t, idx) {
        var st = testStatus(t);
        var c = testConclusion(t);
        var statusCls = st.key === 'alert' ? 'background:#FFE4DF;border-color:#F2B5AB;color:#B23F32;' :
          (st.key === 'done' ? 'background:#DEF2E2;border-color:#AFD9B8;color:#2F7A52;' : 'background:#DCEEFB;border-color:#A9D0EC;color:#2D6189;');
        html += '<div class="summary-card" data-summary-test="' + esc(t.id) + '">' +
          '<h4>' + (idx + 1) + '. ' + esc(t.ingredient) + ' <span class="s-status" style="' + statusCls + '">' + esc(st.label) + '</span></h4>' +
          '<div class="summary-days">' +
          [1, 2, 3].map(function (d) {
            var rec = t.days[String(d)] || blankDay();
            return '<div class="summary-day-row"><span class="sd-label">' + d + '일차 (' + fmtMD(addDays(t.startDate, d - 1)) + ')</span>' +
              '<span>섭취: ' + (rec.intake ? INTAKE[rec.intake].label : '미기록') + '</span>' +
              '<span>반응: ' + (rec.reaction ? REACTIONS[rec.reaction] : '미기록') + '</span>' +
              '<span>선호: ' + (rec.pref ? PREFS[rec.pref] : '미기록') + '</span>' +
              (rec.memo ? '<span>메모: ' + esc(rec.memo) + '</span>' : '') +
              '</div>';
          }).join('') +
          '</div>' +
          '<p class="s-note">' + esc(c.text) + '</p>' +
          '</div>';
      });
    }
    var recentFrom = addDays(today, -13);
    var recentNames = [];
    state.logs.filter(function (l) { return l.date >= recentFrom && l.date <= today; })
      .sort(function (a, b) { return String(a.takenAt).localeCompare(String(b.takenAt)); })
      .forEach(function (l) { if (recentNames.indexOf(l.itemName) < 0) recentNames.push(l.itemName); });
    html += '<div class="summary-card"><h4>최근 14일 동안 먹인 재료</h4>' +
      (recentNames.length
        ? '<div class="summary-recent">' + recentNames.map(function (n) { return '<span>' + esc(n) + '</span>'; }).join('') + '</div>'
        : '<p class="s-note">최근 14일 섭취 기록이 없어요.</p>') +
      '</div>';
    html += '<p class="summary-disclaimer">' + DISCLAIMER + ' 알레르기 반응이 의심되면 즉시 소아과 전문의와 상담하세요.</p>';
    return html;
  }

  /* ------------------------------ render: share / tip / guide ------------------------------ */

  function renderShare(today) {
    var nameInput = $('#babyName');
    if (document.activeElement !== nameInput) nameInput.value = state.settings.babyName;
    $('#todayPreview').textContent = buildTodayMenuText(today);
    $('#shoppingPreview').textContent = buildShoppingText(today);
    $('#shopManual').innerHTML = state.shopping.map(function (s) {
      return '<span class="manual-chip">' + esc(s.text) +
        '<button type="button" class="manual-del" data-manual-del="' + esc(s.id) + '" aria-label="' + esc(s.text) + ' 삭제">✕</button></span>';
    }).join('');
  }

  function renderTip() {
    var c = CFG.coupang || {};
    var items = Array.isArray(CFG.coupangItems) ? CFG.coupangItems : [];
    var enabled = c.enabled === true;
    var hasLink = false;
    var body = '';
    if (items.length) {
      body = '<ul class="check-list">' + items.map(function (it, idx) {
        var url = typeof it.url === 'string' ? it.url.trim() : '';
        var linked = enabled && url.length > 0;
        if (linked) hasLink = true;
        return '<li class="check-item" data-check="' + esc(it.id || '') + '">' +
          '<div class="check-top">' +
            '<span class="check-num" aria-hidden="true">' + (idx + 1) + '</span>' +
            '<span class="check-cat">' + esc((it.emoji ? it.emoji + ' ' : '') + (it.slot || '')) + '</span>' +
            '<span class="check-name">' + esc(it.title || '') + '</span>' +
          '</div>' +
          (it.note ? '<p class="check-note">' + esc(it.note) + '</p>' : '') +
          (linked
            ? '<a class="check-cta" href="' + esc(url) + '" target="_blank" rel="sponsored noopener">' + esc(it.ctaLabel || c.ctaLabel || '살펴보기') + ' →</a>'
            : '') +
        '</li>';
      }).join('') + '</ul>';
    } else {
      var tips = Array.isArray(c.tips) ? c.tips : [];
      body = '<ul class="tip-list">' + tips.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>';
      if (enabled && typeof c.url === 'string' && c.url.length > 0) {
        hasLink = true;
        body += '<a class="tip-cta" href="' + esc(c.url) + '" target="_blank" rel="sponsored noopener">' + esc(c.ctaLabel || '살펴보기') + ' →</a>';
      }
    }
    var el = $('#tipCard');
    el.innerHTML = '<div class="tip-head"><span class="tip-badge">' + esc(c.badge || '보관 준비 체크') + '</span></div>' +
      '<h2 id="tipTitle">' + esc(c.title || '보관 준비 체크') + '</h2>' +
      (c.lead ? '<p class="tip-lead">' + esc(c.lead) + '</p>' : '') +
      body +
      (c.footerTip ? '<p class="tip-foot">' + esc(c.footerTip) + '</p>' : '') +
      (hasLink ? '<p class="ad-disclosure">' + esc(c.disclosure || '') + '</p>' : '');
  }

  function renderGuide() {
    var g = CFG.guide || {};
    var el = $('#guideSlot');
    if (g.enabled === true && g.url) {
      el.hidden = false;
      el.innerHTML = '<span class="g-badge">' + esc(g.badge || '인쇄 자료') + '</span>' +
        '<h3>' + esc(g.title || '') + '</h3><p>' + esc(g.description || '') + '</p>' +
        '<a class="guide-cta" href="' + esc(g.url) + '" target="_blank" rel="' + esc(g.rel || 'noopener') + '">' + esc(g.ctaLabel || '살펴보기') + '</a>';
    } else if (g.showPlaceholder) {
      el.hidden = false;
      el.innerHTML = '<span class="g-badge">' + esc(g.badge || '인쇄 자료') + '</span>' +
        '<h3>' + esc(g.title || '') + '</h3><p>' + esc(g.placeholderNote || '준비 중') + '</p>';
    } else {
      el.hidden = true; el.innerHTML = '';
    }
  }

  function renderDatalist() {
    var names = [];
    state.items.forEach(function (i) { if (names.indexOf(i.name) < 0) names.push(i.name); });
    state.tests.forEach(function (t) { if (names.indexOf(t.ingredient) < 0) names.push(t.ingredient); });
    $('#itemNames').innerHTML = names.map(function (n) { return '<option value="' + esc(n) + '"></option>'; }).join('');
  }

  function renderAll() {
    var today = kstTodayISO();
    renderStats(today);
    renderShelf();
    renderPending();
    renderFreezer(today);
    renderConsumed(today);
    renderLog(today);
    renderTests(today);
    renderShare(today);
    renderTip();
    renderGuide();
    renderDatalist();
  }

  /* ------------------------------ sheets / tabs ------------------------------ */

  function openSheet(id) {
    var el = $('#' + id);
    if (!el) return;
    el.hidden = false;
    document.body.classList.add('sheet-open');
  }
  function closeSheet(id) {
    var el = $('#' + id);
    if (el) el.hidden = true;
    var anyOpen = $$('.sheet-overlay').some(function (o) { return !o.hidden; });
    if (!anyOpen) document.body.classList.remove('sheet-open');
  }
  function closeAllSheets() {
    $$('.sheet-overlay').forEach(function (o) { o.hidden = true; });
    document.body.classList.remove('sheet-open');
  }

  function switchTab(name) {
    if (!name) return;
    currentTab = name;
    $$('.tab-btn').forEach(function (b) {
      var on = b.dataset.tab === name;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    });
    $$('.panel').forEach(function (p) { p.hidden = p.dataset.panel !== name; });
    window.scrollTo(0, 0);
  }

  function openAddSheet() {
    $('#addForm').reset();
    $('#addError').hidden = true;
    addCat = 'grain';
    $$('#catPicks .cat-pick').forEach(function (b) {
      var on = b.dataset.cat === 'grain';
      b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on));
    });
    $('#addDate').value = kstTodayISO();
    setAddKind('cube');
    openSheet('addSheet');
    setTimeout(function () { try { $('#addName').focus(); } catch (e) {} }, 60);
  }

  function setAddKind(kind) {
    addKind = kind === 'direct' ? 'direct' : 'cube';
    $$('#addSheet .seg-btn').forEach(function (b) {
      var on = b.dataset.kind === addKind;
      b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on));
    });
    var isDirect = addKind === 'direct';
    $('#addCountLabel').textContent = isDirect ? '몇 개 있나요?' : '몇 개 만들었나요?';
    $('#addDateLabel').textContent = isDirect ? '받은 날' : '냉동한 날';
    $('#directShelfField').hidden = !isDirect;
    $('#addSubmit').textContent = isDirect ? '🍌 직접 재료로 추가' : '🧊 냉동고에 넣기';
    var countInput = $('#addCount');
    if (isDirect && (countInput.value === '6' || !countInput.value)) countInput.value = '1';
    if (!isDirect && countInput.value === '1' && !countInput.dataset.touched) countInput.value = '6';
  }

  function setAddCat(cat) {
    if (!CATS[cat]) return;
    addCat = cat;
    $$('#catPicks .cat-pick').forEach(function (b) {
      var on = b.dataset.cat === cat;
      b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on));
    });
  }

  function openItemSheet(id) {
    var it = state.items.filter(function (i) { return i.id === id; })[0];
    if (!it) return;
    detailItemId = id;
    var info = expiryInfo(it);
    var cat = CATS[it.category];
    $('#itemSheetTitle').textContent = it.name;
    $('#itemSheetBody').innerHTML = '<div class="summary-card">' +
      '<h4>' + cat.emoji + ' ' + cat.label + (it.kind === 'direct' ? ' · 비큐브(직접 재료)' : ' · 큐브') + '</h4>' +
      '<div class="summary-day-row"><span class="sd-label">' + (it.kind === 'cube' ? '냉동한 날' : '받은 날') + '</span><span>' + fmtKoDate(it.frozenDate) + '</span></div>' +
      '<div class="summary-day-row"><span class="sd-label">보관 기한</span><span>' + fmtKoDate(info.expire) + ' · ' + info.badge + ' (' + info.levelLabel + ')</span></div>' +
      '<div class="summary-day-row"><span class="sd-label">남은 개수</span><span>' + it.remaining + ' / ' + it.total + '개</span></div>' +
      (it.memo ? '<p class="s-note">메모: ' + esc(it.memo) + '</p>' : '') +
      '</div>';
    $('#itemDeleteBtn').dataset.id = id;
    openSheet('itemSheet');
  }

  function renderDayOpts() {
    $$('#dayIntake [data-day-intake]').forEach(function (b) {
      var on = b.dataset.dayIntake === dayPick.intake;
      b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on));
    });
    $$('#dayReaction [data-day-reaction]').forEach(function (b) {
      var on = b.dataset.dayReaction === dayPick.reaction;
      b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on));
    });
    $$('#dayPref [data-day-pref]').forEach(function (b) {
      var on = b.dataset.dayPref === dayPick.pref;
      b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', String(on));
    });
  }

  function openDaySheet(testId, day) {
    var t = state.tests.filter(function (x) { return x.id === testId; })[0];
    if (!t) return;
    dayEdit = { testId: testId, day: day };
    var rec = t.days[String(day)] || blankDay();
    dayPick = { intake: rec.intake || '', reaction: rec.reaction || '', pref: rec.pref || '' };
    $('#daySheetTitle').textContent = day + '일차 기록';
    $('#daySheetSub').textContent = t.ingredient + ' · ' + fmtKoDate(addDays(t.startDate, day - 1));
    $('#dayMemo').value = rec.memo || '';
    renderDayOpts();
    openSheet('daySheet');
  }

  function openSummary() {
    $('#summaryContent').innerHTML = buildSummaryHTML(kstTodayISO());
    openSheet('summarySheet');
  }

  /* ------------------------------ events ------------------------------ */

  function handleAction(action, el) {
    switch (action) {
      case 'open-add': openAddSheet(); break;
      case 'take': takeOne(el.dataset.id); break;
      case 'detail': openItemSheet(el.dataset.id); break;
      case 'item-delete': if (el.dataset.id) deleteItem(el.dataset.id); break;
      case 'open-summary': openSummary(); break;
      case 'download-allergy-csv': downloadAllergyCSV(); break;
      case 'print-summary': window.print(); break;
      case 'copy-today': copyText(buildTodayMenuText(), '오늘 식단을 복사했어요. 카톡에 붙여넣어 보세요.'); break;
      case 'copy-shopping': copyText(buildShoppingText(), '장보기 리스트를 복사했어요. 카톡에 붙여넣어 보세요.'); break;
      case 'backup': doBackup(); break;
      case 'reseed': reseed(); break;
      case 'clear-all': clearAll(); break;
      default: break;
    }
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('button, [data-close], [data-action], .sheet-overlay') : null;
    if (!el) return;

    if (el.classList.contains('sheet-overlay')) {
      if (e.target === el) closeSheet(el.id);
      return;
    }
    if (el.dataset.tab) { switchTab(el.dataset.tab); return; }
    if (el.dataset.close) { closeSheet(el.dataset.close); return; }
    if (el.dataset.shelf) {
      if (state.settings.shelfLife !== el.dataset.shelf) {
        state.settings.shelfLife = el.dataset.shelf === 'home14' ? 'home14' : 'cdc7';
        saveState(); renderAll();
        toast(el.dataset.shelf === 'home14' ? '보관 기한을 가정용 14일로 바꿨어요' : '보관 기한을 질병관리청 7일 권장으로 바꿨어요');
      }
      return;
    }
    if (el.dataset.kind) { setAddKind(el.dataset.kind); return; }
    if (el.dataset.q) {
      $('#addName').value = el.dataset.q;
      // auto category hint for quick names
      var map = { '감자': 'grain', '소고기': 'protein', '닭고기': 'protein', '브로콜리': 'veggie', '당근': 'veggie', '애호박': 'veggie', '사과': 'fruit', '바나나': 'fruit', '떡뻥': 'snack' };
      if (map[el.dataset.q]) setAddCat(map[el.dataset.q]);
      return;
    }
    if (el.classList.contains('cat-pick')) { setAddCat(el.dataset.cat); return; }
    if (el.classList.contains('mini-chip') && el.dataset.cat) {
      catFilter = el.dataset.cat; renderFreezer(kstTodayISO()); return;
    }
    if (el.dataset.range) { logRange = el.dataset.range; renderLog(kstTodayISO()); return; }
    if (el.dataset.action) { handleAction(el.dataset.action, el); return; }
    if (el.dataset.intake && el.dataset.id) { setPendingIntake(el.dataset.id, el.dataset.intake); return; }
    if (el.dataset.dayIntake) { dayPick.intake = dayPick.intake === el.dataset.dayIntake ? '' : el.dataset.dayIntake; renderDayOpts(); return; }
    if (el.dataset.dayReaction) { dayPick.reaction = dayPick.reaction === el.dataset.dayReaction ? '' : el.dataset.dayReaction; renderDayOpts(); return; }
    if (el.dataset.dayPref) { dayPick.pref = dayPick.pref === el.dataset.dayPref ? '' : el.dataset.dayPref; renderDayOpts(); return; }
    if (el.dataset.testDay) { openDaySheet(el.dataset.testId, Number(el.dataset.testDay)); return; }
    if (el.dataset.order) { moveTest(el.dataset.testId, Number(el.dataset.order)); return; }
    if (el.dataset.delTest) { deleteTest(el.dataset.delTest); return; }
    if (el.dataset.manualDel) { removeShopping(el.dataset.manualDel); return; }
    if (el.dataset.restore) { restoreItem(el.dataset.restore); return; }
  });

  document.addEventListener('change', function (e) {
    var el = e.target;
    if (el && el.dataset && el.dataset.logEdit) {
      updateLogIntake(el.dataset.logEdit, el.value);
    }
  });

  $('#addForm').addEventListener('submit', addItemFromForm);
  $('#testForm').addEventListener('submit', startTest);
  $('#shopForm').addEventListener('submit', addShopping);
  $('#daySaveBtn').addEventListener('click', saveDay);
  $('#countMinus').addEventListener('click', function () {
    var inp = $('#addCount'); inp.dataset.touched = '1';
    inp.value = String(Math.max(1, (parseInt(inp.value, 10) || 1) - 1));
  });
  $('#countPlus').addEventListener('click', function () {
    var inp = $('#addCount'); inp.dataset.touched = '1';
    inp.value = String(Math.min(99, (parseInt(inp.value, 10) || 0) + 1));
  });
  $('#babyName').addEventListener('input', function (e) {
    state.settings.babyName = e.target.value.slice(0, 12);
    saveState();
    $('#todayPreview').textContent = buildTodayMenuText(kstTodayISO());
  });
  $('#restoreInput').addEventListener('change', function (e) {
    var file = e.target.files && e.target.files[0];
    handleRestoreFile(file);
    e.target.value = '';
  });
  $('#toastUndo').addEventListener('click', function () {
    var fn = toastUndoFn; toastUndoFn = null;
    hideToast();
    if (fn) { try { fn(); } catch (err) { /* ignore */ } toast('되돌렸어요'); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      var open = $$('.sheet-overlay').filter(function (o) { return !o.hidden; });
      if (open.length) closeSheet(open[open.length - 1].id);
    }
  });

  /* ------------------------------ init ------------------------------ */

  $('#addDate').value = kstTodayISO();
  $('#testStart').value = kstTodayISO();
  $('#babyName').value = state.settings.babyName;
  saveState(); /* persist seed on first visit */
  renderAll();
  switchTab('freezer');
})();
