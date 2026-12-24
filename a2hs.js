/*!
 * a2hs.js — "홈 화면에 추가" / "Add to Home Screen" shortcut button
 * ---------------------------------------------------------------------------
 * Lightweight, dependency-free, zero-network module.
 * Self-contained: injects its own scoped CSS (all classes start with "a2hs-").
 *
 * Usage (any static page):
 *   1) Markup where the single small button should appear:
 *        <div class="a2hs-slot" data-a2hs data-a2hs-lang="ko"></div>
 *      (data-a2hs-lang is optional; defaults to <html lang>)
 *   2) Load the script once, after config/i18n and before app logic that may
 *      call the JS API:
 *        <script src="a2hs.js"></script>
 *
 * Behavior:
 *   - Hidden automatically when already opened as a home-screen app
 *     (display-mode: standalone or navigator.standalone === true) and after
 *     the app is installed (appinstalled).
 *   - Android / desktop Chrome & Edge: captures "beforeinstallprompt" and calls
 *     prompt() on tap.
 *   - iPhone / iPad Safari: on tap only, shows a short 2-line sheet telling the
 *     user to tap Share (□↑) → "홈 화면에 추가" / "Add to Home Screen".
 *   - Any other browser (no install prompt available): short guide sheet.
 *   - Sheet closes via its close button, tapping the backdrop, or Escape.
 *
 * JS API (for language toggles in bilingual tools):
 *   window.A2HS.setLang('ko' | 'en')   update button + sheet text
 *   window.A2HS.getLang()              current language ('ko' | 'en')
 *   window.A2HS.isStandalone()         true when opened as an installed app
 *   window.A2HS.refresh()              re-evaluate visibility
 *   window.A2HS.open()                 open the guidance sheet now
 */
(function () {
  'use strict';

  if (window.A2HS && window.A2HS.__a2hs) return;

  var TEXT = {
    ko: {
      btn: '홈 화면에 추가',
      aria: '홈 화면에 추가 — 바탕화면에 바로가기 만들기',
      title: '홈 화면에 추가',
      ios: "공유 버튼(□↑)을 누른 뒤\n'홈 화면에 추가'를 선택해 주세요.",
      fallback: "브라우저 메뉴에서\n'홈 화면에 추가'를 선택해 주세요.",
      close: '닫기'
    },
    en: {
      btn: 'Add to Home Screen',
      aria: 'Add to Home Screen — create a shortcut on your home screen',
      title: 'Add to Home Screen',
      ios: "Tap Share (□↑), then choose\n'Add to Home Screen'.",
      fallback: "Open the browser menu, then choose\n'Add to Home Screen'.",
      close: 'Close'
    }
  };

  var CSS = [
    '.a2hs-slot{display:flex;align-items:center;justify-content:center;}',
    '.a2hs-slot[hidden]{display:none!important;}',
    '.a2hs-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:44px;padding:0 16px;' +
      'border-radius:999px;border:1px solid var(--a2hs-line,#E6D8C6);background:var(--a2hs-bg,#FFFFFF);' +
      'color:var(--a2hs-ink,#5A473A);font-family:inherit;font-size:13.5px;font-weight:700;letter-spacing:-0.01em;' +
      'line-height:1;white-space:nowrap;cursor:pointer;-webkit-tap-highlight-color:transparent;' +
      'box-shadow:var(--a2hs-shadow,0 8px 18px -14px rgba(70,50,30,.45));' +
      'transition:transform .15s ease,background-color .2s ease,border-color .2s ease,color .2s ease;}',
    '.a2hs-btn:hover{transform:translateY(-1px);border-color:var(--a2hs-line-strong,#D4BFA6);}',
    '.a2hs-btn:active{transform:translateY(0) scale(.98);}',
    '.a2hs-btn:focus-visible{outline:3px solid var(--a2hs-focus,rgba(120,95,170,.5));outline-offset:2px;}',
    '.a2hs-btn[hidden]{display:none!important;}',
    '.a2hs-ico{flex:none;display:block;}',
    '.a2hs-label{display:inline-block;line-height:1;}',
    '.a2hs-overlay{position:fixed;inset:0;z-index:9999;display:flex;align-items:flex-end;justify-content:center;' +
      'padding:20px 16px calc(20px + env(safe-area-inset-bottom,0px));background:rgba(28,22,40,.42);' +
      '-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);}',
    '.a2hs-overlay[hidden]{display:none!important;}',
    '.a2hs-sheet{width:min(360px,100%);padding:20px 18px 16px;border-radius:22px;text-align:center;' +
      'background:var(--a2hs-sheet-bg,#FFFDF9);color:var(--a2hs-sheet-ink,#3F2F24);' +
      'box-shadow:0 24px 60px rgba(20,14,34,.28);font-family:inherit;box-sizing:border-box;}',
    '.a2hs-sheet:focus{outline:none;}',
    '.a2hs-sheet-title{margin:0 0 8px;font-size:15px;font-weight:800;letter-spacing:-0.01em;line-height:1.3;}',
    '.a2hs-sheet-msg{margin:0 0 16px;font-size:14.5px;font-weight:600;line-height:1.65;white-space:pre-line;word-break:keep-all;}',
    '.a2hs-sheet-close{display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:120px;' +
      'padding:0 22px;border-radius:999px;border:0;cursor:pointer;background:var(--a2hs-cta-bg,#5A473A);' +
      'color:var(--a2hs-cta-ink,#FFFFFF);font-family:inherit;font-size:14px;font-weight:800;line-height:1;' +
      '-webkit-tap-highlight-color:transparent;}',
    '.a2hs-sheet-close:focus-visible{outline:3px solid var(--a2hs-focus,rgba(120,95,170,.5));outline-offset:2px;}',
    'html.a2hs-sheet-open,html.a2hs-sheet-open body{overflow:hidden;}',
    '@media (min-width:600px){.a2hs-overlay{align-items:center;}}',
    '@media (prefers-reduced-motion:reduce){.a2hs-btn{transition:none;}}',
    '@media print{.a2hs-slot,.a2hs-overlay{display:none!important;}}'
  ].join('');

  var ICON_SVG =
    '<svg class="a2hs-ico" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
    '<rect x="6" y="2.5" width="12" height="19" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/>' +
    '<path d="M12 7v7M9 11.2l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<path d="M9.5 17.2h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
    '</svg>';

  var slots = [];
  var buttons = [];
  var lang = 'ko';
  var deferredPrompt = null;
  var installed = false;
  var sheetEls = null;
  var lastFocus = null;
  var keyHandler = null;

  function normalizeLang(value) {
    return String(value || '').toLowerCase().indexOf('en') === 0 ? 'en' : 'ko';
  }

  function text() { return TEXT[lang] || TEXT.ko; }

  function isStandalone() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.navigator.standalone === true) return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function isIOS() {
    var ua = (window.navigator && window.navigator.userAgent) || '';
    if (/iPad|iPhone|iPod/.test(ua)) return true;
    // iPadOS 13+ in desktop mode reports "Macintosh" with touch points
    return /Macintosh/.test(ua) && (window.navigator.maxTouchPoints || 0) > 1;
  }

  function injectCss() {
    if (document.getElementById('a2hs-style')) return;
    var style = document.createElement('style');
    style.id = 'a2hs-style';
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function buildSheet() {
    if (sheetEls) return sheetEls;
    var overlay = document.createElement('div');
    overlay.className = 'a2hs-overlay';
    overlay.setAttribute('data-a2hs-overlay', '');
    overlay.hidden = true;

    var sheet = document.createElement('div');
    sheet.className = 'a2hs-sheet';
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-labelledby', 'a2hs-sheet-title');
    sheet.setAttribute('aria-describedby', 'a2hs-sheet-msg');
    sheet.setAttribute('tabindex', '-1');

    var title = document.createElement('p');
    title.className = 'a2hs-sheet-title';
    title.id = 'a2hs-sheet-title';

    var msg = document.createElement('p');
    msg.className = 'a2hs-sheet-msg';
    msg.id = 'a2hs-sheet-msg';

    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'a2hs-sheet-close';
    close.addEventListener('click', closeSheet);

    sheet.appendChild(title);
    sheet.appendChild(msg);
    sheet.appendChild(close);
    overlay.appendChild(sheet);
    document.body.appendChild(overlay);

    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) closeSheet();
    });

    sheetEls = { overlay: overlay, sheet: sheet, title: title, msg: msg, close: close };
    return sheetEls;
  }

  function applyText() {
    var t = text();
    buttons.forEach(function (btn) {
      btn.setAttribute('aria-label', t.aria);
      btn.setAttribute('title', t.aria);
      var label = btn.querySelector('.a2hs-label');
      if (label) label.textContent = t.btn;
    });
    if (sheetEls) {
      sheetEls.title.textContent = t.title;
      sheetEls.close.textContent = t.close;
      var detail = (sheetEls.overlay.getAttribute('data-a2hs-kind') === 'ios') ? t.ios : t.fallback;
      sheetEls.msg.textContent = detail;
    }
  }

  function openSheet(kind) {
    var els = buildSheet();
    els.overlay.setAttribute('data-a2hs-kind', kind === 'ios' ? 'ios' : 'fallback');
    applyText();
    lastFocus = document.activeElement;
    els.overlay.hidden = false;
    document.documentElement.classList.add('a2hs-sheet-open');
    keyHandler = function (ev) {
      if (ev.key === 'Escape' || ev.key === 'Esc' || ev.keyCode === 27) {
        ev.preventDefault();
        closeSheet();
      }
    };
    document.addEventListener('keydown', keyHandler);
    window.setTimeout(function () { try { els.sheet.focus(); } catch (e) { /* ignore */ } }, 0);
  }

  function closeSheet() {
    if (!sheetEls || sheetEls.overlay.hidden) return;
    sheetEls.overlay.hidden = true;
    document.documentElement.classList.remove('a2hs-sheet-open');
    if (keyHandler) {
      document.removeEventListener('keydown', keyHandler);
      keyHandler = null;
    }
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus(); } catch (e) { /* ignore */ }
    }
    lastFocus = null;
  }

  function refresh() {
    var hide = isStandalone() || installed;
    slots.forEach(function (slot) { slot.hidden = hide; });
    buttons.forEach(function (btn) { btn.hidden = hide; });
  }

  function handleTap() {
    if (deferredPrompt) {
      var ev = deferredPrompt;
      deferredPrompt = null;
      try {
        var result = ev.prompt ? ev.prompt() : null;
        var after = (result && typeof result.then === 'function') ? result : (ev.userChoice || null);
        Promise.resolve(after).then(function (choice) {
          if (choice && choice.outcome === 'accepted') {
            installed = true;
            refresh();
          }
        }).catch(function () { /* ignore */ });
      } catch (e) {
        openSheet(isIOS() ? 'ios' : 'fallback');
      }
      return;
    }
    openSheet(isIOS() ? 'ios' : 'fallback');
  }

  function buildButton(slot) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'a2hs-btn';
    btn.setAttribute('data-a2hs-btn', '');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.innerHTML = ICON_SVG + '<span class="a2hs-label"></span>';
    btn.addEventListener('click', handleTap);
    slot.appendChild(btn);
    return btn;
  }

  function init() {
    injectCss();
    slots = Array.prototype.slice.call(document.querySelectorAll('[data-a2hs]'));
    var declared = '';
    slots.forEach(function (slot) { if (!declared && slot.getAttribute('data-a2hs-lang')) declared = slot.getAttribute('data-a2hs-lang'); });
    lang = normalizeLang(declared || document.documentElement.lang || 'ko');

    buttons = slots.map(buildButton);
    applyText();

    // Language change via <html lang> edits (e.g. i18n toggles that only set lang)
    try {
      if (window.MutationObserver) {
        new MutationObserver(function () {
          var l = normalizeLang(document.documentElement.lang || 'ko');
          if (l !== lang) { lang = l; applyText(); }
        }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
      }
    } catch (e) { /* ignore */ }

    window.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      deferredPrompt = ev;
    });
    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      installed = true;
      refresh();
    });

    try {
      var mq = window.matchMedia && window.matchMedia('(display-mode: standalone)');
      if (mq && mq.addEventListener) mq.addEventListener('change', refresh);
      else if (mq && mq.addListener) mq.addListener(refresh);
    } catch (e) { /* ignore */ }

    refresh();
  }

  window.A2HS = {
    __a2hs: true,
    setLang: function (value) { lang = normalizeLang(value); applyText(); return lang; },
    getLang: function () { return lang; },
    isStandalone: isStandalone,
    refresh: refresh,
    open: function () { openSheet(isIOS() ? 'ios' : 'fallback'); },
    close: closeSheet
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
