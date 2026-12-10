#!/usr/bin/env python3
"""
Dr. Islam Akef Ebeid - Portal Dashboard Weather & Gemini Semantic Curated News Widgets
======================================================================================
Idempotently injects the Weather/Forecast/Location widget and the Gemini Semantic
Curated News widget into `portal.portal_app` inside `data/content.db`.

Usage:
    python scripts/setup_portal_dashboard_widgets.py
"""

import re
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = REPO_ROOT / "data" / "content.db"

WIDGETS_START = "<!-- PORTAL_DASHBOARD_WIDGETS_START -->"
WIDGETS_END = "<!-- PORTAL_DASHBOARD_WIDGETS_END -->"

DASHBOARD_WIDGETS_HTML = f"""{WIDGETS_START}
<!-- Executive Intelligence Row: Live Weather/Forecast & Gemini Semantic Curated News -->
<div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start" id="dashboard-intel-row">
  <!-- Widget 1: Weather, 5-Day Forecast & Location -->
  <section id="dashboard-weather-widget" class="np-section np-weather lg:col-span-4 lg:order-2 self-start bg-slate-900 p-5 rounded-2xl border border-slate-800/80 shadow-sm flex flex-col gap-3">
    <div class="flex items-start justify-between gap-3">
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-9 h-9 rounded-xl bg-sky-500/10 text-sky-400 flex items-center justify-center text-base flex-shrink-0">
          <i class="fas fa-cloud-sun"></i>
        </div>
        <div class="min-w-0">
          <h2 class="serif-heading text-base font-bold text-white flex items-center gap-2 truncate">
            Weather &amp; Forecast
            <span id="weather-loc-source" class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700/70">Auto</span>
          </h2>
          <p id="weather-location-label" class="text-xs text-sky-300/90 font-medium truncate mt-0.5">Detecting your location...</p>
        </div>
      </div>
      <div class="flex items-center gap-1.5 flex-shrink-0">
        <button type="button" id="weather-unit-btn" onclick="toggleDashboardWeatherUnit()" class="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-mono font-bold text-slate-300 border border-slate-700/70 transition" title="Toggle °F / °C">°F</button>
        <button type="button" onclick="detectDashboardWeatherLocation(true)" class="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-400 hover:text-sky-300 border border-slate-700/70 text-xs transition" title="Use my current location"><i class="fas fa-crosshairs"></i></button>
        <button type="button" onclick="refreshDashboardWeather(true)" class="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/70 text-xs transition" title="Refresh weather"><i class="fas fa-sync-alt"></i></button>
      </div>
    </div>

    <!-- City Search Override -->
    <form onsubmit="searchDashboardWeatherCity(event)" class="flex items-center gap-2">
      <div class="relative flex-1">
        <i class="fas fa-map-marker-alt absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs"></i>
        <input type="text" id="weather-city-input" placeholder="Switch city (e.g. Denton, TX or Cairo)..." class="w-full bg-slate-950/80 border border-slate-800 focus:border-sky-500 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none transition" />
      </div>
      <button type="submit" class="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-sky-600 text-slate-200 hover:text-white text-xs font-semibold border border-slate-700/80 transition">Set</button>
    </form>

    <!-- Current Conditions Hero -->
    <div id="weather-current-box" class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-4 flex items-center justify-between gap-4">
      <div class="flex items-center gap-3.5">
        <div id="weather-current-icon" class="w-12 h-12 rounded-2xl bg-sky-500/10 text-sky-400 flex items-center justify-center text-2xl flex-shrink-0">
          <i class="fas fa-spinner fa-spin"></i>
        </div>
        <div>
          <div id="weather-current-temp" class="text-3xl font-bold text-white tracking-tight">--°</div>
          <div id="weather-current-desc" class="text-xs text-slate-300 font-medium">Loading live weather...</div>
        </div>
      </div>
      <div id="weather-current-meta" class="text-right text-[11px] text-slate-400 space-y-1 font-mono">
        <div>Feels --°</div>
        <div>Humidity --%</div>
        <div>Wind --</div>
      </div>
    </div>

    <!-- 5-Day Forecast Strip -->
    <div>
      <div class="flex items-center justify-between mb-2">
        <span class="text-[10px] uppercase tracking-wider font-bold text-slate-400">5-Day Forecast</span>
        <span id="weather-updated-at" class="text-[10px] font-mono text-slate-500"></span>
      </div>
      <div id="weather-forecast-grid" class="grid grid-cols-5 gap-2">
        <div class="bg-slate-950/50 border border-slate-800/70 rounded-xl p-2 text-center text-[11px] text-slate-500 col-span-5">Loading 5-day forecast...</div>
      </div>
    </div>
  </section>

  <!-- Widget 2: Gemini Semantic Curated News -->
  <section id="dashboard-news-widget" class="np-section np-digest lg:col-span-8 lg:order-1 bg-slate-900 p-6 rounded-2xl border border-slate-800/80 shadow-sm flex flex-col gap-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-9 h-9 rounded-xl bg-teal-500/10 text-teal-400 flex items-center justify-center text-base flex-shrink-0">
          <i class="fas fa-newspaper"></i>
        </div>
        <div class="min-w-0">
          <h2 class="serif-heading text-base font-bold text-white flex flex-wrap items-center gap-2">
            Daily Investigative News Digest
            <span id="news-date-badge" class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-teal-500/15 text-teal-300 border border-teal-500/30">Gemini Semantic</span>
          </h2>
          <p class="text-xs text-slate-400 mt-0.5">Website + 431 bookmarks (companies &amp; domains) + UN, humanitarian &amp; anti-trafficking focus.</p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5 flex-shrink-0">
        <button type="button" onclick="toggleSemanticInterestDrawer()" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/70 text-[11px] font-semibold transition flex items-center gap-1" title="Inspect Gemini's semantic description of your interests & inferred companies">
          <i class="fas fa-brain text-teal-400"></i> <span>Profile</span>
        </button>
        <button type="button" onclick="copyDashboardNewsMarkdown()" class="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/70 text-[11px] font-semibold transition flex items-center gap-1" title="Copy formatted Markdown briefing with citations">
          <i class="fas fa-copy text-sky-400"></i> <span>MD</span>
        </button>
        <button type="button" onclick="emailDashboardNewsDigest()" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-emerald-600/80 text-emerald-300 hover:text-white border border-emerald-500/30 text-[11px] font-semibold transition flex items-center gap-1" title="Draft Daily Investigative News Digest email to islam.akef@gmail.com">
          <i class="fas fa-envelope"></i> <span>Email</span>
        </button>
        <button type="button" id="news-rebuild-profile-btn" onclick="refreshDashboardCuratedNews(true)" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-teal-600/80 text-teal-300 hover:text-white border border-teal-500/30 text-[11px] font-semibold transition flex items-center gap-1" title="Re-parse website + bookmarks and rebuild Gemini interest profile + news">
          <i class="fas fa-magic"></i> <span>Rebuild</span>
        </button>
        <button type="button" id="news-refresh-btn" onclick="refreshDashboardCuratedNews(false)" class="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-bold shadow transition flex items-center gap-1" title="Fetch today's top curated investigative briefing">
          <i class="fas fa-sync-alt"></i> <span>Refresh</span>
        </button>
      </div>
    </div>

    <!-- Collapsible Semantic Interest Profile Inspector -->
    <div id="news-profile-drawer" class="hidden bg-slate-950/80 border border-teal-500/30 rounded-xl p-3.5 space-y-2.5 text-xs">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[10px] uppercase tracking-wider font-bold text-teal-300"><i class="fas fa-fingerprint mr-1"></i> Gemini Semantic Interest Profile (Website + Bookmarks + Humanitarian/UN)</span>
        <span id="news-profile-meta" class="text-[10px] font-mono text-slate-400"></span>
      </div>
      <p id="news-profile-summary" class="text-slate-300 leading-relaxed text-[11px]">Click &quot;Refresh&quot; or &quot;Rebuild&quot; to synthesize your semantic interest profile from your website, bookmarks, and humanitarian/UN focus.</p>
      <div id="news-profile-themes" class="flex flex-wrap gap-1.5 pt-0.5"></div>
      <div id="news-profile-companies" class="hidden flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-800/80"></div>
    </div>

    <!-- Status Banner -->
    <div id="news-status-banner" class="hidden text-[11px] font-mono bg-teal-500/10 border border-teal-500/30 text-teal-200 rounded-xl px-3.5 py-2"></div>

    <!-- Curated News Stories List -->
    <div id="dashboard-news-list" class="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
      <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-5 text-center text-xs text-slate-400">
        Loading your semantic daily news briefing...
      </div>
    </div>

    <!-- Grounded Sources Footer -->
    <div id="news-sources-bar" class="hidden pt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400"></div>
  </section>
</div>

<!-- Widget 3: Multi-Inbox News Synthesis (2-Stage Email Extraction -> Curated News) -->
<section id="dashboard-inbox-news-widget" class="np-section np-inbox bg-slate-900 p-6 rounded-2xl border border-slate-800/80 shadow-sm space-y-4">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex items-center gap-2.5 min-w-0">
      <div class="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center text-base flex-shrink-0">
        <i class="fas fa-newspaper"></i>
      </div>
      <div class="min-w-0">
        <h2 class="serif-heading text-base font-bold text-white flex flex-wrap items-center gap-2">
          Inbox News Synthesis
          <span id="inbox-news-badge" class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Multi-Inbox AI</span>
        </h2>
        <p id="inbox-news-subtitle" class="text-xs text-slate-400 mt-0.5">Extracts what&apos;s inside every email (both read &amp; unread) across your connected inboxes, synthesizes a unified news briefing, and pulls your action items into your dynamic to-do list.</p>
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-1.5 flex-shrink-0">
      <button type="button" id="inbox-connect-btn" onclick="toggleInboxBridgeConfigDrawer()" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/70 text-[11px] font-semibold transition flex items-center gap-1" title="Manage connected Gmail Apps Script bridges (supports multiple inboxes)">
        <i class="fas fa-plug text-emerald-400"></i> <span id="inbox-connect-btn-label">Inboxes</span>
      </button>
      <button type="button" onclick="copyInboxNewsMarkdown()" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/70 text-[11px] font-semibold transition flex items-center gap-1" title="Copy synthesized Inbox News briefing as Markdown">
        <i class="fas fa-copy text-sky-400"></i> <span>MD</span>
      </button>
      <button type="button" data-inbox-todo-btn="1" onclick="extractInboxActionItemsToTasks(true)" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border border-amber-500/40 text-[11px] font-semibold transition flex items-center gap-1" title="Rescan all inbox emails (including read emails) and extract action items">
        <i class="fas fa-tasks"></i> <span>To-Dos</span>
      </button>
      <button type="button" id="inbox-news-refresh-btn" onclick="refreshDashboardInboxNews(true, {{ includeRead: true }})" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold shadow transition flex items-center gap-1" title="Rescan read + unread emails and synthesize fresh news stories &amp; action items">
        <i class="fas fa-sync-alt"></i> <span>Synthesize News</span>
      </button>
    </div>
  </div>

  <!-- Collapsible Multi-Inbox Gmail Apps Script Bridge Manager -->
  <div id="inbox-bridge-config-drawer" class="hidden bg-slate-950/85 border border-emerald-500/30 rounded-xl p-4 space-y-3.5 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-[11px] uppercase tracking-wider font-bold text-emerald-300"><i class="fas fa-shield-alt mr-1"></i> Connected Read-Only Gmail Bridges v2 (All Inbox Tabs &bull; Up to 200 Emails)</span>
      <div class="flex flex-wrap items-center gap-1.5">
        <button type="button" onclick="applyDeepScanPresetToInboxes()" class="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/40 text-[11px] font-semibold transition flex items-center gap-1" title="Set all connected inboxes to All Inbox (no date cutoff), 100 emails, all tabs, and re-synthesize">
          <i class="fas fa-layer-group"></i> Deep Scan All (100)
        </button>
        <button type="button" onclick="copyGmailAppsScriptCode()" class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-sky-600 text-sky-300 hover:text-white border border-sky-500/30 text-[11px] font-semibold transition flex items-center gap-1">
          <i class="fas fa-code"></i> Copy v2 Apps Script
        </button>
      </div>
    </div>
    <p class="text-[11px] text-slate-400 leading-relaxed">
      Deploy the read-only <strong>v2</strong> Apps Script at <a href="https://script.google.com" target="_blank" rel="noopener noreferrer" class="text-sky-400 hover:underline font-medium">script.google.com</a> in each Gmail account (First time: <em>Deploy &rarr; New deployment &rarr; Web app</em>; Updating v1: <em>Deploy &rarr; Manage deployments &rarr; Edit &rarr; Version: New version &rarr; Deploy</em>). Credentials stay strictly in browser <code class="text-slate-300">localStorage</code>.
    </p>

    <!-- Connected Inboxes List (with inline lookback / limit / tab controls) -->
    <div id="inbox-bridge-list" class="space-y-2"></div>

    <!-- Add / Update Bridge Form -->
    <form onsubmit="saveInboxBridgeConfig(event)" class="grid grid-cols-1 md:grid-cols-12 gap-2.5 pt-2 border-t border-slate-800/80">
      <div class="md:col-span-3">
        <label class="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">Inbox Label</label>
        <input type="text" id="inbox-bridge-label-input" placeholder="e.g. Personal, TWU, Lab" class="w-full bg-slate-900 border border-slate-700 focus:border-emerald-500 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none" />
      </div>
      <div class="md:col-span-5">
        <label class="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">Apps Script Web App URL</label>
        <input type="url" id="inbox-bridge-url-input" placeholder="https://script.google.com/macros/s/.../exec" class="w-full bg-slate-900 border border-slate-700 focus:border-emerald-500 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none" required />
      </div>
      <div class="md:col-span-4">
        <label class="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">Bridge Secret Token</label>
        <input type="password" id="inbox-bridge-token-input" placeholder="Your BRIDGE_SECRET" class="w-full bg-slate-900 border border-slate-700 focus:border-emerald-500 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none" required />
      </div>
      <div class="md:col-span-5 grid grid-cols-2 gap-2">
        <div>
          <label class="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">Lookback</label>
          <select id="inbox-bridge-days-select" class="w-full bg-slate-900 border border-slate-700 focus:border-emerald-500 rounded-lg px-2 py-1.5 text-xs text-slate-100 outline-none">
            <option value="7">7 days</option>
            <option value="14">14 days</option>
            <option value="30" selected>30 days</option>
            <option value="90">90 days</option>
            <option value="0">All Inbox (no cutoff)</option>
          </select>
        </div>
        <div>
          <label class="block text-[10px] uppercase tracking-wider text-slate-400 mb-1">Max Emails</label>
          <select id="inbox-bridge-limit-select" class="w-full bg-slate-900 border border-slate-700 focus:border-emerald-500 rounded-lg px-2 py-1.5 text-xs text-slate-100 outline-none">
            <option value="25">25</option>
            <option value="60" selected>60</option>
            <option value="100">100</option>
            <option value="150">150</option>
            <option value="200">200</option>
          </select>
        </div>
      </div>
      <div class="md:col-span-7 flex flex-wrap items-end justify-between gap-2">
        <div class="flex flex-wrap items-center gap-3 pb-1.5">
          <label class="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
            <input type="checkbox" id="inbox-bridge-unread-check" class="rounded border-slate-700 bg-slate-900 text-emerald-500 focus:ring-emerald-500" />
            Unread only
          </label>
          <label class="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none" title="Unchecked includes newsletters, digests, updates, Promotions &amp; Social tabs">
            <input type="checkbox" id="inbox-bridge-primary-check" class="rounded border-slate-700 bg-slate-900 text-emerald-500 focus:ring-emerald-500" />
            Primary tab only
          </label>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" onclick="clearInboxBridgeConfig()" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-600/80 text-slate-300 hover:text-white text-[11px] font-semibold transition">Disconnect All</button>
          <button type="submit" class="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold shadow transition">Add Inbox &amp; Synthesize</button>
        </div>
      </div>
    </form>
  </div>

  <!-- Optional v1 Bridge Upgrade Banner (shown automatically if deployed Apps Script is still v1) -->
  <div id="inbox-bridge-upgrade-banner" class="hidden bg-amber-500/10 border border-amber-500/35 rounded-xl px-4 py-3 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-3">
    <div class="space-y-0.5 min-w-0 flex-1">
      <div class="font-bold text-amber-300 text-[11px] uppercase tracking-wider"><i class="fas fa-exclamation-triangle mr-1"></i> Older v1 Gmail Bridge Detected</div>
      <p class="text-[11px] text-amber-100/90 leading-relaxed">Your deployed Google Apps Script is still <strong>v1</strong>, which excludes <em>Promotions/Social</em> (hiding most newsletters &amp; digests) and caps scans at 50 emails / 30 days. Copy the <strong>v2</strong> script, paste into <a href="https://script.google.com" target="_blank" rel="noopener noreferrer" class="underline text-sky-300">script.google.com</a>, and click <em>Deploy &rarr; Manage deployments &rarr; Edit &rarr; New version &rarr; Deploy</em>.</p>
    </div>
    <button type="button" onclick="copyGmailAppsScriptCode()" class="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] flex items-center gap-1.5 flex-shrink-0 transition">
      <i class="fas fa-code"></i> Copy v2 Apps Script
    </button>
  </div>

  <!-- Status Banner -->
  <div id="inbox-news-status-banner" class="hidden text-[11px] font-mono bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 rounded-xl px-3.5 py-2"></div>

  <!-- News Desk Filter Pills -->
  <div id="inbox-news-filters" class="hidden flex flex-wrap items-center justify-between gap-2">
    <div class="flex flex-wrap items-center gap-1.5">
      <button type="button" data-inbox-filter="all" onclick="setInboxNewsFilter('all')" class="inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-600 text-white">All News</button>
      <button type="button" data-inbox-filter="lead" onclick="setInboxNewsFilter('lead')" class="inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700">Lead &amp; Urgent</button>
      <button type="button" data-inbox-filter="academic" onclick="setInboxNewsFilter('academic')" class="inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700">Research &amp; Academic</button>
      <button type="button" data-inbox-filter="industry" onclick="setInboxNewsFilter('industry')" class="inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700">Industry &amp; Tech</button>
      <button type="button" data-inbox-filter="opportunities" onclick="setInboxNewsFilter('opportunities')" class="inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700">Opportunities &amp; Events</button>
      <button type="button" data-inbox-filter="operations" onclick="setInboxNewsFilter('operations')" class="inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700">Operations &amp; Life</button>
      <button type="button" data-inbox-filter="actions" onclick="setInboxNewsFilter('actions')" class="inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 border border-amber-500/40" title="Action items extracted from your emails (synced to Scratchpad tasks)"><i class="fas fa-tasks mr-1"></i>Action Items</button>
      <button type="button" data-inbox-filter="summaries" onclick="setInboxNewsFilter('summaries')" class="inbox-news-pill px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-800/70 text-slate-400 hover:bg-slate-700 border border-slate-700/60" title="Inspect Stage-1 extracted summary for every individual email">Per-Email Summaries</button>
    </div>
    <span id="inbox-news-meta" class="text-[10px] font-mono text-slate-400"></span>
  </div>

  <!-- Synthesized Inbox News Content -->
  <div id="dashboard-inbox-news-body" class="space-y-3">
    <div class="bg-slate-950/60 border border-slate-800/80 rounded-xl p-5 text-center space-y-2.5">
      <p class="text-xs text-slate-300">Connect one or more read-only <strong>Gmail Apps Script Bridges</strong> to extract summaries from every email and synthesize a unified <strong>Inbox News Briefing</strong>.</p>
      <button type="button" onclick="toggleInboxBridgeConfigDrawer(true)" class="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold">Connect Gmail Inbox</button>
    </div>
  </div>
</section>
{WIDGETS_END}"""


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

    pattern = re.compile(re.escape(WIDGETS_START) + r".*?" + re.escape(WIDGETS_END), re.S)
    if pattern.search(html):
        new_html = pattern.sub(lambda _: DASHBOARD_WIDGETS_HTML, html, count=1)
    else:
        anchor = "<!-- Remember / Save for Later Section -->"
        idx = html.find(anchor)
        if idx == -1:
            raise SystemExit(f"[ERROR] Anchor not found in portal.portal_app: {anchor}")
        new_html = html[:idx] + DASHBOARD_WIDGETS_HTML + "\n" + html[idx:]

    cur.execute("UPDATE page_sections SET content_html = ? WHERE id = ?", (new_html, sid))
    conn.commit()
    conn.close()
    print("[OK] Injected Weather & Gemini Semantic Curated News widgets into portal.portal_app.")
    inject_tasks_inbox_tools()


TASKS_TOOLS_START = "<!-- PORTAL_TASKS_INBOX_TOOLS_START -->"
TASKS_TOOLS_END = "<!-- PORTAL_TASKS_INBOX_TOOLS_END -->"

TASKS_TOOLS_HTML = f"""{TASKS_TOOLS_START}
<div class="flex flex-wrap items-center gap-1.5" id="task-filter-pills">
<button class="task-filter-pill active px-3 py-1 rounded-lg text-xs font-semibold bg-emerald-600 text-white transition" data-filter="all" onclick="setTaskFilter('all')">All</button>
<button class="task-filter-pill px-3 py-1 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 transition" data-filter="active" onclick="setTaskFilter('active')">Active</button>
<button class="task-filter-pill px-3 py-1 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 transition" data-filter="completed" onclick="setTaskFilter('completed')">Completed</button>
<button class="task-filter-pill px-3 py-1 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 transition" data-filter="inbox" onclick="setTaskFilter('inbox')">From Inbox</button>
<button class="task-filter-pill px-3 py-1 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 transition" data-filter="remember" onclick="setTaskFilter('remember')">Remember</button>
<button class="task-filter-pill px-3 py-1 rounded-lg text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700 hover:bg-slate-700 transition" data-filter="scratchpad" onclick="setTaskFilter('scratchpad')">Scratchpad</button>
<button type="button" data-inbox-todo-btn="1" onclick="extractInboxActionItemsToTasks(true)" class="px-3 py-1 rounded-lg text-xs font-semibold bg-amber-500/15 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border border-amber-500/40 transition flex items-center gap-1.5" title="Rescan read &amp; unread emails from your connected Gmail inboxes and add action items here"><i class="fas fa-envelope-open-text"></i> <span>Pull from Inbox</span></button>
<button type="button" onclick="syncAllTodoSources(false)" class="px-3 py-1 rounded-lg text-xs font-semibold bg-emerald-500/15 hover:bg-emerald-500 text-emerald-300 hover:text-white border border-emerald-500/40 transition flex items-center gap-1.5" title="Pull to-dos from Remember links, Scratchpad notes &amp; Inbox and rank by life importance"><i class="fas fa-sync-alt"></i> <span>Sync All</span></button>
<button type="button" onclick="consolidateAndRankAllTodosWithAI()" class="px-3 py-1 rounded-lg text-xs font-semibold bg-sky-500/15 hover:bg-sky-500 text-sky-300 hover:text-white border border-sky-500/40 transition flex items-center gap-1.5" title="Use AI to merge related tasks and rank by life importance &amp; fulfillment"><i class="fas fa-magic"></i> <span>AI Merge &amp; Rank</span></button>
</div>
{TASKS_TOOLS_END}"""


def inject_tasks_inbox_tools():
    """Idempotently replaces the Scratchpad task filter pills with the inbox-aware version."""
    conn = sqlite3.connect(DB_PATH)
    cur = conn.cursor()
    sid, html = cur.execute(
        "SELECT id, content_html FROM page_sections WHERE page_slug='portal' AND section_key='portal_app'"
    ).fetchone()

    marker_re = re.compile(re.escape(TASKS_TOOLS_START) + r".*?" + re.escape(TASKS_TOOLS_END), re.S)
    legacy_re = re.compile(r'<!-- Filter Pills -->\s*<div class="flex items-center gap-1\.5" id="task-filter-pills">.*?</div>', re.S)
    if marker_re.search(html):
        new_html = marker_re.sub(lambda _: TASKS_TOOLS_HTML, html, count=1)
    elif legacy_re.search(html):
        new_html = legacy_re.sub(lambda _: "<!-- Filter Pills -->\n" + TASKS_TOOLS_HTML, html, count=1)
    else:
        conn.close()
        raise SystemExit("[ERROR] Task filter pills not found in portal.portal_app")

    new_html = new_html.replace(
        "Organize action items, research goals, and deadlines with persistent local storage",
        "Organize action items, research goals, and deadlines • Email action items are auto-extracted from your connected inboxes",
    )
    cur.execute("UPDATE page_sections SET content_html = ? WHERE id = ?", (new_html, sid))
    conn.commit()
    conn.close()
    print("[OK] Injected inbox To-Do tools into Scratchpad Immediate Tasks card.")


if __name__ == "__main__":
    main()
