#!/usr/bin/env python3
"""
Dr. Islam Akef Ebeid - Portal "The Morning News" Tab Builder
============================================================
Splits the portal dashboard into two tabs inside `portal.portal_app` (data/content.db):

  1. Home & Launchpad  - hero stats, Remember/Save-for-later, Top Favorites, Smart Search, Quick Scratchpad
  2. The Morning News  - newspaper-styled edition with the Daily Digest, Weather, Inbox Synthesis,
                         Science Desk (latest + state-of-the-art research) and the Scratchpad to-do agenda

Idempotent: safe to re-run. The weather / digest / inbox widgets are always regenerated from
scripts/setup_portal_dashboard_widgets.py (single source of truth) and moved into the new tab.

Usage:
    python scripts/setup_morning_news_tab.py
    python scripts/sync_content.py --export-only
"""

import re
import sqlite3
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = REPO_ROOT / "data" / "content.db"
sys.path.insert(0, str(Path(__file__).resolve().parent))

from setup_portal_dashboard_widgets import (  # noqa: E402
    DASHBOARD_WIDGETS_HTML,
    WIDGETS_START,
    WIDGETS_END,
)

TAB_START = "<!-- MORNING_NEWS_TAB_START -->"
TAB_END = "<!-- MORNING_NEWS_TAB_END -->"
NAV_START = "<!-- MORNING_NEWS_NAV_START -->"
NAV_END = "<!-- MORNING_NEWS_NAV_END -->"

NAV_HTML = f"""{NAV_START}
<button class="tab-btn px-4 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-news">
<i class="far fa-newspaper text-amber-300"></i>
<span>The Morning News</span>
</button>
{NAV_END}"""

# ---------------------------------------------------------------------------
# Newspaper stylesheet (scoped to #tab-news so nothing else in the portal changes)
# ---------------------------------------------------------------------------
NEWS_CSS = r"""
@import url('https://fonts.googleapis.com/css2?family=UnifrakturMaguntia&family=Playfair+Display:ital,wght@0,700;0,900;1,700&family=Libre+Baskerville:ital,wght@0,400;0,700;1,400&display=swap');

#tab-news { --np-paper:#fbf9f3; --np-ink:#121212; --np-ink-2:#363636; --np-ink-3:#6b6b6b; --np-rule:#cfc8b6; --np-rule-dark:#121212; --np-link:#326891;
  --np-serif:'Libre Baskerville',Georgia,'Times New Roman',serif; --np-display:'Playfair Display',Georgia,'Times New Roman',serif; --np-black:'UnifrakturMaguntia','Old English Text MT','Playfair Display',Georgia,serif; }
#tab-news .np-sheet { background:var(--np-paper); color:var(--np-ink); font-family:var(--np-serif); padding:22px 34px 38px; box-shadow:0 0 0 1px #0002,0 18px 50px #0007; border-radius:2px; }
@media (max-width:640px){ #tab-news .np-sheet{ padding:14px 14px 28px; } }

/* ---- Masthead ---- */
#tab-news .np-masthead { text-align:center; padding-bottom:6px; }
#tab-news .np-strip { display:flex; justify-content:space-between; align-items:flex-end; gap:12px; font-size:.68rem; letter-spacing:.08em; text-transform:uppercase; color:var(--np-ink-2); font-family:var(--np-display); border-bottom:1px solid var(--np-rule-dark); padding-bottom:5px; }
#tab-news .np-strip > div { flex:1; }
#tab-news .np-strip > div:first-child { text-align:left; }
#tab-news .np-strip > div:last-child { text-align:right; }
#tab-news .np-title { font-family:var(--np-black); font-weight:400; font-size:clamp(2.6rem,7.2vw,5.4rem); line-height:1.02; margin:10px 0 4px; letter-spacing:.01em; color:var(--np-ink); }
#tab-news .np-dateline { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; border-top:3px double var(--np-rule-dark); border-bottom:1px solid var(--np-rule-dark); padding:6px 2px; font-family:var(--np-display); font-size:.78rem; letter-spacing:.04em; color:var(--np-ink); }
#tab-news .np-dateline strong { font-weight:900; }
#tab-news .np-sections { display:flex; flex-wrap:wrap; gap:4px 18px; }
#tab-news .np-sections a { color:var(--np-ink); text-decoration:none; text-transform:uppercase; font-size:.68rem; letter-spacing:.12em; font-weight:700; border-bottom:1px solid transparent; padding-bottom:1px; cursor:pointer; }
#tab-news .np-sections a:hover { border-bottom-color:var(--np-ink); }
#tab-news .np-motto { font-family:var(--np-display); font-style:italic; font-size:.8rem; color:var(--np-ink-3); }

/* ---- Section chrome ---- */
#tab-news .np-stack > * + * { margin-top:30px; }
#tab-news .np-sheet section.np-section, #tab-news .np-sheet section.np-desk { background:transparent; border:0; border-top:4px solid var(--np-rule-dark); border-radius:0; box-shadow:none; padding:12px 0 0; }
#tab-news .np-sheet h2 { font-family:var(--np-display); font-weight:900; font-size:1.55rem; line-height:1.15; color:var(--np-ink); letter-spacing:-.005em; }
#tab-news .np-sheet h3 { font-family:var(--np-display); font-weight:900; color:var(--np-ink); line-height:1.2; }
#tab-news .np-sheet h4 { font-family:var(--np-display); font-weight:700; color:var(--np-ink); line-height:1.25; }
@media (min-width:1024px){ #tab-news #dashboard-weather-widget { border-left:1px solid var(--np-rule); padding-left:24px; margin-left:0; } #tab-news #dashboard-intel-row { column-gap:24px; } }

/* ---- Tailwind (dark) -> newsprint remapping for every widget and JS-rendered card ---- */
#tab-news .np-sheet [class*="bg-slate-9"], #tab-news .np-sheet [class*="bg-gradient"] { background:transparent; background-image:none; }
#tab-news .np-sheet [class*="bg-slate-8"], #tab-news .np-sheet [class*="bg-slate-7"] { background:#efe9dc; }
#tab-news .np-sheet [class*="bg-emerald-"][class*="/1"], #tab-news .np-sheet [class*="bg-teal-"][class*="/1"], #tab-news .np-sheet [class*="bg-sky-"][class*="/1"], #tab-news .np-sheet [class*="bg-indigo-"][class*="/1"], #tab-news .np-sheet [class*="bg-amber-"][class*="/1"], #tab-news .np-sheet [class*="bg-rose-"][class*="/1"] { background:#efe9dc; }
#tab-news .np-sheet [class*="border-slate"] { border-color:var(--np-rule); }
#tab-news .np-sheet [class*="border-emerald"], #tab-news .np-sheet [class*="border-teal"], #tab-news .np-sheet [class*="border-sky"], #tab-news .np-sheet [class*="border-amber"], #tab-news .np-sheet [class*="border-indigo"] { border-color:#c3bba6; }
#tab-news .np-sheet [class*="border-rose"] { border-color:#c98d92; }
#tab-news .np-sheet [class*="rounded"] { border-radius:2px; }
#tab-news .np-sheet [class*="shadow"] { box-shadow:none; }
#tab-news .np-sheet .text-white, #tab-news .np-sheet [class*="text-slate-1"], #tab-news .np-sheet [class*="text-slate-2"] { color:var(--np-ink); }
#tab-news .np-sheet [class*="text-slate-3"] { color:var(--np-ink-2); }
#tab-news .np-sheet [class*="text-slate-4"], #tab-news .np-sheet [class*="text-slate-5"], #tab-news .np-sheet [class*="text-slate-6"] { color:var(--np-ink-3); }
#tab-news .np-sheet [class*="text-sky-"], #tab-news .np-sheet [class*="text-indigo-"], #tab-news .np-sheet [class*="text-blue-"] { color:var(--np-link); }
#tab-news .np-sheet [class*="text-emerald-"], #tab-news .np-sheet [class*="text-teal-"] { color:#2d6a4f; }
#tab-news .np-sheet [class*="text-amber-"] { color:#8a5a00; }
#tab-news .np-sheet [class*="text-rose-"] { color:#a31621; }
#tab-news .np-sheet a { color:var(--np-link); }
#tab-news .np-sheet [class*="text-xs"] { font-size:.86rem; line-height:1.55; }
#tab-news .np-sheet [class*="text-[11px]"] { font-size:.8rem; line-height:1.5; }
#tab-news .np-sheet [class*="text-[10px]"] { font-size:.7rem; }
#tab-news .np-sheet [class*="text-[9px]"] { font-size:.64rem; }
#tab-news .np-sheet [class*="font-mono"] { font-family:var(--np-display); letter-spacing:.02em; }
#tab-news .np-sheet [class*="w-9 h-9"], #tab-news .np-sheet [class*="w-12 h-12"] { background:transparent; }
#tab-news .np-sheet [class*="w-9 h-9"] { display:none; }

/* Buttons, inputs */
#tab-news .np-sheet button[class*="bg-slate"], #tab-news .np-sheet button[class*="border-"] { background:transparent; color:var(--np-ink); border:1px solid var(--np-ink); text-transform:uppercase; letter-spacing:.06em; font-family:var(--np-display); font-weight:700; }
#tab-news .np-sheet button[class*="bg-slate"]:hover, #tab-news .np-sheet button[class*="border-"]:hover { background:var(--np-ink); color:#fff; }
#tab-news .np-sheet button[class*="bg-teal-6"], #tab-news .np-sheet button[class*="bg-emerald-6"], #tab-news .np-sheet button[class*="bg-amber-5"], #tab-news .np-sheet button[class*="bg-sky-6"] { background:var(--np-ink); color:#fff; border:1px solid var(--np-ink); }
#tab-news .np-sheet button[class*="bg-teal-6"]:hover, #tab-news .np-sheet button[class*="bg-emerald-6"]:hover { background:#333; }
#tab-news .np-sheet button i { color:inherit !important; }
#tab-news .np-sheet .inbox-news-pill.bg-emerald-600, #tab-news .np-sheet .inbox-news-pill[class*="bg-emerald-6"] { background:var(--np-ink); color:#fff; }
#tab-news .np-sheet input, #tab-news .np-sheet select, #tab-news .np-sheet textarea { background:#fff; color:var(--np-ink); border:1px solid #8c8575; border-radius:0; font-family:var(--np-serif); }
#tab-news .np-sheet input::placeholder, #tab-news .np-sheet textarea::placeholder { color:#8a8576; }
#tab-news .np-sheet input[type="checkbox"] { accent-color:#121212; }

/* ---- Daily Digest (curated news): newspaper columns ---- */
#tab-news #dashboard-news-list { column-count:2; column-gap:30px; column-rule:1px solid var(--np-rule); max-height:none; overflow:visible; padding:0; display:block; }
#tab-news #dashboard-news-list > * { break-inside:avoid; margin:0 0 16px; padding:0 0 14px; border:0; border-bottom:1px solid var(--np-rule); background:transparent; display:block; }
#tab-news #dashboard-news-list > *:first-child { column-span:all; border-bottom:2px solid var(--np-rule-dark); }
#tab-news #dashboard-news-list > *:first-child h3, #tab-news #dashboard-news-list > *:first-child h4 { font-size:1.9rem; line-height:1.12; }
@media (max-width:760px){ #tab-news #dashboard-news-list { column-count:1; } }

/* ---- Inbox synthesis: newspaper columns ---- */
#tab-news #dashboard-inbox-news-body > .grid { display:block; column-count:3; column-gap:30px; column-rule:1px solid var(--np-rule); max-height:none; overflow:visible; padding:0; }
#tab-news #dashboard-inbox-news-body > .grid > * { break-inside:avoid; margin:0 0 16px; padding:0 0 14px; border:0; border-bottom:1px solid var(--np-rule); display:block; }
#tab-news #dashboard-inbox-news-body > article h3 { font-size:2rem; line-height:1.1; }
#tab-news #dashboard-inbox-news-body > article { border-width:0 0 2px; border-bottom:2px solid var(--np-rule-dark); padding:6px 0 16px; margin-bottom:18px; }
#tab-news #dashboard-inbox-news-body > div:first-child { border:0; border-top:1px solid var(--np-rule-dark); border-bottom:1px solid var(--np-rule-dark); padding:10px 2px; margin-bottom:14px; font-style:italic; }
#tab-news #dashboard-inbox-news-body ul.max-h-\[640px\], #tab-news #dashboard-inbox-news-body .max-h-\[640px\] { max-height:none; overflow:visible; }
@media (max-width:1023px){ #tab-news #dashboard-inbox-news-body > .grid { column-count:2; } }
@media (max-width:640px){ #tab-news #dashboard-inbox-news-body > .grid { column-count:1; } }

/* ---- Weather ---- */
#tab-news #weather-current-box { background:transparent; border:0; border-top:1px solid var(--np-rule-dark); border-bottom:1px solid var(--np-rule-dark); border-radius:0; }
#tab-news #weather-current-temp { font-family:var(--np-display); font-weight:900; font-size:2.6rem; color:var(--np-ink); }
#tab-news #weather-forecast-grid > * { background:transparent; border:0; border-left:1px solid var(--np-rule); border-radius:0; }
#tab-news #weather-forecast-grid > *:first-child { border-left:0; }

/* ---- Science Desk ---- */
#tab-news .np-desk-head { display:flex; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; gap:10px; }
#tab-news .np-kicker { font-family:var(--np-display); font-size:.68rem; letter-spacing:.16em; text-transform:uppercase; font-weight:700; color:#a31621; }
#tab-news .np-desk-sub { font-size:.82rem; color:var(--np-ink-3); font-style:italic; margin-top:2px; }
#tab-news .np-ctrls { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
#tab-news .np-btn { font-family:var(--np-display); font-weight:700; font-size:.68rem; letter-spacing:.07em; text-transform:uppercase; background:transparent; color:var(--np-ink); border:1px solid var(--np-ink); padding:5px 10px; cursor:pointer; line-height:1.2; }
#tab-news .np-btn:hover, #tab-news .np-btn.is-on { background:var(--np-ink); color:#fff; }
#tab-news .np-btn:disabled { opacity:.5; cursor:wait; }
#tab-news .np-seg { display:inline-flex; }
#tab-news .np-seg .np-btn + .np-btn { margin-left:-1px; }
#tab-news .np-select { font-family:var(--np-display); font-size:.72rem; padding:4px 6px; }
#tab-news .np-status { font-family:var(--np-display); font-size:.72rem; letter-spacing:.04em; color:var(--np-ink-3); margin:8px 0 0; }
#tab-news .np-status b { color:var(--np-ink); }
#tab-news .np-src-ok { color:#2d6a4f; } #tab-news .np-src-fail { color:#a31621; } #tab-news .np-src-wait { color:#8a5a00; }
#tab-news .np-pills { display:flex; flex-wrap:wrap; gap:4px 16px; margin:14px 0 4px; padding:7px 0; border-top:1px solid var(--np-rule-dark); border-bottom:1px solid var(--np-rule); }
#tab-news .np-pill { background:none; border:0; border-bottom:2px solid transparent; font-family:var(--np-display); font-size:.72rem; letter-spacing:.1em; text-transform:uppercase; font-weight:700; color:var(--np-ink-3); cursor:pointer; padding:2px 0; }
#tab-news .np-pill:hover { color:var(--np-ink); }
#tab-news .np-pill.is-on { color:var(--np-ink); border-bottom-color:var(--np-ink); }
#tab-news .np-pill small { font-weight:400; opacity:.7; }
#tab-news .np-drawer { margin-top:12px; padding:12px; border:1px solid var(--np-rule-dark); background:#f3eee0; }
#tab-news .np-drawer textarea { width:100%; min-height:150px; font-family:ui-monospace,Consolas,monospace; font-size:.78rem; padding:8px; }
#tab-news .np-brief { margin:14px 0 4px; padding:12px 16px; border-left:4px solid var(--np-ink); background:#f3eee0; font-size:.9rem; line-height:1.6; }
#tab-news .np-brief b { font-family:var(--np-display); }
#tab-news .np-research-top { display:grid; grid-template-columns:minmax(0,1.7fr) minmax(0,1fr); gap:0 28px; margin-top:12px; }
#tab-news .np-research-top > .np-lead { padding-right:28px; border-right:1px solid var(--np-rule); }
#tab-news .np-research-cols { column-count:3; column-gap:30px; column-rule:1px solid var(--np-rule); margin-top:18px; padding-top:16px; border-top:2px solid var(--np-rule-dark); }
#tab-news .np-research-cols > .np-item, #tab-news .np-side > .np-item { break-inside:avoid; }
@media (max-width:1023px){ #tab-news .np-research-top { grid-template-columns:1fr; } #tab-news .np-research-top > .np-lead { border-right:0; padding-right:0; } #tab-news .np-research-cols { column-count:2; } }
@media (max-width:640px){ #tab-news .np-research-cols { column-count:1; } }
#tab-news .np-item { padding:0 0 14px; margin:0 0 14px; border-bottom:1px solid var(--np-rule); }
#tab-news .np-item .np-topic { font-family:var(--np-display); font-size:.62rem; letter-spacing:.14em; text-transform:uppercase; font-weight:700; color:#a31621; }
#tab-news .np-item a.np-hl { font-family:var(--np-display); font-weight:900; color:var(--np-ink); text-decoration:none; font-size:1.05rem; line-height:1.22; display:block; margin:3px 0 4px; }
#tab-news .np-item a.np-hl:hover { text-decoration:underline; }
#tab-news .np-lead a.np-hl { font-size:1.95rem; line-height:1.12; margin:6px 0 8px; }
#tab-news .np-item .np-by { font-family:var(--np-display); font-style:italic; font-size:.8rem; color:var(--np-ink-2); }
#tab-news .np-item .np-meta { font-family:var(--np-display); font-size:.7rem; letter-spacing:.04em; color:var(--np-ink-3); margin-top:2px; }
#tab-news .np-item .np-meta .np-tag { display:inline-block; border:1px solid var(--np-rule); padding:0 5px; margin-right:4px; text-transform:uppercase; font-size:.6rem; letter-spacing:.08em; color:var(--np-ink-2); }
#tab-news .np-item .np-tag.is-hot { border-color:#a31621; color:#a31621; }
#tab-news .np-item p { font-size:.88rem; line-height:1.6; color:var(--np-ink-2); margin:6px 0 0; }
#tab-news .np-item .np-why { font-style:italic; color:var(--np-ink); border-left:2px solid var(--np-ink); padding-left:8px; margin-top:6px; font-size:.82rem; }
#tab-news .np-scholar { margin-top:16px; padding-top:10px; border-top:1px solid var(--np-rule-dark); font-family:var(--np-display); font-size:.72rem; color:var(--np-ink-3); display:flex; flex-wrap:wrap; gap:4px 12px; align-items:center; }
#tab-news .np-scholar a { color:var(--np-link); text-decoration:none; } #tab-news .np-scholar a:hover { text-decoration:underline; }
#tab-news .np-empty { padding:28px 10px; text-align:center; font-style:italic; color:var(--np-ink-3); border:1px dashed var(--np-rule); margin-top:12px; }

/* ---- Agenda (to-do list at the end of the page) ---- */
#tab-news .np-agenda-add { display:flex; flex-wrap:wrap; gap:8px; margin:12px 0 4px; }
#tab-news .np-agenda-add input[type="text"] { flex:1; min-width:200px; padding:8px 10px; font-size:.88rem; }
#tab-news .np-agenda-cols { column-count:2; column-gap:30px; column-rule:1px solid var(--np-rule); margin-top:10px; }
@media (max-width:760px){ #tab-news .np-agenda-cols { column-count:1; } }
#tab-news .np-task { break-inside:avoid; display:flex; align-items:flex-start; gap:10px; padding:8px 0; border-bottom:1px dotted #a8a290; }
#tab-news .np-task input { margin-top:5px; flex-shrink:0; width:15px; height:15px; }
#tab-news .np-task .np-task-body { flex:1; min-width:0; }
#tab-news .np-task .np-task-text { font-size:.92rem; line-height:1.45; color:var(--np-ink); }
#tab-news .np-task.is-done .np-task-text { text-decoration:line-through; color:var(--np-ink-3); }
#tab-news .np-task .np-task-meta { display:flex; flex-wrap:wrap; gap:4px 8px; align-items:center; margin-top:3px; font-family:var(--np-display); font-size:.68rem; letter-spacing:.05em; text-transform:uppercase; color:var(--np-ink-3); }
#tab-news .np-task .np-chip { border:1px solid var(--np-rule); padding:0 5px; color:var(--np-ink-2); }
#tab-news .np-task .np-chip.hot { border-color:#a31621; color:#a31621; font-weight:700; }
#tab-news .np-task .np-chip.warn { border-color:#8a5a00; color:#8a5a00; }
#tab-news .np-task a.np-chip { text-decoration:none; color:var(--np-link); border-color:#9fb8cc; }
#tab-news .np-task .np-x { background:none; border:0; color:var(--np-ink-3); cursor:pointer; font-size:.8rem; opacity:0; transition:opacity .15s; }
#tab-news .np-task:hover .np-x { opacity:1; }
#tab-news .np-task .np-x:hover { color:#a31621; }
#tab-news details.np-done summary { cursor:pointer; font-family:var(--np-display); font-size:.74rem; letter-spacing:.1em; text-transform:uppercase; font-weight:700; margin-top:14px; color:var(--np-ink-3); }
#tab-news .np-colophon { margin-top:30px; padding-top:8px; border-top:3px double var(--np-rule-dark); text-align:center; font-family:var(--np-display); font-style:italic; font-size:.74rem; color:var(--np-ink-3); }
"""

# ---------------------------------------------------------------------------
# Science Desk widget (rendered by portal.js: window.refreshResearchDesk & friends)
# ---------------------------------------------------------------------------
RESEARCH_HTML = """<!-- MORNING_NEWS_RESEARCH_START -->
<section id="dashboard-research-widget" class="np-desk">
  <div class="np-desk-head">
    <div>
      <div class="np-kicker">The Science Desk</div>
      <h2>Latest &amp; State-of-the-Art Research</h2>
      <p class="np-desk-sub">Newly published work and the field&rsquo;s most-cited recent papers, matched to your research interests &mdash; from OpenAlex, Europe PMC (PubMed &amp; preprints) and arXiv, with one-click Google Scholar searches.</p>
    </div>
    <div class="np-ctrls">
      <div class="np-seg" role="group" aria-label="Research view">
        <button type="button" class="np-btn is-on" id="research-view-latest" onclick="setResearchView('latest')">Latest</button>
        <button type="button" class="np-btn" id="research-view-sota" onclick="setResearchView('sota')">State of the Art</button>
      </div>
      <select id="research-window-select" class="np-btn np-select" onchange="setResearchWindow(this.value)" title="Publication window (Latest view)">
        <option value="7">Past 7 days</option>
        <option value="14">Past 14 days</option>
        <option value="30" selected>Past 30 days</option>
        <option value="90">Past 90 days</option>
      </select>
      <button type="button" class="np-btn" onclick="toggleResearchTopicsDrawer()" title="Edit the research-interest keywords used for the search">Keywords</button>
      <button type="button" class="np-btn" id="research-brief-btn" onclick="generateResearchBrief()" title="Gemini reads the top papers and explains why they matter to your work">AI Brief</button>
      <button type="button" class="np-btn" id="research-refresh-btn" onclick="refreshResearchDesk(true)">Refresh</button>
    </div>
  </div>

  <div id="research-topics-drawer" class="np-drawer" hidden>
    <div class="np-kicker" style="margin-bottom:6px">Your Research Interests (one per line: <em>Label | search phrase</em>; start a line with # to disable)</div>
    <textarea id="research-topics-input" spellcheck="false"></textarea>
    <div class="np-ctrls" style="margin-top:8px">
      <button type="button" class="np-btn is-on" onclick="saveResearchTopics()">Save &amp; Refresh</button>
      <button type="button" class="np-btn" onclick="resetResearchTopics()">Reset to defaults</button>
      <button type="button" class="np-btn" onclick="toggleResearchTopicsDrawer(false)">Close</button>
    </div>
  </div>

  <div id="research-status" class="np-status"></div>
  <div id="research-topic-pills" class="np-pills" hidden></div>
  <div id="research-brief-box" hidden></div>
  <div id="research-desk-body">
    <div class="np-empty">The Science Desk files its first edition when you open this page&hellip;</div>
  </div>
  <div id="research-scholar-links" class="np-scholar" hidden></div>
</section>
<!-- MORNING_NEWS_RESEARCH_END -->"""

# ---------------------------------------------------------------------------
# Agenda (mirror of the Scratchpad Studio task list)
# ---------------------------------------------------------------------------
AGENDA_HTML = """<!-- MORNING_NEWS_AGENDA_START -->
<section id="news-agenda-widget" class="np-desk">
  <div class="np-desk-head">
    <div>
      <div class="np-kicker">Today&rsquo;s Agenda</div>
      <h2>To-Do List &amp; Action Items</h2>
      <p class="np-desk-sub" id="news-agenda-sub">Live mirror of Scratchpad Studio &rarr; Immediate Tasks, including action items pulled from your inbox.</p>
    </div>
    <div class="np-ctrls">
      <button type="button" class="np-btn" data-inbox-todo-btn="1" onclick="extractInboxActionItemsToTasks()" title="Extract action items from your connected inboxes">Pull from Inbox</button>
      <button type="button" class="np-btn" onclick="switchTab('tab-scratchpad')">Open Task Manager</button>
    </div>
  </div>
  <form class="np-agenda-add" onsubmit="addNewsAgendaTask(event)">
    <input type="text" id="news-agenda-input" placeholder="Add a task to today&rsquo;s agenda&hellip;" autocomplete="off" />
    <select id="news-agenda-priority" class="np-btn np-select">
      <option value="normal">Normal</option>
      <option value="high">High priority</option>
      <option value="milestone">Milestone</option>
    </select>
    <button type="submit" class="np-btn is-on">Add</button>
  </form>
  <div id="news-agenda-count" class="np-status"></div>
  <div id="news-agenda-list" class="np-agenda-cols"></div>
</section>
<!-- MORNING_NEWS_AGENDA_END -->"""


def build_tab_html() -> str:
    return f"""{TAB_START}
<main class="tab-content hidden flex-1 max-w-7xl mx-auto w-full px-3 sm:px-6 lg:px-8 py-8" id="tab-news">
<style id="morning-news-css">{NEWS_CSS}</style>
<div class="np-sheet">
  <header class="np-masthead">
    <div class="np-strip">
      <div id="np-edition-left">Personal Executive Edition</div>
      <div id="np-edition-mid">Late City Edition</div>
      <div id="np-edition-right">All the news that&rsquo;s fit to synthesize</div>
    </div>
    <h1 class="np-title">The Morning News</h1>
    <div class="np-dateline">
      <span><strong id="np-date">&nbsp;</strong> <span id="np-updated" style="opacity:.7"></span></span>
      <nav class="np-sections" aria-label="Sections">
        <a onclick="scrollToNewsSection('dashboard-news-widget')">The Digest</a>
        <a onclick="scrollToNewsSection('dashboard-weather-widget')">Weather</a>
        <a onclick="scrollToNewsSection('dashboard-inbox-news-widget')">Inbox</a>
        <a onclick="scrollToNewsSection('dashboard-research-widget')">Science Desk</a>
        <a onclick="scrollToNewsSection('news-agenda-widget')">Agenda</a>
      </nav>
      <button type="button" class="np-btn" onclick="refreshMorningNewsEdition()" title="Refresh the curated news, weather and research desk">Refresh Edition</button>
    </div>
  </header>

  <div class="np-stack" style="margin-top:22px">
{DASHBOARD_WIDGETS_HTML}
{RESEARCH_HTML}
{AGENDA_HTML}
  </div>
  <footer class="np-colophon">Compiled for Dr. Islam Akef Ebeid &middot; Stories synthesized by Gemini from your bookmarks, inboxes &amp; the open scholarly record &middot; Google Scholar is linked, not scraped.</footer>
</div>
</main>
{TAB_END}"""


def strip_block(html: str, start: str, end: str) -> str:
    pat = re.compile(r"\s*" + re.escape(start) + r".*?" + re.escape(end), re.S)
    return pat.sub("", html)


def main():
    if not DB_PATH.exists():
        raise SystemExit(f"[ERROR] Database not found: {DB_PATH}")
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()
    row = cur.execute(
        "SELECT id, content_html FROM page_sections WHERE page_slug='portal' AND section_key='portal_app'"
    ).fetchone()
    if not row:
        raise SystemExit("[ERROR] portal.portal_app section not found")
    sid, html = row

    # 1. Remove old widget block (wherever it lives) + any previous Morning News tab / nav.
    html = strip_block(html, WIDGETS_START, WIDGETS_END)
    html = strip_block(html, TAB_START, TAB_END)
    html = strip_block(html, NAV_START, NAV_END)

    # 2. Insert the new tab right after the dashboard <main> (before the TAB 2 banner comment).
    marker = "<!-- TAB 2: BOOKMARKS EXPLORER -->"
    m_idx = html.find(marker)
    if m_idx == -1:
        raise SystemExit("[ERROR] Could not find the 'TAB 2: BOOKMARKS EXPLORER' marker in portal_app")
    banner_idx = html.rfind("<!-- ====", 0, m_idx)
    insert_at = banner_idx if banner_idx != -1 else m_idx
    html = html[:insert_at] + build_tab_html() + "\n" + html[insert_at:]

    # 3. Nav button right after the dashboard tab button.
    nav_pat = re.compile(r'(<button[^>]*data-tab="tab-dashboard"[^>]*>.*?</button>)', re.S)
    nm = nav_pat.search(html)
    if not nm:
        raise SystemExit("[ERROR] Dashboard nav button not found")
    html = html[: nm.end()] + "\n" + NAV_HTML + html[nm.end():]
    html = html.replace("<span>Dashboard &amp; Launchpad</span>", "<span>Home &amp; Launchpad</span>")

    cur.execute("UPDATE page_sections SET content_html = ? WHERE id = ?", (html, sid))
    conn.commit()
    conn.close()
    print("[OK] Built 'The Morning News' tab and slimmed the dashboard into 'Home & Launchpad'.")


if __name__ == "__main__":
    main()
