#!/usr/bin/env python3
"""
Idempotently merges `tab-bookmarks` (Bookmarks Catalog) and `tab-yellowpages`
(My Yellow Pages) under a single top-level `tab-bookmarks-contacts`
("Bookmarks & Contacts") tab inside `portal.portal_app` and `style_portal`
in `data/content.db`.

Preserves 100% of existing element IDs, modals, badges, and onclick handlers.
"""

import re
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = REPO_ROOT / "data" / "content.db"

BC_NAV_HTML = """<!-- PORTAL_BC_NAV_START -->
<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-bookmarks-contacts">
<i class="fas fa-address-book text-sky-400"></i> <span>Bookmarks &amp; Contacts <span class="ml-1 text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-sky-400" id="nav-bm-count">0</span></span>
</button>
<!-- PORTAL_BC_NAV_END -->"""

BC_CSS = """/* PORTAL_BC_CSS_START */
#tab-bookmarks-contacts .bc-card {
    background-color: #222428;
    border: 1px solid #353942;
    border-radius: 0.9rem;
}
#tab-bookmarks-contacts .bc-subtab {
    color: #9ca3af;
    border: 1px solid transparent;
    transition: all 0.15s ease;
}
#tab-bookmarks-contacts .bc-subtab:hover {
    color: #f3f4f6;
    background-color: #2b2e34;
}
#tab-bookmarks-contacts .bc-subtab.active {
    background-color: #0284c7;
    color: #ffffff;
    box-shadow: 0 2px 10px rgba(2, 132, 199, 0.35);
}
/* PORTAL_BC_CSS_END */"""


def extract_main_inner(html: str, main_id: str):
    m = re.search(rf'<main\b[^>]*\bid="{re.escape(main_id)}"[^>]*>', html)
    if not m:
        return None
    open_end = m.end()
    close_m = html.find("</main>", open_end)
    if close_m == -1:
        raise RuntimeError(f"Could not find closing </main> for {main_id}")
    return (m.start(), close_m + len("</main>"), html[open_end:close_m])


def build_bc_main(bm_inner: str, yp_inner: str) -> str:
    return f"""<!-- PORTAL_BC_TAB_START -->
<!-- ============================================================= -->
<!-- TAB: BOOKMARKS & CONTACTS (Bookmarks Catalog + Yellow Pages)  -->
<!-- ============================================================= -->
<main class="tab-content hidden flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-6" id="tab-bookmarks-contacts">
  <!-- Unified Header & Sub-Tab Switcher -->
  <section class="bc-card p-5 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
    <div class="space-y-1">
      <div class="flex flex-wrap items-center gap-2">
        <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-sky-500/10 text-sky-300 border border-sky-500/30">Links &amp; Directory</span>
      </div>
      <h2 class="text-xl font-bold text-white flex items-center gap-2.5">
        <i class="fas fa-address-book text-sky-400"></i> Bookmarks &amp; Contacts
      </h2>
      <p class="text-xs text-slate-400">Browse your categorized web bookmarks catalog alongside your personal Yellow Pages contacts directory.</p>
    </div>
    <div class="inline-flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-900/70 border border-slate-700/70 self-start md:self-center" role="tablist">
      <button type="button" class="bc-subtab active px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2" data-bc-subtab="bookmarks" onclick="window.switchBookmarksContactsSubtab('bookmarks')">
        <i class="fas fa-bookmark text-sky-400"></i> Bookmarks Catalog
        <span class="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-sky-300" id="bc-subtab-bm-count">0</span>
      </button>
      <button type="button" class="bc-subtab px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2" data-bc-subtab="contacts" onclick="window.switchBookmarksContactsSubtab('contacts')">
        <i class="fas fa-address-book text-amber-400"></i> My Yellow Pages
        <span class="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-amber-300" id="nav-yp-count">0</span>
      </button>
    </div>
  </section>

  <!-- Sub-pane 1: Bookmarks Catalog -->
  <div id="bc-pane-bookmarks" class="space-y-6">
{bm_inner}
  </div>

  <!-- Sub-pane 2: My Yellow Pages -->
  <div id="bc-pane-contacts" class="hidden space-y-6">
{yp_inner}
  </div>
</main>
<!-- PORTAL_BC_TAB_END -->"""


def main():
    if not DB_PATH.exists():
        raise SystemExit(f"[ERROR] Database not found: {DB_PATH}")

    conn = sqlite3.connect(str(DB_PATH))
    cur = conn.cursor()

    row = cur.execute(
        "SELECT content_html FROM page_sections WHERE page_slug='portal' AND section_key='portal_app'"
    ).fetchone()
    if not row:
        raise SystemExit("[ERROR] page_sections row (portal, portal_app) not found.")
    html = row[0]

    if "<!-- PORTAL_BC_TAB_START -->" in html and "<!-- PORTAL_BC_NAV_START -->" in html:
        print("[OK] tab-bookmarks-contacts is already merged (idempotent no-op).")
    else:
        bm_block = extract_main_inner(html, "tab-bookmarks")
        yp_block = extract_main_inner(html, "tab-yellowpages")
        if not bm_block or not yp_block:
            raise SystemExit(
                f"[ERROR] Expected both tab-bookmarks ({bool(bm_block)}) and tab-yellowpages ({bool(yp_block)})."
            )
        bm_inner, yp_inner = bm_block[2], yp_block[2]

        # Replace tab-bookmarks with merged container and delete standalone tab-yellowpages (later offset first)
        for name, start, end in sorted(
            [("bm", bm_block[0], bm_block[1]), ("yp", yp_block[0], yp_block[1])],
            key=lambda x: x[1],
            reverse=True,
        ):
            if name == "bm":
                html = html[:start] + build_bc_main(bm_inner, yp_inner) + html[end:]
            else:
                html = html[:start] + html[end:]

        # Remove standalone Yellow Pages nav button (including its markers if present)
        yp_nav_pat = re.compile(
            r'\s*(?:<!-- PORTAL_YELLOW_PAGES_NAV_START -->\s*)?<button\b[^>]*\bdata-tab="tab-yellowpages"[^>]*>.*?</button>(?:\s*<!-- PORTAL_YELLOW_PAGES_NAV_END -->)?',
            re.S,
        )
        html = yp_nav_pat.sub("", html)

        # Replace Bookmarks nav button with merged Bookmarks & Contacts button
        bm_nav_pat = re.compile(r'<button\b[^>]*\bdata-tab="tab-bookmarks"[^>]*>.*?</button>', re.S)
        if not bm_nav_pat.search(html):
            raise SystemExit('[ERROR] Could not locate data-tab="tab-bookmarks" nav button.')
        html = bm_nav_pat.sub(lambda _: BC_NAV_HTML, html, count=1)

        cur.execute(
            "UPDATE page_sections SET content_html=? WHERE page_slug='portal' AND section_key='portal_app'",
            (html,),
        )
        print("[OK] Merged Bookmarks Catalog and My Yellow Pages into single tab-bookmarks-contacts ('Bookmarks & Contacts').")

    srow = cur.execute("SELECT css_content FROM stylesheets WHERE style_key='style_portal'").fetchone()
    if srow:
        css = srow[0] or ""
        pat = re.compile(
            re.escape("/* PORTAL_BC_CSS_START */") + r".*?" + re.escape("/* PORTAL_BC_CSS_END */"),
            re.S,
        )
        if pat.search(css):
            css = pat.sub(lambda _: BC_CSS, css, count=1)
        else:
            css = css.rstrip() + "\n\n" + BC_CSS + "\n"
        cur.execute("UPDATE stylesheets SET css_content=? WHERE style_key='style_portal'", (css,))

    conn.commit()
    conn.close()
    print("[OK] Updated Bookmarks & Contacts CSS in style_portal.")


if __name__ == "__main__":
    main()
