"""Save a PDF of each open posting's page, so there's a record after the company takes it down.

  python scraper/snapshot.py                 # PDFs for open internships that don't have one yet (40 per run)
  python scraper/snapshot.py --limit 300     # first run: catch up on everything that's open
  python scraper/snapshot.py --dry-run       # list what it would capture; nothing is saved
  python scraper/snapshot.py --out pdfs --limit 10   # preview: save PDFs of open postings to a folder, upload nothing

It asks the app which open postings have no PDF (GET /api/ingest/snapshots), opens each one's own page in
headless Chromium (Playwright), prints it to PDF and sends it to the app (POST /api/ingest/snapshots), which
keeps it in Vercel Blob. One page at a time with a pause between, like the scraper. A page that shows a bot
check, a "no longer open" message or an error is skipped (tried again next run) rather than saved.
scraper/daily_refresh.ps1 runs this after each refresh.

Needs Playwright once on this PC:
  .venv-d3\\Scripts\\python -m pip install playwright
  .venv-d3\\Scripts\\python -m playwright install chromium
The app URL and token come from AICD3_URL and AICD3_INGEST_TOKEN (or SCRAPER_INGEST_TOKEN) in .env.local.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import re
import sys
import time

import requests

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from check_open import CLOSED_TEXT  # noqa: E402
from pipeline import read_env  # noqa: E402

MAX_BYTES = 4_000_000   # what the app accepts (Vercel takes request bodies up to about 4.5 MB)
# what a bot check, an access-denied page or a missing page looks like once the browser has rendered it
BLOCKED_TEXT = re.compile(
    r"just a moment|verify(?:ing)? you are (?:a )?human|are you a robot|checking your browser|access denied|"
    r"attention required|request blocked|pardon our interruption|enable javascript and cookies|captcha",
    re.IGNORECASE,
)
MISSING_TEXT = re.compile(r"page (?:not found|you requested (?:could not|cannot) be found)|\b404\b.{0,40}not found", re.IGNORECASE)


def skip_reason(status: int | None, title: str, text: str) -> str | None:
    """Why a rendered page shouldn't be kept as the posting's record, or None if it's fine."""
    head = (title + "\n" + text[:5000])
    if status is not None and status >= 400:
        return f"the page answered {status}"
    if BLOCKED_TEXT.search(head):
        return "the site showed a bot check"
    if CLOSED_TEXT.search(text[:200000]):
        return "the page says the job is no longer open"
    if MISSING_TEXT.search(head):
        return "the page says it wasn't found"
    if len(text.strip()) < 200:
        return "the page came back nearly empty"
    return None


def app_call(method: str, path: str, url: str, token: str, **kw) -> requests.Response:
    return requests.request(method, url.rstrip("/") + path, timeout=120,
                            headers={"Authorization": f"Bearer {token}", **kw.pop("headers", {})}, **kw)


def capture(page, url: str) -> tuple[bytes | None, str]:
    """Opens the posting and prints it to PDF. Returns (pdf, "") or (None, why it was skipped)."""
    try:
        resp = page.goto(url, wait_until="domcontentloaded", timeout=45_000)
        try:
            page.wait_for_load_state("networkidle", timeout=15_000)   # job boards fill the page in with script
        except Exception:
            pass
        page.wait_for_timeout(1500)
        why = skip_reason(resp.status if resp else None, page.title(), page.inner_text("body"))
        if why:
            return None, why
        page.emulate_media(media="screen")
        pdf = page.pdf(format="Letter", print_background=True, margin={"top": "0.4in", "bottom": "0.4in", "left": "0.4in", "right": "0.4in"})
        if len(pdf) > MAX_BYTES:   # very long or image-heavy pages: try once without backgrounds
            pdf = page.pdf(format="Letter", print_background=False)
        if len(pdf) > MAX_BYTES:
            return None, f"the PDF is {len(pdf) / 1e6:.1f} MB, over the 4 MB limit"
        return pdf, ""
    except Exception as e:   # a timeout or a page that crashed: try again next run
        return None, f"couldn't load the page ({e.__class__.__name__})"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default=read_env(("AICD3_URL",)) or "http://localhost:3000")
    ap.add_argument("--limit", type=int, default=40, help="most postings to capture this run")
    ap.add_argument("--min-delay", type=float, default=2.0)
    ap.add_argument("--max-delay", type=float, default=4.0)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--out", help="preview: save PDFs of open postings (any, PDF or not) to this folder and upload nothing")
    args = ap.parse_args(argv)

    token = read_env(("AICD3_INGEST_TOKEN", "SCRAPER_INGEST_TOKEN"))
    if not token:
        print("No ingest token: put SCRAPER_INGEST_TOKEN in .env.local.", file=sys.stderr)
        return 1
    if args.out:   # preview works before the site has file storage: it only needs the list of open postings
        r = app_call("GET", "/api/ingest/open", args.url, token)
        if r.status_code == 200:
            r._content = json.dumps({"postings": r.json()["postings"][: args.limit]}).encode()
    else:
        r = app_call("GET", f"/api/ingest/snapshots?limit={max(1, min(args.limit, 200))}", args.url, token)
    if r.status_code == 503:
        print(f"PDF snapshots are off on {args.url}: {r.json().get('error', '')}")
        return 0
    if r.status_code != 200:
        print(f"Couldn't ask the app what to capture: HTTP {r.status_code} {r.text[:200]}", file=sys.stderr)
        return 1
    todo = r.json()["postings"]
    todo = [p for p in todo if str(p.get("url", "")).startswith("http")]
    print(f"{len(todo)} open postings" + ("" if args.out else " without a PDF"))
    if not todo or args.dry_run:
        for p in todo:
            print(f"  would capture {p['company']}: {p['title']}  {p['url']}")
        return 0
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("Skipped PDF snapshots: Playwright isn't installed. Once, on this PC:\n"
              "  .venv-d3\\Scripts\\python -m pip install playwright\n"
              "  .venv-d3\\Scripts\\python -m playwright install chromium")
        return 0

    saved = skipped = 0
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={"width": 1280, "height": 1600}, locale="en-US")
        page = ctx.new_page()
        for i, p in enumerate(todo):
            if i:
                time.sleep(random.uniform(args.min_delay, args.max_delay))
            pdf, why = capture(page, p["url"])
            if pdf is None:
                skipped += 1
                print(f"  skipped {p['company']}: {p['title']} ({why})")
                continue
            if args.out:
                os.makedirs(args.out, exist_ok=True)
                name = re.sub(r"[^A-Za-z0-9 ._-]+", "", f"{p['company']} - {p['title']}")[:120].strip() + ".pdf"
                with open(os.path.join(args.out, name), "wb") as f:
                    f.write(pdf)
                saved += 1
                print(f"  saved {name} ({len(pdf) // 1000} KB)")
                continue
            out = app_call("POST", f"/api/ingest/snapshots?id={p['id']}", args.url, token, data=pdf,
                           headers={"Content-Type": "application/pdf"})
            if out.status_code == 200:
                saved += 1
                print(f"  saved {p['company']}: {p['title']} ({len(pdf) // 1000} KB)")
            else:
                skipped += 1
                print(f"  couldn't save {p['company']}: {p['title']} (HTTP {out.status_code} {out.text[:120]})")
        browser.close()
    print(f"PDF snapshots: {saved} saved{' to ' + os.path.abspath(args.out) if args.out else ''}, {skipped} skipped" + ("" if args.out else " (tried again next run)"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
