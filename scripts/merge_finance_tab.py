#!/usr/bin/env python3
"""
Idempotently merges `tab-finance` (Finance Hub), `tab-accounts` (Accounts /
Entities AP & AR department), and `tab-networth` (Debts & Assets balance sheet)
under a single top-level `tab-finance` ("Finance") tab inside `portal.portal_app`
and `style_portal` in `data/content.db`.

Preserves 100% of existing element IDs, modals, charts, and onclick handlers.
"""

import re
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = REPO_ROOT / "data" / "content.db"

FINANCE_NAV_HTML = """<!-- PORTAL_FINANCE_NAV_START -->
<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-finance">
<i class="fas fa-wallet text-emerald-400"></i> <span>Finance <span class="ml-1 text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-amber-300 hidden" id="nav-fin-review-count">0</span></span>
</button>
<!-- PORTAL_FINANCE_NAV_END -->"""

NEW_SUBTABS_HTML = """      <div class="flex flex-wrap items-center gap-1.5" role="tablist">
        <button type="button" class="fin-subtab active px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-fin-subtab="overview" onclick="window.finSwitchSubtab('overview')">
          <i class="fas fa-chart-line"></i> Overview &amp; Charts
        </button>
        <button type="button" class="fin-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-fin-subtab="transactions" onclick="window.finSwitchSubtab('transactions')">
          <i class="fas fa-list-ul"></i> Transactions <span id="fin-subtab-tx-count" class="px-1.5 py-0.2 text-[10px] rounded-full bg-slate-800 text-slate-300">0</span>
        </button>
        <button type="button" class="fin-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-fin-subtab="import" onclick="window.finSwitchSubtab('import')">
          <i class="fas fa-cloud-upload-alt"></i> Import Statements
        </button>
        <button type="button" class="fin-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-fin-subtab="budgets" onclick="window.finSwitchSubtab('budgets')">
          <i class="fas fa-tags"></i> Budgets &amp; Rules
        </button>
        <button type="button" class="fin-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-fin-subtab="entities" onclick="window.finSwitchSubtab('entities')">
          <i class="fas fa-building text-amber-400"></i> Accounts &amp; Entities <span id="fin-subtab-entities-count" class="px-1.5 py-0.2 text-[10px] rounded-full bg-slate-800 text-amber-300 hidden">0</span>
        </button>
        <button type="button" class="fin-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-fin-subtab="networth" onclick="window.finSwitchSubtab('networth')">
          <i class="fas fa-balance-scale text-sky-400"></i> Debts &amp; Assets
        </button>
        <button type="button" class="fin-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-fin-subtab="accounts" onclick="window.finSwitchSubtab('accounts')">
          <i class="fas fa-university"></i> Banks &amp; Recurring
        </button>
      </div>"""

ACCT_ROW_CSS = """/* PORTAL_FINANCE_MERGED_CSS_START */
#tab-finance .acct-row {
    border: 1px solid transparent;
    transition: background-color 0.12s ease, border-color 0.12s ease;
}
#tab-finance .acct-row:hover {
    background-color: #2b2e34;
    border-color: #3f4552;
}
#tab-finance .acct-row.active {
    background-color: rgba(2, 132, 199, 0.16);
    border-color: rgba(56, 189, 248, 0.55);
}
/* PORTAL_FINANCE_MERGED_CSS_END */"""


def extract_main_inner(html: str, main_id: str):
    m = re.search(rf'<main\b[^>]*\bid="{re.escape(main_id)}"[^>]*>', html)
    if not m:
        return None
    open_end = m.end()
    close_m = html.find("</main>", open_end)
    if close_m == -1:
        raise RuntimeError(f"Could not find closing </main> for {main_id}")
    return (m.start(), close_m + len("</main>"), html[open_end:close_m])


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

    # Idempotency check
    if 'id="fin-pane-entities"' in html and 'id="fin-pane-networth"' in html and 'data-tab="tab-accounts"' not in html and 'data-tab="tab-networth"' not in html:
        print("[OK] Finance tabs are already merged under tab-finance ('Finance') (idempotent no-op).")
    else:
        # 1. Extract standalone <main id="tab-accounts"> and <main id="tab-networth">
        nw_block = extract_main_inner(html, "tab-networth")
        acct_block = extract_main_inner(html, "tab-accounts")
        if not nw_block or not acct_block:
            raise SystemExit(f"[ERROR] Expected both tab-networth ({bool(nw_block)}) and tab-accounts ({bool(acct_block)}).")

        nw_inner = nw_block[2]
        acct_inner = acct_block[2]

        # Clean up internal cross-tab buttons inside extracted panes
        nw_inner = re.sub(
            r'\s*<button[^>]*onclick="switchTab\(\'tab-finance\'\)"[^>]*>.*?</button>',
            "",
            nw_inner,
            flags=re.S,
        )
        acct_inner = re.sub(
            r'\s*<button[^>]*onclick="switchTab\(\'tab-finance\'\)"[^>]*>.*?</button>',
            "",
            acct_inner,
            flags=re.S,
        )

        # Remove standalone <main> elements (later offset first)
        for _, start, end in sorted(
            [("nw", nw_block[0], nw_block[1]), ("acct", acct_block[0], acct_block[1])],
            key=lambda x: x[1],
            reverse=True,
        ):
            html = html[:start] + html[end:]

        # 2. Replace nav block with single "Finance" tab button
        nav_pat = re.compile(
            re.escape("<!-- PORTAL_FINANCE_NAV_START -->") + r".*?" + re.escape("<!-- PORTAL_FINANCE_NAV_END -->"),
            re.S,
        )
        if not nav_pat.search(html):
            raise SystemExit("[ERROR] Could not locate PORTAL_FINANCE_NAV markers.")
        html = nav_pat.sub(lambda _: FINANCE_NAV_HTML, html, count=1)

        # 3. Update tab-finance heading ("Finance Hub" -> "Finance") & subtitle
        html = html.replace(
            '<i class="fas fa-chart-pie text-emerald-400"></i> Finance Hub',
            '<i class="fas fa-wallet text-emerald-400"></i> Finance',
            1,
        )
        html = html.replace(
            "Drop statements from any bank (CSV, TSV, OFX, QFX, QIF, XLSX, PDF) — auto-parsed, deduplicated, labeled, and visualized entirely inside your browser.",
            "Statements, transactions, budgets, counterparty accounts &amp; entities, debts, assets, and net worth payoff planning — all unified locally in your browser.",
            1,
        )

        # Redirect the header "Debts & Assets" quick button to the merged subtab
        html = html.replace(
            "onclick=\"switchTab('tab-networth')\"",
            "onclick=\"window.finSwitchSubtab('networth')\"",
        )
        html = html.replace(
            "onclick=\"switchTab('tab-accounts')\"",
            "onclick=\"window.finSwitchSubtab('entities')\"",
        )

        # 4. Expand sub-tab bar inside tab-finance
        tablist_pat = re.compile(r'<div class="flex flex-wrap items-center gap-1\.5" role="tablist">.*?</div>', re.S)
        # Only replace the FIRST tablist inside tab-finance
        fin_start = html.find('id="tab-finance"')
        if fin_start == -1:
            raise SystemExit("[ERROR] Could not find id=\"tab-finance\".")
        m_tl = tablist_pat.search(html, fin_start)
        if not m_tl:
            raise SystemExit("[ERROR] Could not find subtab tablist inside tab-finance.")
        html = html[:m_tl.start()] + NEW_SUBTABS_HTML + html[m_tl.end():]

        # 5. Append #fin-pane-entities and #fin-pane-networth right before </main> of tab-finance
        fin_end = html.find("</main>", fin_start)
        if fin_end == -1:
            raise SystemExit("[ERROR] Could not find closing </main> for tab-finance.")

        merged_panes = f"""
  <!-- ========================================================= -->
  <!-- SUB-TAB: ACCOUNTS & ENTITIES (AP/AR Counterparty Dept)    -->
  <!-- ========================================================= -->
  <div id="fin-pane-entities" class="hidden space-y-5">
{acct_inner}
  </div>

  <!-- ========================================================= -->
  <!-- SUB-TAB: DEBTS & ASSETS (Balance Sheet & Payoff Planner)  -->
  <!-- ========================================================= -->
  <div id="fin-pane-networth" class="hidden space-y-5">
{nw_inner}
  </div>
"""
        html = html[:fin_end] + merged_panes + html[fin_end:]

        cur.execute(
            "UPDATE page_sections SET content_html=? WHERE page_slug='portal' AND section_key='portal_app'",
            (html,),
        )
        print("[OK] Merged Finance Hub, Accounts & Entities, and Debts & Assets into single tab-finance ('Finance').")

    # Ensure scoped .acct-row CSS works inside #tab-finance
    srow = cur.execute("SELECT css_content FROM stylesheets WHERE style_key='style_portal'").fetchone()
    if srow:
        css = srow[0] or ""
        pat = re.compile(
            re.escape("/* PORTAL_FINANCE_MERGED_CSS_START */") + r".*?" + re.escape("/* PORTAL_FINANCE_MERGED_CSS_END */"),
            re.S,
        )
        if pat.search(css):
            css = pat.sub(lambda _: ACCT_ROW_CSS, css, count=1)
        else:
            css = css.rstrip() + "\n\n" + ACCT_ROW_CSS + "\n"
        cur.execute("UPDATE stylesheets SET css_content=? WHERE style_key='style_portal'", (css,))

    conn.commit()
    conn.close()
    print("[OK] Updated merged Finance CSS in style_portal.")


if __name__ == "__main__":
    main()
