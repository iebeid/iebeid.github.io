#!/usr/bin/env python3
"""
Idempotently injects (or updates) the Monarch-style `tab-finance` (Finance Hub)
and `tab-networth` (Debts & Assets) tabs, modals, and scoped dark-charcoal CSS
inside `portal.portal_app` and `style_portal` in `data/content.db`.
"""

import re
import sqlite3
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = REPO_ROOT / "data" / "content.db"

NAV_BUTTONS_HTML = """<!-- PORTAL_FINANCE_NAV_START -->
<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-finance">
<i class="fas fa-wallet text-emerald-400"></i> <span>Finance Hub <span class="ml-1 text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-amber-300 hidden" id="nav-fin-review-count">0</span></span>
</button>
<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-accounts">
<i class="fas fa-building text-amber-400"></i> <span>Accounts <span class="ml-1 text-[10px] px-1.5 py-0.2 rounded-full bg-slate-800 text-amber-300 hidden" id="nav-accounts-count">0</span></span>
</button>
<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-networth">
<i class="fas fa-balance-scale text-sky-400"></i> <span>Debts &amp; Assets</span>
</button>
<!-- PORTAL_FINANCE_NAV_END -->"""

FINANCE_CSS = """/* PORTAL_FINANCE_CSS_START */
#tab-finance, #tab-networth, #tab-accounts {
    color: #eceef2;
}
#tab-finance .fin-card, #tab-networth .fin-card, #tab-accounts .fin-card {
    background-color: #222428;
    border: 1px solid #353942;
    border-radius: 0.9rem;
}
#tab-finance .fin-surface, #tab-networth .fin-surface, #tab-accounts .fin-surface {
    background-color: #2b2e34;
    border: 1px solid #3b404b;
}
#tab-finance .fin-input, #tab-networth .fin-input, #tab-accounts .fin-input,
#fin-tx-modal .fin-input, #fin-account-modal .fin-input,
#fin-rule-modal .fin-input, #fin-asset-modal .fin-input,
#fin-debt-modal .fin-input, #fin-snapshot-modal .fin-input,
#fin-backup-modal .fin-input, #fin-entity-modal .fin-input,
#fin-merge-modal .fin-input {
    background-color: #18191c;
    border: 1px solid #3b404b;
    color: #eceef2;
    border-radius: 0.55rem;
    outline: none;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
#tab-finance .fin-input:focus, #tab-networth .fin-input:focus, #tab-accounts .fin-input:focus,
#fin-tx-modal .fin-input:focus, #fin-account-modal .fin-input:focus,
#fin-rule-modal .fin-input:focus, #fin-asset-modal .fin-input:focus,
#fin-debt-modal .fin-input:focus, #fin-snapshot-modal .fin-input:focus,
#fin-backup-modal .fin-input:focus, #fin-entity-modal .fin-input:focus,
#fin-merge-modal .fin-input:focus {
    border-color: #0284c7;
    box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.22);
}
#tab-finance .fin-subtab {
    color: #9ca3af;
    border: 1px solid transparent;
    transition: all 0.15s ease;
}
#tab-finance .fin-subtab:hover {
    color: #f3f4f6;
    background-color: #2b2e34;
}
#tab-finance .fin-subtab.active {
    background-color: #0284c7;
    color: #ffffff;
    box-shadow: 0 2px 10px rgba(2, 132, 199, 0.35);
}
#fin-dropzone.drag-over {
    border-color: #10b981 !important;
    background-color: rgba(16, 185, 129, 0.12) !important;
}
#tab-finance .fin-num, #tab-networth .fin-num, #tab-accounts .fin-num {
    font-variant-numeric: tabular-nums;
    font-family: 'Inter', system-ui, -apple-system, sans-serif;
}
#tab-finance .fin-chart-box, #tab-networth .fin-chart-box, #tab-accounts .fin-chart-box {
    position: relative;
    width: 100%;
}
#tab-finance table th, #tab-networth table th, #tab-accounts table th {
    font-family: 'Inter', system-ui, -apple-system, sans-serif;
}
#tab-accounts .acct-row {
    border: 1px solid transparent;
    transition: background-color 0.12s ease, border-color 0.12s ease;
}
#tab-accounts .acct-row:hover {
    background-color: #2b2e34;
    border-color: #3f4552;
}
#tab-accounts .acct-row.active {
    background-color: rgba(2, 132, 199, 0.16);
    border-color: rgba(56, 189, 248, 0.55);
}
/* PORTAL_FINANCE_CSS_END */"""

TABS_AND_MODALS_HTML = """<!-- PORTAL_FINANCE_TAB_START -->
<!-- ============================================================= -->
<!-- TAB: FINANCE HUB (Monarch-style Statement Resolver & Charts)  -->
<!-- ============================================================= -->
<main class="tab-content hidden flex-1 max-w-[1520px] mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-5" id="tab-finance">
  <!-- Header & Global Controls -->
  <section class="fin-card p-5 shadow-xl space-y-4">
    <div class="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
      <div class="space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">Local-Only • Zero Bank Linking</span>
          <span id="fin-base-currency-badge" class="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-slate-800 text-sky-300 border border-slate-700">USD Base</span>
          <span id="fin-data-summary-pill" class="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-slate-800 text-slate-300 border border-slate-700">0 transactions</span>
        </div>
        <h2 class="text-xl font-bold text-white flex items-center gap-2.5">
          <i class="fas fa-chart-pie text-emerald-400"></i> Finance Hub
        </h2>
        <p class="text-xs text-slate-400">Drop statements from any bank (CSV, TSV, OFX, QFX, QIF, XLSX, PDF) — auto-parsed, deduplicated, labeled, and visualized entirely inside your browser.</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" onclick="window.finSwitchSubtab('import')" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 shadow transition">
          <i class="fas fa-file-upload"></i> Upload Statement
        </button>
        <button type="button" onclick="window.finOpenTxModal()" class="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1.5 shadow transition">
          <i class="fas fa-plus"></i> Add Transaction
        </button>
        <button type="button" onclick="window.finOpenBackupModal()" class="px-3 py-2 rounded-xl fin-surface hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition" title="Encrypted JSON Backup &amp; Restore">
          <i class="fas fa-shield-alt text-sky-400"></i> Backup
        </button>
        <button type="button" id="fin-load-sample-btn" onclick="window.finLoadSampleData()" class="px-3 py-2 rounded-xl fin-surface hover:bg-slate-700 text-amber-300 text-xs font-semibold flex items-center gap-1.5 transition">
          <i class="fas fa-magic"></i> Load Sample Data
        </button>
        <button type="button" onclick="switchTab('tab-networth')" class="px-3 py-2 rounded-xl fin-surface hover:bg-slate-700 text-sky-300 text-xs font-semibold flex items-center gap-1.5 transition">
          <i class="fas fa-balance-scale"></i> Debts &amp; Assets
        </button>
      </div>
    </div>

    <!-- Sub-Navigation Tabs -->
    <div class="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-700/60">
      <div class="flex flex-wrap items-center gap-1.5" role="tablist">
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
        <button type="button" class="fin-subtab px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5" data-fin-subtab="accounts" onclick="window.finSwitchSubtab('accounts')">
          <i class="fas fa-university"></i> Accounts &amp; Recurring
        </button>
      </div>

      <!-- Global Filter Controls (visible on overview/transactions) -->
      <div id="fin-global-filters" class="flex flex-wrap items-center gap-2">
        <select id="fin-period-filter" onchange="window.finOnFilterChange()" class="fin-input px-2.5 py-1.5 text-xs">
          <option value="this_month">This Month</option>
          <option value="last_month">Last Month</option>
          <option value="last_3m">Last 3 Months</option>
          <option value="last_6m">Last 6 Months</option>
          <option value="ytd">Year to Date</option>
          <option value="last_12m" selected>Last 12 Months</option>
          <option value="all">All Time</option>
          <option value="custom">Custom Range</option>
        </select>
        <div id="fin-custom-date-wrap" class="hidden flex items-center gap-1.5">
          <input type="date" id="fin-date-from" onchange="window.finOnFilterChange()" class="fin-input px-2 py-1 text-xs" />
          <span class="text-slate-500 text-xs">to</span>
          <input type="date" id="fin-date-to" onchange="window.finOnFilterChange()" class="fin-input px-2 py-1 text-xs" />
        </div>
        <select id="fin-account-filter" onchange="window.finOnFilterChange()" class="fin-input px-2.5 py-1.5 text-xs">
          <option value="all">All Accounts</option>
        </select>
        <label class="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none px-2 py-1 rounded-lg fin-surface">
          <input type="checkbox" id="fin-hide-transfers" checked onchange="window.finOnFilterChange()" class="accent-sky-500" />
          Hide Transfers
        </label>
      </div>
    </div>
  </section>

  <!-- EMPTY STATE BANNER (shown when 0 transactions) -->
  <section id="fin-empty-state" class="hidden fin-card p-8 text-center space-y-4">
    <div class="w-14 h-14 mx-auto rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 text-2xl">
      <i class="fas fa-file-invoice-dollar"></i>
    </div>
    <div class="max-w-lg mx-auto space-y-1.5">
      <h3 class="text-lg font-bold text-white">Your Private Financial Command Center Is Ready</h3>
      <p class="text-xs text-slate-400 leading-relaxed">
        No bank login required. Download a CSV, OFX, QFX, QIF, Excel, or PDF statement from Chase, Capital One, Bank of America, Citi, Amex, Discover, Wells Fargo, Apple Card, PayPal, Fidelity, or NBE (Al Ahly Net) and drop it in — transactions are cleaned, deduplicated, auto-labeled, and charted in seconds.
      </p>
    </div>
    <div class="flex flex-wrap items-center justify-center gap-2.5 pt-1">
      <button type="button" onclick="window.finSwitchSubtab('import')" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-2 shadow">
        <i class="fas fa-cloud-upload-alt"></i> Upload Your First Statement
      </button>
      <button type="button" onclick="window.finLoadSampleData()" class="px-4 py-2 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-500/40 text-xs font-bold flex items-center gap-2">
        <i class="fas fa-magic"></i> Preview With Sample Data
      </button>
    </div>
  </section>

  <!-- ========================================================= -->
  <!-- SUB-TAB 1: OVERVIEW & CHARTS                              -->
  <!-- ========================================================= -->
  <div id="fin-pane-overview" class="space-y-5">
    <!-- KPI Row -->
    <section class="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
      <div class="fin-card p-4 space-y-1">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Income</span>
          <i class="fas fa-arrow-down text-emerald-400"></i>
        </div>
        <div id="fin-kpi-income" class="fin-num text-xl font-bold text-emerald-400">$0.00</div>
        <div id="fin-kpi-income-sub" class="text-[11px] text-slate-400">0 deposits</div>
      </div>
      <div class="fin-card p-4 space-y-1">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Expenses</span>
          <i class="fas fa-arrow-up text-rose-400"></i>
        </div>
        <div id="fin-kpi-expense" class="fin-num text-xl font-bold text-rose-400">$0.00</div>
        <div id="fin-kpi-expense-sub" class="text-[11px] text-slate-400">0 charges</div>
      </div>
      <div class="fin-card p-4 space-y-1">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Net Cash Flow</span>
          <i class="fas fa-wave-square text-sky-400"></i>
        </div>
        <div id="fin-kpi-net" class="fin-num text-xl font-bold text-white">$0.00</div>
        <div id="fin-kpi-net-sub" class="text-[11px] text-slate-400">Income minus expenses</div>
      </div>
      <div class="fin-card p-4 space-y-1">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Savings Rate</span>
          <i class="fas fa-piggy-bank text-amber-300"></i>
        </div>
        <div id="fin-kpi-savings-rate" class="fin-num text-xl font-bold text-sky-300">0.0%</div>
        <div id="fin-kpi-savings-sub" class="text-[11px] text-slate-400">Target: 20%+</div>
      </div>
      <div class="fin-card p-4 space-y-1 col-span-2 lg:col-span-1 cursor-pointer hover:border-sky-500/60 transition" onclick="window.finSwitchSubtab('transactions')">
        <div class="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
          <span>Net Worth Link</span>
          <i class="fas fa-balance-scale text-purple-300"></i>
        </div>
        <div id="fin-kpi-networth" class="fin-num text-xl font-bold text-purple-300">$0.00</div>
        <div id="fin-kpi-review-sub" class="text-[11px] text-amber-300">0 needs review</div>
      </div>
    </section>

    <!-- Charts Row 1: Monthly Cash Flow + Spending by Category -->
    <section class="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <div class="fin-card p-5 xl:col-span-8 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Income vs. Expenses &amp; Net Cash Flow</h3>
            <p class="text-[11px] text-slate-400">Monthly cash flow grouped across all selected accounts</p>
          </div>
          <span id="fin-chart-cashflow-caption" class="text-[10px] font-mono px-2 py-0.5 rounded fin-surface text-slate-300"></span>
        </div>
        <div class="fin-chart-box h-[290px]">
          <canvas id="fin-chart-cashflow"></canvas>
        </div>
      </div>
      <div class="fin-card p-5 xl:col-span-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Spending by Category</h3>
            <p class="text-[11px] text-slate-400">Click any category row to filter transactions</p>
          </div>
        </div>
        <div class="fin-chart-box h-[195px]">
          <canvas id="fin-chart-categories"></canvas>
        </div>
        <div id="fin-category-legend" class="space-y-1.5 max-h-[155px] overflow-y-auto pr-1 text-xs"></div>
      </div>
    </section>

    <!-- Charts Row 2: Cumulative Pace + Top Merchants -->
    <section class="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <div class="fin-card p-5 xl:col-span-6 space-y-3">
        <div>
          <h3 class="text-sm font-bold text-white">Cumulative Cash Flow Trend</h3>
          <p class="text-[11px] text-slate-400">Running net balance change over the selected period</p>
        </div>
        <div class="fin-chart-box h-[240px]">
          <canvas id="fin-chart-cumulative"></canvas>
        </div>
      </div>
      <div class="fin-card p-5 xl:col-span-6 space-y-3">
        <div>
          <h3 class="text-sm font-bold text-white">Top Merchants by Spend</h3>
          <p class="text-[11px] text-slate-400">Largest outflow destinations after automatic merchant cleanup</p>
        </div>
        <div class="fin-chart-box h-[240px]">
          <canvas id="fin-chart-merchants"></canvas>
        </div>
      </div>
    </section>

    <!-- Bottom Row: Budget Progress + Recent Activity -->
    <section class="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <div class="fin-card p-5 xl:col-span-5 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Monthly Budgets</h3>
            <p id="fin-budget-month-label" class="text-[11px] text-slate-400">Current month progress</p>
          </div>
          <button type="button" onclick="window.finSwitchSubtab('budgets')" class="text-[11px] text-sky-400 hover:text-sky-300 font-semibold">Edit Budgets &rarr;</button>
        </div>
        <div id="fin-overview-budgets" class="space-y-2.5 max-h-[300px] overflow-y-auto pr-1"></div>
      </div>
      <div class="fin-card p-5 xl:col-span-7 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Recent Transactions</h3>
            <p class="text-[11px] text-slate-400">Latest resolved entries with auto-labels</p>
          </div>
          <button type="button" onclick="window.finSwitchSubtab('transactions')" class="text-[11px] text-sky-400 hover:text-sky-300 font-semibold">View All &rarr;</button>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-xs">
            <thead class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-700/70">
              <tr>
                <th class="text-left py-2 pr-3">Date</th>
                <th class="text-left py-2 pr-3">Merchant / Description</th>
                <th class="text-left py-2 pr-3">Category</th>
                <th class="text-left py-2 pr-3 hidden sm:table-cell">Account</th>
                <th class="text-right py-2">Amount</th>
              </tr>
            </thead>
            <tbody id="fin-recent-tx-tbody" class="divide-y divide-slate-800/70"></tbody>
          </table>
        </div>
      </div>
    </section>
  </div>

  <!-- ========================================================= -->
  <!-- SUB-TAB 2: TRANSACTIONS LEDGER                            -->
  <!-- ========================================================= -->
  <div id="fin-pane-transactions" class="hidden space-y-4">
    <section class="fin-card p-4 space-y-3">
      <div class="flex flex-wrap items-center gap-2.5">
        <div class="relative flex-1 min-w-[200px]">
          <i class="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs"></i>
          <input type="text" id="fin-tx-search" oninput="window.finRenderTransactions()" placeholder="Search merchant, description, label, notes..." class="fin-input w-full pl-8 pr-3 py-1.5 text-xs" />
        </div>
        <select id="fin-tx-cat-filter" onchange="window.finRenderTransactions()" class="fin-input px-2.5 py-1.5 text-xs">
          <option value="all">All Categories</option>
        </select>
        <select id="fin-tx-label-filter" onchange="window.finRenderTransactions()" class="fin-input px-2.5 py-1.5 text-xs">
          <option value="all">All Labels</option>
        </select>
        <select id="fin-tx-type-filter" onchange="window.finRenderTransactions()" class="fin-input px-2.5 py-1.5 text-xs">
          <option value="all">All Types</option>
          <option value="expense">Expenses</option>
          <option value="income">Income</option>
          <option value="transfer">Transfers</option>
        </select>
        <select id="fin-tx-review-filter" onchange="window.finRenderTransactions()" class="fin-input px-2.5 py-1.5 text-xs">
          <option value="all">Any Status</option>
          <option value="unreviewed">Needs Review</option>
          <option value="reviewed">Reviewed</option>
        </select>
        <button type="button" onclick="window.finClearTxFilters()" class="px-2.5 py-1.5 rounded-lg fin-surface text-xs text-slate-300 hover:text-white">Reset</button>
        <button type="button" onclick="window.finExportTransactionsCsv()" class="px-3 py-1.5 rounded-lg fin-surface hover:bg-slate-700 text-xs text-sky-300 font-semibold flex items-center gap-1.5">
          <i class="fas fa-file-csv"></i> Export CSV
        </button>
      </div>

      <!-- Bulk Actions Bar -->
      <div id="fin-bulk-bar" class="hidden flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-sky-500/10 border border-sky-500/30 text-xs">
        <span class="text-sky-200 font-semibold"><span id="fin-bulk-count">0</span> selected</span>
        <div class="flex flex-wrap items-center gap-2">
          <select id="fin-bulk-cat" class="fin-input px-2 py-1 text-xs"></select>
          <button type="button" onclick="window.finBulkApplyCategory()" class="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold">Set Category</button>
          <input type="text" id="fin-bulk-label" placeholder="add label..." class="fin-input px-2 py-1 text-xs w-28" />
          <button type="button" onclick="window.finBulkAddLabel()" class="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold">+ Label</button>
          <button type="button" onclick="window.finBulkMarkReviewed()" class="px-2.5 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white font-semibold">Mark Reviewed</button>
          <button type="button" onclick="window.finBulkDelete()" class="px-2.5 py-1 rounded bg-rose-600/80 hover:bg-rose-500 text-white font-semibold">Delete</button>
          <button type="button" onclick="window.finClearSelection()" class="text-slate-400 hover:text-white px-1">Cancel</button>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between text-[11px] text-slate-400 pt-1">
        <span id="fin-tx-filter-summary">Showing 0 transactions</span>
        <span id="fin-tx-filter-totals" class="fin-num font-semibold text-slate-300"></span>
      </div>

      <div class="overflow-x-auto">
        <table class="w-full text-xs">
          <thead class="text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-700/70">
            <tr>
              <th class="py-2 pr-2 w-7"><input type="checkbox" id="fin-select-all" onchange="window.finToggleSelectAll(this.checked)" class="accent-sky-500" /></th>
              <th class="text-left py-2 pr-3 cursor-pointer hover:text-white" onclick="window.finSortTx('date')">Date <span id="fin-sort-date"></span></th>
              <th class="text-left py-2 pr-3 cursor-pointer hover:text-white" onclick="window.finSortTx('merchant')">Merchant &amp; Description <span id="fin-sort-merchant"></span></th>
              <th class="text-left py-2 pr-3">Account</th>
              <th class="text-left py-2 pr-3">Category</th>
              <th class="text-left py-2 pr-3">Labels</th>
              <th class="text-right py-2 pr-3 cursor-pointer hover:text-white" onclick="window.finSortTx('amount')">Amount <span id="fin-sort-amount"></span></th>
              <th class="text-center py-2 w-20">Actions</th>
            </tr>
          </thead>
          <tbody id="fin-tx-tbody" class="divide-y divide-slate-800/70"></tbody>
        </table>
      </div>
      <div id="fin-tx-pagination" class="flex items-center justify-between pt-2 border-t border-slate-800/70 text-xs text-slate-400"></div>
    </section>
  </div>

  <!-- ========================================================= -->
  <!-- SUB-TAB 3: STATEMENT IMPORT & AUTO-RESOLVER               -->
  <!-- ========================================================= -->
  <div id="fin-pane-import" class="hidden space-y-5">
    <section class="fin-card p-6 space-y-4">
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-2">
        <div>
          <h3 class="text-base font-bold text-white flex items-center gap-2">
            <i class="fas fa-magic text-emerald-400"></i> Universal Bank Statement Resolver
          </h3>
          <p class="text-xs text-slate-400">Upload one or multiple statement files at once. Parsed locally in your browser — nothing is ever uploaded to a server.</p>
        </div>
        <button type="button" onclick="window.finRunAutoRulesOnAll()" class="px-3 py-1.5 rounded-lg fin-surface hover:bg-slate-700 text-xs text-sky-300 font-semibold flex items-center gap-1.5">
          <i class="fas fa-sync-alt"></i> Re-run Auto-Labeling on All
        </button>
      </div>

      <!-- Dropzone -->
      <div id="fin-dropzone" class="border-2 border-dashed border-slate-600 rounded-2xl p-8 text-center space-y-3 cursor-pointer hover:border-sky-500 transition bg-slate-950/40" onclick="document.getElementById('fin-statement-input').click()">
        <input type="file" id="fin-statement-input" multiple accept=".csv,.tsv,.txt,.ofx,.qfx,.qif,.xlsx,.xls,.pdf,.json" class="hidden" onchange="window.finHandleFileSelect(event)" />
        <div class="w-12 h-12 mx-auto rounded-xl bg-sky-500/10 border border-sky-500/30 flex items-center justify-center text-sky-400 text-xl">
          <i class="fas fa-cloud-upload-alt"></i>
        </div>
        <div class="space-y-1">
          <div class="text-sm font-bold text-white">Drop bank statements here or click to browse</div>
          <div class="text-xs text-slate-400">Supports <span class="text-emerald-300 font-mono">.CSV</span>, <span class="text-emerald-300 font-mono">.TSV</span>, <span class="text-emerald-300 font-mono">.OFX</span>, <span class="text-emerald-300 font-mono">.QFX</span>, <span class="text-emerald-300 font-mono">.QIF</span>, <span class="text-amber-300 font-mono">.XLSX</span>, <span class="text-amber-300 font-mono">.PDF</span> &amp; <span class="text-sky-300 font-mono">.JSON</span> backups</div>
        </div>
      </div>

      <!-- Supported Banks Pills -->
      <div class="flex flex-wrap items-center gap-1.5 text-[10px]">
        <span class="text-slate-500 uppercase tracking-wider mr-1">Auto-Detects:</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">Chase</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">Capital One</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">Bank of America</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">Citi</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">Amex</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">Discover</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">Wells Fargo</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">Apple Card</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">PayPal / Venmo</span>
        <span class="px-2 py-0.5 rounded fin-surface text-slate-300">Fidelity / Robinhood / TIAA</span>
        <span class="px-2 py-0.5 rounded fin-surface text-emerald-300">NBE / Al Ahly Net (EGP)</span>
        <span class="px-2 py-0.5 rounded fin-surface text-sky-300">Any Generic CSV / OFX</span>
      </div>
    </section>

    <!-- Staging Preview Area (appears after dropping file(s)) -->
    <section id="fin-import-preview" class="hidden fin-card p-5 space-y-4 border-sky-500/40"></section>

    <!-- Import History -->
    <section class="fin-card p-5 space-y-3">
      <div class="flex items-center justify-between">
        <div>
          <h3 class="text-sm font-bold text-white">Statement Import History</h3>
          <p class="text-[11px] text-slate-400">Audit trail of uploaded files — undo any batch cleanly without affecting other banks.</p>
        </div>
      </div>
      <div id="fin-import-history" class="overflow-x-auto"></div>
    </section>
  </div>

  <!-- ========================================================= -->
  <!-- SUB-TAB 4: BUDGETS, RULES & CURRENCIES                    -->
  <!-- ========================================================= -->
  <div id="fin-pane-budgets" class="hidden space-y-5">
    <div class="grid grid-cols-1 xl:grid-cols-12 gap-5">
      <!-- Budgets Panel -->
      <section class="fin-card p-5 xl:col-span-5 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Monthly Category Budgets</h3>
            <p class="text-[11px] text-slate-400">Set spending targets — tracked automatically against current month</p>
          </div>
          <button type="button" onclick="window.finAutoFillBudgets()" class="px-2.5 py-1.5 rounded-lg fin-surface hover:bg-slate-700 text-[11px] text-sky-300 font-semibold">
            <i class="fas fa-magic mr-1"></i> Auto-fill from 3M Avg
          </button>
        </div>
        <div id="fin-budget-totals" class="p-3 rounded-xl fin-surface flex items-center justify-between text-xs"></div>
        <div id="fin-budget-editor" class="space-y-2 max-h-[520px] overflow-y-auto pr-1"></div>
      </section>

      <!-- Auto-Labeling Rules Panel -->
      <section class="fin-card p-5 xl:col-span-7 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-bold text-white">Auto-Categorization &amp; Labeling Rules</h3>
            <p class="text-[11px] text-slate-400">Custom rules run first (highest priority), followed by 70+ built-in smart bank keyword rules.</p>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" onclick="window.finRunAutoRulesOnAll()" class="px-3 py-1.5 rounded-lg fin-surface hover:bg-slate-700 text-[11px] text-emerald-300 font-semibold">
              <i class="fas fa-play mr-1"></i> Re-run Rules
            </button>
            <button type="button" onclick="window.finOpenRuleModal()" class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold">
              <i class="fas fa-plus mr-1"></i> New Rule
            </button>
          </div>
        </div>
        <div id="fin-rules-list" class="space-y-2 max-h-[420px] overflow-y-auto pr-1"></div>

        <!-- Multi-Currency Settings -->
        <div class="pt-4 border-t border-slate-700/60 space-y-3">
          <div class="flex items-center justify-between">
            <div>
              <h4 class="text-xs font-bold text-white uppercase tracking-wider">Base Currency &amp; FX Conversion Rates</h4>
              <p class="text-[11px] text-slate-400">Automatically normalizes mixed-currency statements (e.g., USD &amp; EGP) in charts and net worth.</p>
            </div>
            <select id="fin-base-currency-select" onchange="window.finUpdateBaseCurrency(this.value)" class="fin-input px-2.5 py-1 text-xs font-mono">
              <option value="USD">USD ($)</option>
              <option value="EGP">EGP (E£)</option>
              <option value="EUR">EUR (€)</option>
              <option value="GBP">GBP (£)</option>
              <option value="CAD">CAD (C$)</option>
              <option value="AED">AED</option>
              <option value="SAR">SAR</option>
            </select>
          </div>
          <div id="fin-fx-grid" class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs"></div>
        </div>
      </section>
    </div>
  </div>

  <!-- ========================================================= -->
  <!-- SUB-TAB 5: ACCOUNTS & RECURRING                           -->
  <!-- ========================================================= -->
  <div id="fin-pane-accounts" class="hidden space-y-5">
    <section class="fin-card p-5 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-bold text-white">Connected Statement Accounts</h3>
          <p class="text-[11px] text-slate-400">Manual accounts representing your banks, cards, and brokerages — no credentials or Plaid required.</p>
        </div>
        <button type="button" onclick="window.finOpenAccountModal()" class="px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-1.5">
          <i class="fas fa-plus"></i> Add Account
        </button>
      </div>
      <div id="fin-accounts-grid" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5"></div>
    </section>

    <section class="fin-card p-5 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-bold text-white">Auto-Detected Recurring Bills &amp; Subscriptions</h3>
          <p class="text-[11px] text-slate-400">Identified automatically when a merchant recurs across 2+ months with a consistent amount.</p>
        </div>
        <span id="fin-recurring-annual-pill" class="px-2.5 py-1 rounded-full text-[11px] font-mono bg-rose-500/10 text-rose-300 border border-rose-500/30">Est. $0/yr</span>
      </div>
      <div id="fin-recurring-list" class="overflow-x-auto"></div>
    </section>
  </div>
</main>

<!-- ============================================================= -->
<!-- TAB: DEBTS & ASSETS (Net Worth & Payoff Planner)              -->
<!-- ============================================================= -->
<main class="tab-content hidden flex-1 max-w-[1520px] mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-5" id="tab-networth">
  <!-- Header -->
  <section class="fin-card p-5 shadow-xl space-y-4">
    <div class="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
      <div class="space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-sky-500/10 text-sky-300 border border-sky-500/30">Balance Sheet &amp; Payoff Engine</span>
          <span id="nw-currency-badge" class="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-slate-800 text-slate-300 border border-slate-700">USD Base</span>
        </div>
        <h2 class="text-xl font-bold text-white flex items-center gap-2.5">
          <i class="fas fa-balance-scale text-sky-400"></i> Debts &amp; Assets
        </h2>
        <p class="text-xs text-slate-400">Track everything you own and owe across currencies, record net worth snapshots over time, and simulate Avalanche vs. Snowball debt payoff.</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" onclick="window.finOpenAssetModal()" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 shadow">
          <i class="fas fa-plus"></i> Add Asset
        </button>
        <button type="button" onclick="window.finOpenDebtModal()" class="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 shadow">
          <i class="fas fa-plus"></i> Add Debt
        </button>
        <button type="button" onclick="window.finRecordSnapshotNow()" class="px-3 py-2 rounded-xl fin-surface hover:bg-slate-700 text-sky-300 text-xs font-semibold flex items-center gap-1.5">
          <i class="fas fa-camera"></i> Save Snapshot
        </button>
        <button type="button" onclick="window.finExportBalanceSheetCsv()" class="px-3 py-2 rounded-xl fin-surface hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5">
          <i class="fas fa-file-csv"></i> Export CSV
        </button>
        <button type="button" onclick="switchTab('tab-finance')" class="px-3 py-2 rounded-xl fin-surface hover:bg-slate-700 text-emerald-300 text-xs font-semibold flex items-center gap-1.5">
          <i class="fas fa-wallet"></i> Finance Hub
        </button>
      </div>
    </div>

    <!-- Hero KPI Strip -->
    <div class="grid grid-cols-2 lg:grid-cols-5 gap-3.5 pt-2 border-t border-slate-700/60">
      <div class="fin-surface rounded-xl p-3.5 space-y-1">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Net Worth</div>
        <div id="nw-kpi-net" class="fin-num text-xl font-bold text-white">$0.00</div>
        <div id="nw-kpi-net-delta" class="text-[11px] text-slate-400">Assets − Debts</div>
      </div>
      <div class="fin-surface rounded-xl p-3.5 space-y-1">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Total Assets</div>
        <div id="nw-kpi-assets" class="fin-num text-xl font-bold text-emerald-400">$0.00</div>
        <div id="nw-kpi-liquid" class="text-[11px] text-slate-400">Liquid: $0.00</div>
      </div>
      <div class="fin-surface rounded-xl p-3.5 space-y-1">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Total Debts</div>
        <div id="nw-kpi-debts" class="fin-num text-xl font-bold text-rose-400">$0.00</div>
        <div id="nw-kpi-util" class="text-[11px] text-slate-400">Credit Util: N/A</div>
      </div>
      <div class="fin-surface rounded-xl p-3.5 space-y-1">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Debt-to-Asset</div>
        <div id="nw-kpi-ratio" class="fin-num text-xl font-bold text-amber-300">0.0%</div>
        <div id="nw-kpi-ratio-sub" class="text-[11px] text-slate-400">Healthy &lt; 35%</div>
      </div>
      <div class="fin-surface rounded-xl p-3.5 space-y-1 col-span-2 lg:col-span-1">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Monthly Min Payments</div>
        <div id="nw-kpi-minpay" class="fin-num text-xl font-bold text-sky-300">$0.00</div>
        <div id="nw-kpi-wavg-apr" class="text-[11px] text-slate-400">Avg APR: 0.0%</div>
      </div>
    </div>
  </section>

  <!-- Net Worth Charts Row -->
  <section class="grid grid-cols-1 xl:grid-cols-12 gap-4">
    <div class="fin-card p-5 xl:col-span-6 space-y-3">
      <div class="flex items-center justify-between gap-2">
        <div>
          <h3 class="text-sm font-bold text-white">Net Worth Over Time</h3>
          <p class="text-[11px] text-slate-400">Assets vs. Debts vs. Net Worth from snapshots</p>
        </div>
        <button type="button" onclick="window.finOpenSnapshotModal()" class="text-[11px] text-sky-400 hover:text-sky-300 font-semibold">+ Add Past Snapshot</button>
      </div>
      <div class="fin-chart-box h-[240px]">
        <canvas id="nw-chart-history"></canvas>
      </div>
    </div>
    <div class="fin-card p-5 xl:col-span-3 space-y-3">
      <div>
        <h3 class="text-sm font-bold text-white">Asset Allocation</h3>
        <p class="text-[11px] text-slate-400">By category</p>
      </div>
      <div class="fin-chart-box h-[240px]">
        <canvas id="nw-chart-assets"></canvas>
      </div>
    </div>
    <div class="fin-card p-5 xl:col-span-3 space-y-3">
      <div>
        <h3 class="text-sm font-bold text-white">Debt Composition</h3>
        <p class="text-[11px] text-slate-400">By liability type</p>
      </div>
      <div class="fin-chart-box h-[240px]">
        <canvas id="nw-chart-debts"></canvas>
      </div>
    </div>
  </section>

  <!-- Side-by-Side Assets & Debts Ledgers -->
  <section class="grid grid-cols-1 xl:grid-cols-2 gap-5">
    <!-- Assets Ledger -->
    <div class="fin-card p-5 space-y-4">
      <div class="flex items-center justify-between gap-2">
        <div>
          <h3 class="text-base font-bold text-emerald-400 flex items-center gap-2"><i class="fas fa-landmark"></i> Assets</h3>
          <p class="text-[11px] text-slate-400">Cash, investments, retirement, real estate, vehicles &amp; receivables</p>
        </div>
        <button type="button" onclick="window.finOpenAssetModal()" class="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 text-xs font-bold">+ Add Asset</button>
      </div>
      <div id="nw-assets-list" class="space-y-3"></div>
    </div>

    <!-- Debts Ledger -->
    <div class="fin-card p-5 space-y-4">
      <div class="flex items-center justify-between gap-2">
        <div>
          <h3 class="text-base font-bold text-rose-400 flex items-center gap-2"><i class="fas fa-credit-card"></i> Debts &amp; Liabilities</h3>
          <p class="text-[11px] text-slate-400">Credit cards, student/auto/personal loans, mortgages &amp; balances owed</p>
        </div>
        <button type="button" onclick="window.finOpenDebtModal()" class="px-3 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/40 text-xs font-bold">+ Add Debt</button>
      </div>
      <div id="nw-debts-list" class="space-y-3"></div>
    </div>
  </section>

  <!-- Debt Payoff Simulator (Avalanche vs Snowball) -->
  <section class="fin-card p-5 space-y-4">
    <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
      <div>
        <h3 class="text-base font-bold text-white flex items-center gap-2">
          <i class="fas fa-route text-amber-300"></i> Debt Payoff Planner
        </h3>
        <p class="text-[11px] text-slate-400">Compare Avalanche (highest APR first) vs. Snowball (smallest balance first) with extra monthly payments.</p>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <div class="inline-flex rounded-lg overflow-hidden border border-slate-700 text-xs">
          <button type="button" id="nw-strat-avalanche" onclick="window.finSetPayoffStrategy('avalanche')" class="px-3 py-1.5 bg-sky-600 text-white font-semibold">Avalanche (Low Interest)</button>
          <button type="button" id="nw-strat-snowball" onclick="window.finSetPayoffStrategy('snowball')" class="px-3 py-1.5 fin-surface text-slate-300 font-semibold">Snowball (Quick Wins)</button>
        </div>
        <label class="flex items-center gap-2 text-xs text-slate-300">
          <span>Extra / mo:</span>
          <input type="number" id="nw-extra-payment" value="250" min="0" step="25" oninput="window.finRenderPayoffPlanner()" class="fin-input px-2.5 py-1.5 w-24 text-xs fin-num" />
        </label>
      </div>
    </div>

    <div class="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
      <div class="xl:col-span-7 space-y-3">
        <div id="nw-payoff-summary" class="grid grid-cols-2 sm:grid-cols-4 gap-2.5"></div>
        <div class="fin-chart-box h-[230px]">
          <canvas id="nw-chart-payoff"></canvas>
        </div>
      </div>
      <div class="xl:col-span-5">
        <div id="nw-payoff-order" class="overflow-x-auto"></div>
      </div>
    </div>
  </section>

  <!-- Net Worth Snapshots History -->
  <section class="fin-card p-5 space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 class="text-sm font-bold text-white">Snapshot History</h3>
        <p class="text-[11px] text-slate-400">Saved checkpoints powering the Net Worth Over Time chart</p>
      </div>
      <button type="button" onclick="window.finOpenSnapshotModal()" class="px-3 py-1.5 rounded-lg fin-surface hover:bg-slate-700 text-sky-300 text-xs font-semibold">+ Add Historical Snapshot</button>
    </div>
    <div id="nw-snapshots-table" class="overflow-x-auto"></div>
  </section>
</main>

<!-- ============================================================= -->
<!-- TAB: ACCOUNTS (Entity / Vendor / Counterparty Accounts Dept)  -->
<!-- ============================================================= -->
<main class="tab-content hidden flex-1 max-w-[1520px] mx-auto w-full px-4 sm:px-6 lg:px-8 py-6 space-y-5" id="tab-accounts">
  <!-- Header & KPI Strip -->
  <section class="fin-card p-5 shadow-xl space-y-4">
    <div class="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
      <div class="space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase tracking-wider bg-amber-500/10 text-amber-300 border border-amber-500/30">AP / AR Counterparty Ledger</span>
          <span id="acct-currency-badge" class="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-slate-800 text-slate-300 border border-slate-700">USD Base</span>
          <span id="acct-summary-pill" class="px-2.5 py-0.5 rounded-full text-[10px] font-mono bg-slate-800 text-sky-300 border border-slate-700">0 entities resolved</span>
        </div>
        <h2 class="text-xl font-bold text-white flex items-center gap-2.5">
          <i class="fas fa-building text-amber-400"></i> Accounts &amp; Entities
        </h2>
        <p class="text-xs text-slate-400">Automatically identifies every company, vendor, employer, bank, and counterparty from your transactions — consolidating new activity into each entity account with persistent notes, aliases, and reference IDs.</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" onclick="window.finAutoConsolidateEntities()" class="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 shadow">
          <i class="fas fa-magic"></i> Auto-Consolidate
        </button>
        <button type="button" onclick="window.finOpenEntityModal()" class="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold flex items-center gap-1.5 shadow">
          <i class="fas fa-plus"></i> New Entity
        </button>
        <button type="button" onclick="window.finOpenMergeEntitiesModal()" class="px-3 py-2 rounded-xl fin-surface hover:bg-slate-700 text-purple-300 text-xs font-semibold flex items-center gap-1.5">
          <i class="fas fa-code-branch"></i> Merge Duplicates
        </button>
        <button type="button" onclick="window.finExportEntitiesCsv()" class="px-3 py-2 rounded-xl fin-surface hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5">
          <i class="fas fa-file-csv"></i> Export CSV
        </button>
        <button type="button" onclick="switchTab('tab-finance')" class="px-3 py-2 rounded-xl fin-surface hover:bg-slate-700 text-emerald-300 text-xs font-semibold flex items-center gap-1.5">
          <i class="fas fa-wallet"></i> Finance Hub
        </button>
      </div>
    </div>

    <div class="grid grid-cols-2 lg:grid-cols-5 gap-3 pt-2 border-t border-slate-700/60">
      <div class="fin-surface rounded-xl p-3 space-y-0.5">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Total Entities</div>
        <div id="acct-kpi-total" class="fin-num text-xl font-bold text-white">0</div>
        <div id="acct-kpi-merged" class="text-[11px] text-slate-400">0 auto-consolidated</div>
      </div>
      <div class="fin-surface rounded-xl p-3 space-y-0.5">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Vendors / Payables</div>
        <div id="acct-kpi-vendors" class="fin-num text-xl font-bold text-rose-400">0</div>
        <div id="acct-kpi-outflow" class="text-[11px] text-slate-400">Total paid: $0.00</div>
      </div>
      <div class="fin-surface rounded-xl p-3 space-y-0.5">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Payers / Receivables</div>
        <div id="acct-kpi-payers" class="fin-num text-xl font-bold text-emerald-400">0</div>
        <div id="acct-kpi-inflow" class="text-[11px] text-slate-400">Total received: $0.00</div>
      </div>
      <div class="fin-surface rounded-xl p-3 space-y-0.5">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Top Entity (Spend)</div>
        <div id="acct-kpi-top-name" class="text-sm font-bold text-amber-300 truncate">—</div>
        <div id="acct-kpi-top-val" class="fin-num text-[11px] text-slate-400">$0.00</div>
      </div>
      <div class="fin-surface rounded-xl p-3 space-y-0.5 col-span-2 lg:col-span-1">
        <div class="text-[10px] uppercase tracking-wider text-slate-400">Entities With Notes</div>
        <div id="acct-kpi-notes" class="fin-num text-xl font-bold text-sky-300">0</div>
        <div id="acct-kpi-recurring" class="text-[11px] text-slate-400">0 recurring accounts</div>
      </div>
    </div>
  </section>

  <!-- Toolbar -->
  <section class="fin-card p-3.5 flex flex-wrap items-center gap-2.5">
    <div class="relative flex-1 min-w-[210px]">
      <i class="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs"></i>
      <input type="text" id="acct-search" oninput="window.finRenderAccountsTab()" placeholder="Search entity, alias, account #, email, or notes..." class="fin-input w-full pl-8 pr-3 py-1.5 text-xs" />
    </div>
    <select id="acct-role-filter" onchange="window.finRenderAccountsTab()" class="fin-input px-2.5 py-1.5 text-xs">
      <option value="all">All Relationship Types</option>
      <option value="vendor">Vendor / Merchant</option>
      <option value="employer">Employer / Income</option>
      <option value="utility">Utility / Subscription</option>
      <option value="bank">Bank / Financial</option>
      <option value="client">Client / Customer</option>
      <option value="person">Person / Family</option>
      <option value="government">Government / Tax</option>
      <option value="other">Other</option>
    </select>
    <select id="acct-flag-filter" onchange="window.finRenderAccountsTab()" class="fin-input px-2.5 py-1.5 text-xs">
      <option value="all">All Accounts</option>
      <option value="notes">Has Notes</option>
      <option value="recurring">Recurring (2+ mo)</option>
      <option value="active90">Active (Last 90d)</option>
      <option value="vip">VIP / Key</option>
      <option value="watch">Watch List</option>
    </select>
    <select id="acct-sort" onchange="window.finRenderAccountsTab()" class="fin-input px-2.5 py-1.5 text-xs">
      <option value="volume">Sort: Total Volume</option>
      <option value="spent">Sort: Total Paid Out</option>
      <option value="received">Sort: Total Received</option>
      <option value="net">Sort: Net Balance</option>
      <option value="count">Sort: # Transactions</option>
      <option value="recent">Sort: Most Recent</option>
      <option value="name">Sort: Name (A–Z)</option>
    </select>
    <label class="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none px-2 py-1 rounded-lg fin-surface">
      <input type="checkbox" id="acct-include-transfers" checked onchange="window.finRenderAccountsTab()" class="accent-sky-500" />
      Include Transfers
    </label>
  </section>

  <!-- Master-Detail Directory + Dossier -->
  <section class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
    <!-- Left: Entity Directory -->
    <div class="fin-card p-3.5 xl:col-span-4 space-y-2">
      <div class="flex items-center justify-between px-1 pb-1 border-b border-slate-700/60">
        <span class="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">Entity Directory</span>
        <span id="acct-list-count" class="text-[10px] font-mono text-slate-500">0 shown</span>
      </div>
      <div id="acct-directory-list" class="space-y-1.5 max-h-[760px] overflow-y-auto pr-1"></div>
    </div>

    <!-- Right: Selected Entity Account Dossier -->
    <div id="acct-dossier" class="fin-card p-5 xl:col-span-8 space-y-5 min-h-[460px]">
      <div class="py-16 text-center text-slate-400 space-y-2">
        <i class="fas fa-building text-3xl text-slate-600"></i>
        <div class="text-sm font-semibold text-slate-300">Select an entity from the directory</div>
        <div class="text-xs text-slate-500">Or upload bank statements in Finance Hub to automatically build your entity accounts.</div>
      </div>
    </div>
  </section>
</main>

<!-- Modal: Create / Edit Entity Profile -->
<div id="fin-entity-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-lg rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 id="fin-entity-modal-title" class="text-base font-bold text-amber-300">Edit Entity Account</h3>
      <button type="button" onclick="window.finCloseModal('fin-entity-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.finSaveEntityForm(event)" class="space-y-3 text-xs">
      <input type="hidden" id="fin-ent-key" />
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Entity / Company Name</label>
          <input type="text" id="fin-ent-name" required placeholder="e.g. Amazon Web Services" class="fin-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Relationship Type</label>
          <select id="fin-ent-role" class="fin-input w-full px-3 py-2">
            <option value="vendor">Vendor / Merchant</option>
            <option value="employer">Employer / Income</option>
            <option value="utility">Utility / Subscription</option>
            <option value="bank">Bank / Financial</option>
            <option value="client">Client / Customer</option>
            <option value="person">Person / Family</option>
            <option value="government">Government / Tax</option>
            <option value="other">Other</option>
          </select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Account / Customer ID / Ref #</label>
          <input type="text" id="fin-ent-ref" placeholder="Optional e.g. ACCT-99412" class="fin-input w-full px-3 py-2 font-mono" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Status</label>
          <select id="fin-ent-status" class="fin-input w-full px-3 py-2">
            <option value="active">Active</option>
            <option value="vip">VIP / Key Account</option>
            <option value="watch">Watch / Review</option>
            <option value="archived">Archived</option>
          </select>
        </div>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Contact Email / Phone</label>
          <input type="text" id="fin-ent-contact" placeholder="billing@company.com or phone" class="fin-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Website / Billing Portal URL</label>
          <input type="text" id="fin-ent-website" placeholder="https://..." class="fin-input w-full px-3 py-2" />
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Consolidated Aliases (comma separated — auto-groups matching transactions)</label>
        <input type="text" id="fin-ent-aliases" placeholder="e.g. AMZN, Amazon, Amazon.com, Whole Foods" class="fin-input w-full px-3 py-2 font-mono" />
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Tags (comma separated)</label>
        <input type="text" id="fin-ent-tags" placeholder="contract, recurring, tax-relevant" class="fin-input w-full px-3 py-2" />
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Pinned Account Notes</label>
        <textarea id="fin-ent-notes" rows="3" placeholder="Billing terms, renewal date, account manager, dispute history..." class="fin-input w-full px-3 py-2 resize-y"></textarea>
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.finCloseModal('fin-entity-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold">Save Entity Account</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Merge Duplicate Entities -->
<div id="fin-merge-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 class="text-base font-bold text-purple-300 flex items-center gap-2"><i class="fas fa-code-branch"></i> Merge Duplicate Entities</h3>
      <button type="button" onclick="window.finCloseModal('fin-merge-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <p class="text-xs text-slate-400">Consolidate a duplicate entity into a canonical entity. All aliases, notes, and future matching transactions will automatically roll up into the target account.</p>
    <form onsubmit="window.finExecuteEntityMerge(event)" class="space-y-3 text-xs">
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Keep / Target Entity (Canonical)</label>
        <select id="fin-merge-target" required class="fin-input w-full px-3 py-2"></select>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Merge Into Target (will become an alias)</label>
        <select id="fin-merge-source" required class="fin-input w-full px-3 py-2"></select>
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.finCloseModal('fin-merge-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold">Merge &amp; Consolidate</button>
      </div>
    </form>
  </div>
</div>

<!-- ============================================================= -->
<!-- FINANCE MODALS                                                -->
<!-- ============================================================= -->
<!-- Modal: Add / Edit Transaction -->
<div id="fin-tx-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-lg rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 id="fin-tx-modal-title" class="text-base font-bold text-white">Add Transaction</h3>
      <button type="button" onclick="window.finCloseModal('fin-tx-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.finSaveTxForm(event)" class="space-y-3 text-xs">
      <input type="hidden" id="fin-tx-id" />
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Date</label>
          <input type="date" id="fin-tx-date" required class="fin-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Type</label>
          <select id="fin-tx-type" class="fin-input w-full px-3 py-2">
            <option value="expense">Expense (Outflow)</option>
            <option value="income">Income (Inflow)</option>
            <option value="transfer">Transfer (Excluded)</option>
          </select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Amount (absolute)</label>
          <input type="number" id="fin-tx-amount" step="0.01" min="0" required placeholder="0.00" class="fin-input w-full px-3 py-2 fin-num" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Account</label>
          <select id="fin-tx-account" class="fin-input w-full px-3 py-2"></select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Merchant (Clean Name)</label>
          <input type="text" id="fin-tx-merchant" required placeholder="e.g. Whole Foods" class="fin-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Category</label>
          <select id="fin-tx-category" class="fin-input w-full px-3 py-2"></select>
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Original Bank Description</label>
        <input type="text" id="fin-tx-desc" placeholder="Optional raw statement text" class="fin-input w-full px-3 py-2" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Labels (comma separated)</label>
          <input type="text" id="fin-tx-labels" placeholder="essential, work, travel" class="fin-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Currency</label>
          <select id="fin-tx-currency" class="fin-input w-full px-3 py-2 font-mono">
            <option value="USD">USD</option><option value="EGP">EGP</option><option value="EUR">EUR</option>
            <option value="GBP">GBP</option><option value="CAD">CAD</option><option value="AED">AED</option><option value="SAR">SAR</option>
          </select>
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Notes</label>
        <input type="text" id="fin-tx-notes" placeholder="Optional note" class="fin-input w-full px-3 py-2" />
      </div>
      <label class="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
        <input type="checkbox" id="fin-tx-create-rule" class="accent-sky-500" />
        <span>Also create an auto-labeling rule for this merchant &amp; apply to matching transactions</span>
      </label>
      <div class="flex items-center justify-between pt-3 border-t border-slate-700/70">
        <label class="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
          <input type="checkbox" id="fin-tx-reviewed" checked class="accent-emerald-500" />
          Mark Reviewed
        </label>
        <div class="flex items-center gap-2">
          <button type="button" onclick="window.finCloseModal('fin-tx-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
          <button type="submit" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold">Save Transaction</button>
        </div>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Add / Edit Account -->
<div id="fin-account-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 id="fin-account-modal-title" class="text-base font-bold text-white">Add Statement Account</h3>
      <button type="button" onclick="window.finCloseModal('fin-account-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.finSaveAccountForm(event)" class="space-y-3 text-xs">
      <input type="hidden" id="fin-acc-id" />
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Account Name</label>
        <input type="text" id="fin-acc-name" required placeholder="e.g. Chase Sapphire Preferred" class="fin-input w-full px-3 py-2" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Institution</label>
          <input type="text" id="fin-acc-inst" placeholder="Chase, Capital One, NBE..." class="fin-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Type</label>
          <select id="fin-acc-type" class="fin-input w-full px-3 py-2">
            <option value="checking">Checking</option>
            <option value="savings">Savings</option>
            <option value="credit">Credit Card</option>
            <option value="investment">Investment / Brokerage</option>
            <option value="retirement">Retirement (403b/IRA)</option>
            <option value="cash">Cash / Wallet</option>
            <option value="loan">Loan</option>
            <option value="other">Other</option>
          </select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Currency</label>
          <select id="fin-acc-currency" class="fin-input w-full px-3 py-2 font-mono">
            <option value="USD">USD</option><option value="EGP">EGP</option><option value="EUR">EUR</option>
            <option value="GBP">GBP</option><option value="CAD">CAD</option><option value="AED">AED</option><option value="SAR">SAR</option>
          </select>
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Last 4 Digits (optional)</label>
          <input type="text" id="fin-acc-last4" maxlength="4" placeholder="1234" class="fin-input w-full px-3 py-2 font-mono" />
        </div>
      </div>
      <label class="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
        <input type="checkbox" id="fin-acc-invert" class="accent-amber-500" />
        <span>Default invert sign on CSV import (e.g., Amex positive charges)</span>
      </label>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.finCloseModal('fin-account-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold">Save Account</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Add / Edit Rule -->
<div id="fin-rule-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 id="fin-rule-modal-title" class="text-base font-bold text-white">Add Auto-Labeling Rule</h3>
      <button type="button" onclick="window.finCloseModal('fin-rule-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.finSaveRuleForm(event)" class="space-y-3 text-xs">
      <input type="hidden" id="fin-rule-id" />
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Rule Name</label>
        <input type="text" id="fin-rule-name" required placeholder="e.g. Starbucks → Dining &amp; Coffee" class="fin-input w-full px-3 py-2" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Match Field</label>
          <select id="fin-rule-field" class="fin-input w-full px-3 py-2">
            <option value="any">Merchant or Description</option>
            <option value="description">Original Description</option>
            <option value="merchant">Clean Merchant</option>
            <option value="account">Account Name</option>
          </select>
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Match Mode</label>
          <select id="fin-rule-mode" class="fin-input w-full px-3 py-2">
            <option value="contains">Contains (use | for OR)</option>
            <option value="startsWith">Starts With</option>
            <option value="exact">Exact Match</option>
            <option value="regex">Regex</option>
          </select>
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Keyword / Pattern</label>
        <input type="text" id="fin-rule-pattern" required placeholder="e.g. starbucks|dutch bros|blue bottle" class="fin-input w-full px-3 py-2 font-mono" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Assign Category</label>
          <select id="fin-rule-category" class="fin-input w-full px-3 py-2"></select>
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Force Type</label>
          <select id="fin-rule-type" class="fin-input w-full px-3 py-2">
            <option value="auto">Keep Auto (by sign)</option>
            <option value="expense">Expense</option>
            <option value="income">Income</option>
            <option value="transfer">Transfer (Hide from Cash Flow)</option>
          </select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Clean Merchant Override</label>
          <input type="text" id="fin-rule-merchant" placeholder="Optional e.g. Starbucks" class="fin-input w-full px-3 py-2" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Add Labels (comma sep.)</label>
          <input type="text" id="fin-rule-labels" placeholder="coffee, discretionary" class="fin-input w-full px-3 py-2" />
        </div>
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.finCloseModal('fin-rule-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold">Save &amp; Apply Rule</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Add / Edit Asset -->
<div id="fin-asset-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 id="fin-asset-modal-title" class="text-base font-bold text-emerald-400">Add Asset</h3>
      <button type="button" onclick="window.finCloseModal('fin-asset-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.finSaveAssetForm(event)" class="space-y-3 text-xs">
      <input type="hidden" id="fin-asset-id" />
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Asset Name</label>
        <input type="text" id="fin-asset-name" required placeholder="e.g. Capital One 360 Savings, TIAA 403(b), Car" class="fin-input w-full px-3 py-2" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Category</label>
          <select id="fin-asset-category" class="fin-input w-full px-3 py-2">
            <option value="Cash &amp; Bank">Cash &amp; Bank</option>
            <option value="CD &amp; Treasury">CD &amp; Treasury</option>
            <option value="Retirement">Retirement</option>
            <option value="Brokerage &amp; Stocks">Brokerage &amp; Stocks</option>
            <option value="Real Estate">Real Estate</option>
            <option value="Vehicle">Vehicle</option>
            <option value="Crypto">Crypto</option>
            <option value="Receivable">Receivable / Owed to Me</option>
            <option value="Other">Other</option>
          </select>
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Institution / Location</label>
          <input type="text" id="fin-asset-inst" placeholder="Fidelity, NBE, Chase..." class="fin-input w-full px-3 py-2" />
        </div>
      </div>
      <div class="grid grid-cols-3 gap-3">
        <div class="col-span-2">
          <label class="block text-[11px] text-slate-400 mb-1">Current Value / Balance</label>
          <input type="number" id="fin-asset-balance" step="0.01" min="0" required placeholder="0.00" class="fin-input w-full px-3 py-2 fin-num" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Currency</label>
          <select id="fin-asset-currency" class="fin-input w-full px-3 py-2 font-mono">
            <option value="USD">USD</option><option value="EGP">EGP</option><option value="EUR">EUR</option>
            <option value="GBP">GBP</option><option value="CAD">CAD</option><option value="AED">AED</option><option value="SAR">SAR</option>
          </select>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">APY / Expected Return (%)</label>
          <input type="number" id="fin-asset-apy" step="0.01" min="0" placeholder="4.25" class="fin-input w-full px-3 py-2 fin-num" />
        </div>
        <div class="flex items-end pb-2">
          <label class="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
            <input type="checkbox" id="fin-asset-liquid" class="accent-emerald-500" />
            <span>Liquid / Accessible Cash</span>
          </label>
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Notes</label>
        <input type="text" id="fin-asset-notes" placeholder="Maturity date, valuation source, etc." class="fin-input w-full px-3 py-2" />
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.finCloseModal('fin-asset-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold">Save Asset</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Add / Edit Debt -->
<div id="fin-debt-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 id="fin-debt-modal-title" class="text-base font-bold text-rose-400">Add Debt / Liability</h3>
      <button type="button" onclick="window.finCloseModal('fin-debt-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.finSaveDebtForm(event)" class="space-y-3 text-xs">
      <input type="hidden" id="fin-debt-id" />
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Debt Name</label>
        <input type="text" id="fin-debt-name" required placeholder="e.g. Chase Sapphire, Auto Loan, Upstart" class="fin-input w-full px-3 py-2" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Category</label>
          <select id="fin-debt-category" class="fin-input w-full px-3 py-2">
            <option value="Credit Card">Credit Card</option>
            <option value="Personal Loan">Personal Loan</option>
            <option value="Auto Loan">Auto Loan</option>
            <option value="Student Loan">Student Loan</option>
            <option value="Mortgage">Mortgage</option>
            <option value="Medical">Medical</option>
            <option value="Family / Other">Family / Other</option>
          </select>
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Lender / Institution</label>
          <input type="text" id="fin-debt-inst" placeholder="Chase, Upstart, BoA..." class="fin-input w-full px-3 py-2" />
        </div>
      </div>
      <div class="grid grid-cols-3 gap-3">
        <div class="col-span-2">
          <label class="block text-[11px] text-slate-400 mb-1">Current Balance Owed</label>
          <input type="number" id="fin-debt-balance" step="0.01" min="0" required placeholder="0.00" class="fin-input w-full px-3 py-2 fin-num" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Currency</label>
          <select id="fin-debt-currency" class="fin-input w-full px-3 py-2 font-mono">
            <option value="USD">USD</option><option value="EGP">EGP</option><option value="EUR">EUR</option>
            <option value="GBP">GBP</option><option value="CAD">CAD</option><option value="AED">AED</option><option value="SAR">SAR</option>
          </select>
        </div>
      </div>
      <div class="grid grid-cols-3 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">APR (%)</label>
          <input type="number" id="fin-debt-apr" step="0.01" min="0" placeholder="19.99" class="fin-input w-full px-3 py-2 fin-num" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Min Payment / mo</label>
          <input type="number" id="fin-debt-minpay" step="0.01" min="0" placeholder="100" class="fin-input w-full px-3 py-2 fin-num" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Due Day (1-31)</label>
          <input type="number" id="fin-debt-dueday" min="1" max="31" placeholder="15" class="fin-input w-full px-3 py-2 fin-num" />
        </div>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Original Balance (for payoff bar)</label>
          <input type="number" id="fin-debt-orig" step="0.01" min="0" placeholder="Optional" class="fin-input w-full px-3 py-2 fin-num" />
        </div>
        <div>
          <label class="block text-[11px] text-slate-400 mb-1">Credit Limit (cards utilization)</label>
          <input type="number" id="fin-debt-limit" step="0.01" min="0" placeholder="Optional" class="fin-input w-full px-3 py-2 fin-num" />
        </div>
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Notes</label>
        <input type="text" id="fin-debt-notes" placeholder="Promo 0% expiration, autopay note, etc." class="fin-input w-full px-3 py-2" />
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.finCloseModal('fin-debt-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold">Save Debt</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Add Historical Net Worth Snapshot -->
<div id="fin-snapshot-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-sm rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 class="text-base font-bold text-white">Add Net Worth Snapshot</h3>
      <button type="button" onclick="window.finCloseModal('fin-snapshot-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <form onsubmit="window.finSaveSnapshotForm(event)" class="space-y-3 text-xs">
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Snapshot Date</label>
        <input type="date" id="fin-snap-date" required class="fin-input w-full px-3 py-2" />
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Total Assets (in base currency)</label>
        <input type="number" id="fin-snap-assets" step="0.01" min="0" required class="fin-input w-full px-3 py-2 fin-num" />
      </div>
      <div>
        <label class="block text-[11px] text-slate-400 mb-1">Total Debts (in base currency)</label>
        <input type="number" id="fin-snap-debts" step="0.01" min="0" required class="fin-input w-full px-3 py-2 fin-num" />
      </div>
      <div class="flex justify-end gap-2 pt-3 border-t border-slate-700/70">
        <button type="button" onclick="window.finCloseModal('fin-snapshot-modal')" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold">Cancel</button>
        <button type="submit" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold">Save Snapshot</button>
      </div>
    </form>
  </div>
</div>

<!-- Modal: Encrypted Backup & Restore -->
<div id="fin-backup-modal" class="fixed inset-0 z-50 hidden bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="w-full max-w-md rounded-2xl bg-[#222428] border border-slate-700 shadow-2xl p-6 space-y-4">
    <div class="flex items-center justify-between">
      <h3 class="text-base font-bold text-white flex items-center gap-2"><i class="fas fa-shield-alt text-sky-400"></i> Finance Data Backup &amp; Security</h3>
      <button type="button" onclick="window.finCloseModal('fin-backup-modal')" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
    </div>
    <p class="text-xs text-slate-400 leading-relaxed">
      All transactions, rules, budgets, debts, and assets stay strictly inside this browser's <code class="text-sky-300">localStorage</code>. Export an encrypted AES-256-GCM backup to move across devices or archive safely.
    </p>
    <div class="space-y-2.5 text-xs">
      <label class="block text-[11px] text-slate-400">Passphrase (optional for encrypted export/import)</label>
      <input type="password" id="fin-backup-pass" placeholder="Leave blank for plain JSON backup" class="fin-input w-full px-3 py-2" />
      <div class="grid grid-cols-2 gap-2 pt-1">
        <button type="button" onclick="window.finExportBackup()" class="px-3 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold flex items-center justify-center gap-1.5">
          <i class="fas fa-download"></i> Export Backup
        </button>
        <button type="button" onclick="document.getElementById('fin-backup-file').click()" class="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center justify-center gap-1.5">
          <i class="fas fa-upload"></i> Restore Backup
        </button>
        <input type="file" id="fin-backup-file" accept=".json" class="hidden" onchange="window.finImportBackupFile(event)" />
      </div>
      <div class="pt-3 border-t border-slate-700/70 flex items-center justify-between gap-2">
        <button type="button" onclick="window.finClearSampleData()" class="px-3 py-1.5 rounded-lg fin-surface hover:bg-amber-500/20 text-amber-300 font-semibold">Clear Sample Data</button>
        <button type="button" onclick="window.finResetAllFinanceData()" class="px-3 py-1.5 rounded-lg fin-surface hover:bg-rose-500/20 text-rose-400 font-semibold">Wipe All Finance Data</button>
      </div>
    </div>
  </div>
</div>
<!-- PORTAL_FINANCE_TAB_END -->"""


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

    # 1. Inject/update nav buttons & tab panes in portal.portal_app
    row = cur.execute(
        "SELECT content_html FROM page_sections WHERE page_slug='portal' AND section_key='portal_app'"
    ).fetchone()
    if not row:
        raise SystemExit("[ERROR] page_sections row (portal, portal_app) not found.")
    html = row[0]

    html = upsert_block(
        html,
        "<!-- PORTAL_FINANCE_NAV_START -->",
        "<!-- PORTAL_FINANCE_NAV_END -->",
        NAV_BUTTONS_HTML,
        '<button class="tab-btn px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white transition flex items-center gap-2 flex-shrink-0" data-tab="tab-settings">',
    )
    html = upsert_block(
        html,
        "<!-- PORTAL_FINANCE_TAB_START -->",
        "<!-- PORTAL_FINANCE_TAB_END -->",
        TABS_AND_MODALS_HTML,
        "<!-- Footer -->",
    )

    cur.execute(
        "UPDATE page_sections SET content_html=? WHERE page_slug='portal' AND section_key='portal_app'",
        (html,),
    )

    # 2. Inject/update scoped CSS in stylesheets (style_portal)
    srow = cur.execute("SELECT css_content FROM stylesheets WHERE style_key='style_portal'").fetchone()
    if srow:
        css = srow[0] or ""
        pattern = re.compile(re.escape("/* PORTAL_FINANCE_CSS_START */") + r".*?" + re.escape("/* PORTAL_FINANCE_CSS_END */"), re.S)
        if pattern.search(css):
            css = pattern.sub(lambda _: FINANCE_CSS, css, count=1)
        else:
            css = css.rstrip() + "\n\n" + FINANCE_CSS + "\n"
        cur.execute("UPDATE stylesheets SET css_content=? WHERE style_key='style_portal'", (css,))

    conn.commit()
    conn.close()
    print("[OK] Successfully injected/updated tab-finance, tab-networth, modals, and CSS in data/content.db.")


if __name__ == "__main__":
    main()
