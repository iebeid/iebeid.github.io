#!/usr/bin/env python3
"""
Idempotently merges `tab-settings` (Settings & Security) and `tab-vault`
(Password Vault) under a single top-level `tab-security` ("Security") tab
inside `portal.portal_app` and `style_portal` in `data/content.db`.

Preserves 100% of existing element IDs, modals, and onclick handlers.
"""

import re
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = REPO_ROOT / "data" / "content.db"

SECURITY_NAV_HTML = """<!-- PORTAL_SECURITY_NAV_START -->
<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-security">
<i class="fas fa-shield-alt text-emerald-400"></i> <span>Security <span class="ml-1 text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-emerald-400 hidden" id="nav-vault-count">0</span></span>
</button>
<!-- PORTAL_SECURITY_NAV_END -->"""

SECURITY_CSS = """/* PORTAL_SECURITY_CSS_START */
#tab-security .sec-card {
    background-color: #222428;
    border: 1px solid #353942;
    border-radius: 0.9rem;
}
#tab-security .sec-subtab {
    color: #9ca3af;
    border: 1px solid transparent;
    transition: all 0.15s ease;
}
#tab-security .sec-subtab:hover {
    color: #f3f4f6;
    background-color: #2b2e34;
}
#tab-security .sec-subtab.active {
    background-color: #0284c7;
    color: #ffffff;
    box-shadow: 0 2px 10px rgba(2, 132, 199, 0.35);
}
/* PORTAL_SECURITY_CSS_END */"""


def extract_main_inner(html: str, main_id: str):
    """Return (start_idx, end_idx, inner_html) for `<main ... id="{main_id}" ...>...</main>`."""
    m = re.search(rf'<main\b[^>]*\bid="{re.escape(main_id)}"[^>]*>', html)
    if not m:
        return None
    open_end = m.end()
    close_m = html.find("</main>", open_end)
    if close_m == -1:
        raise RuntimeError(f"Could not find closing </main> for {main_id}")
    return (m.start(), close_m + len("</main>"), html[open_end:close_m])


def build_security_main(settings_inner: str, vault_inner: str) -> str:
    return f"""<!-- PORTAL_SECURITY_TAB_START -->
<!-- ============================================================= -->
<!-- TAB: SECURITY (Merged Settings & Security + Password Vault)   -->
<!-- ============================================================= -->
<main class="tab-content hidden flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-6" id="tab-security">
  <!-- Unified Security Header & Sub-Tab Switcher -->
  <section class="sec-card p-5 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
    <div class="space-y-1">
      <div class="flex flex-wrap items-center gap-2">
        <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">AES-256-GCM • Zero-Knowledge</span>
      </div>
      <h2 class="text-xl font-bold text-white flex items-center gap-2.5">
        <i class="fas fa-shield-alt text-emerald-400"></i> Security
      </h2>
      <p class="text-xs text-slate-400">Portal settings, 2FA gateway, GitHub sync, backups, and your encrypted Password Vault — unified in one place.</p>
    </div>
    <div class="inline-flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-slate-900/70 border border-slate-700/70 self-start md:self-center" role="tablist">
      <button type="button" class="sec-subtab active px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2" data-sec-subtab="settings" onclick="window.switchSecuritySubtab('settings')">
        <i class="fas fa-sliders-h"></i> Settings &amp; Security
      </button>
      <button type="button" class="sec-subtab px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2" data-sec-subtab="vault" onclick="window.switchSecuritySubtab('vault')">
        <i class="fas fa-key text-emerald-400"></i> Password Vault
        <span class="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-emerald-300 hidden" id="sec-subtab-vault-count">0</span>
      </button>
    </div>
  </section>

  <!-- Sub-pane 1: Settings & Security -->
  <div id="sec-pane-settings" class="max-w-4xl mx-auto w-full space-y-6">
{settings_inner}
  </div>

  <!-- Sub-pane 2: Password Vault -->
  <div id="sec-pane-vault" class="hidden w-full space-y-6">
{vault_inner}
  </div>
</main>
<!-- PORTAL_SECURITY_TAB_END -->"""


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

    # Check if already merged (idempotent re-run)
    if "<!-- PORTAL_SECURITY_TAB_START -->" in html and "<!-- PORTAL_SECURITY_NAV_START -->" in html:
        print("[OK] tab-security is already merged and active in data/content.db (idempotent no-op).")
    else:
        settings_block = extract_main_inner(html, "tab-settings")
        vault_block = extract_main_inner(html, "tab-vault")
        if not settings_block or not vault_block:
            raise SystemExit(
                f"[ERROR] Expected both tab-settings ({bool(settings_block)}) and tab-vault ({bool(vault_block)}) in portal_app."
            )
        settings_inner = settings_block[2]
        vault_inner = vault_block[2]

        # Remove old standalone <main id="tab-vault"> and <main id="tab-settings"> (remove later one first!)
        blocks = sorted(
            [("settings", settings_block[0], settings_block[1]), ("vault", vault_block[0], vault_block[1])],
            key=lambda x: x[1],
            reverse=True,
        )
        for name, start, end in blocks:
            if name == "settings":
                # Replace tab-settings position with the merged Security tab
                merged = build_security_main(settings_inner, vault_inner)
                html = html[:start] + merged + html[end:]
            else:
                html = html[:start] + html[end:]

        # Remove old standalone nav buttons for tab-vault and tab-settings
        html = re.sub(
            r'\s*<button\b[^>]*\bdata-tab="tab-vault"[^>]*>.*?</button>',
            "",
            html,
            flags=re.S,
        )
        settings_nav_re = re.compile(r'<button\b[^>]*\bdata-tab="tab-settings"[^>]*>.*?</button>', re.S)
        if settings_nav_re.search(html):
            html = settings_nav_re.sub(lambda _: SECURITY_NAV_HTML, html, count=1)
        else:
            raise SystemExit("[ERROR] Could not locate data-tab=\"tab-settings\" nav button.")

        cur.execute(
            "UPDATE page_sections SET content_html=? WHERE page_slug='portal' AND section_key='portal_app'",
            (html,),
        )
        print("[OK] Merged tab-settings and tab-vault into single tab-security ('Security').")

    # Inject/update scoped CSS in style_portal
    srow = cur.execute("SELECT css_content FROM stylesheets WHERE style_key='style_portal'").fetchone()
    if srow:
        css = srow[0] or ""
        pattern = re.compile(
            re.escape("/* PORTAL_SECURITY_CSS_START */") + r".*?" + re.escape("/* PORTAL_SECURITY_CSS_END */"),
            re.S,
        )
        if pattern.search(css):
            css = pattern.sub(lambda _: SECURITY_CSS, css, count=1)
        else:
            css = css.rstrip() + "\n\n" + SECURITY_CSS + "\n"
        cur.execute("UPDATE stylesheets SET css_content=? WHERE style_key='style_portal'", (css,))

    conn.commit()
    conn.close()
    print("[OK] Updated Security CSS in style_portal.")


if __name__ == "__main__":
    main()
