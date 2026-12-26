#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
baby-food-cube-tracker — 「홈 화면에 추가」(a2hs.js) 로컬 Playwright 검증

실행 (프로젝트 루트 기준):
    python3 tests/verify_a2hs.py

검증 항목:
  · a2hs.js가 projects/shared/a2hs.js 원본과 바이트 동일(sha256)
  · index.html: a2hs.js 로드 · [data-a2hs] placeholder 1개
  · 데스크톱 1280px: 버튼 1개만 노출 · 버튼 아래 상시 설명글 없음 · 라벨/aria · 터치 높이 ≥44
  · 모바일 390px: 가로 스크롤 0 · 버튼이 고정 요소에 가리지 않음(elementFromPoint)
  · iPhone UA: 버튼 탭 → 2줄 안내 시트(문구 정확 일치·실제 2줄) → 닫기 버튼/바깥 클릭/ESC 닫힘 · 포커스 복귀
  · display-mode: standalone 매치 · navigator.standalone=true 각각에서 버튼 자동 숨김
  · beforeinstallprompt 가로채기 → 탭 시 prompt() 호출 · accepted 수신 후 버튼 숨김

  · 콘솔 에러 0 · 페이지 예외 0 · 외부 요청 0
  · 결과: tests/report_a2hs.json
"""
import json
import os
import socket
import sys
import threading
import time
import hashlib
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WORKSPACE = os.path.dirname(os.path.dirname(ROOT))
REPORT_PATH = os.path.join(HERE, "report_a2hs.json")
SHARED = os.path.join(WORKSPACE, "projects", "shared", "a2hs.js")

BUNDLED_LIBS = "/workspace/.local/chromium-deps/root/usr/lib/x86_64-linux-gnu"
if os.path.isdir(BUNDLED_LIBS):
    cur = os.environ.get("LD_LIBRARY_PATH", "")
    if BUNDLED_LIBS not in cur:
        os.environ["LD_LIBRARY_PATH"] = BUNDLED_LIBS + (":" + cur if cur else "")

from playwright.sync_api import sync_playwright  # noqa: E402

PROJECT = "baby-food-cube-tracker"
LANG = "ko"
LABEL = "홈 화면에 추가"
IOS_MSG = "공유 버튼(□↑)을 누른 뒤\n'홈 화면에 추가'를 선택해 주세요."
FALLBACK_MSG = "브라우저 메뉴에서\n'홈 화면에 추가'를 선택해 주세요."
SHEET_TITLE = "홈 화면에 추가"
CLOSE = "닫기"
REGION = "footer"
HAS_LANG_TOGGLE = False
EXTRA_MODES = False

IOS_UA = ("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 "
          "(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1")
DESKTOP_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/131.0 Safari/537.36")

results = []
metrics = {}


def check(cid, name, cond, detail=""):
    ok = bool(cond)
    results.append({"id": cid, "name": name, "ok": ok, "detail": str(detail)[:600]})
    print(f"[{'PASS' if ok else 'FAIL'}] {cid} — {name}" + (f" :: {detail}" if detail and not ok else ""))
    return ok


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def start_server():
    handler = partial(Quiet, directory=ROOT)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{port}"


class Tracker:
    def __init__(self, base):
        self.base = base
        self.console_errors = []
        self.page_errors = []
        self.external = []
        self.failed = []

    def attach(self, page, label=""):
        def on_console(msg):
            if msg.type == "error":
                self.console_errors.append(f"{label}: {msg.text}")

        def on_pageerror(err):
            self.page_errors.append(f"{label}: {err}")

        def on_request(req):
            url = req.url
            if url.startswith("data:") or url.startswith("blob:"):
                return
            if not url.startswith(self.base):
                (self.external.append(f"{label}: {url}") if ("goatcounter" not in url and "gc.zgo.at" not in url) else None)

        def on_failed(req):
            if req.url.startswith("data:"):
                return
            self.failed.append(f"{label}: {req.url}")

        page.on("console", on_console)
        page.on("pageerror", on_pageerror)
        page.on("request", on_request)
        page.on("requestfailed", on_failed)


def doc_overflow(page):
    return page.evaluate("""() => ({doc: document.documentElement.scrollWidth, win: window.innerWidth})""")


def button_info(page):
    return page.evaluate("""() => {
        const slot = document.querySelector('[data-a2hs]');
        if (!slot) return null;
        const btn = slot.querySelector('.a2hs-btn');
        if (!btn) return {slot: true, btn: false};
        const cs = getComputedStyle(btn);
        const r = btn.getBoundingClientRect();
        const label = btn.querySelector('.a2hs-label');
        return {
            slot: true, btn: true,
            visible: !!(r.width > 0 && r.height > 0) && cs.display !== 'none' && cs.visibility !== 'hidden' && !slot.hidden && !btn.hidden,
            height: r.height, width: r.width,
            label: label ? label.textContent : '',
            aria: btn.getAttribute('aria-label') || '',
            slotText: slot.innerText.replace(/\\s+/g, ' ').trim(),
            inRegion: !!slot.closest('footer,header'),
            regionTag: slot.closest('footer,header') ? slot.closest('footer,header').tagName.toLowerCase() : '',
            count: document.querySelectorAll('[data-a2hs] .a2hs-btn').length,
            overflow: document.documentElement.scrollWidth <= window.innerWidth + 1
        };
    }""")


def hit_button(page):
    return page.evaluate("""() => {
        const btn = document.querySelector('[data-a2hs] .a2hs-btn');
        if (!btn) return {ok: false, why: 'no button'};
        btn.scrollIntoView({block: 'center', inline: 'center', behavior: 'instant'});
        const r = btn.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {ok: !!el && (el === btn || btn.contains(el)), hit: el ? (el.className || el.tagName) : null,
                top: Math.round(r.top), bottom: Math.round(r.bottom)};
    }""")


def sheet_state(page):
    return page.evaluate("""() => {
        const ov = document.querySelector('.a2hs-overlay');
        if (!ov) return {exists: false};
        const sh = ov.querySelector('.a2hs-sheet');
        const msg = ov.querySelector('.a2hs-sheet-msg');
        const title = ov.querySelector('.a2hs-sheet-title');
        const close = ov.querySelector('.a2hs-sheet-close');
        const r = sh ? sh.getBoundingClientRect() : null;
        const cs = msg ? getComputedStyle(msg) : null;
        return {
            exists: true, open: !ov.hidden, kind: ov.getAttribute('data-a2hs-kind'),
            msg: msg ? msg.textContent : '', title: title ? title.textContent : '',
            close: close ? close.textContent : '',
            lines: (msg && cs) ? Math.round(msg.getBoundingClientRect().height / parseFloat(cs.lineHeight)) : 0,
            whiteSpace: cs ? cs.whiteSpace : '',
            inViewport: !!r && r.top >= -1 && r.left >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
            overflow: document.documentElement.scrollWidth <= window.innerWidth + 1
        };
    }""")


def dispatch_bip(page, outcome="accepted"):
    return page.evaluate("""(outcome) => {
        window.__bipPrompted = 0;
        const ev = new Event('beforeinstallprompt');
        ev.prompt = function () { window.__bipPrompted++; };
        ev.userChoice = Promise.resolve({outcome: outcome});
        window.dispatchEvent(ev);
    }""", outcome)


STANDALONE_MEDIA_JS = """
(function () {
  var orig = window.matchMedia ? window.matchMedia.bind(window) : null;
  window.matchMedia = function (q) {
    if (String(q).indexOf('display-mode: standalone') !== -1) {
      return { matches: true, media: q, onchange: null,
        addEventListener: function () {}, removeEventListener: function () {},
        addListener: function () {}, removeListener: function () {}, dispatchEvent: function () { return false; } };
    }
    return orig ? orig(q) : { matches: false, media: q, onchange: null, addEventListener: function () {}, removeEventListener: function () {}, addListener: function () {}, removeListener: function () {}, dispatchEvent: function () { return false; } };
  };
})();
"""

NAV_STANDALONE_JS = """
try { Object.defineProperty(navigator, 'standalone', { get: function () { return true; } }); } catch (e) {}
"""


def main():
    html = open(os.path.join(ROOT, "index.html"), encoding="utf-8").read()
    a2hs_local = os.path.join(ROOT, "a2hs.js")
    h_local = hashlib.sha256(open(a2hs_local, "rb").read()).hexdigest()
    h_shared = hashlib.sha256(open(SHARED, "rb").read()).hexdigest()

    check("static.a2hs_exists", "a2hs.js 존재", os.path.isfile(a2hs_local) and os.path.getsize(a2hs_local) > 2000)
    check("static.shared_identical", "a2hs.js == projects/shared/a2hs.js (sha256)", h_local == h_shared, f"{h_local} vs {h_shared}")
    check("static.script_tag", "index.html에 <script src=\"a2hs.js\"> 포함", '<script src="a2hs.js"></script>' in html)
    check("static.placeholder_once", "index.html에 [data-a2hs] placeholder 1개", html.count("data-a2hs") == 1, html.count("data-a2hs"))

    httpd, base = start_server()
    url = base + "/index.html"
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()

            # ---------------- Desktop 1280 ----------------
            dctx = browser.new_context(viewport={"width": 1280, "height": 900}, user_agent=DESKTOP_UA)
            dpage = dctx.new_page()
            dt = Tracker(base)
            dt.attach(dpage, "desktop")
            dpage.goto(url, wait_until="load")
            dpage.wait_for_timeout(300)
            bi = button_info(dpage)
            metrics["desktop"] = bi
            check("d.single_button", "데스크톱: [data-a2hs] 버튼 정확히 1개 · 보임", bi and bi.get("visible") and bi.get("count") == 1, bi and bi.get("count"))
            check("d.label", f"데스크톱: 버튼 라벨 = '{LABEL}'", bi and bi.get("label") == LABEL, bi and bi.get("label"))
            check("d.aria", "데스크톱: aria-label에 라벨 포함", bi and LABEL in (bi.get("aria") or ""), bi and bi.get("aria"))
            check("d.no_desc_text", "데스크톱: 버튼 아래·주변 상시 설명글 없음 (slot 텍스트 = 라벨뿐)", bi and bi.get("slotText") == LABEL, bi and bi.get("slotText"))
            check("d.height", "데스크톱: 버튼 높이 ≥ 44px", bi and bi.get("height", 0) >= 44, bi and bi.get("height"))
            check("d.region", f"데스크톱: {REGION} 안에 배치", bi and bi.get("regionTag") == REGION, bi and bi.get("regionTag"))
            o = doc_overflow(dpage)
            check("d.overflow", "데스크톱: 가로 스크롤 없음 (1280px)", o["doc"] <= o["win"] + 1, o)
            h = hit_button(dpage)
            check("d.hit", "데스크톱: 버튼이 다른 요소에 가리지 않음", h["ok"], h)
            check("d.console_errors", "데스크톱: 콘솔 에러 0", not dt.console_errors, dt.console_errors[:3])
            check("d.page_errors", "데스크톱: 페이지 예외 0", not dt.page_errors, dt.page_errors[:3])
            check("d.external_requests", "데스크톱: 외부 네트워크 요청 0", not dt.external, dt.external[:3])
            check("d.failed_requests", "데스크톱: 실패한 리소스 요청 0", not dt.failed, dt.failed[:3])
            dctx.close()

            # ---------------- Mobile 390 (Android Chrome-like) ----------------
            mctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                       is_mobile=True, has_touch=True, locale="en-US" if LANG == "en" else "ko-KR",
                                       timezone_id="Asia/Seoul")
            mpage = mctx.new_page()
            mt = Tracker(base)
            mt.attach(mpage, "mobile")
            mpage.goto(url, wait_until="load")
            mpage.wait_for_timeout(300)
            mb = button_info(mpage)
            metrics["mobile"] = mb
            check("m.single_button", "모바일 390: 버튼 1개 · 보임", mb and mb.get("visible") and mb.get("count") == 1, mb)
            check("m.height", "모바일 390: 버튼 터치 높이 ≥ 44px", mb and mb.get("height", 0) >= 44, mb and mb.get("height"))
            check("m.overflow", "모바일 390: 가로 스크롤 없음", mb and mb.get("overflow"), doc_overflow(mpage))
            mh = hit_button(mpage)
            check("m.hit", "모바일 390: 버튼이 고정 탭바 등에 가리지 않음", mh["ok"], mh)
            check("m.console_errors", "모바일 390: 콘솔 에러 0", not mt.console_errors, mt.console_errors[:3])
            check("m.page_errors", "모바일 390: 페이지 예외 0", not mt.page_errors, mt.page_errors[:3])
            check("m.external_requests", "모바일 390: 외부 네트워크 요청 0", not mt.external, mt.external[:3])
            mctx.close()

            # ---------------- iPhone UA — iOS sheet ----------------
            ictx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                       is_mobile=True, has_touch=True, user_agent=IOS_UA,
                                       locale="en-US" if LANG == "en" else "ko-KR", timezone_id="Asia/Seoul")
            ipage = ictx.new_page()
            it = Tracker(base)
            it.attach(ipage, "ios")
            ipage.goto(url, wait_until="load")
            ipage.wait_for_timeout(300)
            check("i.button_visible", "iPhone: 버튼 보임", button_info(ipage).get("visible"))
            ipage.locator("[data-a2hs] .a2hs-btn").click()
            ipage.wait_for_timeout(200)
            st = sheet_state(ipage)
            metrics["ios_sheet"] = st
            check("i.sheet_open", "iPhone: 버튼 탭 시 안내 시트 열림", st.get("exists") and st.get("open"))
            check("i.sheet_kind", "iPhone: 시트 종류 = ios", st.get("kind") == "ios", st.get("kind"))
            check("i.sheet_msg", "iPhone: 2줄 안내 문구 정확 일치", st.get("msg") == IOS_MSG, repr(st.get("msg")))
            check("i.sheet_two_lines", "iPhone: 안내 문구가 실제 2줄로 표시 (white-space: pre-line)", st.get("lines") == 2 and st.get("whiteSpace") == "pre-line", st.get("lines"))
            check("i.sheet_title_close", f"iPhone: 시트 제목 '{SHEET_TITLE}' · 닫기 버튼 '{CLOSE}'", st.get("title") == SHEET_TITLE and st.get("close") == CLOSE, (st.get("title"), st.get("close")))
            check("i.sheet_viewport", "iPhone: 시트가 뷰포트 안 · 가로 넘침 없음", st.get("inViewport") and st.get("overflow"), st)
            ipage.locator(".a2hs-sheet-close").click()
            ipage.wait_for_timeout(150)
            check("i.close_btn", "iPhone: 닫기 버튼으로 닫힘", not sheet_state(ipage).get("open"))
            focused = ipage.evaluate("() => document.activeElement && document.activeElement.className")
            check("i.focus_restored", "iPhone: 닫힌 뒤 포커스가 버튼으로 복귀", "a2hs-btn" in (focused or ""), focused)

            ipage.locator("[data-a2hs] .a2hs-btn").click()
            ipage.wait_for_timeout(150)
            ipage.mouse.click(6, 6)
            ipage.wait_for_timeout(150)
            check("i.backdrop_close", "iPhone: 바깥(배경) 클릭으로 닫힘", not sheet_state(ipage).get("open"))

            ipage.locator("[data-a2hs] .a2hs-btn").click()
            ipage.wait_for_timeout(150)
            ipage.keyboard.press("Escape")
            ipage.wait_for_timeout(150)
            check("i.esc_close", "iPhone: ESC로 닫힘", not sheet_state(ipage).get("open"))

            # iOS sheet also works in English when the tool is English (static lang)
            check("i.console_errors", "iPhone: 콘솔 에러 0", not it.console_errors, it.console_errors[:3])
            check("i.page_errors", "iPhone: 페이지 예외 0", not it.page_errors, it.page_errors[:3])
            check("i.external_requests", "iPhone: 외부 네트워크 요청 0", not it.external, it.external[:3])
            ictx.close()

            # ---------------- standalone hidden (display-mode) ----------------
            sctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            sctx.add_init_script(STANDALONE_MEDIA_JS)
            spage = sctx.new_page()
            spage.goto(url, wait_until="load")
            spage.wait_for_timeout(250)
            sbi = button_info(spage)
            st_flag = spage.evaluate("() => window.A2HS && window.A2HS.isStandalone()")
            check("s.display_mode_hidden", "standalone 매치 시: A2HS.isStandalone()=true · 버튼 자동 숨김", st_flag is True and sbi.get("visible") is False, (st_flag, sbi))
            sctx.close()

            s2ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            s2ctx.add_init_script(NAV_STANDALONE_JS)
            s2page = s2ctx.new_page()
            s2page.goto(url, wait_until="load")
            s2page.wait_for_timeout(250)
            s2bi = button_info(s2page)
            s2_flag = s2page.evaluate("() => window.A2HS && window.A2HS.isStandalone()")
            check("s.navigator_standalone_hidden", "navigator.standalone=true 시: 버튼 자동 숨김", s2_flag is True and s2bi.get("visible") is False, (s2_flag, s2bi))
            s2ctx.close()

            # ---------------- beforeinstallprompt ----------------
            bctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
            bpage = bctx.new_page()
            bpage.goto(url, wait_until="load")
            bpage.wait_for_timeout(250)
            dispatch_bip(bpage, "accepted")
            bpage.locator("[data-a2hs] .a2hs-btn").click()
            bpage.wait_for_timeout(300)
            prompted = bpage.evaluate("() => window.__bipPrompted")
            bst = sheet_state(bpage)
            check("bip.prompt_called", "beforeinstallprompt: 버튼 탭 시 prompt() 호출", prompted == 1, prompted)
            check("bip.no_sheet", "beforeinstallprompt: prompt() 성공 시 안내 시트 안 열림", not (bst.get("exists") and bst.get("open")), bst)
            check("bip.hidden_after_accepted", "beforeinstallprompt: accepted 후 버튼 숨김(appinstalled 처리)", button_info(bpage).get("visible") is False, button_info(bpage))
            bctx.close()

            # ---------------- dismiss → fallback sheet (non-iOS, no prompt) ----------------
            fctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                       is_mobile=True, has_touch=True, user_agent=DESKTOP_UA,
                                       locale="en-US" if LANG == "en" else "ko-KR")
            fpage = fctx.new_page()
            ft = Tracker(base)
            ft.attach(fpage, "fallback")
            fpage.goto(url, wait_until="load")
            fpage.wait_for_timeout(250)
            fpage.locator("[data-a2hs] .a2hs-btn").click()
            fpage.wait_for_timeout(200)
            fst = sheet_state(fpage)
            check("f.fallback_open", "일반 브라우저(이벤트 없음): 짧은 안내 시트 표시", fst.get("exists") and fst.get("open") and fst.get("kind") == "fallback", fst)
            check("f.fallback_msg", "일반 브라우저: 2줄 안내 문구 정확 일치", fst.get("msg") == FALLBACK_MSG and fst.get("lines") == 2, (repr(fst.get("msg")), fst.get("lines")))
            fpage.locator(".a2hs-sheet-close").click()
            fpage.wait_for_timeout(150)
            check("f.fallback_close", "일반 브라우저: 닫기 버튼으로 닫힘", not sheet_state(fpage).get("open"))
            check("f.console_errors", "일반 브라우저: 콘솔 에러 0", not ft.console_errors, ft.console_errors[:3])
            fctx.close()

            # ---------------- project-specific extra checks ----------------
            if HAS_LANG_TOGGLE:
                tctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                           is_mobile=True, has_touch=True, user_agent=IOS_UA,
                                           locale="ko-KR", timezone_id="Asia/Seoul")
                tpage = tctx.new_page()
                tpage.goto(url, wait_until="load")
                tpage.wait_for_timeout(300)
                ko_label = button_info(tpage).get("label")
                tpage.locator("#lang-btn").click()
                tpage.wait_for_timeout(250)
                en_label = button_info(tpage).get("label")
                tpage.locator("[data-a2hs] .a2hs-btn").click()
                tpage.wait_for_timeout(200)
                en_sheet = sheet_state(tpage)
                tpage.locator(".a2hs-sheet-close").click()
                tpage.wait_for_timeout(150)
                tpage.locator("#lang-btn").click()
                tpage.wait_for_timeout(250)
                back_label = button_info(tpage).get("label")
                check("lang.ko_label", "하루숨: 기본(ko) 라벨 = '홈 화면에 추가'", ko_label == "홈 화면에 추가", ko_label)
                check("lang.en_label", "하루숨: EN 토글 후 라벨 = 'Add to Home Screen'", en_label == "Add to Home Screen", en_label)
                check("lang.en_sheet", "하루숨: EN 상태 시트 = 영어 2줄 문구", en_sheet.get("msg") == "Tap Share (□↑), then choose\n'Add to Home Screen'." and en_sheet.get("lines") == 2 and en_sheet.get("close") == "Close", en_sheet)
                check("lang.back_ko", "하루숨: 한국어로 되돌리면 라벨 복귀", back_label == "홈 화면에 추가", back_label)
                tctx.close()

            if EXTRA_MODES:
                xctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2,
                                           is_mobile=True, has_touch=True, locale="ko-KR", timezone_id="Asia/Seoul")
                xpage = xctx.new_page()
                xt = Tracker(base)
                xt.attach(xpage, "modes")
                xpage.goto(url, wait_until="load")
                xpage.wait_for_timeout(300)
                xpage.locator("#tab-sleep").click()
                xpage.wait_for_timeout(350)
                sleep_bi = button_info(xpage)
                sleep_ok = bool(sleep_bi.get("visible")) and sleep_bi.get("overflow")
                xpage.locator("#tab-clock").click()
                xpage.wait_for_timeout(350)
                clock_bi = button_info(xpage)
                clock_ok = bool(clock_bi.get("visible")) and clock_bi.get("overflow")
                check("x.sleep_mode_visible", "하루숨: 수면 모드에서도 버튼 보임 · 가로 넘침 없음", sleep_ok, sleep_bi)
                check("x.clock_mode_visible", "하루숨: 시계 모드에서도 버튼 보임 · 가로 넘침 없음", clock_ok, clock_bi)
                modes_report = xpage.evaluate("""() => ({doc: document.documentElement.scrollWidth, win: window.innerWidth})""")
                check("x.modes_overflow", "하루숨: 모드 전환 후에도 390px 가로 스크롤 0", modes_report["doc"] <= modes_report["win"] + 1, modes_report)
                check("x.console_errors", "하루숨: 모드 전환 콘솔 에러 0", not xt.console_errors, xt.console_errors[:3])
                xctx.close()

            browser.close()
    finally:
        httpd.shutdown()

    passed = sum(1 for r in results if r["ok"])
    out = {"tool": PROJECT, "date": time.strftime("%Y-%m-%d %H:%M:%S"), "passed": passed,
           "total": len(results), "failed": len(results) - passed, "results": results, "metrics": metrics}
    with open(REPORT_PATH, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, indent=2)
    print(f"\n== {passed}/{len(results)} passed ==")
    if passed != len(results):
        sys.exit(1)


if __name__ == "__main__":
    main()
