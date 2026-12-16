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
# Newspaper stylesheet (blended dark charcoal-gray NYT broadsheet for #tab-news)
# ---------------------------------------------------------------------------
NEWS_CSS = r"""
#tab-news { --np-paper:transparent; --np-surface:#222428; --np-ink:#f1f3f5; --np-ink-2:#cfd4dc; --np-ink-3:#969da8; --np-rule:#353942; --np-rule-dark:#8b929e; --np-link:#7dd3fc; --np-accent:#f87171;
  --np-serif:'Libre Baskerville','Linux Libertine',Georgia,'Times New Roman',serif; --np-display:'Playfair Display','Linux Libertine',Georgia,'Times New Roman',serif; --np-black:'UnifrakturMaguntia','Old English Text MT','Playfair Display',Georgia,serif; --np-ar:'Amiri','Cairo','Noto Naskh Arabic','Traditional Arabic',Tahoma,serif; }
#tab-news .np-sheet { background:transparent !important; color:var(--np-ink); font-family:var(--np-serif); max-width:1300px; margin:0 auto; padding:18px 36px 48px; border:0 !important; box-shadow:none !important; border-radius:0; }
@media (max-width:768px){ #tab-news .np-sheet{ padding:12px 14px 30px; } }

/* ---- Masthead (NYT Broadsheet blended into Dark Gray) ---- */
#tab-news .np-masthead { text-align:center; padding-bottom:4px; }
#tab-news .np-strip { display:flex; justify-content:space-between; align-items:center; gap:12px; font-size:.65rem; letter-spacing:.1em; text-transform:uppercase; color:var(--np-ink-3); font-family:var(--np-display); border-bottom:1px solid var(--np-rule); padding-bottom:6px; }
#tab-news .np-strip > div { flex:1; }
#tab-news .np-strip > div:first-child { text-align:left; }
#tab-news .np-strip > div:last-child { text-align:right; }
#tab-news .np-title { font-family:var(--np-black); font-weight:400; font-size:clamp(2.8rem,6.6vw,5.1rem); line-height:1.02; margin:14px 0 10px; letter-spacing:.01em; color:var(--np-ink); }
#tab-news .np-dateline { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px 16px; border-top:1px solid var(--np-rule-dark); border-bottom:3px double var(--np-rule-dark); padding:7px 4px; font-family:var(--np-display); font-size:.76rem; letter-spacing:.05em; color:var(--np-ink); }
#tab-news .np-sections { display:flex; flex-wrap:wrap; gap:6px 22px; align-items:center; }
#tab-news .np-sections a { color:var(--np-ink); text-decoration:none; text-transform:uppercase; font-size:.69rem; letter-spacing:.12em; font-weight:700; border-bottom:2px solid transparent; padding-bottom:1px; cursor:pointer; }
#tab-news .np-sections a:hover { border-bottom-color:var(--np-ink); }

/* ---- Section chrome ---- */
#tab-news .np-stack > * + * { margin-top:34px; }
#tab-news .np-sheet section.np-section, #tab-news .np-sheet section.np-desk { background:transparent !important; border:0 !important; border-top:2px solid var(--np-rule-dark) !important; border-radius:0 !important; box-shadow:none !important; padding:14px 0 0 !important; }
#tab-news .np-sheet h2 { font-family:var(--np-display); font-weight:900; font-size:1.55rem; line-height:1.15; color:var(--np-ink) !important; letter-spacing:-.01em; }
#tab-news .np-sheet h3 { font-family:var(--np-display); font-weight:900; color:var(--np-ink) !important; line-height:1.2; }
#tab-news .np-sheet h4 { font-family:var(--np-display); font-weight:700; color:var(--np-ink) !important; line-height:1.25; }
#tab-news #dashboard-intel-row { align-items:start !important; row-gap:22px; }
@media (min-width:1024px){
  #tab-news #dashboard-intel-row { column-gap:28px; }
  #tab-news #dashboard-weather-widget { border:0 !important; border-top:2px solid var(--np-rule-dark) !important; border-left:1px solid var(--np-rule) !important; background:transparent !important; padding:12px 0 8px 22px !important; align-self:start !important; height:auto !important; gap:10px !important; }
}

/* ---- Blended dark-gray remapping inside #tab-news ---- */
#tab-news .np-sheet [class*="bg-slate-"], #tab-news .np-sheet [class*="bg-gradient"],
#tab-news .np-sheet [class*="bg-emerald-"][class*="/1"], #tab-news .np-sheet [class*="bg-teal-"][class*="/1"], #tab-news .np-sheet [class*="bg-sky-"][class*="/1"], #tab-news .np-sheet [class*="bg-indigo-"][class*="/1"], #tab-news .np-sheet [class*="bg-amber-"][class*="/1"], #tab-news .np-sheet [class*="bg-rose-"][class*="/1"] { background:transparent !important; background-image:none !important; }
#tab-news .np-sheet [class*="border-slate"] { border-color:var(--np-rule); }
#tab-news .np-sheet [class*="border-emerald"], #tab-news .np-sheet [class*="border-teal"], #tab-news .np-sheet [class*="border-sky"], #tab-news .np-sheet [class*="border-amber"], #tab-news .np-sheet [class*="border-indigo"] { border-color:#4b5563; }
#tab-news .np-sheet [class*="border-rose"] { border-color:#7f1d1d; }
#tab-news .np-sheet [class*="rounded"] { border-radius:2px; }
#tab-news .np-sheet [class*="shadow"] { box-shadow:none; }
#tab-news .np-sheet .text-white, #tab-news .np-sheet [class*="text-slate-1"], #tab-news .np-sheet [class*="text-slate-2"] { color:var(--np-ink); }
#tab-news .np-sheet [class*="text-slate-3"] { color:var(--np-ink-2); }
#tab-news .np-sheet [class*="text-slate-4"], #tab-news .np-sheet [class*="text-slate-5"], #tab-news .np-sheet [class*="text-slate-6"] { color:var(--np-ink-3); }
#tab-news .np-sheet [class*="text-sky-"], #tab-news .np-sheet [class*="text-indigo-"], #tab-news .np-sheet [class*="text-blue-"] { color:var(--np-link); }
#tab-news .np-sheet [class*="text-emerald-"], #tab-news .np-sheet [class*="text-teal-"] { color:#34d399; }
#tab-news .np-sheet [class*="text-amber-"] { color:#fbbf24; }
#tab-news .np-sheet [class*="text-rose-"] { color:#f87171; }
#tab-news .np-sheet a { color:var(--np-link); }
#tab-news .np-sheet [class*="text-xs"] { font-size:.86rem; line-height:1.55; }
#tab-news .np-sheet [class*="text-[11px]"] { font-size:.8rem; line-height:1.5; }
#tab-news .np-sheet [class*="text-[10px]"] { font-size:.7rem; }
#tab-news .np-sheet [class*="text-[9px]"] { font-size:.64rem; }
#tab-news .np-sheet [class*="font-mono"] { font-family:var(--np-display); letter-spacing:.02em; }
#tab-news .np-sheet [class*="w-9 h-9"], #tab-news .np-sheet [class*="w-12 h-12"] { background:transparent; }
#tab-news .np-sheet [class*="w-9 h-9"] { display:none; }

/* Buttons, inputs */
#tab-news .np-sheet button[class*="bg-slate"], #tab-news .np-sheet button[class*="border-"] { background:transparent !important; color:var(--np-ink) !important; border:1px solid #6b7280; text-transform:uppercase; letter-spacing:.06em; font-family:var(--np-display); font-weight:700; }
#tab-news .np-sheet button[class*="bg-slate"]:hover, #tab-news .np-sheet button[class*="border-"]:hover { background:#e5e7eb !important; color:#18191c !important; border-color:#e5e7eb !important; }
#tab-news .np-sheet button[class*="bg-teal-6"], #tab-news .np-sheet button[class*="bg-emerald-6"], #tab-news .np-sheet button[class*="bg-amber-5"]:not([class*="/1"]):not([class*="/2"]), #tab-news .np-sheet button[class*="bg-sky-6"] { background:#e5e7eb !important; color:#18191c !important; border:1px solid #e5e7eb !important; }
#tab-news .np-sheet button[class*="bg-teal-6"]:hover, #tab-news .np-sheet button[class*="bg-emerald-6"]:hover, #tab-news .np-sheet button[class*="bg-amber-5"]:not([class*="/1"]):not([class*="/2"]):hover, #tab-news .np-sheet button[class*="bg-sky-6"]:hover { background:#ffffff !important; color:#18191c !important; border-color:#ffffff !important; }
#tab-news .np-sheet button * { color:inherit !important; }
#tab-news .np-sheet .inbox-news-pill.bg-emerald-600, #tab-news .np-sheet .inbox-news-pill[class*="bg-emerald-6"] { background:#e5e7eb !important; color:#18191c !important; border-color:#e5e7eb !important; }
#tab-news .np-sheet input, #tab-news .np-sheet select, #tab-news .np-sheet textarea { background:var(--np-surface); color:var(--np-ink); border:1px solid #424752; border-radius:0; font-family:var(--np-serif); }
#tab-news .np-sheet input::placeholder, #tab-news .np-sheet textarea::placeholder { color:#8b929e; }
#tab-news .np-sheet input[type="checkbox"] { accent-color:#38bdf8; }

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

/* ---- Weather (compact NYT sidebar, never stretched) ---- */
#tab-news #dashboard-weather-widget form { margin:2px 0; }
#tab-news #dashboard-weather-widget input#weather-city-input { padding-top:4px; padding-bottom:4px; font-size:.76rem; }
#tab-news #weather-current-box { background:transparent !important; border:0 !important; border-top:1px solid var(--np-rule) !important; border-bottom:1px solid var(--np-rule) !important; border-radius:0 !important; padding:8px 0 !important; }
#tab-news #weather-current-icon { width:2.2rem !important; height:2.2rem !important; font-size:1.25rem !important; }
#tab-news #weather-current-temp { font-family:var(--np-display); font-weight:900; font-size:2rem !important; line-height:1.05; color:var(--np-ink) !important; }
#tab-news #weather-forecast-grid { gap:2px !important; }
#tab-news #weather-forecast-grid > * { background:transparent !important; border:0 !important; border-left:1px solid var(--np-rule) !important; border-radius:0 !important; padding:3px 2px !important; font-size:.7rem !important; }
#tab-news #weather-forecast-grid > *:first-child { border-left:0 !important; }

/* ---- Egypt Arabic Local News (RTL Broadsheet) ---- */
#tab-news .np-ar { direction:rtl; text-align:right; font-family:var(--np-ar); }
#tab-news .np-ar h2, #tab-news .np-ar h3, #tab-news .np-ar a.np-hl { font-family:var(--np-ar); letter-spacing:0; }
#tab-news .np-ar-cols { column-count:3; column-gap:28px; column-rule:1px solid var(--np-rule); margin-top:14px; }
#tab-news .np-ar-cols > .np-item { break-inside:avoid; }
#tab-news .np-ar .np-item a.np-hl { font-size:1.12rem; line-height:1.42; font-weight:700; }
#tab-news .np-ar .np-item p { font-size:.92rem; line-height:1.7; }
#tab-news .np-ar .np-meta { font-family:var(--np-ar); letter-spacing:0; font-size:.78rem; }
@media (max-width:1023px){ #tab-news .np-ar-cols { column-count:2; } }
@media (max-width:640px){ #tab-news .np-ar-cols { column-count:1; } }

/* ---- Science Desk ---- */
#tab-news .np-desk-head { display:flex; flex-wrap:wrap; align-items:flex-start; justify-content:space-between; gap:10px; }
#tab-news .np-kicker { font-family:var(--np-display); font-size:.68rem; letter-spacing:.16em; text-transform:uppercase; font-weight:700; color:var(--np-accent); }
#tab-news .np-desk-sub { font-size:.82rem; color:var(--np-ink-3); font-style:italic; margin-top:2px; }
#tab-news .np-ctrls { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
#tab-news .np-btn { font-family:var(--np-display); font-weight:700; font-size:.68rem; letter-spacing:.07em; text-transform:uppercase; background:transparent !important; color:var(--np-ink) !important; border:1px solid #6b7280; padding:5px 10px; cursor:pointer; line-height:1.2; }
#tab-news .np-btn:hover, #tab-news .np-btn.is-on { background:#e5e7eb !important; color:#18191c !important; border-color:#e5e7eb !important; }
#tab-news .np-btn:disabled { opacity:.5; cursor:wait; }
#tab-news .np-seg { display:inline-flex; }
#tab-news .np-seg .np-btn + .np-btn { margin-left:-1px; }
#tab-news .np-select, #tab-news .np-select:hover { font-family:var(--np-display); font-size:.72rem; padding:4px 6px; background:var(--np-surface) !important; color:var(--np-ink) !important; border:1px solid #424752 !important; }
#tab-news .np-status { font-family:var(--np-display); font-size:.72rem; letter-spacing:.04em; color:var(--np-ink-3); margin:8px 0 0; }
#tab-news .np-status b { color:var(--np-ink); }
#tab-news .np-src-ok { color:#34d399; } #tab-news .np-src-fail { color:#f87171; } #tab-news .np-src-wait { color:#fbbf24; }
#tab-news .np-pills { display:flex; flex-wrap:wrap; gap:4px 16px; margin:14px 0 4px; padding:7px 0; border-top:1px solid var(--np-rule-dark); border-bottom:1px solid var(--np-rule); }
#tab-news .np-pill { background:none; border:0; border-bottom:2px solid transparent; font-family:var(--np-display); font-size:.72rem; letter-spacing:.1em; text-transform:uppercase; font-weight:700; color:var(--np-ink-3); cursor:pointer; padding:2px 0; }
#tab-news .np-pill:hover { color:var(--np-ink); }
#tab-news .np-pill.is-on { color:var(--np-ink); border-bottom-color:var(--np-ink); }
#tab-news .np-pill small { font-weight:400; opacity:.7; }
#tab-news .np-drawer { margin-top:12px; padding:12px; border:1px solid var(--np-rule); background:var(--np-surface); }
#tab-news .np-drawer textarea { width:100%; min-height:150px; font-family:ui-monospace,Consolas,monospace; font-size:.78rem; padding:8px; background:#18191c; color:var(--np-ink); border:1px solid #424752; }
#tab-news .np-brief { margin:14px 0 4px; padding:10px 16px; border-left:3px solid var(--np-ink); border-top:1px solid var(--np-rule); border-bottom:1px solid var(--np-rule); background:var(--np-surface); font-size:.9rem; line-height:1.6; }
#tab-news .np-brief b { font-family:var(--np-display); }
#tab-news .np-research-top { display:grid; grid-template-columns:minmax(0,1.7fr) minmax(0,1fr); gap:0 28px; margin-top:12px; }
#tab-news .np-research-top > .np-lead { padding-right:28px; border-right:1px solid var(--np-rule); }
#tab-news .np-research-cols { column-count:3; column-gap:30px; column-rule:1px solid var(--np-rule); margin-top:18px; padding-top:16px; border-top:2px solid var(--np-rule-dark); }
#tab-news .np-research-cols > .np-item, #tab-news .np-side > .np-item { break-inside:avoid; }
@media (max-width:1023px){ #tab-news .np-research-top { grid-template-columns:1fr; } #tab-news .np-research-top > .np-lead { border-right:0; padding-right:0; } #tab-news .np-research-cols { column-count:2; } }
@media (max-width:640px){ #tab-news .np-research-cols { column-count:1; } }
#tab-news .np-item { padding:0 0 14px; margin:0 0 14px; border-bottom:1px solid var(--np-rule); }
#tab-news .np-item .np-topic { font-family:var(--np-display); font-size:.62rem; letter-spacing:.14em; text-transform:uppercase; font-weight:700; color:var(--np-accent); }
#tab-news .np-item a.np-hl { font-family:var(--np-display); font-weight:900; color:var(--np-ink); text-decoration:none; font-size:1.05rem; line-height:1.22; display:block; margin:3px 0 4px; }
#tab-news .np-item a.np-hl:hover { text-decoration:underline; }
#tab-news .np-lead a.np-hl { font-size:1.95rem; line-height:1.12; margin:6px 0 8px; }
#tab-news .np-item .np-by { font-family:var(--np-display); font-style:italic; font-size:.8rem; color:var(--np-ink-2); }
#tab-news .np-item .np-meta { font-family:var(--np-display); font-size:.7rem; letter-spacing:.04em; color:var(--np-ink-3); margin-top:2px; }
#tab-news .np-item .np-meta .np-tag { display:inline-block; border:1px solid var(--np-rule); padding:0 5px; margin-right:4px; text-transform:uppercase; font-size:.6rem; letter-spacing:.08em; color:var(--np-ink-2); }
#tab-news .np-item .np-tag.is-hot { border-color:var(--np-accent); color:var(--np-accent); }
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
#tab-news .np-task { break-inside:avoid; display:flex; align-items:flex-start; gap:10px; padding:8px 0; border-bottom:1px dotted var(--np-rule); }
#tab-news .np-task input { margin-top:5px; flex-shrink:0; width:15px; height:15px; }
#tab-news .np-task .np-task-body { flex:1; min-width:0; }
#tab-news .np-task .np-task-text { font-size:.92rem; line-height:1.45; color:var(--np-ink); }
#tab-news .np-task.is-done .np-task-text { text-decoration:line-through; color:var(--np-ink-3); }
#tab-news .np-task .np-task-meta { display:flex; flex-wrap:wrap; gap:4px 8px; align-items:center; margin-top:3px; font-family:var(--np-display); font-size:.68rem; letter-spacing:.05em; text-transform:uppercase; color:var(--np-ink-3); }
#tab-news .np-task .np-chip { border:1px solid var(--np-rule); padding:0 5px; color:var(--np-ink-2); }
#tab-news .np-task .np-chip.hot { border-color:var(--np-accent); color:var(--np-accent); font-weight:700; }
#tab-news .np-task .np-chip.warn { border-color:#fbbf24; color:#fbbf24; }
#tab-news .np-task a.np-chip { text-decoration:none; color:var(--np-link); border-color:#38bdf8; }
#tab-news .np-task .np-x { background:none; border:0; color:var(--np-ink-3); cursor:pointer; font-size:.8rem; opacity:0; transition:opacity .15s; }
#tab-news .np-task:hover .np-x { opacity:1; }
#tab-news .np-task .np-x:hover { color:var(--np-accent); }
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
# Egypt Local News (Arabic) - Al-Ahram, Akhbar El-Yom & Egypt Arabic Press
# ---------------------------------------------------------------------------
EGYPT_NEWS_HTML = """<!-- MORNING_NEWS_EGYPT_START -->
<section id="dashboard-egypt-news-widget" class="np-desk np-ar" dir="rtl" lang="ar">
  <div class="np-desk-head">
    <div>
      <div class="np-kicker">أخبار مصر المحلية &bull; الصحافة المصرية</div>
      <h2>النسخة المصرية &mdash; الأهرام وأخبار اليوم</h2>
      <p class="np-desk-sub">متابعة فورية لأحدث الأخبار المصرية من بوابة الأهرام وأخبار اليوم والصحف المصرية القومية والمستقلة.</p>
    </div>
    <div class="np-ctrls" dir="ltr">
      <a class="np-btn" href="https://gate.ahram.org.eg/daily/" target="_blank" rel="noopener noreferrer">بوابة الأهرام &#8599;</a>
      <a class="np-btn" href="https://akhbarelyom.com/" target="_blank" rel="noopener noreferrer">أخبار اليوم &#8599;</a>
      <button type="button" class="np-btn" id="egypt-news-brief-btn" onclick="generateEgyptNewsBrief()">ملخص الذكاء</button>
      <button type="button" class="np-btn is-on" id="egypt-news-refresh-btn" onclick="refreshEgyptLocalNews(true)">تحديث</button>
    </div>
  </div>
  <div id="egypt-news-status" class="np-status"></div>
  <div id="egypt-news-pills" class="np-pills" hidden></div>
  <div id="egypt-news-brief-box" hidden></div>
  <div id="egypt-news-body">
    <div class="np-empty">جارٍ تحميل أخبار مصر المحلية&hellip;</div>
  </div>
</section>
<!-- MORNING_NEWS_EGYPT_END -->"""

# ---------------------------------------------------------------------------
# Agenda (mirror of the Scratchpad Studio task list)
# ---------------------------------------------------------------------------
AGENDA_HTML = """<!-- MORNING_NEWS_AGENDA_START -->
<section id="news-agenda-widget" class="np-desk">
  <div class="np-desk-head">
    <div>
      <div class="np-kicker">Today&rsquo;s Agenda</div>
      <h2>To-Do List &amp; Action Items</h2>
      <p class="np-desk-sub" id="news-agenda-sub">Dynamic life-importance ranking across your Inbox (read &amp; unread), Remember links, Scratchpad notes &amp; manual tasks.</p>
    </div>
    <div class="np-ctrls">
      <button type="button" class="np-btn" data-inbox-todo-btn="1" onclick="extractInboxActionItemsToTasks(true)" title="Rescan read &amp; unread emails from your connected inboxes">Pull from Inbox</button>
      <button type="button" class="np-btn" onclick="syncAllTodoSources(false)" title="Pull to-dos from Remember links, Scratchpad &amp; Inbox and re-rank by life importance">Sync All Sources</button>
      <button type="button" class="np-btn is-on" id="agenda-ai-merge-btn" onclick="consolidateAndRankAllTodosWithAI()" title="Use Gemini AI to merge similar tasks and rank by life importance &amp; fulfillment">AI Merge &amp; Rank</button>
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
      <nav class="np-sections" aria-label="Sections">
        <a onclick="scrollToNewsSection('dashboard-news-widget')">The Digest</a>
        <a onclick="scrollToNewsSection('dashboard-weather-widget')">Weather</a>
        <a onclick="scrollToNewsSection('dashboard-egypt-news-widget')">Egypt (مصر)</a>
        <a onclick="scrollToNewsSection('dashboard-inbox-news-widget')">Inbox</a>
        <a onclick="scrollToNewsSection('dashboard-research-widget')">Science Desk</a>
        <a onclick="scrollToNewsSection('news-agenda-widget')">Agenda</a>
      </nav>
      <button type="button" class="np-btn" onclick="refreshMorningNewsEdition()" title="Refresh the curated news, weather, Egypt news and research desk">Refresh Edition</button>
    </div>
  </header>

  <div class="np-stack" style="margin-top:22px">
{DASHBOARD_WIDGETS_HTML}
{EGYPT_NEWS_HTML}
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


INLINE_BM_START = "<!-- INLINE_BOOKMARK_EDITOR_START -->"
INLINE_BM_END = "<!-- INLINE_BOOKMARK_EDITOR_END -->"

INLINE_BM_EDITOR_HTML = f"""{INLINE_BM_START}
<div id="inline-bookmark-editor" class="hidden bg-slate-900 p-6 rounded-2xl border border-sky-500/40 shadow-lg space-y-4">
  <div class="flex items-center justify-between pb-3 border-b border-slate-800">
    <div>
      <h3 id="inline-bm-form-title" class="serif-heading text-lg font-bold text-white flex items-center gap-2">
        <i class="fas fa-plus-circle text-sky-400"></i> Add New Bookmark
      </h3>
      <p class="text-[11px] text-slate-400 mt-0.5">Add or update a bookmark inline with tags, folder hierarchy, notes, and quick-pin options.</p>
    </div>
    <button type="button" onclick="closeInlineBookmarkEditor()" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs transition">
      <i class="fas fa-times mr-1"></i>Close
    </button>
  </div>
  <form id="inline-bookmark-form" onsubmit="submitInlineBookmarkForm(event)" class="space-y-4">
    <input type="hidden" id="inline-bm-edit-id" value="" />
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div>
        <label class="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Title / Name *</label>
        <input type="text" id="inline-bm-name" required placeholder="e.g. Canvas LMS, NSF Fastlane, arXiv..." class="w-full bg-slate-800 border border-slate-700 focus:border-sky-500 rounded-xl px-3.5 py-2 text-xs text-white outline-none transition" />
      </div>
      <div>
        <label class="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Destination URL *</label>
        <input type="url" id="inline-bm-url" required placeholder="https://..." class="w-full bg-slate-800 border border-slate-700 focus:border-sky-500 rounded-xl px-3.5 py-2 text-xs text-white outline-none transition" />
      </div>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
      <div>
        <label class="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Category / Top Folder *</label>
        <select id="inline-bm-cat" class="w-full bg-slate-800 border border-slate-700 focus:border-sky-500 rounded-xl px-3 py-2 text-xs text-white outline-none">
          <option value="Bookmarks">Bookmarks</option>
          <option value="Dashboard">Dashboard</option>
          <option value="Work">Work</option>
          <option value="Research">Research</option>
          <option value="Tools">Tools</option>
          <option value="Life">Life</option>
        </select>
      </div>
      <div>
        <label class="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Subfolder</label>
        <input type="text" id="inline-bm-sub" list="inline-bm-sub-datalist" placeholder="e.g. Proteomics, Grants, Courses..." class="w-full bg-slate-800 border border-slate-700 focus:border-sky-500 rounded-xl px-3.5 py-2 text-xs text-white outline-none transition" />
        <datalist id="inline-bm-sub-datalist"></datalist>
      </div>
      <div>
        <label class="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Tags (comma-separated)</label>
        <div class="flex gap-1.5">
          <input type="text" id="inline-bm-tags" placeholder="nsf, grant, ai, protein..." class="flex-1 bg-slate-800 border border-slate-700 focus:border-sky-500 rounded-xl px-3 py-2 text-xs text-white outline-none transition" />
          <button type="button" onclick="autoFillInlineBookmarkTags()" class="px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-teal-600/30 text-teal-300 border border-teal-500/30 text-[11px] font-semibold transition" title="Auto-generate semantic search tags">Auto</button>
        </div>
      </div>
    </div>
    <div>
      <label class="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Description / Notes</label>
      <textarea id="inline-bm-desc" rows="2" placeholder="Optional notes, context, or why this link matters..." class="w-full bg-slate-800 border border-slate-700 focus:border-sky-500 rounded-xl px-3.5 py-2 text-xs text-white outline-none resize-none transition"></textarea>
    </div>
    <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800">
      <div class="flex flex-wrap items-center gap-5">
        <label class="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
          <input type="checkbox" id="inline-bm-pin" class="rounded border-slate-700 bg-slate-800 text-amber-500 focus:ring-amber-500 h-4 w-4" />
          <span><i class="fas fa-star text-amber-400 mr-1"></i>Pin to Top Favorites</span>
        </label>
        <label class="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
          <input type="checkbox" id="inline-bm-remember" class="rounded border-slate-700 bg-slate-800 text-emerald-500 focus:ring-emerald-500 h-4 w-4" />
          <span><i class="fas fa-bookmark text-emerald-400 mr-1"></i>Add to Save for Later</span>
        </label>
      </div>
      <div class="flex items-center gap-2">
        <button type="button" onclick="closeInlineBookmarkEditor()" class="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition">Cancel</button>
        <button type="submit" id="inline-bm-submit-btn" class="px-5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold shadow-md shadow-sky-600/20 transition flex items-center gap-1.5">
          <i class="fas fa-check"></i> <span>Save Bookmark</span>
        </button>
      </div>
    </div>
  </form>
</div>
{INLINE_BM_END}"""

GLOBAL_SCOPE_PILLS_START = "<!-- GLOBAL_SEARCH_SCOPE_START -->"
GLOBAL_SCOPE_PILLS_END = "<!-- GLOBAL_SEARCH_SCOPE_END -->"
GLOBAL_SCOPE_PILLS_HTML = f"""{GLOBAL_SCOPE_PILLS_START}
<div class="flex flex-wrap items-center gap-1.5 mb-4" id="global-search-scope-pills">
  <button type="button" data-search-scope="all" onclick="setGlobalSearchScope('all')" class="global-scope-pill px-3 py-1 rounded-full text-[11px] font-semibold bg-sky-600 text-white transition">All (Portal + Website)</button>
  <button type="button" data-search-scope="bookmarks" onclick="setGlobalSearchScope('bookmarks')" class="global-scope-pill px-3 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 border border-slate-700 transition">Bookmarks</button>
  <button type="button" data-search-scope="projects" onclick="setGlobalSearchScope('projects')" class="global-scope-pill px-3 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 border border-slate-700 transition">Projects</button>
  <button type="button" data-search-scope="website" onclick="setGlobalSearchScope('website')" class="global-scope-pill px-3 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 border border-slate-700 transition">Website &amp; Docs</button>
  <button type="button" data-search-scope="workspace" onclick="setGlobalSearchScope('workspace')" class="global-scope-pill px-3 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 border border-slate-700 transition">Tasks, Notes &amp; News</button>
</div>
{GLOBAL_SCOPE_PILLS_END}"""


PORTAL_HEADER_BRAND_START = "<!-- PORTAL_TRADEMARK_HEADER_START -->"
PORTAL_HEADER_BRAND_END = "<!-- PORTAL_TRADEMARK_HEADER_END -->"

PORTAL_HEADER_BRAND_HTML = f"""{PORTAL_HEADER_BRAND_START}
<div class="portal-top-bar">
  <div class="portal-top-bar-inner">
    <a href="../../" target="_blank" rel="noopener noreferrer">
      <i class="fas fa-arrow-left"></i> Back to Dr. Islam Akef Ebeid &mdash; Academic &amp; Executive Website
    </a>
    <div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
      <span class="portal-region-tag"><i class="fas fa-shield-alt"></i> PRIVATE COMMAND CENTER</span>
      <span class="portal-status-pill"><i class="fas fa-circle" style="font-size:0.45rem;"></i> AUTHENTICATED SESSION</span>
    </div>
  </div>
</div>
<div class="portal-nav-wrap">
  <div class="portal-nav-container">
    <!-- Canonical Trademark Brand Logo (Matched to lab.html & storefront.html) -->
    <div class="portal-trademark-brand" aria-label="Personal Portal Brand Logo">
      <div class="brand-icon" title="Pi Squared (Personal Portal)">&Pi;&sup2;</div>
      <div class="brand-content">
        <div class="brand-text-column">
          <div class="brand-title">
            <span><span class="word-gray">PERSONAL</span><span class="word-accent">PORTAL</span></span>
            <span class="brand-divider">|</span>
            <span class="brand-arabic" dir="rtl" lang="ar"><span class="arabic-gray">البوابة</span> <span class="arabic-accent">الشخصية</span></span>
          </div>
          <div class="brand-clock" id="live-clock">Loading date &amp; time...</div>
        </div>
        <span class="region-tag">IEBEID &bull; PRIVATE</span>
      </div>
    </div>
    <!-- Right Quick Actions (Matched to .github-link in lab.html & storefront.html) -->
    <div class="flex items-center gap-2.5">
      <a class="portal-header-btn" href="../../" target="_blank" title="Open Public Website">
        <i class="fas fa-arrow-left"></i> <span>Public Website</span>
      </a>
      <button class="portal-header-btn portal-lock-btn" id="logout-btn" title="Lock Portal" type="button">
        <i class="fas fa-lock"></i> <span>Lock Portal</span>
      </button>
    </div>
  </div>
</div>
{PORTAL_HEADER_BRAND_END}"""

def upgrade_home_and_bookmarks_ui(html: str) -> str:
    # -1. Replace top header bar with lab.html/storefront.html canonical Greek-letter trademark logo + date/clock underneath
    hdr_re = re.compile(r'(<header[^>]*>)(.*?)(<!-- Tab Navigation Bar -->)', re.S)
    if hdr_re.search(html):
        html = hdr_re.sub(lambda m: m.group(1) + "\n" + PORTAL_HEADER_BRAND_HTML + "\n" + m.group(3), html, count=1)

    # 0. Remove Hero Stats Grid ("439 bookmarks", etc.) from Home tab without touching Remember card
    hero_re = re.compile(r'<!-- Hero Stats Grid -->.*?(?=<!-- Remember / Save for Later Section -->)', re.S)
    if hero_re.search(html):
        html = hero_re.sub('', html, count=1)

    # 1. Move Dashboard Search Section to the top of #tab-dashboard (right after <main ... id="tab-dashboard">)
    search_start_marker = "<!-- Dashboard Search Section -->"
    scratch_start_marker = "<!-- Quick Sticky Scratchpad"
    s_idx = html.find(search_start_marker)
    q_idx = html.find(scratch_start_marker)
    dash_open = re.search(r'<main[^>]*id="tab-dashboard"[^>]*>', html)
    if s_idx != -1 and q_idx != -1 and dash_open and s_idx > dash_open.end():
        search_block = html[s_idx:q_idx]
        html = html[:s_idx] + html[q_idx:]
        dash_open = re.search(r'<main[^>]*id="tab-dashboard"[^>]*>', html)
        html = html[:dash_open.end()] + "\n" + search_block + "\n" + html[dash_open.end():]

    # 2. Update Smart Search copy & inject Global Search Scope pills
    html = html.replace(
        "Search your bookmarks with real-time similarity &amp; relevance ranking.",
        "Search across everything: bookmarks, projects, website pages, publications, courses, documents, tasks &amp; notes.",
    )
    html = html.replace(
        'placeholder="Search title, URL, domain, folder..."',
        'placeholder="Search portal & website (links, projects, papers, tasks, notes)..."',
    )
    html = html.replace(
        "Enter a query above to explore your bookmarks.",
        "Enter a query above to search across your entire portal and main website.",
    )
    html = strip_block(html, GLOBAL_SCOPE_PILLS_START, GLOBAL_SCOPE_PILLS_END)
    status_anchor = '<div class="text-xs text-slate-400 mb-4 hidden" id="dashboard-results-status"></div>'
    if status_anchor in html:
        html = html.replace(status_anchor, GLOBAL_SCOPE_PILLS_HTML + "\n" + status_anchor, 1)

    # 3. Add prominent "Extract To-Dos" button to Remember card & Quick Scratchpad
    html = re.sub(r'<button[^>]*id="remember-to-todos-btn"[^>]*>.*?</button>\s*', '', html, flags=re.S)
    rem_anchor = 'id="clear-remember-btn"'
    idx_cr = html.find(rem_anchor)
    if idx_cr != -1:
        btn_start = html.rfind('<button', 0, idx_cr)
        if btn_start != -1:
            html = (
                html[:btn_start]
                + '<button type="button" id="remember-to-todos-btn" onclick="extractRememberToTodos(true)" class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-sm transition inline-flex items-center gap-1.5" title="Extract all Save for Later links into your To-Do List"><i class="fas fa-tasks"></i> <span>Extract To-Dos</span></button>\n'
                + html[btn_start:]
            )

    scr_todo_tag = 'id="scratchpad-extract-todos-btn"'
    if scr_todo_tag not in html:
        scr_anchor = '<button class="text-sky-400 hover:text-sky-300 font-semibold transition flex items-center gap-1" onclick="commitScratchToDb()"'
        if scr_anchor in html:
            html = html.replace(
                scr_anchor,
                '<button type="button" id="scratchpad-extract-todos-btn" onclick="extractScratchpadToTodos(true)" class="text-amber-400 hover:text-amber-300 font-semibold transition flex items-center gap-1" title="Extract action items from your scratchpad into your to-do list"><i class="fas fa-tasks"></i> Extract To-Dos</button>\n' + scr_anchor,
                1,
            )

    scr_studio_tag = 'id="studio-scratchpad-extract-todos-btn"'
    if scr_studio_tag not in html:
        studio_anchor = '<button class="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-semibold shadow-md shadow-sky-600/20 transition flex items-center gap-1.5" onclick="commitScratchToDb()">'
        if studio_anchor in html:
            html = html.replace(
                studio_anchor,
                '<button type="button" id="studio-scratchpad-extract-todos-btn" onclick="extractScratchpadToTodos(true)" class="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-semibold shadow-md transition flex items-center gap-1.5" title="Extract action items from your scratchpad into your to-do list"><i class="fas fa-tasks"></i> <span>Extract To-Dos</span></button>\n' + studio_anchor,
                1,
            )

    # 4. Inject inline elaborate Bookmark Editor at top of #tab-bookmarks (replacing popup trigger)
    html = strip_block(html, INLINE_BM_START, INLINE_BM_END)
    bm_pills_anchor = "<!-- Category Filter Pills -->"
    if bm_pills_anchor in html:
        html = html.replace(bm_pills_anchor, INLINE_BM_EDITOR_HTML + "\n" + bm_pills_anchor, 1)
    html = html.replace('onclick="openAddBookmarkModal()"', 'onclick="toggleInlineBookmarkEditor(true)"')

    return html


PORTAL_LIGHT_CSS = r"""
/* ============================================================================
   Personal Portal Canonical White Design — Matched to lab.html & storefront.html
   Pure white (#ffffff) background, Linux Libertine & Cairo typography,
   Π² Greek-letter trademark header with live Date & Clock underneath.
   ============================================================================ */
:root {
    --portal-bg: #ffffff;
    --portal-surface: #ffffff;
    --portal-subtle: #f8fafc;
    --portal-border: #e2e8f0;
    --portal-border-strong: #cbd5e1;
    --portal-ink: #0f172a;
    --portal-muted: #475569;
    --portal-brand: #0284c7;
    --portal-brand-hover: #0369a1;
}

html, body[data-page="portal"] {
    font-family: 'Linux Libertine', 'Linux Libertine O', Georgia, 'Times New Roman', Times, serif;
    background-color: #ffffff !important;
    color: #0f172a !important;
}
.serif-heading {
    font-family: 'Linux Libertine', 'Linux Libertine O', 'Playfair Display', Georgia, serif;
}
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track { background: #ffffff; }
::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 4px; }
::-webkit-scrollbar-thumb:hover { background: #94a3b8; }

/* Top Portfolio Return Banner (exact match to lab.html & storefront.html) */
.portal-top-bar {
    background: #ffffff;
    border-bottom: 1px solid #e2e8f0;
    padding: 0.5rem 1.5rem;
    font-size: 0.82rem;
    color: #475569;
}
.portal-top-bar-inner {
    max-width: 1360px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    flex-wrap: wrap;
}
.portal-top-bar a {
    color: #0284c7;
    text-decoration: none;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
}
.portal-top-bar a:hover { color: #0369a1; }
.portal-region-tag {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.7rem;
    font-family: "SFMono-Regular", Consolas, monospace;
    font-weight: 700;
    letter-spacing: 0.05em;
    color: #475569;
    background: #f8fafc;
    border: 1px solid #cbd5e1;
    padding: 0.14rem 0.6rem;
    border-radius: 999px;
}
.portal-status-pill {
    display: inline-flex;
    align-items: center;
    gap: 0.38rem;
    font-size: 0.7rem;
    font-family: "SFMono-Regular", Consolas, monospace;
    font-weight: 700;
    color: #047857;
    background: rgba(4, 120, 87, 0.08);
    border: 1px solid rgba(4, 120, 87, 0.3);
    padding: 0.14rem 0.65rem;
    border-radius: 999px;
}

/* Sticky Main Header & Canonical Trademark Logo (Π² PERSONAL PORTAL | البوابة الشخصية) */
body[data-page="portal"] header {
    background-color: #ffffff !important;
    border-bottom: 1px solid #e2e8f0 !important;
    backdrop-filter: blur(12px);
}
.portal-nav-wrap {
    background: #ffffff;
}
.portal-nav-container {
    max-width: 1360px;
    margin: 0 auto;
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0.95rem 2rem;
    gap: 1rem;
    flex-wrap: wrap;
}
.portal-trademark-brand {
    display: inline-flex;
    align-items: center;
    gap: 0.75rem;
    background: #ffffff;
    padding: 0.2rem 0.35rem;
    border-radius: 8px;
    user-select: none;
}
.portal-trademark-brand .brand-icon {
    width: 42px;
    height: 42px;
    min-width: 42px;
    min-height: 42px;
    aspect-ratio: 1 / 1;
    border-radius: 8px;
    background: #ffffff;
    border: 2px solid #4b5563;
    color: #0284c7;
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 700;
    font-size: 1.28rem;
    font-family: 'Linux Libertine', 'Linux Libertine O', Georgia, 'Times New Roman', Times, serif;
    line-height: 1;
}
.portal-trademark-brand .brand-content {
    display: inline-flex;
    align-items: center;
    gap: 0.6rem;
    flex-wrap: wrap;
}
.portal-trademark-brand .brand-text-column {
    display: flex;
    flex-direction: column;
    gap: 0.12rem;
}
.portal-trademark-brand .brand-title {
    font-size: 1.3rem;
    line-height: 1.15;
    font-weight: 700;
    letter-spacing: 0.01em;
    color: #4b5563;
    display: flex;
    align-items: center;
    gap: 0.55rem;
    flex-wrap: nowrap;
    font-family: 'Linux Libertine', 'Linux Libertine O', Georgia, 'Times New Roman', Times, serif;
}
.portal-trademark-brand .brand-title .word-gray { color: #4b5563; }
.portal-trademark-brand .brand-title .word-accent { color: #0284c7; }
.portal-trademark-brand .brand-divider { color: #4b5563; font-weight: 400; font-size: 1.1rem; }
.portal-trademark-brand .brand-arabic {
    font-family: 'Cairo', -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 1.18rem;
    font-weight: 700;
}
.portal-trademark-brand .brand-arabic .arabic-gray { color: #4b5563; }
.portal-trademark-brand .brand-arabic .arabic-accent { color: #0284c7; }
.portal-trademark-brand .brand-clock {
    font-family: "SFMono-Regular", Consolas, 'Plus Jakarta Sans', monospace;
    font-size: 0.74rem;
    font-weight: 600;
    color: #475569;
    letter-spacing: 0.02em;
}
.portal-trademark-brand .region-tag {
    font-family: "SFMono-Regular", Consolas, monospace;
    font-size: 0.65rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    color: #0284c7;
    background: #f0f9ff;
    border: 1px solid #bae6fd;
    padding: 0.15rem 0.5rem;
    border-radius: 6px;
}
.portal-header-btn {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0.42rem 0.85rem;
    border-radius: 8px;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #334155 !important;
    font-size: 0.8rem;
    font-weight: 700;
    text-decoration: none;
    transition: all 0.18s;
    cursor: pointer;
}
.portal-header-btn:hover {
    border-color: #0284c7;
    color: #0284c7 !important;
    background: #f0f9ff;
}
.portal-lock-btn {
    border-color: #fecdd3;
    color: #be123c !important;
    background: #fff1f2;
}
.portal-lock-btn:hover {
    border-color: #f43f5e;
    background: #ffe4e6;
    color: #9f1239 !important;
}

/* Tab Navigation Bar (clean white bar matching lab.html / storefront.html) */
body[data-page="portal"] header > div:last-child {
    background-color: #ffffff !important;
    border-top: 1px solid #f1f5f9 !important;
}
body[data-page="portal"] header > div:last-child > div {
    max-width: 1360px !important;
}
.tab-btn {
    background: transparent;
    color: #475569 !important;
    border: 1px solid transparent;
    font-family: 'Plus Jakarta Sans', 'Inter', sans-serif;
    font-weight: 600 !important;
}
.tab-btn:hover:not(.active) {
    background-color: #f8fafc !important;
    color: #0284c7 !important;
    border-color: #e2e8f0;
}
.tab-btn.active {
    background-color: #0284c7 !important;
    color: #ffffff !important;
    border-color: #0284c7 !important;
    box-shadow: 0 2px 8px rgba(2, 132, 199, 0.2);
}
.tab-btn.active span, .tab-btn.active i {
    color: #ffffff !important;
}

/* Universal White / Light Surface Mapping Across ENTIRE Portal
   (Covers #login-screen, #portal-app, all tabs, modals, cards, and footer) */
body[data-page="portal"] #login-screen,
body[data-page="portal"] #portal-app,
body[data-page="portal"] footer {
    background-color: #ffffff !important;
    color: #0f172a !important;
    border-color: #e2e8f0 !important;
}

body[data-page="portal"] [class*="bg-slate-9"]:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] [class*="bg-gray-9"]:not(:where(#tab-news, #tab-news *)) {
    background-color: #ffffff !important;
    background-image: none !important;
}
body[data-page="portal"] [class*="bg-slate-8"]:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] [class*="bg-slate-7"]:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] [class*="bg-gray-8"]:not(:where(#tab-news, #tab-news *)) {
    background-color: #f8fafc !important;
    background-image: none !important;
}
body[data-page="portal"] [class*="bg-gradient"]:not(:where(#tab-news, #tab-news *)) {
    background-color: #ffffff !important;
    background-image: none !important;
}
/* Modal backdrops keep translucent dark scrim */
body[data-page="portal"] .fixed.inset-0[class*="bg-black"] {
    background-color: rgba(15, 23, 42, 0.45) !important;
}

/* Borders */
body[data-page="portal"] [class*="border-slate-"]:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] [class*="border-gray-"]:not(:where(#tab-news, #tab-news *)) {
    border-color: #e2e8f0 !important;
}

/* Card elevation matching storefront.html .software-card */
body[data-page="portal"] main:not(#tab-news) > div[class*="rounded-2xl"],
body[data-page="portal"] main:not(#tab-news) > section[class*="rounded-2xl"] {
    background-color: #ffffff !important;
    border: 1px solid #e2e8f0 !important;
    box-shadow: 0 4px 16px -4px rgba(15, 23, 42, 0.05) !important;
}

/* Typography on Light Surfaces */
body[data-page="portal"] .text-white:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-slate-100:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-slate-200:not(:where(#tab-news, #tab-news *)) {
    color: #0f172a !important;
}
body[data-page="portal"] .text-slate-300:not(:where(#tab-news, #tab-news *)) {
    color: #334155 !important;
}
body[data-page="portal"] .text-slate-400:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-slate-500:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-slate-600:not(:where(#tab-news, #tab-news *)) {
    color: #64748b !important;
}
body[data-page="portal"] .text-sky-300:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-sky-400:not(:where(#tab-news, #tab-news *)) { color: #0284c7 !important; }
body[data-page="portal"] .text-teal-300:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-teal-400:not(:where(#tab-news, #tab-news *)) { color: #0d9488 !important; }
body[data-page="portal"] .text-emerald-300:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-emerald-400:not(:where(#tab-news, #tab-news *)) { color: #047857 !important; }
body[data-page="portal"] .text-amber-300:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-amber-400:not(:where(#tab-news, #tab-news *)) { color: #b45309 !important; }
body[data-page="portal"] .text-rose-300:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-rose-400:not(:where(#tab-news, #tab-news *)) { color: #be123c !important; }
body[data-page="portal"] .text-indigo-300:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] .text-indigo-400:not(:where(#tab-news, #tab-news *)) { color: #4338ca !important; }

/* Solid Accent Buttons ALWAYS keep crisp white text & icons */
body[data-page="portal"] button[class*="bg-sky-6"],
body[data-page="portal"] button[class*="bg-sky-5"]:not([class*="/1"]):not([class*="/2"]),
body[data-page="portal"] button[class*="bg-teal-6"],
body[data-page="portal"] button[class*="bg-emerald-6"],
body[data-page="portal"] button[class*="bg-rose-6"],
body[data-page="portal"] button[class*="bg-amber-6"],
body[data-page="portal"] button[class*="bg-indigo-6"],
body[data-page="portal"] a[class*="bg-sky-6"],
body[data-page="portal"] a[class*="bg-emerald-6"],
body[data-page="portal"] button.active {
    background-color: #0284c7;
    color: #ffffff !important;
}
body[data-page="portal"] button[class*="bg-teal-6"] { background-color: #0d9488 !important; }
body[data-page="portal"] button[class*="bg-emerald-6"],
body[data-page="portal"] a[class*="bg-emerald-6"] { background-color: #059669 !important; }
body[data-page="portal"] button[class*="bg-rose-6"] { background-color: #e11d48 !important; }
body[data-page="portal"] button[class*="bg-amber-6"] { background-color: #d97706 !important; }
body[data-page="portal"] button[class*="bg-sky-6"] *,
body[data-page="portal"] button[class*="bg-teal-6"] *,
body[data-page="portal"] button[class*="bg-emerald-6"] *,
body[data-page="portal"] button[class*="bg-rose-6"] *,
body[data-page="portal"] button[class*="bg-amber-6"] *,
body[data-page="portal"] a[class*="bg-sky-6"] *,
body[data-page="portal"] button.active * {
    color: #ffffff !important;
}

/* Secondary / slate buttons hover cleanly without turning text white-on-white */
body[data-page="portal"] button[class*="bg-slate-"]:hover:not(.active):not(:where(#tab-news, #tab-news *)) {
    background-color: #e2e8f0 !important;
    color: #0f172a !important;
}

/* Form Inputs on Light Surfaces */
body[data-page="portal"] input:not([type="checkbox"]):not([type="radio"]):not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] select:not(:where(#tab-news, #tab-news *)),
body[data-page="portal"] textarea:not(:where(#tab-news, #tab-news *)) {
    background-color: #ffffff !important;
    color: #0f172a !important;
    border: 1px solid #cbd5e1 !important;
}
body[data-page="portal"] input::placeholder,
body[data-page="portal"] textarea::placeholder {
    color: #94a3b8 !important;
}
"""


PORTAL_LOGIN_HTML = """<div class="fixed inset-0 z-50 flex items-center justify-center bg-white p-4 transition-opacity duration-300" id="login-screen">
  <div class="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-xl p-8 relative">
    <div class="flex flex-col items-center text-center">
      <div class="portal-trademark-brand justify-center mb-3">
        <div class="brand-icon" title="Pi Squared (Personal Portal)">&Pi;&sup2;</div>
        <div class="brand-content">
          <div class="brand-text-column text-left">
            <div class="brand-title">
              <span><span class="word-gray">PERSONAL</span><span class="word-accent">PORTAL</span></span>
              <span class="brand-divider">|</span>
              <span class="brand-arabic" dir="rtl" lang="ar"><span class="arabic-gray">البوابة</span> <span class="arabic-accent">الشخصية</span></span>
            </div>
            <span class="text-[11px] text-slate-500 font-sans">Dr. Islam Akef Ebeid &bull; Executive Command Center</span>
          </div>
        </div>
      </div>
      <div class="mt-1 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-700">
        <i class="fas fa-shield-alt text-emerald-600 text-xs"></i> Single-User Authenticated Gateway
      </div>
    </div>
    <form class="mt-7 space-y-4" id="login-form">
      <div>
        <label class="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5 font-sans" for="passcode-input">Master Passcode</label>
        <div class="relative">
          <input autocomplete="current-password" autofocus="" class="w-full bg-white border border-slate-300 focus:border-sky-600 focus:ring-1 focus:ring-sky-600 rounded-xl px-4 py-3 text-sm text-slate-900 placeholder-slate-400 outline-none transition pr-10 font-sans" id="passcode-input" placeholder="Enter portal passcode..." required="" type="password"/>
          <button class="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-700" id="toggle-password-btn" type="button">
            <i class="fas fa-eye text-xs"></i>
          </button>
        </div>
      </div>
      <div class="flex items-center justify-between text-xs font-sans">
        <label class="flex items-center gap-2 text-slate-600 cursor-pointer select-none">
          <input checked="" class="rounded border-slate-300 text-sky-600 focus:ring-sky-500" id="remember-session" type="checkbox"/>
          <span>Keep me logged in</span>
        </label>
        <a class="text-sky-600 hover:underline font-semibold" href="../../">Return to Public Website</a>
      </div>
      <div class="hidden text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 font-sans" id="login-error">
        Invalid passcode. Please try again.
      </div>
      <button class="w-full py-3 px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-sm shadow-md transition flex items-center justify-center gap-2 font-sans" type="submit">
        <i class="fas fa-unlock-alt"></i> <span>Unlock Command Center</span>
      </button>
    </form>
  </div>
</div>"""


def update_portal_light_theme(cur):
    # Dark charcoal-gray portal theme and 2FA login_screen are managed in SQLite;
    # preserve them here instead of reverting to light mode or overwriting 2FA fields.
    print("[OK] Preserved dark charcoal-gray theme and 2FA login_screen in SQLite.")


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

    html = upgrade_home_and_bookmarks_ui(html)

    cur.execute("UPDATE page_sections SET content_html = ? WHERE id = ?", (html, sid))
    update_portal_light_theme(cur)
    conn.commit()
    conn.close()
    print("[OK] Built 'The Morning News' tab and slimmed the dashboard into 'Home & Launchpad'.")


if __name__ == "__main__":
    main()
