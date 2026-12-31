#!/usr/bin/env python3
"""
Idempotently merges `tab-projects` (Projects & Drive Hub) and `tab-scratchpad`
(Scratchpad Studio & DB) under a single top-level `tab-work` ("Work") tab
inside `portal.portal_app` and `style_portal` in `data/content.db`.

Preserves 100% of existing element IDs, modals, and onclick handlers.
"""

import re
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = REPO_ROOT / "data" / "content.db"

WORK_NAV_HTML = """<!-- PORTAL_WORK_NAV_START -->
<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-work">
<i class="fas fa-briefcase text-sky-400"></i> <span>Work</span>
</button>
<!-- PORTAL_WORK_NAV_END -->"""

WORK_CSS = """/* PORTAL_WORK_CSS_START */
#tab-work .work-card {
    background-color: #222428;
    border: 1px solid #353942;
    border-radius: 0.9rem;
}
#tab-work .work-subtab {
    color: #9ca3af;
    border: 1px solid transparent;
    transition: all 0.15s ease;
}
#tab-work .work-subtab:hover {
    color: #f3f4f6;
    background-color: #2b2e34;
}
#tab-work .work-subtab.active {
    background-color: #0284c7;
    color: #ffffff;
    box-shadow: 0 2px 10px rgba(2, 132, 199, 0.35);
}
/* PORTAL_WORK_CSS_END */"""


def extract_main_inner(html: str, main_id: str):
    m = re.search(rf'<main\b[^>]*\bid="{re.escape(main_id)}"[^>]*>', html)
    if not m:
        return None
    open_end = m.end()
    close_m = html.find("</main>", open_end)
    if close_m == -1:
        raise RuntimeError(f"Could not find closing </main> for {main_id}")
    return (m.start(), close_m + len("</main>"), html[open_end:close_m])


def build_work_main(projects_inner: str, scratch_inner: str) -> str:
    return f"""<!-- PORTAL_WORK_TAB_START -->
<!-- ============================================================= -->
<!-- TAB: WORK (Projects & Drive Hub + Scratchpad Studio & DB)     -->
<!-- ============================================================= -->
<main class="tab-content hidden flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-6" id="tab-work">
  <!-- Unified Work Header & Sub-Tab Switcher -->
  <section class="work-card p-5 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
    <div class="space-y-1">
      <div class="flex flex-wrap items-center gap-2">
        <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-sky-500/10 text-sky-300 border border-sky-500/30">Workspace &amp; Execution</span>
      </div>
      <h2 class="text-xl font-bold text-white flex items-center gap-2.5">
        <i class="fas fa-briefcase text-sky-400"></i> Work
      </h2>
      <p class="text-xs text-slate-400">Manage projects, Google Drive artifacts, website card routing, tasks, and scratchpad notes in one workspace.</p>
    </div>
    <div class="inline-flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-900/70 border border-slate-700/70 self-start md:self-center" role="tablist">
      <button type="button" class="work-subtab active px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2" data-work-subtab="projects" onclick="window.switchWorkSubtab('projects')">
        <i class="fas fa-project-diagram text-sky-400"></i> Projects &amp; Drive Hub
      </button>
      <button type="button" class="work-subtab px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2" data-work-subtab="scratchpad" onclick="window.switchWorkSubtab('scratchpad')">
        <i class="fas fa-sticky-note text-amber-300"></i> Scratchpad Studio &amp; DB
      </button>
    </div>
  </section>

  <!-- Sub-pane 1: Projects & Drive Hub -->
  <div id="work-pane-projects" class="space-y-6">
{projects_inner}
  </div>

  <!-- Sub-pane 2: Scratchpad Studio & DB -->
  <div id="work-pane-scratchpad" class="hidden space-y-6">
{scratch_inner}
  </div>
</main>
<!-- PORTAL_WORK_TAB_END -->"""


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

    if "<!-- PORTAL_WORK_TAB_START -->" in html and "<!-- PORTAL_WORK_NAV_START -->" in html:
        print("[OK] tab-work is already merged (idempotent no-op).")
    else:
        proj_block = extract_main_inner(html, "tab-projects")
        scr_block = extract_main_inner(html, "tab-scratchpad")
        if not proj_block or not scr_block:
            raise SystemExit(
                f"[ERROR] Expected both tab-projects ({bool(proj_block)}) and tab-scratchpad ({bool(scr_block)})."
            )
        proj_inner, scr_inner = proj_block[2], scr_block[2]

        # Replace tab-scratchpad (earlier) with merged container, remove standalone tab-projects (later offset first)
        for name, start, end in sorted(
            [("scr", scr_block[0], scr_block[1]), ("proj", proj_block[0], proj_block[1])],
            key=lambda x: x[1],
            reverse=True,
        ):
            if name == "scr":
                html = html[:start] + build_work_main(proj_inner, scr_inner) + html[end:]
            else:
                html = html[:start] + html[end:]

        # Remove standalone Projects nav button (with markers if present)
        proj_nav_pat = re.compile(
            r'\s*(?:<!-- PORTAL_PROJECTS_NAV_START -->\s*)?<button\b[^>]*\bdata-tab="tab-projects"[^>]*>.*?</button>(?:\s*<!-- PORTAL_PROJECTS_NAV_END -->)?',
            re.S,
        )
        html = proj_nav_pat.sub("", html)

        # Replace Scratchpad nav button with merged Work nav button
        scr_nav_pat = re.compile(r'<button\b[^>]*\bdata-tab="tab-scratchpad"[^>]*>.*?</button>', re.S)
        if not scr_nav_pat.search(html):
            raise SystemExit('[ERROR] Could not locate data-tab="tab-scratchpad" nav button.')
        html = scr_nav_pat.sub(lambda _: WORK_NAV_HTML, html, count=1)

        cur.execute(
            "UPDATE page_sections SET content_html=? WHERE page_slug='portal' AND section_key='portal_app'",
            (html,),
        )
        print("[OK] Merged Projects & Drive Hub and Scratchpad Studio & DB into single tab-work ('Work').")

    srow = cur.execute("SELECT css_content FROM stylesheets WHERE style_key='style_portal'").fetchone()
    if srow:
        css = srow[0] or ""
        pat = re.compile(
            re.escape("/* PORTAL_WORK_CSS_START */") + r".*?" + re.escape("/* PORTAL_WORK_CSS_END */"),
            re.S,
        )
        if pat.search(css):
            css = pat.sub(lambda _: WORK_CSS, css, count=1)
        else:
            css = css.rstrip() + "\n\n" + WORK_CSS + "\n"
        cur.execute("UPDATE stylesheets SET css_content=? WHERE style_key='style_portal'", (css,))

    conn.commit()
    conn.close()
    print("[OK] Updated Work CSS in style_portal.")


if __name__ == "__main__":
    main()
