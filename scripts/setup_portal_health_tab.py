#!/usr/bin/env python3
"""
Idempotently injects (or updates) the private, local-only `tab-health` (Health Hub)
tab, modals, and scoped dark-charcoal CSS inside `portal.portal_app` and `style_portal`
in `data/content.db`.
"""

import re
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = REPO_ROOT / "data" / "content.db"

NAV_BUTTON_HTML = """<!-- PORTAL_HEALTH_NAV_START -->
<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-health">
<i class="fas fa-heartbeat text-rose-400"></i> <span>Health <span class="ml-1 text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-rose-300 hidden" id="nav-health-alert-count">0</span></span>
</button>
<!-- PORTAL_HEALTH_NAV_END -->"""

HEALTH_CSS = """/* PORTAL_HEALTH_CSS_START */
#tab-health {
    color: #eceef2;
}
#tab-health .hl-card {
    background-color: #222428;
    border: 1px solid #353942;
    border-radius: 0.9rem;
}
#tab-health .hl-surface {
    background-color: #2b2e34;
    border: 1px solid #3b404b;
}
#tab-health .hl-input,
#hl-vital-modal .hl-input, #hl-med-modal .hl-input,
#hl-record-modal .hl-input, #hl-lab-modal .hl-input,
#hl-visit-modal .hl-input, #hl-backup-modal .hl-input {
    background-color: #18191c;
    border: 1px solid #3b404b;
    color: #eceef2;
    border-radius: 0.55rem;
    outline: none;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
#tab-health .hl-input:focus,
#hl-vital-modal .hl-input:focus, #hl-med-modal .hl-input:focus,
#hl-record-modal .hl-input:focus, #hl-lab-modal .hl-input:focus,
#hl-visit-modal .hl-input:focus, #hl-backup-modal .hl-input:focus {
    border-color: #f43f5e;
    box-shadow: 0 0 0 2px rgba(244, 63, 94, 0.2);
}
#tab-health .hl-subtab {
    color: #9ca3af;
    border: 1px solid transparent;
    transition: all 0.15s ease;
}
#tab-health .hl-subtab:hover {
    color: #f3f4f6;
    background-color: #2b2e34;
}
#tab-health .hl-subtab.active {
    background-color: #e11d48;
    color: #ffffff;
    box-shadow: 0 2px 10px rgba(225, 29, 72, 0.35);
}
#hl-dropzone.drag-over {
    border-color: #f43f5e !important;
    background-color: rgba(244, 63, 94, 0.12) !important;
}
#tab-health .hl-num {
    font-variant-numeric: tabular-nums;
    font-family: 'Inter', system-ui, -apple-system, sans-serif;
}
#tab-health .hl-chart-box {
    position: relative;
    width: 100%;
}
#tab-health table th {
    font-family: 'Inter', system-ui, -apple-system, sans-serif;
}
/* PORTAL_HEALTH_CSS_END */"""

TAB_AND_MODALS_HTML = """<!-- PORTAL_HEALTH_TAB_START -->
<!-- ============================================================= -->
<!-- TAB: HEALTH HUB (MyChart / EMR / Rx Scanner / Vitals)         -->
<!-- ============================================================= -->
<main class="tab-content hidden flex-1 max-w-[1520px] mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-5" id="tab-health">
  <!-- Header -->
  <section class="hl-card p-5 shadow-xl space-y-4">
    <div class="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
      <div class="space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-rose-500/10 text-rose-300 border border-rose-500/30">Private Local Vault • Never Uploaded</span>
          <span id="hl-summary-pill" class="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-slate-800 text-slate-300 border border-slate-700">0 vitals • 0 labs • 0 meds</span>
        </div>
        <h2 class="text-xl font-bold text-white flex items-center gap-2.5">
          <i class="fas fa-heartbeat text-rose-400"></i> Health &amp; Medical Records Hub
        </h2>
        <p class="text-xs text-slate-400">Import MyChart / Epic exports (C-CDA XML, FHIR JSON, ZIP, CSV, PDF), scan paper prescriptions with in-browser OCR, and monitor blood pressure, weight, labs, and medications. <span class="text-slate-500">(Personal tracking only — not medical advice.)</span></p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" onclick="window.hlOpenVitalModal()" class="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 shadow transition">
          <i class="fas fa-plus"></i> Log Measurement
        </button>
        <button type="button" onclick="window.hlSwitchSubtab('records')" class="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1.5 shadow transition">
          <i class="fas fa-file-medical"></i> Import Records / Scan Rx
        </button>
        <button type="button" onclick="window.hlOpenBackupModal()" class="px-3 py-2 rounded-xl hl-surface hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition">
          <i class="fas fa-shield-alt text-emerald-400"></i> Backup
        </button>
        <button type="button" id="hl-load-sample-btn" onclick="window.hlLoadSampleData()" class="px-3 py-2 rounded-xl hl-surface hover:bg-slate-700 text-amber-300 text-xs font-semibold flex items-center gap-1.5 transition">
          <i class="fas fa-magic"></i> Load Sample Data
        </button>
      </div>
    </div>

    <!-- Sub-Navigation & Period Filter -->
    <div class="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-700/60">
      <div class="flex flex-wrap items-center gap-1.5" role="tablist">
        <button type="button" class="hl-subtab active px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-hl-subtab="overview" onclick="window.hlSwitchSubtab('overview')">
          <i class="fas fa-chart-line"></i> Health Dashboard
        </button>
        <button type="button" class="hl-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-hl-subtab="vitals" onclick="window.hlSwitchSubtab('vitals')">
          <i class="fas fa-stethoscope"></i> Vitals &amp; Measurements <span id="hl-subtab-vitals-count" class="px-1.5 py-0.2 text-[10px] rounded-full bg-slate-800 text-slate-300">0</span>
        </button>
        <button type="button" class="hl-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-hl-subtab="records" onclick="window.hlSwitchSubtab('records')">
          <i class="fas fa-notes-medical"></i> EMR, Labs &amp; Scanner
        </button>
        <button type="button" class="hl-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-hl-subtab="meds" onclick="window.hlSwitchSubtab('meds')">
          <i class="fas fa-pills"></i> Prescriptions <span id="hl-subtab-meds-count" class="px-1.5 py-0.2 text-[10px] rounded-full bg-slate-800 text-slate-300">0</span>
        </button>
        <button type="button" class="hl-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-hl-subtab="care" onclick="window.hlSwitchSubtab('care')">
          <i class="fas fa-user-md"></i> Visits &amp; Care Notes
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <select id="hl-period-filter" onchange="window.hlOnFilterChange()" class="hl-input px-2.5 py-1.5 text-xs">
          <option value="30d">Last 30 Days</option>
          <option value="90d">Last 90 Days</option>
          <option value="180d">Last 6 Months</option>
          <option value="365d" selected>Last 12 Months</option>
          <option value="all">All Time</option>
        </select>
        <select id="hl-weight-unit" onchange="window.hlUpdateWeightUnit(this.value)" class="hl-input px-2 py-1.5 text-xs font-mono" title="Preferred Weight Unit">
          <option value="lb">lb</option>
          <option value="kg">kg</option>
        </select>
      </div>
    </div>
  </section>

  <!-- EMPTY STATE -->
  <section id="hl-empty-state" class="hidden hl-card p-8 text-center space-y-4">
    <div class="w-14 h-14 mx-auto rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-center text-rose-400 text-2xl">
      <i class="fas fa-file-medical-alt"></i>
    </div>
    <div class="max-w-lg mx-auto space-y-1.5">
      <h3 class="text-lg font-bold text-white">Your Private Personal Health Dashboard Is Ready</h3>
      <p class="text-xs text-slate-400 leading-relaxed">
        Upload an exported MyChart summary (C-CDA XML, FHIR JSON, ZIP, CSV, or PDF), snap or drop a prescription photo to scan with local OCR, or log daily blood pressure, weight, heart rate, and glucose readings — all kept strictly in your browser.
      </p>
    </div>
    <div class="flex flex-wrap items-center justify-center gap-2.5 pt-1">
      <button type="button" onclick="window.hlSwitchSubtab('records')" class="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-2 shadow">
        <i class="fas fa-upload"></i> Upload MyChart / Scan Rx
      </button>
      <button type="button" onclick="window.hlOpenVitalModal('bp')" class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-2 shadow">
        <i class="fas fa-heartbeat"></i> Log Blood Pressure
      </button>
      <button type="button" onclick="window.hlLoadSampleData()" class="px-4 py-2 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-500/40 text-xs font-bold flex items-center gap-2">
        <i class="fas fa-magic"></i> Preview With Sample Data
      </button>
    </div>
  </section>

  <!-- ========================================================= -->
  <!-- SUB-TAB 1: HEALTH DASHBOARD (OVERVIEW)                    -->
  <!-- ========================================================= -->
  <div id="hl-pane-overview" class="space-y-5">
    <!-- KPI Row -->
    <section class="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
      <div class="hl-card p-4 space-y-1 cursor-pointer hover:border-rose-500/50 transition" onclick="window.hlOpenVitalModal('bp')">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Blood Pressure</span>
          <i class="fas fa-heartbeat text-rose-400"></i>
        </div>
        <div id="hl-kpi-bp" class="hl-num text-xl font-bold text-white">— / —</div>
        <div id="hl-kpi-bp-sub" class="text-[11px] text-slate-400">No readings yet</div>
      </div>
      <div class="hl-card p-4 space-y-1 cursor-pointer hover:border-sky-500/50 transition" onclick="window.hlOpenVitalModal('pulse')">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Heart Rate</span>
          <i class="fas fa-wave-square text-sky-400"></i>
        </div>
        <div id="hl-kpi-hr" class="hl-num text-xl font-bold text-sky-300">— bpm</div>
        <div id="hl-kpi-hr-sub" class="text-[11px] text-slate-400">Resting / latest</div>
      </div>
      <div class="hl-card p-4 space-y-1 cursor-pointer hover:border-emerald-500/50 transition" onclick="window.hlOpenVitalModal('weight')">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Weight &amp; BMI</span>
          <i class="fas fa-weight text-emerald-400"></i>
        </div>
        <div id="hl-kpi-weight" class="hl-num text-xl font-bold text-emerald-400">—</div>
        <div id="hl-kpi-bmi" class="text-[11px] text-slate-400">Set height for BMI</div>
      </div>
      <div class="hl-card p-4 space-y-1 cursor-pointer hover:border-amber-500/50 transition" onclick="window.hlOpenVitalModal('glucose')">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Glucose / SpO2</span>
          <i class="fas fa-tint text-amber-300"></i>
        </div>
        <div id="hl-kpi-glucose" class="hl-num text-xl font-bold text-amber-300">—</div>
        <div id="hl-kpi-spo2" class="text-[11px] text-slate-400">SpO2: —</div>
      </div>
      <div class="hl-card p-4 space-y-1 col-span-2 lg:col-span-1 cursor-pointer hover:border-purple-500/50 transition" onclick="window.hlSwitchSubtab('meds')">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Active Rx</span>
          <i class="fas fa-pills text-purple-300"></i>
        </div>
        <div id="hl-kpi-meds" class="hl-num text-xl font-bold text-purple-300">0</div>
        <div id="hl-kpi-meds-sub" class="text-[11px] text-slate-400">No refills due</div>
      </div>
    </section>

    <!-- Primary Charts Row: Blood Pressure + Weight -->
    <section class="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <div class="hl-card p-5 xl:col-span-7 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Blood Pressure Fluctuation (mmHg)</h3>
            <p class="text-[11px] text-slate-400">Systolic &amp; diastolic trends with AHA 120 / 80 normal guide lines</p>
          </div>
          <span id="hl-bp-avg-pill" class="text-[10px] font-mono px-2 py-0.5 rounded-full hl-surface text-slate-300">Avg: —</span>
        </div>
        <div class="hl-chart-box h-[270px]">
          <canvas id="hl-chart-bp"></canvas>
        </div>
      </div>

      <div class="hl-card p-5 xl:col-span-5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Weight Trend</h3>
            <p id="hl-weight-delta-caption" class="text-[11px] text-slate-400">Track progress against optional goal weight</p>
          </div>
          <span id="hl-weight-goal-pill" class="text-[10px] font-mono px-2 py-0.5 rounded-full hl-surface text-slate-300">Goal: —</span>
        </div>
        <div class="hl-chart-box h-[270px]">
          <canvas id="hl-chart-weight"></canvas>
        </div>
      </div>
    </section>

    <!-- Secondary Charts Row: Switchable Metric + BP Stage Distribution -->
    <section class="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <div class="hl-card p-5 xl:col-span-7 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Other Measurements Trend</h3>
            <p class="text-[11px] text-slate-400">Explore heart rate, glucose, SpO2, temperature, sleep, steps, or any custom vital</p>
          </div>
          <select id="hl-metric-chart-select" onchange="window.hlRenderMetricChart()" class="hl-input px-2.5 py-1 text-xs">
            <option value="pulse">Heart Rate (bpm)</option>
            <option value="glucose">Blood Glucose (mg/dL)</option>
            <option value="spo2">Oxygen Sat / SpO2 (%)</option>
            <option value="temp">Temperature</option>
            <option value="sleep">Sleep (hours)</option>
            <option value="steps">Steps</option>
          </select>
        </div>
        <div class="hl-chart-box h-[230px]">
          <canvas id="hl-chart-metric"></canvas>
        </div>
      </div>

      <div class="hl-card p-5 xl:col-span-5 space-y-3">
        <div>
          <h3 class="text-sm font-bold text-white">Blood Pressure Zones (AHA)</h3>
          <p class="text-[11px] text-slate-400">Share of readings in each clinical category</p>
        </div>
        <div class="hl-chart-box h-[180px]">
          <canvas id="hl-chart-bp-zones"></canvas>
        </div>
        <div id="hl-bp-zones-legend" class="grid grid-cols-2 gap-1.5 text-[11px]"></div>
      </div>
    </section>

    <!-- Bottom Row: Lab Alerts + Active Meds & Upcoming Care -->
    <section class="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <div class="hl-card p-5 xl:col-span-6 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Latest Lab Results &amp; Flags</h3>
            <p class="text-[11px] text-slate-400">Out-of-range markers highlighted automatically</p>
          </div>
          <button type="button" onclick="window.hlSwitchSubtab('records')" class="text-[11px] text-sky-400 hover:text-sky-300 font-semibold">All Records &rarr;</button>
        </div>
        <div id="hl-overview-labs" class="space-y-1.5 max-h-[260px] overflow-y-auto pr-1"></div>
      </div>

      <div class="hl-card p-5 xl:col-span-6 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Allergies, Conditions &amp; Refill Alerts</h3>
            <p class="text-[11px] text-slate-400">Quick safety snapshot at a glance</p>
          </div>
          <button type="button" onclick="window.hlSwitchSubtab('meds')" class="text-[11px] text-rose-400 hover:text-rose-300 font-semibold">Manage Rx &rarr;</button>
        </div>
        <div id="hl-overview-snapshot" class="space-y-3 text-xs"></div>
      </div>
    </section>
  </div>

  <!-- ========================================================= -->
  <!-- SUB-TAB 2: VITALS & MEASUREMENTS LOG                      -->
  <!-- ========================================================= -->
  <div id="hl-pane-vitals" class="hidden space-y-4">
    <!-- Profile & Targets -->
    <section class="hl-card p-4 flex flex-wrap items-end gap-3 text-xs">
      <div class="font-bold text-white mr-2 self-center flex items-center gap-2"><i class="fas fa-user-circle text-rose-400"></i> Profile &amp; Targets</div>
      <div>
        <label class="block text-[10px] text-slate-400 uppercase mb-0.5">Height (inches)</label>
        <input type="number" id="hl-prof-height" step="0.5" min="30" max="100" placeholder="70" onchange="window.hlSaveProfile()" class="hl-input w-24 px-2 py-1 text-xs hl-num" />
      </div>
      <div>
        <label class="block text-[10px] text-slate-400 uppercase mb-0.5">Goal Weight</label>
        <input type="number" id="hl-prof-goal-weight" step="0.1" min="20" placeholder="Optional" onchange="window.hlSaveProfile()" class="hl-input w-24 px-2 py-1 text-xs hl-num" />
      </div>
      <div>
        <label class="block text-[10px] text-slate-400 uppercase mb-0.5">Target Systolic</label>
        <input type="number" id="hl-prof-goal-sys" step="1" placeholder="120" onchange="window.hlSaveProfile()" class="hl-input w-20 px-2 py-1 text-xs hl-num" />
      </div>
      <div>
        <label class="block text-[10px] text-slate-400 uppercase mb-0.5">Target Diastolic</label>
        <input type="number" id="hl-prof-goal-dia" step="1" placeholder="80" onchange="window.hlSaveProfile()" class="hl-input w-20 px-2 py-1 text-xs hl-num" />
      </div>
      <div>
        <label class="block text-[10px] text-slate-400 uppercase mb-0.5">Date of Birth</label>
        <input type="date" id="hl-prof-dob" onchange="window.hlSaveProfile()" class="hl-input px-2 py-1 text-xs" />
      </div>
      <div class="ml-auto flex items-center gap-2">
        <button type="button" onclick="window.hlOpenVitalModal('bp')" class="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold">+ Log BP</button>
        <button type="button" onclick="window.hlOpenVitalModal('weight')" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold">+ Log Weight</button>
        <button type="button" onclick="window.hlExportVitalsCsv()" class="px-3 py-1.5 rounded-lg hl-surface hover:bg-slate-700 text-sky-300 font-semibold"><i class="fas fa-file-csv mr-1"></i>CSV</button>
      </div>
    </section>

    <section class="hl-card p-4 space-y-3">
      <div class="flex flex-wrap items-center gap-2.5">
        <select id="hl-vital-type-filter" onchange="window.hlRenderVitalsTable()" class="hl-input px-2.5 py-1.5 text-xs">
          <option value="all">All Measurements</option>
          <option value="bp">Blood Pressure</option>
          <option value="weight">Weight</option>
          <option value="pulse">Heart Rate</option>
          <option value="glucose">Blood Glucose</option>
          <option value="spo2">SpO2 (%)</option>
          <option value="temp">Temperature</option>
          <option value="sleep">Sleep</option>
          <option value="steps">Steps</option>
          <option value="custom">Custom</option>
        </select>
        <input type="text" id="hl-vital-search" oninput="window.hlRenderVitalsTable()" placeholder="Search context, source, or notes..." class="hl-input flex-1 min-w-[180px] px-3 py-1.5 text-xs" />
        <span id="hl-vitals-count-label" class="text-[11px] text-slate-400">0 entries</span>
      </div>

      <div class="overflow-x-auto">
        <table class="w-full text-xs">
          <thead class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-700/70">
            <tr>
              <th class="text-left py-2 pr-3">Date &amp; Time</th>
              <th class="text-left py-2 pr-3">Measurement</th>
              <th class="text-left py-2 pr-3">Value</th>
              <th class="text-left py-2 pr-3">Status / Zone</th>
              <th class="text-left py-2 pr-3">Context / Notes</th>
              <th class="text-left py-2 pr-3">Source</th>
              <th class="text-right py-2">Actions</th>
            </tr>
          </thead>
          <tbody id="hl-vitals-tbody" class="divide-y divide-slate-800/70"></tbody>
        </table>
      </div>
    </section>
  </div>

  <!-- ========================================================= -->
  <!-- SUB-TAB 3: EMR, LABS & PRESCRIPTION SCANNER               -->
  <!-- ========================================================= -->
  <div id="hl-pane-records" class="hidden space-y-5">
    <!-- Universal Upload / OCR Dropzone -->
    <section class="hl-card p-6 space-y-4">
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-2">
        <div>
          <h3 class="text-base font-bold text-white flex items-center gap-2">
            <i class="fas fa-file-medical text-sky-400"></i> Upload MyChart / EMR Records &amp; Scan Prescriptions
          </h3>
          <p class="text-xs text-slate-400">Parsed strictly in your browser — supports MyChart C-CDA XML, FHIR R4 JSON, ZIP export bundles, CSV vitals, PDF lab reports, and prescription photos (OCR via Tesseract.js).</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" onclick="window.hlOpenLabModal()" class="px-3 py-1.5 rounded-lg hl-surface hover:bg-slate-700 text-xs text-emerald-300 font-semibold">+ Add Lab Result</button>
          <button type="button" onclick="window.hlOpenRecordModal('condition')" class="px-3 py-1.5 rounded-lg hl-surface hover:bg-slate-700 text-xs text-amber-300 font-semibold">+ Condition / Allergy</button>
        </div>
      </div>

      <div id="hl-dropzone" class="border-2 border-dashed border-slate-600 rounded-2xl p-8 text-center space-y-3 cursor-pointer hover:border-rose-500 transition bg-slate-950/40" onclick="document.getElementById('hl-file-input').click()">
        <input type="file" id="hl-file-input" multiple accept=".xml,.ccd,.ccda,.json,.zip,.csv,.tsv,.txt,.pdf,.png,.jpg,.jpeg,.webp" class="hidden" onchange="window.hlHandleFileSelect(event)" />
        <div class="w-12 h-12 mx-auto rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-center text-rose-400 text-xl">
          <i class="fas fa-cloud-upload-alt"></i>
        </div>
        <div class="space-y-1">
          <div class="text-sm font-bold text-white">Drop medical records or prescription photos here</div>
          <div class="text-xs text-slate-400">Supports <span class="text-sky-300 font-mono">MyChart .XML / .CCD</span>, <span class="text-sky-300 font-mono">FHIR .JSON</span>, <span class="text-sky-300 font-mono">.ZIP</span>, <span class="text-emerald-300 font-mono">.CSV</span>, <span class="text-amber-300 font-mono">.PDF</span> &amp; <span class="text-rose-300 font-mono">.PNG/.JPG OCR Scan</span></div>
        </div>
        <div class="flex justify-center pt-1" onclick="event.stopPropagation()">
          <label class="inline-flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer px-3 py-1.5 rounded-lg hl-surface hover:bg-slate-700">
            <i class="fas fa-camera text-rose-400"></i> Scan with Camera
            <input type="file" accept="image/*" capture="environment" class="hidden" onchange="window.hlHandleFileSelect(event)" />
          </label>
        </div>
      </div>

      <div id="hl-import-status" class="hidden p-4 rounded-xl hl-surface text-xs"></div>
    </section>

    <!-- Labs Results Table -->
    <section class="hl-card p-5 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-bold text-white">Lab Results</h3>
          <p class="text-[11px] text-slate-400">Extracted automatically from MyChart XML/FHIR/PDF or added manually</p>
        </div>
        <div class="flex items-center gap-2">
          <input type="text" id="hl-lab-search" oninput="window.hlRenderRecordsTab()" placeholder="Filter labs (e.g. A1c, LDL)..." class="hl-input px-2.5 py-1 text-xs w-48" />
          <label class="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
            <input type="checkbox" id="hl-lab-flagged-only" onchange="window.hlRenderRecordsTab()" class="accent-rose-500" />
            Flagged only
          </label>
        </div>
      </div>
      <div id="hl-labs-table" class="overflow-x-auto"></div>
    </section>

    <!-- Conditions, Allergies & Immunizations Grid -->
    <section class="grid grid-cols-1 lg:grid-cols-3 gap-4">
      <div class="hl-card p-4 space-y-2.5">
        <div class="flex items-center justify-between">
          <h4 class="text-xs font-bold text-amber-300 uppercase tracking-wider"><i class="fas fa-diagnoses mr-1.5"></i>Conditions</h4>
          <button type="button" onclick="window.hlOpenRecordModal('condition')" class="text-[11px] text-amber-300 hover:underline">+ Add</button>
        </div>
        <div id="hl-conditions-list" class="space-y-1.5 text-xs"></div>
      </div>
      <div class="hl-card p-4 space-y-2.5">
        <div class="flex items-center justify-between">
          <h4 class="text-xs font-bold text-rose-400 uppercase tracking-wider"><i class="fas fa-exclamation-triangle mr-1.5"></i>Allergies</h4>
          <button type="button" onclick="window.hlOpenRecordModal('allergy')" class="text-[11px] text-rose-400 hover:underline">+ Add</button>
        </div>
        <div id="hl-allergies-list" class="space-y-1.5 text-xs"></div>
      </div>
      <div class="hl-card p-4 space-y-2.5">
        <div class="flex items-center justify-between">
          <h4 class="text-xs font-bold text-emerald-400 uppercase tracking-wider"><i class="fas fa-syringe mr-1.5"></i>Immunizations</h4>
          <button type="button" onclick="window.hlOpenRecordModal('immunization')" class="text-[11px] text-emerald-400 hover:underline">+ Add</button>
        </div>
        <div id="hl-immunizations-list" class="space-y-1.5 text-xs"></div>
      </div>
    </section>

    <!-- Imported Documents & OCR Scans Archive -->
    <section class="hl-card p-5 space-y-3">
      <h3 class="text-sm font-bold text-white">Imported Documents &amp; Scanned Prescriptions Archive</h3>
      <div id="hl-docs-archive" class="space-y-2"></div>
    </section>
  </div>

  <!-- ========================================================= -->
  <!-- SUB-TAB 4: PRESCRIPTIONS & MEDICATIONS                    -->
  <!-- ========================================================= -->
  <div id="hl-pane-meds" class="hidden space-y-4">
    <section class="hl-card p-5 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-base font-bold text-white flex items-center gap-2"><i class="fas fa-pills text-purple-300"></i> Prescriptions &amp; Medications</h3>
          <p class="text-[11px] text-slate-400">Track dosages, prescribers, pharmacies, refills remaining, and scanned prescription labels.</p>
        </div>
        <div class="flex flex-wrap gap-2">
          <label class="px-3 py-1.5 rounded-xl hl-surface hover:bg-slate-700 text-rose-300 text-xs font-semibold cursor-pointer flex items-center gap-1.5">
            <i class="fas fa-camera"></i> Scan Rx Label (OCR)
            <input type="file" accept="image/*" class="hidden" onchange="window.hlQuickScanRx(event)" />
          </label>
          <button type="button" onclick="window.hlOpenMedModal()" class="px-3.5 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1.5">
            <i class="fas fa-plus"></i> Add Medication
          </button>
        </div>
      </div>
      <div id="hl-meds-grid" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5"></div>
    </section>
  </div>

  <!-- ========================================================= -->
  <!-- SUB-TAB 5: VISITS & CARE NOTES                            -->
  <!-- ========================================================= -->
  <div id="hl-pane-care" class="hidden space-y-4">
    <section class="hl-card p-5 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-base font-bold text-white flex items-center gap-2"><i class="fas fa-user-md text-sky-400"></i> Appointments, Visits &amp; Symptom Notes</h3>
          <p class="text-[11px] text-slate-400">Keep track of doctors, visit summaries, follow-up instructions, and symptom journals.</p>
        </div>
        <button type="button" onclick="window.hlOpenVisitModal()" class="px-3.5 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1.5">
          <i class="fas fa-plus"></i> Add Visit / Note
        </button>
      </div>
      <div id="hl-visits-list" class="space-y-2.5"></div>
    </section>
  </div>
</main>

<!-- ============================================================= -->
<!-- HEALTH MODALS                                                 -->
<!-- ============================================================= -->
<!-- Modal: Log / Edit Vital Measurement -->
<div id="hl-vital-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 id="hl-vital-modal-title" class="text-base font-bold text-rose-400">Log Measurement</h3>
      <button type="button" onclick="window.hlCloseModal('hl-vital-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.hlSaveVitalForm(event)" class="space-y-3 text-xs">
      <input type="hidden" id="hl-vit-id" />
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Measurement Type</label>
          <select id="hl-vit-type" onchange="window.hlUpdateVitalFormFields()" class="hl-input w-full px-3 py-2">
            <option value="bp">Blood Pressure (mmHg)</option>
            <option value="weight">Weight</option>
            <option value="pulse">Heart Rate / Pulse (bpm)</option>
            <option value="glucose">Blood Glucose (mg/dL)</option>
            <option value="spo2">Oxygen Sat / SpO2 (%)</option>
            <option value="temp">Temperature</option>
            <option value="sleep">Sleep Duration (hrs)</option>
            <option value="steps">Steps</option>
            <option value="custom">Custom Measurement</option>
          </select>
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Date &amp; Time</label>
          <input type="datetime-local" id="hl-vit-dt" required class="hl-input w-full px-2.5 py-2" />
        </div>
      </div>

      <!-- BP fields -->
      <div id="hl-vit-bp-fields" class="grid grid-cols-3 gap-2.5">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Systolic</label>
          <input type="number" id="hl-vit-sys" min="40" max="300" placeholder="118" class="hl-input w-full px-3 py-2 hl-num" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Diastolic</label>
          <input type="number" id="hl-vit-dia" min="20" max="200" placeholder="76" class="hl-input w-full px-3 py-2 hl-num" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Pulse (opt.)</label>
          <input type="number" id="hl-vit-bp-pulse" min="25" max="240" placeholder="68" class="hl-input w-full px-3 py-2 hl-num" />
        </div>
      </div>

      <!-- Single numeric value fields -->
      <div id="hl-vit-single-fields" class="hidden space-y-2.5">
        <div id="hl-vit-custom-name-wrap" class="hidden">
          <label class="block text-[11px] text-slate-400 mb-1">Custom Metric Name</label>
          <input type="text" id="hl-vit-custom-name" placeholder="e.g. Waist, Grip Strength" class="hl-input w-full px-3 py-2" />
        </div>
        <div class="grid grid-cols-3 gap-2.5">
          <div class="col-span-2">
            <label class="block text-[11px] text-slate-400 mb-1">Value</label>
            <input type="number" id="hl-vit-value" step="0.1" placeholder="0" class="hl-input w-full px-3 py-2 hl-num" />
          </div>
          <div>
            <label class="block text-[11px] text-slate-400 mb-1">Unit</label>
            <input type="text" id="hl-vit-unit" placeholder="lb" class="hl-input w-full px-3 py-2 font-mono" />
          </div>
        </div>
      </div>

      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Context (Morning / Resting / Fasting / Post-Walk...)</label>
        <input type="text" id="hl-vit-context" placeholder="e.g. Morning seated, left arm" class="hl-input w-full px-3 py-2" />
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Notes</label>
        <input type="text" id="hl-vit-notes" placeholder="Optional note" class="hl-input w-full px-3 py-2" />
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.hlCloseModal('hl-vital-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold">Save Reading</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Add / Edit Medication / Prescription -->
<div id="hl-med-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-lg rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 id="hl-med-modal-title" class="text-base font-bold text-purple-300">Add Prescription / Medication</h3>
      <button type="button" onclick="window.hlCloseModal('hl-med-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.hlSaveMedForm(event)" class="space-y-3 text-xs">
      <input type="hidden" id="hl-med-id" />
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Medication Name</label>
          <input type="text" id="hl-med-name" required placeholder="e.g. Lisinopril" class="hl-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Dosage / Strength</label>
          <input type="text" id="hl-med-dose" placeholder="e.g. 10 mg tablet" class="hl-input w-full px-3 py-2" />
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Frequency / Schedule</label>
          <input type="text" id="hl-med-freq" placeholder="Once daily in morning" class="hl-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Status</label>
          <select id="hl-med-status" class="hl-input w-full px-3 py-2">
            <option value="active">Active</option>
            <option value="prn">As Needed (PRN)</option>
            <option value="paused">Paused</option>
            <option value="completed">Completed</option>
          </select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Prescriber</label>
          <input type="text" id="hl-med-prescriber" placeholder="Dr. Name" class="hl-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Pharmacy &amp; Rx #</label>
          <input type="text" id="hl-med-pharmacy" placeholder="CVS #1234 • Rx 98412" class="hl-input w-full px-3 py-2" />
        </div>
      </div>
      <div class="grid grid-cols-3 gap-2.5">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Start Date</label>
          <input type="date" id="hl-med-start" class="hl-input w-full px-2 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Next Refill</label>
          <input type="date" id="hl-med-refill-date" class="hl-input w-full px-2 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Refills Left</label>
          <input type="number" id="hl-med-refills" min="0" placeholder="3" class="hl-input w-full px-2.5 py-2 hl-num" />
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Instructions / Notes / Scanned Text</label>
        <textarea id="hl-med-notes" rows="3" placeholder="Take with food, side effects, OCR text..." class="hl-input w-full px-3 py-2 resize-y"></textarea>
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.hlCloseModal('hl-med-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold">Save Medication</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Add Lab Result -->
<div id="hl-lab-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 class="text-base font-bold text-emerald-400">Add Lab Result</h3>
      <button type="button" onclick="window.hlCloseModal('hl-lab-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.hlSaveLabForm(event)" class="space-y-3 text-xs">
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Date</label>
          <input type="date" id="hl-lab-date" required class="hl-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Flag</label>
          <select id="hl-lab-flag" class="hl-input w-full px-3 py-2">
            <option value="normal">Normal</option>
            <option value="high">High</option>
            <option value="low">Low</option>
            <option value="abnormal">Abnormal</option>
          </select>
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Test Name</label>
        <input type="text" id="hl-lab-name" required placeholder="e.g. Hemoglobin A1c, LDL Cholesterol" class="hl-input w-full px-3 py-2" />
      </div>
      <div class="grid grid-cols-3 gap-2.5">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Value</label>
          <input type="text" id="hl-lab-value" required placeholder="5.4" class="hl-input w-full px-3 py-2 hl-num" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Unit</label>
          <input type="text" id="hl-lab-unit" placeholder="%, mg/dL" class="hl-input w-full px-3 py-2 font-mono" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Ref Range</label>
          <input type="text" id="hl-lab-range" placeholder="4.0-5.6" class="hl-input w-full px-3 py-2 font-mono" />
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Notes / Panel</label>
        <input type="text" id="hl-lab-notes" placeholder="e.g. Comprehensive Metabolic Panel" class="hl-input w-full px-3 py-2" />
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.hlCloseModal('hl-lab-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold">Save Lab</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Add Condition / Allergy / Immunization -->
<div id="hl-record-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 id="hl-record-modal-title" class="text-base font-bold text-amber-300">Add Clinical Record</h3>
      <button type="button" onclick="window.hlCloseModal('hl-record-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.hlSaveRecordForm(event)" class="space-y-3 text-xs">
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Record Type</label>
          <select id="hl-rec-kind" class="hl-input w-full px-3 py-2">
            <option value="condition">Condition / Diagnosis</option>
            <option value="allergy">Allergy</option>
            <option value="immunization">Immunization / Vaccine</option>
          </select>
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Date</label>
          <input type="date" id="hl-rec-date" class="hl-input w-full px-3 py-2" />
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Name</label>
        <input type="text" id="hl-rec-name" required placeholder="e.g. Penicillin, Seasonal Allergies, Flu Shot" class="hl-input w-full px-3 py-2" />
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Severity / Status / Details</label>
        <input type="text" id="hl-rec-detail" placeholder="e.g. Moderate rash, Active, Lot #..." class="hl-input w-full px-3 py-2" />
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.hlCloseModal('hl-record-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold">Save Record</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Add Visit / Care Note -->
<div id="hl-visit-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 class="text-base font-bold text-sky-400">Add Visit / Care Note</h3>
      <button type="button" onclick="window.hlCloseModal('hl-visit-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.hlSaveVisitForm(event)" class="space-y-3 text-xs">
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Date</label>
          <input type="date" id="hl-vis-date" required class="hl-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Type</label>
          <select id="hl-vis-type" class="hl-input w-full px-3 py-2">
            <option value="visit">Doctor Visit</option>
            <option value="upcoming">Upcoming Appointment</option>
            <option value="symptom">Symptom Journal</option>
            <option value="note">General Health Note</option>
          </select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Title / Reason</label>
          <input type="text" id="hl-vis-title" required placeholder="Annual Physical" class="hl-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Provider / Clinic</label>
          <input type="text" id="hl-vis-provider" placeholder="Dr. Smith • Primary Care" class="hl-input w-full px-3 py-2" />
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Summary / Follow-Up Notes</label>
        <textarea id="hl-vis-notes" rows="4" placeholder="Discussion points, action items, questions for next visit..." class="hl-input w-full px-3 py-2 resize-y"></textarea>
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.hlCloseModal('hl-visit-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold">Save Entry</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Encrypted Health Backup -->
<div id="hl-backup-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 class="text-base font-bold text-white flex items-center gap-2"><i class="fas fa-shield-alt text-emerald-400"></i> Health Vault Backup</h3>
      <button type="button" onclick="window.hlCloseModal('hl-backup-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <p class="text-xs text-slate-400 leading-relaxed">
      All medical records, vitals, labs, scanned prescriptions, and visit notes stay strictly inside this browser's <code class="text-rose-300">localStorage</code>. Export an AES-256-GCM encrypted backup to archive or transfer privately.
    </p>
    <div class="space-y-2.5 text-xs">
      <label class="block text-[11px] text-slate-400">Passphrase (optional for encrypted export/import)</label>
      <input type="password" id="hl-backup-pass" placeholder="Leave blank for plain JSON backup" class="hl-input w-full px-3 py-2" />
      <div class="grid grid-cols-2 gap-2 pt-1">
        <button type="button" onclick="window.hlExportBackup()" class="px-3 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold flex items-center justify-center gap-1.5">
          <i class="fas fa-download"></i> Export Backup
        </button>
        <button type="button" onclick="document.getElementById('hl-backup-file').click()" class="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center justify-center gap-1.5">
          <i class="fas fa-upload"></i> Restore Backup
        </button>
        <input type="file" id="hl-backup-file" accept=".json" class="hidden" onchange="window.hlImportBackupFile(event)" />
      </div>
      <div class="pt-3 border-t border-slate-700/70 flex items-center justify-between gap-2">
        <button type="button" onclick="window.hlClearSampleData()" class="px-3 py-1.5 rounded-lg hl-surface hover:bg-amber-500/20 text-amber-300 font-semibold">Clear Sample Data</button>
        <button type="button" onclick="window.hlResetAllData()" class="px-3 py-1.5 rounded-lg hl-surface hover:bg-rose-500/20 text-rose-400 font-semibold">Wipe All Health Data</button>
      </div>
    </div>
  </div>
</div>
<!-- PORTAL_HEALTH_TAB_END -->"""


def upsert_block(text: str, start_marker: str, end_marker: str, block: str, insert_before: str) -> str:
    pattern = re.compile(re.escape(start_marker) + r".*?" + re.escape(end_marker), re.S)
    if pattern.search(text):
        return pattern.sub(lambda _: block, text, count=1)
    if insert_before in text:
        return text.replace(insert_before, block + "\n" + insert_before, 1)
    raise RuntimeError(f"Could not find anchor {insert_before!r} to inject {start_marker}")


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

    html = upsert_block(
        html,
        "<!-- PORTAL_HEALTH_NAV_START -->",
        "<!-- PORTAL_HEALTH_NAV_END -->",
        NAV_BUTTON_HTML,
        '<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-settings">',
    )
    html = upsert_block(
        html,
        "<!-- PORTAL_HEALTH_TAB_START -->",
        "<!-- PORTAL_HEALTH_TAB_END -->",
        TAB_AND_MODALS_HTML,
        "<!-- Footer -->",
    )
    cur.execute(
        "UPDATE page_sections SET content_html=? WHERE page_slug='portal' AND section_key='portal_app'",
        (html,),
    )

    srow = cur.execute("SELECT css_content FROM stylesheets WHERE style_key='style_portal'").fetchone()
    if srow:
        css = srow[0] or ""
        pattern = re.compile(re.escape("/* PORTAL_HEALTH_CSS_START */") + r".*?" + re.escape("/* PORTAL_HEALTH_CSS_END */"), re.S)
        if pattern.search(css):
            css = pattern.sub(lambda _: HEALTH_CSS, css, count=1)
        else:
            css = css.rstrip() + "\n\n" + HEALTH_CSS + "\n"
        cur.execute("UPDATE stylesheets SET css_content=? WHERE style_key='style_portal'", (css,))

    conn.commit()
    conn.close()
    print("[OK] Successfully injected/updated tab-health, modals, and CSS in data/content.db.")


if __name__ == "__main__":
    main()
