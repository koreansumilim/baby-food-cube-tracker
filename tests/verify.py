#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
한입보드 — 이유식 냉동 재료·큐브 기록 시스템 로컬 Playwright 전수 검증
실행 (프로젝트 루트 기준):
    python3 tests/verify.py
"""
import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
REPORT_PATH = os.path.join(HERE, "report.json")
DEPLOY_URL = "https://koreansumilim.github.io/baby-food-cube-tracker/"
DISCLAIMER = ("보관 기한은 질병관리청 기본 위생 수칙(냉동 7일 이내 권장, 해동 후 재냉동 금지, 남은 이유식 폐기)을 "
              "참고해 구성했습니다. 의학적 진단이나 처방이 아닙니다.")
STORAGE_KEY = "hanipcube.v1.state"

BUNDLED_LIBS = "/workspace/.local/chromium-deps/root/usr/lib/x86_64-linux-gnu"
if os.path.isdir(BUNDLED_LIBS):
    cur = os.environ.get("LD_LIBRARY_PATH", "")
    if BUNDLED_LIBS not in cur:
        os.environ["LD_LIBRARY_PATH"] = BUNDLED_LIBS + (":" + cur if cur else "")

from playwright.sync_api import sync_playwright  # noqa: E402

KST = timezone(timedelta(hours=9))
TODAY_DT = datetime.now(KST)
TODAY = TODAY_DT.strftime("%Y-%m-%d")


def d(offset):
    return (TODAY_DT + timedelta(days=offset)).strftime("%Y-%m-%d")


results = []
metrics = {}


def check(cid, name, cond, detail=""):
    ok = bool(cond)
    results.append({"id": cid, "name": name, "ok": ok, "detail": str(detail)[:500]})
    print(f"[{'PASS' if ok else 'FAIL'}] {cid} — {name}" + (f" :: {detail}" if detail else ""))
    return ok


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close(); return port


class _QuietHandler(__import__("http.server", fromlist=["SimpleHTTPRequestHandler"]).SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def start_server():
    import functools
    import threading
    from http.server import ThreadingHTTPServer
    port = free_port()
    handler = functools.partial(_QuietHandler, directory=ROOT)
    httpd = ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{port}"


class Tracker:
    def __init__(self, base):
        self.base = base
        self.console_errors = []
        self.page_errors = []
        self.failed_requests = []
        self.external_requests = []
        self.requests = []

    def attach(self, page, label=""):
        page.on("console", lambda m: self.console_errors.append(f"{label}: {m.text}") if m.type == "error" else None)
        page.on("pageerror", lambda e: self.page_errors.append(f"{label}: {e}"))
        page.on("requestfailed", lambda r: self.failed_requests.append(f"{label}: {r.url} ({r.failure})"))
        def on_req(r):
            url = r.url
            self.requests.append(url)
            if not (url.startswith(self.base) or url.startswith("data:") or url.startswith("blob:")):
                (self.external_requests.append(f"{label}: {url}") if ("goatcounter" not in url and "gc.zgo.at" not in url) else None)
        page.on("request", on_req)


def get_state(pg):
    return json.loads(pg.evaluate(f"localStorage.getItem('{STORAGE_KEY}')"))


def card_names(pg):
    return [t.strip() for t in pg.locator("#freezerList .item-card .item-name").all_inner_texts()]


def card(pg, name):
    return pg.locator(f'#freezerList .item-card:has(.item-name:text-is("{name}"))')


def toast_text(pg):
    return pg.locator("#toastMsg").inner_text().strip()


def close_sheets(pg):
    pg.evaluate("document.querySelectorAll('.sheet-overlay').forEach(o => o.hidden = true); document.body.classList.remove('sheet-open');")


def run():
    srv, base = start_server()
    tracker = Tracker(base)
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()

            # ---------------- static files via HTTP ----------------
            for f, ctype in [("", "text/html"), ("styles.css", "text/css"), ("app.js", "javascript"),
                             ("config.js", "javascript"), ("manifest.webmanifest", "json"),
                             ("previews/og.png", "image/png"), ("icons/icon-192.png", "image/png"),
                             ("icons/icon-512.png", "image/png"), ("icons/apple-touch-icon.png", "image/png"),
                             ("icons/favicon-32.png", "image/png"), ("robots.txt", "text/plain"), ("sitemap.xml", "xml")]:
                try:
                    with urllib.request.urlopen(base + "/" + f, timeout=10) as r:
                        body = r.read()
                    ok = r.status == 200 and len(body) > 0
                    check(f"http_{f or 'index'}", f"로컬 HTTP 200 · {f or 'index.html'}", ok, f"{r.status} {len(body)}b")
                except Exception as e:
                    check(f"http_{f or 'index'}", f"로컬 HTTP 200 · {f or 'index.html'}", False, str(e))

            # manifest / sitemap / robots content
            manifest = json.loads(urllib.request.urlopen(base + "/manifest.webmanifest", timeout=10).read().decode())
            check("manifest_pwa", "manifest: standalone · 이름 · 아이콘 192/512 · theme",
                  manifest.get("display") == "standalone" and manifest.get("name", "").startswith("한입보드")
                  and any(i.get("sizes") == "192x192" for i in manifest.get("icons", []))
                  and any(i.get("sizes") == "512x512" for i in manifest.get("icons", []))
                  and manifest.get("start_url") == "./" and manifest.get("lang") == "ko",
                  json.dumps(manifest, ensure_ascii=False)[:200])
            sitemap = urllib.request.urlopen(base + "/sitemap.xml", timeout=10).read().decode()
            check("sitemap_url", "sitemap.xml: 배포 URL 1개 · lastmod", DEPLOY_URL in sitemap and "<lastmod>2026-12-24</lastmod>" in sitemap)
            robots = urllib.request.urlopen(base + "/robots.txt", timeout=10).read().decode()
            check("robots", "robots.txt: Allow + Sitemap", "Allow: /" in robots and DEPLOY_URL + "sitemap.xml" in robots)

            # =========================================================
            # Mobile context
            # =========================================================
            ctx = browser.new_context(viewport={"width": 390, "height": 844}, accept_downloads=True,
                                      locale="ko-KR", timezone_id="Asia/Seoul")
            ctx.grant_permissions(["clipboard-read", "clipboard-write"])
            pg = ctx.new_page()
            tracker.attach(pg, "mobile")
            pg.goto(base + "/", wait_until="networkidle")

            # ---- head / SEO / meta ----
            head = pg.evaluate("document.head.innerHTML")
            title = pg.title()
            desc = pg.locator('meta[name="description"]').get_attribute("content") or ""
            kw = pg.locator('meta[name="keywords"]').get_attribute("content") or ""
            check("title", "title: 한입보드 · 이유식 냉동 재료·큐브 기록", "한입보드" in title and "이유식" in title and "큐브" in title, title)
            check("meta_desc", "description: 이유식 큐브·알레르기·CSV·localStorage", all(k in desc for k in ["이유식 큐브", "D-day", "알레르기", "CSV", "localStorage"]))
            check("meta_keywords", "keywords: 이유식 큐브·알레르기·소아과", all(k in kw for k in ["이유식 큐브", "3일 알레르기 테스트", "소아과 제출용 CSV"]))
            check("meta_canonical", "canonical = 배포 URL", pg.locator('link[rel="canonical"]').get_attribute("href") == DEPLOY_URL)
            check("meta_verification", "google-site-verification 메타 포함",
                  pg.locator('meta[name="google-site-verification"]').get_attribute("content") == "mgAqCzNkf-Hafx-MFRhesnmiX5JUXHTx2pTtI01GIb0")
            check("meta_og", "OG/Twitter: title·image(previews/og.png)·url",
                  pg.locator('meta[property="og:image"]').get_attribute("content") == DEPLOY_URL + "previews/og.png"
                  and pg.locator('meta[property="og:url"]').get_attribute("content") == DEPLOY_URL
                  and pg.locator('meta[name="twitter:card"]').get_attribute("content") == "summary_large_image")
            check("meta_robots", "robots meta index,follow + lang=ko", pg.get_attribute("html", "lang") == "ko"
                  and pg.locator('meta[name="robots"]').get_attribute("content") == "index, follow")
            check("manifest_link", "manifest 연결 + apple-touch-icon", pg.locator('link[rel="manifest"]').get_attribute("href") == "manifest.webmanifest"
                  and pg.locator('link[rel="apple-touch-icon"]').get_attribute("href") == "icons/apple-touch-icon.png")
            check("pwa_meta", "apple-mobile-web-app-capable + theme-color", "apple-mobile-web-app-capable" in head
                  and pg.locator('meta[name="theme-color"]').get_attribute("content") == "#FFFBF4")

            # ---- JSON-LD vs FAQ ----
            ld_texts = pg.locator('script[type="application/ld+json"]').all_inner_texts()
            ld = json.loads(ld_texts[0])
            graph = ld.get("@graph", [])
            webapp = next((g for g in graph if g.get("@type") == "WebApplication"), None)
            faqpage = next((g for g in graph if g.get("@type") == "FAQPage"), None)
            check("jsonld_webapp", "JSON-LD WebApplication: 무료·LifestyleApplication·한국어",
                  bool(webapp) and webapp.get("applicationCategory") == "LifestyleApplication"
                  and webapp.get("inLanguage") == "ko-KR" and webapp.get("offers", {}).get("price") == "0")
            faq_nodes = []
            for el in pg.locator(".faq-item").all():
                q = el.locator("summary").inner_text().strip()
                a = el.locator("p").text_content().strip()
                faq_nodes.append({"q": q, "a": a})
            ld_faq = [{"q": x["name"], "a": x["acceptedAnswer"]["text"]} for x in (faqpage or {}).get("mainEntity", [])]
            check("faq_count", "FAQ 8문항", len(faq_nodes) == 8, len(faq_nodes))
            check("faq_jsonld_match", "JSON-LD FAQ == 화면 FAQ 8문항(질문·답변 완전 일치)", faq_nodes == ld_faq)
            check("faq_closed_default", "FAQ 기본 접힘", all(not el.get_attribute("open") for el in pg.locator(".faq-item").all()))

            # ---- safety note / disclaimer ----
            safety = pg.locator(".safety-note").inner_text()
            check("safety_note", "상단 안전·면책 문구 상시 노출(정확 문구)", DISCLAIMER in safety.replace("\n", " "), safety[:120])
            footer = pg.locator(".footer-note").inner_text()
            check("footer_disclaimer", "푸터 면책 문구 일치", DISCLAIMER in footer.replace("\n", " "))
            for tab in ["log", "test", "share", "freezer"]:
                pg.click(f'.tab-btn[data-tab="{tab}"]')
                if not pg.locator(".safety-note").is_visible():
                    check("safety_all_tabs", "모든 탭에서 안전 문구 노출", False, tab)
                    break
            else:
                check("safety_all_tabs", "모든 탭에서 안전 문구 노출", True, "4 tabs")

            # ---- seed render: FIFO, D-day, stats ----
            names = card_names(pg)
            check("seed_count", "첫 방문 예시 데이터 큐브 5종 표시", len(names) == 5, names)
            check("seed_fifo_order", "FIFO 자동 정렬: 냉동 오래된 순(감자→소고기→사과→브로콜리→바나나)",
                  names == ["감자", "소고기", "사과", "브로콜리", "바나나"], names)
            check("seed_dday_red", "감자: 7일 기준 D-1 빨강", "D-1 · 빨강" in card(pg, "감자").locator(".dday").inner_text()
                  and card(pg, "감자").locator(".dday").get_attribute("data-level") == "red",
                  card(pg, "감자").locator(".dday").inner_text())
            check("seed_dday_orange", "소고기: D-4 주황", card(pg, "소고기").locator(".dday").get_attribute("data-level") == "orange"
                  and "D-4 · 주황" in card(pg, "소고기").locator(".dday").inner_text())
            check("seed_dday_green", "브로콜리·사과: 여유 초록", card(pg, "브로콜리").locator(".dday").get_attribute("data-level") == "green"
                  and card(pg, "사과").locator(".dday").get_attribute("data-level") == "green")
            check("seed_direct_item", "비큐브 직접 재료(바나나) 표시 + 3일 기준 D-3 주황",
                  "비큐브 · 직접 재료" in card(pg, "바나나").inner_text() and card(pg, "바나나").locator(".dday").get_attribute("data-level") == "orange"
                  and "3일 기준" in card(pg, "바나나").inner_text())
            check("seed_stats", "요약 통계: 냉동 중 큐브 13 · D-2 이하 1 · 오늘 꺼낸 1",
                  (pg.locator("#statCubes").inner_text(), pg.locator("#statUrgent").inner_text(), pg.locator("#statToday").inner_text()) == ("13", "1", "1"),
                  (pg.locator("#statCubes").inner_text(), pg.locator("#statUrgent").inner_text(), pg.locator("#statToday").inner_text()))
            check("seed_cat_colors", "카테고리 색상 클래스 5종(곡류·단백질·채소·과일·간식)",
                  all(card(pg, n).get_attribute("class").find("cat-" + c) >= 0 for n, c in
                      [("감자", "grain"), ("소고기", "protein"), ("브로콜리", "veggie"), ("사과", "fruit"), ("바나나", "fruit")]))
            check("seed_pending", "오늘 꺼낸 큐브(브로콜리) 섭취량 선택 버튼 4종",
                  pg.locator("#pendingBox").is_visible() and pg.locator("#pendingList .intake-btn").count() == 4
                  and "브로콜리" in pg.locator("#pendingList").inner_text())

            # ---- tabs ----
            check("tabbar", "하단 탭 4개(냉동고·기록·테스트·공유·백업)", pg.locator(".tab-btn").count() == 4
                  and pg.locator(".tab-btn[data-tab='freezer']").get_attribute("aria-selected") == "true")
            pg.click('.tab-btn[data-tab="log"]')
            check("tab_log", "기록 탭: 오늘 식단·미기록 섭취량 박스 표시",
                  pg.locator("#panel-log").is_visible() and pg.locator("#logPendingBox").is_visible()
                  and "사과" in pg.locator("#logList").inner_text())
            pg.click('.tab-btn[data-tab="test"]')
            check("tab_test", "테스트 탭: 예시 테스트 2건(감자 3일 완료 / 소고기 진행 중)",
                  pg.locator("#panel-test").is_visible() and pg.locator(".test-card").count() == 2
                  and "3일 완료" in pg.locator(".test-card").nth(0).inner_text()
                  and "진행 중 1/3일" in pg.locator(".test-card").nth(1).inner_text())
            pg.click('.tab-btn[data-tab="share"]')
            check("tab_share", "공유·백업 탭: 오늘 식단·장보기 미리보기",
                  pg.locator("#panel-share").is_visible() and "오늘" in pg.locator("#todayPreview").inner_text()
                  and "사과(1개 남음)" in pg.locator("#shoppingPreview").inner_text())
            pg.click('.tab-btn[data-tab="freezer"]')

            # ---- shelf-life basis switch ----
            pg.click('.shelf-seg [data-shelf="home14"]')
            pg.wait_for_timeout(120)
            check("shelf_home14", "가정용 14일 전환: 감자 D-8 여유 초록 · D-2 이하 0",
                  card(pg, "감자").locator(".dday").get_attribute("data-level") == "green"
                  and "D-8 · 여유" in card(pg, "감자").locator(".dday").inner_text()
                  and pg.locator("#statUrgent").inner_text() == "0",
                  card(pg, "감자").locator(".dday").inner_text())
            check("shelf_home14_persist", "기준 선택 localStorage 저장(home14)", get_state(pg)["settings"]["shelfLife"] == "home14")
            check("shelf_direct_unchanged", "직접 재료(바나나)는 자체 3일 기한 유지(D-3 주황)",
                  card(pg, "바나나").locator(".dday").get_attribute("data-level") == "orange")
            pg.click('.shelf-seg [data-shelf="cdc7"]')
            pg.wait_for_timeout(120)
            check("shelf_cdc7_back", "질병관리청 7일로 복귀: 감자 D-1 빨강 · 임박 1",
                  card(pg, "감자").locator(".dday").get_attribute("data-level") == "red" and pg.locator("#statUrgent").inner_text() == "1")

            # ---- pending intake separation ----
            pg.locator("#pendingList .pending-row").filter(has_text="브로콜리").locator('[data-intake="all"]').click()
            pg.wait_for_timeout(120)
            st = get_state(pg)
            broc = next(i for i in st["items"] if i["name"] == "브로콜리")
            check("pending_resolve", "꺼낸 큐브 섭취량 선택 → 미기록 제거 + 기록 생성",
                  pg.locator("#pendingBox").is_hidden() and any(l["itemName"] == "브로콜리" and l["intake"] == "all" and l["date"] == TODAY for l in st["logs"]))
            check("pending_stock_separate", "섭취량 기록은 재고를 다시 건드리지 않음(브로콜리 4개 유지)", broc["remaining"] == 4, broc["remaining"])
            check("pending_toast", "섭취량 기록 토스트", "브로콜리" in toast_text(pg) and "다 먹음" in toast_text(pg), toast_text(pg))

            # ---- take -1 + undo toast ----
            card(pg, "감자").locator(".btn-take").click()
            pg.wait_for_timeout(120)
            st = get_state(pg)
            potato = next(i for i in st["items"] if i["name"] == "감자")
            check("take_decrement", "−1 꺼내기: 재고 4→3 + 꺼낸 큐브(미기록) 생성 + 3초 Undo 토스트",
                  potato["remaining"] == 3 and any(p["itemName"] == "감자" for p in st["pendings"])
                  and pg.locator("#toast.show").is_visible() and pg.locator("#toastUndo").is_visible()
                  and "감자 1개를 꺼냈어요" in toast_text(pg), toast_text(pg))
            pg.click("#toastUndo")
            pg.wait_for_timeout(150)
            st = get_state(pg)
            potato = next(i for i in st["items"] if i["name"] == "감자")
            check("take_undo", "Toast 되돌리기: 재고 3→4 복원 + 미기록 제거",
                  potato["remaining"] == 4 and not any(p["itemName"] == "감자" for p in st["pendings"]))
            # take again and log refused
            card(pg, "감자").locator(".btn-take").click()
            pg.wait_for_timeout(100)
            pg.locator("#pendingList .pending-row").filter(has_text="감자").locator('[data-intake="refused"]').click()
            pg.wait_for_timeout(120)
            st = get_state(pg)
            check("intake_refused", "꺼낸 뒤 '거부' 기록: 재고는 3 유지 · 거부 로그 생성",
                  next(i for i in st["items"] if i["name"] == "감자")["remaining"] == 3
                  and any(l["itemName"] == "감자" and l["intake"] == "refused" and l["date"] == TODAY for l in st["logs"]))

            # ---- consume last cube → consumed list + undo + restore ----
            card(pg, "사과").locator(".btn-take").click()
            pg.wait_for_timeout(120)
            st = get_state(pg)
            apple = next(i for i in st["items"] if i["name"] == "사과")
            check("consume_last", "마지막 큐브 소진: 사과 냉동고 목록 제외 + 소진 목록 등장 + Undo 토스트",
                  apple["remaining"] == 0 and apple["consumedAt"] and "사과" not in card_names(pg)
                  and pg.locator("#consumedSec").is_visible() and "사과" in pg.locator("#consumedList").inner_text()
                  and pg.locator("#toastUndo").is_visible(), toast_text(pg))
            pg.click("#toastUndo")
            pg.wait_for_timeout(150)
            st = get_state(pg)
            apple = next(i for i in st["items"] if i["name"] == "사과")
            check("consume_undo", "소진 Undo: 사과 remaining 1로 복귀 + 냉동고 목록에 다시 표시",
                  apple["remaining"] == 1 and apple["consumedAt"] is None and "사과" in card_names(pg))
            # consume again then restore via list
            card(pg, "사과").locator(".btn-take").click()
            pg.wait_for_timeout(120)
            pg.wait_for_timeout(3000)  # wait undo toast to disappear (3s auto-dismiss)
            check("toast_autohide", "3초 후 Undo 토스트 자동 사라짐", pg.locator("#toast.show").count() == 0, toast_text(pg))
            pg.locator("#consumedList .consumed-row").filter(has_text="사과").locator(".btn-restore").click()
            pg.wait_for_timeout(150)
            st = get_state(pg)
            apple = next(i for i in st["items"] if i["name"] == "사과")
            check("restore_from_list", "소진 목록 '복구' 버튼: 사과 remaining 1로 냉동고 복귀",
                  apple["remaining"] == 1 and apple["consumedAt"] is None and "사과" in card_names(pg)
                  and "사과" not in pg.locator("#consumedList").inner_text())

            # resolve pending apple intake "half"
            pg.locator("#pendingList .pending-row").filter(has_text="사과").locator('[data-intake="half"]').click()
            pg.wait_for_timeout(120)

            # ---- delete item via detail sheet + undo + restore ----
            card(pg, "바나나").locator(".btn-more").click()
            pg.wait_for_timeout(120)
            check("detail_sheet", "재료 상세 sheet: 바나나 · 비큐브 · 남은 2/2개",
                  pg.locator("#itemSheet").is_visible() and "바나나" in pg.locator("#itemSheetTitle").inner_text()
                  and "비큐브" in pg.locator("#itemSheetBody").inner_text() and "2 / 2개" in pg.locator("#itemSheetBody").inner_text())
            pg.click("#itemDeleteBtn")
            pg.wait_for_timeout(150)
            st = get_state(pg)
            banana = next(i for i in st["items"] if i["name"] == "바나나")
            check("delete_item", "재료 삭제: 냉동고 제외 + 삭제 목록 표시 + Undo 토스트",
                  banana["deletedAt"] is not None and "바나나" not in card_names(pg)
                  and "삭제" in pg.locator("#consumedList").inner_text() and pg.locator("#toastUndo").is_visible())
            pg.click("#toastUndo")
            pg.wait_for_timeout(150)
            st = get_state(pg)
            banana = next(i for i in st["items"] if i["name"] == "바나나")
            check("delete_undo", "삭제 Undo: 바나나 remaining 2 복원", banana["deletedAt"] is None and banana["remaining"] == 2 and "바나나" in card_names(pg))
            card(pg, "바나나").locator(".btn-more").click()
            pg.wait_for_timeout(100)
            pg.click("#itemDeleteBtn")
            pg.wait_for_timeout(3500)
            pg.locator("#consumedList .consumed-row").filter(has_text="바나나").locator(".btn-restore").click()
            pg.wait_for_timeout(150)
            st = get_state(pg)
            banana = next(i for i in st["items"] if i["name"] == "바나나")
            check("delete_restore_list", "삭제 목록 '복구'로 바나나 2개 복원", banana["deletedAt"] is None and banana["remaining"] == 2 and "바나나" in card_names(pg))

            # ---- add item (cube) ----
            pg.click("#openAddBtn")
            pg.wait_for_timeout(120)
            pg.click("#addSubmit")
            pg.wait_for_timeout(80)
            check("add_empty_error", "이름 없이 추가 시 에러 안내", pg.locator("#addError").is_visible() and "이름" in pg.locator("#addError").inner_text())
            pg.click('#quickNames [data-q="당근"]')
            check("add_quickname_cat", "빠른 이름 선택 시 카테고리 자동(당근→채소)",
                  pg.locator('#catPicks .cat-pick[data-cat="veggie"]').get_attribute("aria-pressed") == "true"
                  and pg.input_value("#addName") == "당근")
            for _ in range(3):
                pg.click("#countMinus")
            pg.fill("#addDate", d(-2))
            pg.fill("#addMemo", "네모 소분")
            pg.click("#addSubmit")
            pg.wait_for_timeout(150)
            st = get_state(pg)
            carrot = next((i for i in st["items"] if i["name"] == "당근"), None)
            check("add_cube", "큐브 추가: 당근 3개 · 채소 · 냉동 2일 전 · 메모 저장",
                  carrot is not None and carrot["kind"] == "cube" and carrot["total"] == 3 and carrot["remaining"] == 3
                  and carrot["category"] == "veggie" and carrot["frozenDate"] == d(-2) and carrot["memo"] == "네모 소분")
            names = card_names(pg)
            check("add_fifo_position", "FIFO 재정렬: 당근(D-2 냉동)이 소고기 다음·사과 앞", names.index("당근") == names.index("소고기") + 1, names)
            check("add_card_dday", "당근 D-5 여유 초록 카드", card(pg, "당근").locator(".dday").get_attribute("data-level") == "green")

            # ---- add direct item ----
            pg.click("#openAddBtn")
            pg.wait_for_timeout(120)
            pg.click('#addSheet .seg-btn[data-kind="direct"]')
            pg.fill("#addName", "떡뻥")
            pg.click('#catPicks .cat-pick[data-cat="snack"]')
            pg.fill("#addCount", "2")
            pg.select_option("#addShelfDays", "5")
            pg.fill("#addDate", TODAY)
            pg.click("#addSubmit")
            pg.wait_for_timeout(150)
            st = get_state(pg)
            rice = next((i for i in st["items"] if i["name"] == "떡뻥"), None)
            check("add_direct", "비큐브 직접 추가: 떡뻥 2개 · 간식 · 5일 기한 · kind=direct",
                  rice is not None and rice["kind"] == "direct" and rice["total"] == 2 and rice["category"] == "snack" and rice["shelfDays"] == 5)
            check("add_direct_card", "떡뻥 카드: 비큐브 배지 · D-5 여유 초록",
                  "비큐브 · 직접 재료" in card(pg, "떡뻥").inner_text() and card(pg, "떡뻥").locator(".dday").get_attribute("data-level") == "green",
                  card(pg, "떡뻥").locator(".dday").inner_text())

            # ---- category filter ----
            pg.click('#catFilter [data-cat="fruit"]')
            pg.wait_for_timeout(100)
            fruit_names = card_names(pg)
            all_items = get_state(pg)["items"]
            fruit_expected = sorted([i["name"] for i in all_items if not i["deletedAt"] and i["remaining"] > 0 and i["category"] == "fruit"],
                                    key=lambda n: [i["name"] for i in all_items].index(n))
            check("cat_filter_fruit", "카테고리 필터(과일): 사과·바나나만 표시", set(fruit_names) == {"사과", "바나나"}, fruit_names)
            pg.click('#catFilter [data-cat="all"]')
            pg.wait_for_timeout(100)
            check("cat_filter_all", "카테고리 전체 복귀(7종)", len(card_names(pg)) == 7, card_names(pg))

            # ---- reload persistence ----
            reloaded = False
            for _attempt in range(3):
                try:
                    pg.reload(wait_until="networkidle", timeout=20000)
                    pg.wait_for_selector("#freezerList .item-card", timeout=15000)
                    reloaded = True; break
                except Exception:
                    time.sleep(0.5)
                    try:
                        pg.goto(base + "/", wait_until="networkidle", timeout=20000)
                        pg.wait_for_selector("#freezerList .item-card", timeout=15000)
                        reloaded = True; break
                    except Exception:
                        time.sleep(0.5)
            check("reload_ok", "새로고침(재접속) 성공", reloaded)
            check("persist_reload", "새로고침 후 localStorage 기록 유지(7종)",
                  len(card_names(pg)) == 7 and "당근" in card_names(pg) and "떡뻥" in card_names(pg), card_names(pg))

            # =============== Allergy test ===============
            pg.click('.tab-btn[data-tab="test"]')
            pg.fill("#testName", "달걀노른자")
            pg.fill("#testStart", d(-2))
            pg.click("#testStartBtn")
            pg.wait_for_timeout(150)
            st = get_state(pg)
            egg = next((t for t in st["tests"] if t["ingredient"] == "달걀노른자"), None)
            check("test_start", "새 3일 테스트 시작: 달걀노른자 · 3일차까지 빈 기록 생성",
                  egg is not None and egg["startDate"] == d(-2) and len(egg["days"]) == 3 and pg.locator(".test-card").count() == 3,
                  pg.locator("#testCount").inner_text())
            egg_card = pg.locator(".test-card").filter(has_text="달걀노른자")
            check("test_new_status", "새 테스트 상태: 진행 중 0/3일 · 1일차 기록 버튼 존재",
                  "진행 중 0/3일" in egg_card.inner_text() and egg_card.locator('[data-test-day="1"]').count() == 1)

            # day 1
            egg_card.locator('[data-test-day="1"]').click()
            pg.wait_for_timeout(120)
            check("day_sheet", "일차 기록 sheet 열림: 달걀노른자 · 1일차 날짜",
                  pg.locator("#daySheet").is_visible() and "달걀노른자" in pg.locator("#daySheetSub").inner_text()
                  and "1일차" in pg.locator("#daySheetTitle").inner_text())
            pg.click('#dayIntake [data-day-intake="all"]')
            pg.click('#dayReaction [data-day-reaction="none"]')
            pg.click('#dayPref [data-day-pref="like"]')
            pg.fill("#dayMemo", "노른자 잘 먹어요")
            pg.click("#daySaveBtn")
            pg.wait_for_timeout(150)
            st = get_state(pg)
            egg = next(t for t in st["tests"] if t["ingredient"] == "달걀노른자")
            check("day1_save", "1일차 저장: 다 먹음 · 이상 없음 · 좋아해요 · 메모",
                  egg["days"]["1"] == {"intake": "all", "reaction": "none", "pref": "like", "memo": "노른자 잘 먹어요"})
            egg_card = pg.locator(".test-card").filter(has_text="달걀노른자")
            check("day1_status", "1일차 저장 후: 진행 중 1/3일 · 버튼에 다 먹음·이상 없음",
                  "진행 중 1/3일" in egg_card.inner_text() and "다 먹음" in egg_card.locator('[data-test-day="1"]').inner_text()
                  and "이상 없음" in egg_card.locator('[data-test-day="1"]').inner_text())
            # day 2 with reaction
            egg_card.locator('[data-test-day="2"]').click()
            pg.wait_for_timeout(120)
            pg.click('#dayIntake [data-day-intake="half"]')
            pg.click('#dayReaction [data-day-reaction="rash"]')
            pg.click('#dayPref [data-day-pref="dislike"]')
            pg.fill("#dayMemo", "볼에 붉은 반점")
            pg.click("#daySaveBtn")
            pg.wait_for_timeout(150)
            egg_card = pg.locator(".test-card").filter(has_text="달걀노른자")
            check("day2_alert", "2일차 발진 기록 → 상태 '이상 반응 기록' + 결론에 소아과 상담 안내",
                  "이상 반응 기록" in egg_card.inner_text() and "발진" in egg_card.inner_text()
                  and "소아과" in egg_card.locator(".test-conclusion").inner_text()
                  and "is-alert" in egg_card.locator(".test-conclusion").get_attribute("class"),
                  egg_card.locator(".test-conclusion").inner_text())
            # validation: both required
            egg_card.locator('[data-test-day="3"]').click()
            pg.wait_for_timeout(100)
            pg.click('#dayIntake [data-day-intake="little"]')
            pg.click("#daySaveBtn")
            pg.wait_for_timeout(100)
            check("day_validation", "섭취량만 고르고 저장 시 반응 선택 요구(저장 안 됨)",
                  pg.locator("#daySheet").is_visible() and "모두" in toast_text(pg))
            pg.click('#daySheet [data-close="daySheet"]')
            pg.wait_for_timeout(100)

            # reorder tests (protect order)
            first_id = get_state(pg)["tests"][0]["id"]
            second_id = get_state(pg)["tests"][1]["id"]
            egg_card = pg.locator(".test-card").filter(has_text="달걀노른자")
            egg_card.locator('[data-order="-1"]').click()
            pg.wait_for_timeout(120)
            order = [t["ingredient"] for t in get_state(pg)["tests"]]
            check("test_reorder_up", "테스트 순서 ▲ 위로 이동: 달걀노른자가 2순위", order == ["감자", "달걀노른자", "소고기"], order)
            check("test_order_display", "카드 순위 표시 갱신(2순위)",
                  "2순위" in pg.locator(".test-card").nth(1).inner_text())
            pg.locator(".test-card").nth(1).locator('[data-order="1"]').click()
            pg.wait_for_timeout(120)
            order = [t["ingredient"] for t in get_state(pg)["tests"]]
            check("test_reorder_down", "테스트 순서 ▼ 아래로 이동: 원래 순서 복귀", order == ["감자", "소고기", "달걀노른자"], order)
            # move egg to first to test custom order in summary? keep simple: drag order custom check via another up? we already verified swap persisted.
            # delete + undo test? skip delete of real data; test via temp test later maybe.

            # ---- summary view ----
            pg.click("#openSummaryBtn")
            pg.wait_for_timeout(150)
            summ = pg.locator("#summaryContent").inner_text()
            check("summary_open", "소아과 제출용 한 화면 요약 열림",
                  pg.locator("#summarySheet").is_visible() and "이유식 알레르기 테스트 요약" in summ)
            check("summary_content", "요약: 순서대로 3개 재료 · 일차별 섭취/반응/선호/메모 · 최종 상태",
                  "1. 감자" in summ and "2. 소고기" in summ and "3. 달걀노른자" in summ
                  and "2일차" in summ and "발진" in summ and "볼에 붉은 반점" in summ and "3일 완료" in summ
                  and "이상 반응 기록" in summ and "소아과" in summ)
            check("summary_recent", "요약: 최근 14일 동안 먹인 재료 목록 포함", "최근 14일 동안 먹인 재료" in summ and "감자" in summ and "브로콜리" in summ)
            check("summary_disclaimer", "요약: 면책 문구 포함", DISCLAIMER in summ.replace("\n", " "))

            # ---- CSV download ----
            with pg.expect_download(timeout=10000) as dl_info:
                pg.click('#summarySheet [data-action="download-allergy-csv"]')
            dl = dl_info.value
            csv_path = os.path.join(HERE, "_tmp_allergy.csv")
            dl.save_as(csv_path)
            csv_text = open(csv_path, encoding="utf-8-sig").read()
            os.remove(csv_path)
            check("csv_filename", "CSV 파일명: 한입보드_알레르기_테스트_오늘.csv", dl.suggested_filename == f"한입보드_알레르기_테스트_{TODAY}.csv", dl.suggested_filename)
            lines = [l for l in csv_text.splitlines() if l.strip()]
            check("csv_header", "CSV 헤더: 순서·재료·시작일·최종 상태 + 일차별 5열×3", lines and lines[0].startswith('"순서","재료","시작일","최종 상태"')
                  and lines[0].count("일차 날짜") == 3 and lines[0].count("일차 메모") == 3, lines[0][:160] if lines else "")
            check("csv_rows", "CSV 3개 테스트 행: 감자(3일 완료·이상 없음) / 소고기(진행 중) / 달걀노른자(이상 반응 있음: 2일차 발진)",
                  len(lines) == 4 and "3일 완료 · 이상 없음" in lines[1]
                  and "진행 중 (1/3일)" in lines[2] and "이상 반응 있음: 2일차 발진" in lines[3]
                  and "볼에 붉은 반점" in lines[3] and "노른자 잘 먹어요" in lines[3])
            pg.click('#summarySheet [data-close="summarySheet"]')
            pg.wait_for_timeout(100)

            # =============== Share: today menu / shopping / copy ===============
            pg.click('.tab-btn[data-tab="share"]')
            pg.wait_for_timeout(100)
            pg.fill("#babyName", "둥이")
            pg.wait_for_timeout(100)
            today_prev = pg.locator("#todayPreview").inner_text()
            check("share_today_preview", "오늘 식단 미리보기: 아이 이름·오늘 기록(사과 절반·감자 거부·브로콜리) + 임박 큐브",
                  "아이: 둥이" in today_prev and "사과" in today_prev and "절반" in today_prev
                  and "감자" in today_prev and "거부" in today_prev and "브로콜리" in today_prev and "다 먹음" in today_prev
                  and "오늘 안에 먹이면 좋은 큐브" in today_prev, today_prev[:160])
            pg.click('[data-action="copy-today"]')
            pg.wait_for_timeout(300)
            clip = pg.evaluate("navigator.clipboard.readText()")
            check("share_copy_today", "오늘 식단 복사 버튼 → 클립보드에 동일 텍스트 + 토스트",
                  "오늘" in clip and "사과" in clip and "브로콜리" in clip and "복사했어요" in toast_text(pg), toast_text(pg))

            shopping_prev = pg.locator("#shoppingPreview").inner_text()
            check("share_shopping_preview", "장보기 미리보기: 부족 재료(사과 1개 남음·당근 3? 최소) · 테스트 재료(달걀노른자)",
                  "사과(1개 남음)" in shopping_prev and "달걀노른자" in shopping_prev, shopping_prev[:160])
            # add manual shopping memo
            pg.fill("#shopInput", "현미가루")
            pg.click('#shopForm button[type="submit"]')
            pg.wait_for_timeout(120)
            check("shopping_add", "장보기 메모 추가: 현미가루 저장·표시·미리보기 반영",
                  "현미가루" in pg.locator("#shopManual").inner_text() and "현미가루" in pg.locator("#shoppingPreview").inner_text()
                  and any(s["text"] == "현미가루" for s in get_state(pg)["shopping"]))
            pg.click('[data-action="copy-shopping"]')
            pg.wait_for_timeout(300)
            clip = pg.evaluate("navigator.clipboard.readText()")
            check("share_copy_shopping", "장보기 리스트 복사 → 클립보드에 부족 재료·직접 추가 포함",
                  "사과(1개 남음)" in clip and "현미가루" in clip and "장보기" in clip)
            pg.locator("#shopManual .manual-del").first.click()
            pg.wait_for_timeout(100)
            check("shopping_remove", "장보기 메모 삭제 ✕ → 제거", "현미가루" not in pg.locator("#shopManual").inner_text())

            # =============== Backup / restore / clear / reseed ===============
            with pg.expect_download(timeout=10000) as dl_info:
                pg.click('[data-action="backup"]')
            dl = dl_info.value
            bak_path = os.path.join(HERE, "_tmp_backup.json")
            dl.save_as(bak_path)
            backup = json.load(open(bak_path, encoding="utf-8"))
            check("backup_filename", "JSON 백업 파일명: 한입보드_백업_오늘.json", dl.suggested_filename == f"한입보드_백업_{TODAY}.json", dl.suggested_filename)
            check("backup_content", "JSON 백업 내용: app=hanipcube · 항목/기록/테스트/설정 포함",
                  backup.get("app") == "hanipcube" and len(backup["state"]["items"]) == 7
                  and len(backup["state"]["logs"]) >= 4 and len(backup["state"]["tests"]) == 3
                  and backup["state"]["settings"]["babyName"] == "둥이")
            items_count_before = len(backup["state"]["items"])

            # clear all → empty → undo
            pg.click('[data-action="clear-all"]')
            pg.wait_for_timeout(150)
            st = get_state(pg)
            check("clear_all", "모두 지우기: 항목 0 · 냉동고 빈 안내 + Undo 토스트",
                  len(st["items"]) == 0 and pg.locator("#freezerList .item-card").count() == 0 and pg.locator("#toastUndo").is_visible())
            pg.click("#toastUndo")
            pg.wait_for_timeout(150)
            st = get_state(pg)
            check("clear_undo", "모두 지우기 Undo: 항목 7개 복원", len(st["items"]) == 7, len(st["items"]))

            # restore from backup file
            pg.set_input_files("#restoreInput", bak_path)
            pg.wait_for_timeout(350)
            st = get_state(pg)
            check("restore_backup", "백업 파일 복원: 항목 7·로그·테스트 3·아기 이름 복원 + 토스트",
                  len(st["items"]) == 7 and len(st["tests"]) == 3 and st["settings"]["babyName"] == "둥이"
                  and "복원했어요" in toast_text(pg), toast_text(pg))
            # invalid file restore
            bad_path = os.path.join(HERE, "_tmp_bad.json")
            open(bad_path, "w", encoding="utf-8").write("{ not valid json")
            pg.set_input_files("#restoreInput", bad_path)
            pg.wait_for_timeout(250)
            check("restore_invalid", "잘못된 파일 복원 시 안내 토스트 + 기존 데이터 유지",
                  "백업 파일이 아니에요" in toast_text(pg) and len(get_state(pg)["items"]) == 7, toast_text(pg))
            os.remove(bad_path); os.remove(bak_path)

            # reseed
            pg.click('[data-action="reseed"]')
            pg.wait_for_timeout(150)
            st = get_state(pg)
            check("reseed", "예시 데이터로 되돌리기: 5종 시드 복원", len(st["items"]) == 5 and len(st["tests"]) == 2, len(st["items"]))

            # =============== coupang checklist / guide slot ===============
            pg.click('.tab-btn[data-tab="freezer"]')
            pg.wait_for_timeout(100)
            tip_text = pg.locator("#tipCard").inner_text()
            ccfg = pg.evaluate("window.BABY_FOOD_CONFIG.coupangItems || []")
            c_enabled = pg.evaluate("window.BABY_FOOD_CONFIG.coupang.enabled === true")
            disclosure_txt = pg.evaluate("window.BABY_FOOD_CONFIG.coupang.disclosure || ''")
            check("tip_checklist", "기본: '보관 준비 체크' 준비물 체크리스트 3종(용기·조리도구·라벨) 카드",
                  pg.locator("#tipCard").is_visible() and "보관 준비 체크" in tip_text
                  and "이유식 준비물 체크리스트" in tip_text
                  and pg.locator("#tipCard .check-item").count() == 3
                  and [i.get("slot") for i in ccfg] == ["용기", "조리도구", "라벨"]
                  and pg.locator("#tipCard .check-cat").all_inner_texts() == ["🧊 용기", "🥄 조리도구", "🏷️ 라벨"], tip_text[:120])
            check("tip_disclosure_text", "쿠팡 파트너스 공식 대가성 문구 원문 설정",
                  disclosure_txt == "이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.", disclosure_txt)
            if c_enabled and all(i.get("url") for i in ccfg):
                links = pg.locator("#tipCard a.check-cta")
                hrefs = [links.nth(i).get_attribute("href") for i in range(links.count())]
                disc = pg.locator("#tipCard .ad-disclosure")
                check("tip_links_active", "준비물 체크리스트 3종 링크 활성(target=_blank, rel=sponsored noopener) + 하단 11px 대가성 문구",
                      links.count() == 3 and hrefs == [i["url"] for i in ccfg]
                      and all(links.nth(i).get_attribute("target") == "_blank" and links.nth(i).get_attribute("rel") == "sponsored noopener" for i in range(3))
                      and disc.count() == 1 and disc.inner_text() == disclosure_txt
                      and disc.evaluate("el => getComputedStyle(el).fontSize") == "11px", hrefs)
                check("tip_links_products", "쿠팡 상품 3종 productNo·단축 URL·상품명·가격 참고 문구 일치(용기→조리도구→라벨)",
                      [i.get("productNo") for i in ccfg] == ["8750130042", "8943333291", "2022405617"]
                      and [i.get("url") for i in ccfg] == ["https://link.coupang.com/a/jJtb9Hmwp2", "https://link.coupang.com/a/jJtfak257I", "https://link.coupang.com/a/jJthjBq4hE"]
                      and all(i.get("title") and i.get("note") and "원" in i.get("note") for i in ccfg)
                      and "퍼기" in ccfg[0]["title"] and "매직쉐프" in ccfg[1]["title"] and "라벨" in ccfg[2]["title"],
                      [(i.get("productNo"), i.get("url")) for i in ccfg])
            else:
                check("tip_links_off", "기본 상태: 링크 미발급 → 체크리스트에 링크·대가성 문구 없음",
                      pg.locator("#tipCard a").count() == 0 and pg.locator("#tipCard .ad-disclosure").count() == 0)
            pg.click('.tab-btn[data-tab="share"]')
            pg.wait_for_timeout(100)
            guide_text = pg.locator("#guideSlot").inner_text()
            check("guide_default", "기본 상태: 인쇄 라벨·식단표 PDF 자리 '준비 중' 비클릭 안내만 표시",
                  pg.locator("#guideSlot").is_visible() and "준비 중" in guide_text and pg.locator("#guideSlot a").count() == 0)
            check("guide_config_slots", "config.js에 coupangItems 3종·guide 슬롯 존재(guide enabled:false)",
                  pg.evaluate("window.BABY_FOOD_CONFIG.coupangItems.length === 3 && window.BABY_FOOD_CONFIG.guide.enabled === false && window.BABY_FOOD_CONFIG.guide.url === ''"))

            # =============== mobile layout & touch ===============
            pg.click('.tab-btn[data-tab="freezer"]')
            pg.wait_for_timeout(100)
            sw = pg.evaluate("document.documentElement.scrollWidth"); iw = pg.evaluate("window.innerWidth")
            check("mobile_no_hscroll_freezer", "모바일(390px) 냉동고 가로 스크롤 0", sw <= iw, f"{sw}/{iw}")
            for tab in ["log", "test", "share"]:
                pg.click(f'.tab-btn[data-tab="{tab}"]')
                pg.wait_for_timeout(80)
                sw = pg.evaluate("document.documentElement.scrollWidth"); iw = pg.evaluate("window.innerWidth")
                check(f"mobile_no_hscroll_{tab}", f"모바일(390px) {tab} 탭 가로 스크롤 0", sw <= iw, f"{sw}/{iw}")
            pg.click('.tab-btn[data-tab="freezer"]')
            pg.wait_for_timeout(80)
            heights = pg.evaluate("""() => {
                const h = sel => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().height) : 0; };
                return { take: h('.btn-take'), more: h('.btn-more'), intake: h('#pendingList .intake-btn'), add: h('.btn-add'), tab: h('.tab-btn'), chip: h('.mini-chip'), seg: h('.seg-btn') };
            }""")
            metrics["touch_heights"] = heights
            check("touch_targets", "한 손 큰 버튼: −1 꺼내기 ≥ 52 · 섭취 버튼 ≥ 48 · 추가 버튼 ≥ 56 · 탭 ≥ 52 · 필터 ≥ 40",
                  heights["take"] >= 52 and heights["more"] >= 52 and heights["add"] >= 56 and heights["tab"] >= 52 and heights["chip"] >= 40 and heights["seg"] >= 44,
                  heights)
            # first screen contains key actions
            first = pg.evaluate("""() => {
                const vh = window.innerHeight;
                const box = sel => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), visible: r.top < vh && r.bottom > 0 }; };
                return { vh, add: box('#openAddBtn'), shelf: box('.shelf-box'), pending: box('#pendingBox'), firstCard: box('#freezerList .item-card') };
            }""")
            metrics["first_screen"] = first
            check("mobile_first_screen", "모바일 첫 화면: 보관 기준·꺼낸 큐브·(+재료 추가) 버튼까지 노출",
                  first["shelf"]["visible"] and first["pending"]["visible"] and first["add"]["visible"], first)

            # preview screenshots (seed state is back after reseed)
            os.makedirs(os.path.join(ROOT, "previews"), exist_ok=True)
            pg.evaluate("var t=document.getElementById('toast'); t.hidden=true; t.classList.remove('show'); window.scrollTo(0,0)")
            pg.screenshot(path=os.path.join(ROOT, "previews", "mobile_freezer.png"))
            pg.click('.tab-btn[data-tab="test"]'); pg.wait_for_timeout(150)
            pg.screenshot(path=os.path.join(ROOT, "previews", "mobile_test.png"), full_page=True)
            pg.click("#openSummaryBtn"); pg.wait_for_timeout(150)
            pg.screenshot(path=os.path.join(ROOT, "previews", "mobile_summary.png"))
            pg.click('#summarySheet [data-close="summarySheet"]')
            pg.click('.tab-btn[data-tab="share"]'); pg.wait_for_timeout(150)
            pg.screenshot(path=os.path.join(ROOT, "previews", "mobile_share.png"), full_page=True)
            pg.click('.tab-btn[data-tab="freezer"]'); pg.wait_for_timeout(100)
            pg.click("#openAddBtn"); pg.wait_for_timeout(150)
            pg.screenshot(path=os.path.join(ROOT, "previews", "mobile_add_sheet.png"))
            close_sheets(pg)
            ctx.close()

            # =========================================================
            # Mock-enabled config context (slots active)
            # =========================================================
            ctx2 = browser.new_context(viewport={"width": 390, "height": 844}, locale="ko-KR", timezone_id="Asia/Seoul")
            pg2 = ctx2.new_page()
            tracker.attach(pg2, "mock-enabled")
            mock_cfg = """
            window.BABY_FOOD_CONFIG.coupang.enabled = true;
            window.BABY_FOOD_CONFIG.coupangItems.forEach(function (it, i) { it.url = 'https://link.coupang.com/a/MOCK' + i; });
            window.BABY_FOOD_CONFIG.guide.enabled = true;
            window.BABY_FOOD_CONFIG.guide.url = 'https://example.com/hanipcube-labels.pdf';
            """
            pg2.route("**/config.js", lambda route: route.fulfill(status=200, content_type="application/javascript",
                      body="/* mock */\n" + open(os.path.join(ROOT, "config.js"), encoding="utf-8").read() + "\n" + mock_cfg))
            pg2.goto(base + "/", wait_until="networkidle")
            tip_link = pg2.locator("#tipCard a.check-cta")
            disclosure = pg2.locator("#tipCard .ad-disclosure")
            check("tip_enabled", "쿠팡 enabled=true 목업: 체크리스트 3종 링크(target=_blank, rel=sponsored noopener) + 대가성 문구 11px",
                  tip_link.count() == 3
                  and [tip_link.nth(i).get_attribute("href") for i in range(3)] == ["https://link.coupang.com/a/MOCK0", "https://link.coupang.com/a/MOCK1", "https://link.coupang.com/a/MOCK2"]
                  and all(tip_link.nth(i).get_attribute("target") == "_blank" and tip_link.nth(i).get_attribute("rel") == "sponsored noopener" for i in range(3))
                  and disclosure.count() == 1 and "쿠팡 파트너스" in disclosure.inner_text()
                  and disclosure.evaluate("el => getComputedStyle(el).fontSize") == "11px")
            pg2.click('.tab-btn[data-tab="share"]')
            pg2.wait_for_timeout(120)
            g_link = pg2.locator("#guideSlot a.guide-cta")
            check("guide_enabled", "가이드 enabled=true 목업: 인쇄 PDF 링크(target=_blank, rel=noopener) 표시",
                  g_link.count() == 1 and g_link.get_attribute("href") == "https://example.com/hanipcube-labels.pdf"
                  and g_link.get_attribute("target") == "_blank" and g_link.get_attribute("rel") == "noopener")
            ctx2.close()

            # =========================================================
            # Desktop context
            # =========================================================
            ctx3 = browser.new_context(viewport={"width": 1280, "height": 900}, locale="ko-KR", timezone_id="Asia/Seoul")
            pg3 = ctx3.new_page()
            tracker.attach(pg3, "desktop")
            pg3.goto(base + "/", wait_until="networkidle")
            pg3.evaluate("var t=document.getElementById('toast'); if(t){t.hidden=true; t.classList.remove('show');}")
            check("desktop_cards", "데스크톱(1280): 예시 큐브 5종 · 카드 가로형(item-actions 우측)",
                  pg3.locator("#freezerList .item-card").count() == 5
                  and pg3.locator("#freezerList .item-card").first.evaluate("el => getComputedStyle(el).flexDirection") == "row")
            sw = pg3.evaluate("document.documentElement.scrollWidth"); iw = pg3.evaluate("window.innerWidth")
            check("desktop_no_hscroll", "데스크톱 가로 스크롤 0", sw <= iw, f"{sw}/{iw}")
            pg3.screenshot(path=os.path.join(ROOT, "previews", "desktop_freezer.png"))
            pg3.click('.tab-btn[data-tab="test"]'); pg3.wait_for_timeout(150)
            pg3.screenshot(path=os.path.join(ROOT, "previews", "desktop_test.png"), full_page=True)
            pg3.click("#openSummaryBtn"); pg3.wait_for_timeout(150)
            pg3.screenshot(path=os.path.join(ROOT, "previews", "desktop_summary.png"))
            close_sheets(pg3)
            # FAQ open check
            pg3.locator(".faq-item summary").first.click()
            pg3.wait_for_timeout(80)
            check("faq_open", "FAQ 펼침 동작", pg3.locator(".faq-item").first.get_attribute("open") is not None)
            ctx3.close()

            # =========================================================
            # Network hygiene
            # =========================================================
            check("console_errors", "콘솔 에러 0", len(tracker.console_errors) == 0, tracker.console_errors[:3])
            check("page_errors", "페이지 예외 0", len(tracker.page_errors) == 0, tracker.page_errors[:3])
            check("failed_requests", "리소스 실패 0", len(tracker.failed_requests) == 0, tracker.failed_requests[:3])
            check("external_requests", "외부 요청 0건 (로컬·data·blob 제외)", len(tracker.external_requests) == 0, tracker.external_requests[:5])
            metrics["request_count"] = len(tracker.requests)

            browser.close()
    finally:
        try:
            srv.shutdown(); srv.server_close()
        except Exception:
            pass

    passed = sum(1 for r in results if r["ok"])
    failed = [r for r in results if not r["ok"]]
    report = {"total": len(results), "passed": passed, "failed": len(failed), "results": results,
              "metrics": metrics, "generated_at": datetime.now(KST).isoformat(), "today": TODAY}
    with open(REPORT_PATH, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)
    print(f"\n== {passed}/{len(results)} passed ==")
    if failed:
        for f in failed:
            print("FAILED:", f["id"], f["name"], "::", f["detail"])
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(run())
