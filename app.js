/* =========================================================
   SpendLens Dashboard — app.js
   Driven by the real SpendLens v96 engine (engine.js).
   No frameworks. No alert()/confirm() — sandbox blocks them.
   ========================================================= */

'use strict';

const STORAGE_KEY = 'spendlens_v1_state';
const LEGACY_EXPENSES_KEY = 'spendlens.expenses.v1';
const LEGACY_BUDGET_KEY = 'spendlens.budget.v1';
const GMAIL_CFG_KEY = 'spendlens.gmailsync.v1';
const GMAIL_PROGRESS_KEY = 'spendlens.gsync.progress.v1';
const GMAIL_MAX_PAGES = 10;
const ROWS_PER_PAGE = 100;

const CATEGORY_COLORS = {
  'GROCERIES': '#22c55e',
  'ONLINE FOOD': '#f97316',
  'COMMON FOOD': '#14b8a6',
  'RESTAURANTS & DINING': '#ef4444',
  'FAMILY & SPLITWISE': '#ec4899',
  'SHOPPING': '#a855f7',
  'CAB / AUTO / COMMUTE': '#eab308',
  'FUEL': '#d97706',
  'FUEL & CAR': '#d97706',
  'PLANE / BUS / TRAIN': '#0ea5e9',
  'HOTELS & STAYS': '#0891b2',
  'HEALTH': '#14b8a6',
  'HOUSE BILLS': '#6366f1',
  'BILLS & UTILITIES': '#3b82f6',
  'ENTERTAINMENT': '#f43f5e',
  'HOBBY': '#84cc16',
  'SUBSCRIPTIONS': '#8b5cf6',
  'PERSONAL CARE': '#fb7185',
  'CASH / ATM': '#94a3b8',
  'EDUCATION': '#06b6d4',
  'GIFTS': '#f59e0b',
  'UNCATEGORIZED': '#64748b',
};

/* ---------- state ---------- */
let state = {
  ownerName: '',
  rawTransactions: [],
  rules: [],
  merchantMemory: {},
  wallets: [],
  creditCards: {},
  hiddenCards: [],
  deletedTxIds: [],
  categoryColors: {},
  syncSkippedLog: [],
  syncConfig: {},
};
let budget = 2500;
let demoData = false;

let transactions = [];          // engine-classified (clones of raw rows)
let analyticsAll = null;        // engine analytics over all transactions
let analyticsMonth = null;      // engine analytics over selected month scope
let monthSpends = [];
let monthIncome = 0;             // sum of kind='income' amounts in the selected month scope
let tableSource = [];           // rows shown in table/CSV (spends + income/refund/reimbursement)
let ignoredSource = [];         // month-scoped rows flagged `ignored` (shown when showIgnored toggle is on)
let editingTxId = null;
let fMethodTouched = false;
let visibleCount = ROWS_PER_PAGE;

let filters = { search: '', category: 'All', month: '', sort: 'date-desc', showTransfers: false, showIgnored: false };

const $ = id => document.getElementById(id);

/* ---------- small helpers ---------- */
function isoYmd(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function currentMonthKey() { return isoYmd(new Date()).slice(0, 7); }
function fmtMoney(n) { return SpendEngine.fmtINR(n || 0); }
function fmtMoneyShort(n) {
  if (n >= 10000000) return '₹' + (n / 10000000).toFixed(1) + 'Cr';
  if (n >= 100000) return '₹' + (n / 100000).toFixed(1) + 'L';
  if (n >= 1000) return '₹' + (n / 1000).toFixed(1) + 'k';
  return fmtMoney(n);
}
function fmtDate(iso) {
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}
function monthLabel(key) {
  const d = new Date(key + '-01T00:00:00');
  return d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function hexToRgba(hex, a) {
  const h = String(hex || '').replace('#', '');
  if (h.length !== 6) return `rgba(148,163,184,${a})`;
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function catColor(cat) {
  return state.categoryColors && state.categoryColors[cat]
    ? state.categoryColors[cat]
    : (CATEGORY_COLORS[cat] || CATEGORY_COLORS['UNCATEGORIZED']);
}
function niceCeil(n) {
  if (n <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(n)));
  const norm = n / mag;
  let f;
  if (norm <= 1) f = 1;
  else if (norm <= 2) f = 2;
  else if (norm <= 5) f = 5;
  else f = 10;
  return f * mag;
}
function todayIso() { return isoYmd(new Date()); }
function daysInMonth(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

/* ---------- IndexedDB storage (handles 500MB+ — avoids localStorage quota) ---------- */
const SpendDB = (() => {
  const DB_NAME = 'SpendLensDB';
  const STORE = 'kv';
  let dbPromise = null;
  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (e) { reject(e); }
    });
    return dbPromise;
  }
  async function get(key) {
    try {
      const db = await open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const rq = tx.objectStore(STORE).get(key);
        rq.onsuccess = () => resolve(rq.result === undefined ? null : rq.result);
        rq.onerror = () => reject(rq.error);
      });
    } catch (e) { return null; }
  }
  async function set(key, value) {
    try {
      const db = await open();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) { /* storage unavailable */ }
  }
  return { get, set };
})();

/* ---------- list normalization (copied from repo) ---------- */
function normalizeRulesList(raw) {
  return (raw || [])
    .filter(r => r && (
      // v96 engine rule shape: pattern + matchField (+ optional isRegex/actionKind/priority).
      // Legacy {merchant, category} rules are intentionally skipped: without a pattern the
      // engine's `hay.includes('')` would match EVERY transaction (catch-all landmine).
      (String(r.pattern || '').trim() && String(r.matchField || '').trim())
    ))
    .map(r => ({
      id: r.id || `r_${String(r.matchField)}_${Math.random().toString(36).slice(2, 8)}`,
      name: r.name || `${r.matchField} rule`,
      matchField: String(r.matchField),
      pattern: String(r.pattern),
      isRegex: !!r.isRegex,
      actionKind: r.actionKind || 'set_category',
      category: r.category || 'OTHERS',
      priority: r.priority || 0,
      walletId: r.walletId || null,
    }));
}

function normalizeWalletsList(raw) {
  const list = (raw || []).filter(w => w && w.id && String(w.id).trim());
  const ids = new Set(list.map(w => w.id));
  // Ensure critical wallets exist (fixes missing swiggy_money, bigbasket_wallet etc.)
  if (!ids.has('bigbasket_wallet')) {
    list.push({ id: 'bigbasket_wallet', name: 'BigBasket Wallet', balance: 0, balanceOffset: 0 });
  }
  if (!ids.has('other_vouchers')) {
    list.push({ id: 'other_vouchers', name: 'Other Vouchers', balance: 0, balanceOffset: 0 });
  }
  return list;
}

/* ---------- toast ---------- */
let toastTimer = null;
function showToast(msg, action = null) {
  const el = $('toast');
  if (!el) return;
  clearTimeout(toastTimer);
  if (action && action.label && typeof action.onClick === 'function') {
    el.innerHTML = `<span>${esc(msg)}</span><button class="btn btn-sm toast-action" type="button">${esc(action.label)}</button>`;
    el.querySelector('.toast-action').addEventListener('click', (e) => {
      e.stopPropagation();
      el.classList.add('hidden');
      action.onClick();
    });
  } else {
    el.textContent = msg;
  }
  el.classList.remove('hidden');
  toastTimer = setTimeout(() => el.classList.add('hidden'), action ? 7000 : 4000);
}

/* ---------- credit card statement metadata (ported from repo; simplified: no DOM sync-log in clone) ---------- */
function findCardConfig(account) {
  if (!state.creditCards) return { key: account, cfg: {} };
  if (state.creditCards[account]) return { key: account, cfg: state.creditCards[account] };
  const last4 = (account || '').match(/(\d{4,5})\s*$/)?.[1];
  if (last4) {
    const matchKey = Object.keys(state.creditCards).find(k => (k.match(/(\d{4,5})\s*$/)?.[1] || '') === last4);
    if (matchKey) return { key: matchKey, cfg: state.creditCards[matchKey] };
  }
  const bankPrefix = (account || '').split(/\s+/)[0]?.toUpperCase();
  const tail2 = (account || '').match(/XX(\d{2})\s*$/i)?.[1];
  if (tail2) {
    const matchKey = Object.keys(state.creditCards).find(k => {
      const kLast4 = k.match(/(\d{4,5})\s*$/)?.[1] || '';
      return kLast4.endsWith(tail2) && (!bankPrefix || k.toUpperCase().startsWith(bankPrefix));
    });
    if (matchKey) return { key: matchKey, cfg: state.creditCards[matchKey] };
  }
  if (bankPrefix && !last4 && !tail2) {
    const bankMatches = Object.keys(state.creditCards).filter(k => k.toUpperCase().startsWith(bankPrefix + ' '));
    if (bankMatches.length === 1) return { key: bankMatches[0], cfg: state.creditCards[bankMatches[0]] };
  }
  return { key: account, cfg: {} };
}

function absorbCreditCardStatement(item) {
  const stmt = SpendEngine.parseCreditCardStatement(item);
  if (!stmt) return false;
  const { key, cfg: existing } = findCardConfig(stmt.account);
  if (!state.creditCards) state.creditCards = {};
  if (!existing.lastStmtEmailDate || stmt.emailDate >= existing.lastStmtEmailDate) {
    state.creditCards[key] = {
      ...existing,
      stmtDay: existing.manualDates ? existing.stmtDay : (stmt.stmtDay || existing.stmtDay),
      dueDay: existing.manualDates ? existing.dueDay : (stmt.dueDay || existing.dueDay),
      lastStatementDue: stmt.lastStatementDue || existing.lastStatementDue || 0,
      lastDueDate: stmt.lastDueDate || existing.lastDueDate || '',
      lastStmtEmailDate: stmt.emailDate
    };
  }
  return true;
}

/* ---------- classification (memoized — classifyAll returns fresh clones, raw rows never mutate) ---------- */
let classifyCache = { key: null, result: null };
let dataVersion = 0; // bumped by every raw-data mutation path so in-place edits invalidate the cache
function classifyAllCached() {
  const key = dataVersion + '|' + state.rawTransactions.length + '|' + (state.rules.length || 0) + '|' + (state.merchantMemory ? Object.keys(state.merchantMemory).length : 0) + '|' + (state.wallets.length || 0);
  if (classifyCache.key === key && classifyCache.result) return classifyCache.result;
  const result = SpendEngine.classifyAll(state.rawTransactions, {
    rules: state.rules,
    merchantMemory: state.merchantMemory,
    wallets: state.wallets,
    ownerName: state.ownerName,
  });
  classifyCache = { key, result };
  return result;
}

function reclassifyAndRender() {
  transactions = classifyAllCached();
  populateMonthFilter();
  renderAll();
  saveState();
}

/* ---------- persistence ---------- */
function saveState() {
  return SpendDB.set(STORAGE_KEY, {
    ownerName: state.ownerName,
    rawTransactions: state.rawTransactions,
    rules: state.rules,
    merchantMemory: state.merchantMemory,
    wallets: state.wallets,
    creditCards: state.creditCards,
    hiddenCards: state.hiddenCards,
    deletedTxIds: state.deletedTxIds,
    categoryColors: state.categoryColors,
    syncSkippedLog: (state.syncSkippedLog || []).slice(0, 20),
    syncConfig: state.syncConfig || {},
    budget,
    demoData,
  }).catch((e) => {
    console.error('IndexedDB save failed:', e);
    showToast(`Storage warning: ${(e && e.message) || e}`);
  });
}

function makeDemoData() {
  const cats = SpendEngine.DEFAULT_CATEGORIES || Object.keys(CATEGORY_COLORS);
  const today = new Date();
  const rows = [];
  const mk = (day, merchant, place, amount, category, method) => {
    const d = new Date(today.getFullYear(), today.getMonth(), day);
    const date = isoYmd(d);
    const id = `demo_${Date.now().toString(36)}_${rows.length}_${Math.floor(Math.random() * 1e6)}`;
    rows.push({
      id, source: 'demo', sources: ['demo'],
      date, time: '12:00', timeDisplay: '12:00', timestamp: `${date}T12:00:00`,
      place, merchantKey: merchant, amount, drcr: 'DR',
      account: method, bank: method,
      category, kind: 'expense', kindReason: 'Demo',
      tags: '#Demo', note: '', manualOverride: true, demo: true,
      duplicateOf: null, flags: [],
    });
  };
  mk(2, 'BigBasket', 'BigBasket', 1240, 'GROCERIES', 'ICICI Credit Card');
  mk(5, 'Swiggy', 'Swiggy', 486, 'ONLINE FOOD', 'Swiggy Money');
  mk(8, 'Uber', 'Uber', 320, 'CAB / AUTO / COMMUTE', 'HDFC Credit Card');
  mk(11, 'Indian Oil', 'Indian Oil Petrol Pump', 1000, 'FUEL & CAR', 'SBI Debit Card');
  mk(14, 'Amazon', 'Amazon.in', 2199, 'SHOPPING', 'ICICI Credit Card');
  mk(17, 'Zomato', 'Zomato', 640, 'ONLINE FOOD', 'Axis Bank Credit Card');
  mk(20, 'Apollo Pharmacy', 'Apollo Pharmacy', 380, 'HEALTH', 'HDFC Credit Card');
  mk(23, 'Netflix', 'Netflix', 649, 'SUBSCRIPTIONS', 'ICICI Credit Card');
  mk(26, 'HP Gas', 'HP Gas Booking', 890, 'BILLS & UTILITIES', 'SBI Debit Card');
  mk(today.getDate(), 'DMart', 'DMart Ready', 1560, 'GROCERIES', 'ICICI Credit Card');
  return rows;
}

async function loadState() {
  let loaded = null;
  try { loaded = await SpendDB.get(STORAGE_KEY); } catch (e) { loaded = null; }
  let foundStoredState = false;
  if (loaded && Array.isArray(loaded.rawTransactions)) {
    // A stored state object is authoritative even when rawTransactions is empty
    // (e.g. after "Clear All") — never fall through to migration or demo seeding.
    foundStoredState = true;
    state.ownerName = loaded.ownerName || '';
    state.rawTransactions = loaded.rawTransactions;
    state.rules = normalizeRulesList(loaded.rules || []);
    state.merchantMemory = loaded.merchantMemory || {};
    state.wallets = normalizeWalletsList(loaded.wallets || []);
    state.creditCards = loaded.creditCards || {};
    state.hiddenCards = Array.isArray(loaded.hiddenCards) ? loaded.hiddenCards : [];
    state.deletedTxIds = Array.isArray(loaded.deletedTxIds) ? loaded.deletedTxIds : [];
    state.syncSkippedLog = Array.isArray(loaded.syncSkippedLog) ? loaded.syncSkippedLog.slice(0, 20) : [];
    state.categoryColors = loaded.categoryColors || {};
    state.syncConfig = { url: '', token: '', days: 14, autoSync: false, lastSyncedAt: '', ...(loaded.syncConfig || {}) };
    budget = typeof loaded.budget === 'number' ? loaded.budget : 2500;
    demoData = !!loaded.demoData;
  }
  if (!foundStoredState) {
    // Legacy migration: old clone localStorage rows → engine-shaped raw transactions
    let legacy = null;
    try { legacy = JSON.parse(localStorage.getItem(LEGACY_EXPENSES_KEY) || 'null'); } catch (e) { legacy = null; }
    if (Array.isArray(legacy) && legacy.length) {
      state.rawTransactions = legacy.map((e, i) => ({
        id: e.id || `lg_${Date.now().toString(36)}_${i}`,
        source: 'legacy', sources: ['legacy'],
        date: e.date, time: '12:00', timeDisplay: '12:00',
        timestamp: `${e.date}T12:00:00`,
        place: e.merchant || 'Unknown', merchantKey: (e.merchant || 'UNKNOWN').toUpperCase(),
        amount: Number(e.amount) || 0, drcr: 'DR',
        account: e.method || '', bank: e.method || '',
        category: e.category || 'UNCATEGORIZED', kind: 'expense', kindReason: 'Legacy import',
        tags: '', note: e.note || '', manualOverride: true, demo: false,
        duplicateOf: null, flags: [],
      }));
    }
    try {
      const b = Number(localStorage.getItem(LEGACY_BUDGET_KEY));
      if (b > 0) budget = b;
    } catch (e) { /* ignore */ }
    if (!state.rawTransactions.length) {
      state.rawTransactions = makeDemoData();
      demoData = true;
    }
  }
  populateCategoryFilter();
  populateFormCategories();
  reclassifyAndRender();
  maybeAutoBackup();
}

/* ---------- merge / dedupe ---------- */
function mergeRawTransactions(incoming) {
  dataVersion++;
  const existingIds = new Set(state.rawTransactions.map(t => t.id));
  const deletedIds = new Set(state.deletedTxIds || []);
  let added = 0;
  let skipped = 0;
  for (const tx of incoming) {
    if (!existingIds.has(tx.id) && !deletedIds.has(tx.id)) {
      state.rawTransactions.push(tx);
      existingIds.add(tx.id);
      added++;
    } else {
      skipped++;
    }
  }
  return { added, skipped };
}

/* ---------- demo handling ---------- */
function removeDemoRows() {
  if (state.rawTransactions.some(t => t.demo)) {
    state.rawTransactions = state.rawTransactions.filter(t => !t.demo);
    demoData = false;
    dataVersion++;
  }
}

/* ---------- month scope + analytics ---------- */
function monthScope() {
  const sel = filters.month || currentMonthKey();
  return transactions.filter(t => t.date && t.date.startsWith(sel));
}

function computeAllAnalytics() {
  const scoped = monthScope();
  // `ignored` lives on raw rows and the engine knows nothing about it — strip here so
  // ignored rows vanish from every aggregate (KPIs, charts, wallet live balance alike).
  // With zero ignored rows (default) these filters are no-ops and the baseline is unchanged.
  const activeAll = transactions.filter(t => !t.ignored);
  const activeScoped = scoped.filter(t => !t.ignored);
  ignoredSource = scoped.filter(t => t.ignored && !t.duplicateOf);
  analyticsAll = SpendEngine.computeAnalytics(activeAll, state.wallets, activeAll);
  analyticsMonth = SpendEngine.computeAnalytics(activeScoped, state.wallets, activeAll);
  // KPI/analytics math stays counts-only; the TABLE/CSV source additionally includes
  // income/refund/reimbursement rows (engine marks those countsAsSpend=false).
  monthSpends = activeScoped.filter(t => t.countsAsSpend && !t.duplicateOf);
  // income KPI — purely additive; spend math above/below is untouched
  monthIncome = activeScoped
    .filter(t => t.kind === 'income' && !t.duplicateOf)
    .reduce((sum, t) => sum + (t.amount || 0), 0);
  tableSource = activeScoped.filter(t => !t.duplicateOf &&
    (t.countsAsSpend || t.kind === 'income' || t.kind === 'refund' || t.kind === 'reimbursement'));
  if (filters.showTransfers) {
    // transfers are countsAsSpend=false and excluded from tableSource by default — opt-in only
    tableSource = tableSource.concat(activeScoped.filter(t => !t.duplicateOf && t.kind === 'transfer'));
  }
}

/* ---------- KPI render ---------- */
function renderKPIs() {
  const sel = filters.month || currentMonthKey();
  $('kpiMonthLabel').textContent = monthLabel(sel);
  $('kpiTotal').textContent = fmtMoney(analyticsMonth.totalSpend);
  const all = analyticsAll || {};
  $('kpiTxCount').textContent = `${monthSpends.length} spends this month · all time ${fmtMoney(all.totalSpend || 0)} (${(all.spendCount || 0).toLocaleString('en-IN')} spends)`;

  // income KPI (month-scoped, ignore-filtered; no effect on spend math)
  const incEl = $('kpiIncome');
  const incSub = $('kpiIncomeSub');
  incEl.textContent = fmtMoney(monthIncome);
  incEl.style.color = monthIncome > 0 ? 'var(--green)' : '';
  if (!monthIncome) {
    incSub.textContent = 'No income recorded';
    incSub.style.color = '';
  } else {
    const net = monthIncome - (analyticsMonth.totalSpend || 0);
    incSub.textContent = net >= 0 ? `Net saved ${fmtMoney(net)}` : `Net -${fmtMoney(-net)}`;
    incSub.style.color = net >= 0 ? '' : 'var(--amber)';
  }

  // budget remaining
  const rem = budget - (analyticsMonth.totalSpend || 0);
  const remEl = $('kpiRemaining');
  remEl.textContent = rem >= 0 ? fmtMoney(rem) : '-' + fmtMoney(-rem);
  remEl.style.color = rem >= 0 ? '' : 'var(--red)';

  const pct = budget > 0 ? Math.round((analyticsMonth.totalSpend || 0) / budget * 100) : 0;
  const bar = $('budgetBar');
  // #budgetBar IS the .progress-fill element itself (index.html:55) — querySelector only
  // searches descendants, so accept the element directly when it already carries the class.
  const fill = bar ? (bar.classList.contains('progress-fill') ? bar : bar.querySelector('.progress-fill')) : null;
  if (fill) {
    fill.style.width = Math.min(pct, 100) + '%';
    fill.classList.toggle('over', pct > 100);
    fill.classList.toggle('warn', pct >= 80 && pct <= 100);
  }
  $('kpiBudgetPct').textContent = budget > 0 ? `${pct}% of ${fmtMoney(budget)} budget` : 'No budget set';

  // avg daily (over days with spend in month, from engine byDay)
  const byDay = analyticsMonth.byDay || [];
  const spendDays = byDay.length || 1;
  $('kpiAvgDaily').textContent = fmtMoney((analyticsMonth.totalSpend || 0) / spendDays);
  $('kpiAvgSub').textContent = `avg on ${spendDays} spending day${spendDays === 1 ? '' : 's'}`;

  // top category
  const top = (analyticsMonth.byCategory || [])[0];
  $('kpiTopCat').textContent = top ? top.category : '—';
  $('kpiTopCatSub').textContent = top ? `${fmtMoney(top.amount)} · ${top.pct.toFixed(0)}% of month` : '';
}

/* ---------- donut ---------- */
function renderDonut() {
  const svg = $('donutChart');
  const legend = $('donutLegend');
  const total = analyticsMonth.totalSpend || 0;
  $('donutTotal').textContent = fmtMoney(total);

  if (!total || !(analyticsMonth.byCategory || []).length) {
    svg.innerHTML = `<circle cx="110" cy="110" r="82" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="30"></circle>`;
    legend.innerHTML = '<li style="color:var(--text-faint)">No spends in this period</li>';
    return;
  }

  const cx = 110, cy = 110, r = 82, stroke = 30;
  const C = 2 * Math.PI * r;
  let offset = 0;
  let circles = '';
  for (const c of analyticsMonth.byCategory.slice(0, 12)) {
    const frac = c.amount / total;
    const len = Math.max(frac * C - 2, 0.5);
    const color = catColor(c.category);
    circles += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}"
      stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-offset}"
      transform="rotate(-90 ${cx} ${cy})" stroke-linecap="butt"></circle>`;
    offset += frac * C;
  }
  svg.innerHTML = circles;

  legend.innerHTML = analyticsMonth.byCategory.slice(0, 8).map(c => {
    const color = catColor(c.category);
    return `<li>
      <span class="dot" style="background:${color}"></span>
      <span class="leg-name">${esc(c.category)}</span>
      <span class="leg-amt">${fmtMoney(c.amount)}</span>
      <span class="leg-pct">${c.pct.toFixed(0)}%</span>
    </li>`;
  }).join('');
}

/* ---------- trend ---------- */
function renderTrend() {
  const svg = $('trendChart');
  if (!svg) return;
  const byDay = analyticsMonth.byDay || [];
  const byMap = new Map(byDay.map(d => [d.date, d.amount]));
  const sel = filters.month || currentMonthKey();
  const dim = daysInMonth(sel);
  const days = [];
  for (let i = 1; i <= dim; i++) {
    const date = sel + '-' + String(i).padStart(2, '0');
    days.push({ date, amount: byMap.get(date) || 0 });
  }
  const maxV = Math.max(...days.map(d => d.amount), 1);
  const yMax = niceCeil(maxV);
  const W = 700, H = 180, padL = 8, padR = 8, padT = 10, padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const bw = plotW / days.length;

  let bars = '', area = '';
  const pts = [];
  days.forEach((d, i) => {
    const h = (d.amount / yMax) * plotH;
    const x = padL + i * bw;
    const y = padT + plotH - h;
    if (d.amount > 0) {
      bars += `<rect x="${(x + bw * 0.15).toFixed(1)}" y="${y.toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${Math.max(h, 1).toFixed(1)}" rx="2" fill="url(#barGrad)"></rect>`;
    }
    pts.push([x + bw / 2, y]);
  });
  if (pts.length) {
    area = 'M' + pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' L');
    area += ` L${pts[pts.length - 1][0].toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0][0].toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
  }

  const defs = `<defs>
    <linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--accent)"></stop>
      <stop offset="100%" stop-color="rgba(124,92,252,0.25)"></stop>
    </linearGradient>
    <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="rgba(124,92,252,0.28)"></stop>
      <stop offset="100%" stop-color="rgba(124,92,252,0)"></stop>
    </linearGradient>
  </defs>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = defs
    + (area ? `<path d="${area}" fill="url(#areaGrad)"></path>` : '')
    + (pts.length ? `<path d="M${pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' L')}" fill="none" stroke="rgba(124,92,252,0.55)" stroke-width="1.5"></path>` : '')
    + bars
    + `<line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="rgba(255,255,255,0.12)" stroke-width="1"></line>`
    + `<text x="${padL}" y="${H - 6}" fill="rgba(255,255,255,0.45)" font-size="10">1</text>`
    + `<text x="${W - padR - 14}" y="${H - 6}" fill="rgba(255,255,255,0.45)" font-size="10">${dim}</text>`;
}

/* ---------- table ---------- */
function getFiltered() {
  const q = filters.search.trim().toLowerCase();
  let rows = (filters.showIgnored ? ignoredSource : tableSource).slice();
  if (filters.category !== 'All') rows = rows.filter(t => t.category === filters.category);
  if (q) {
    rows = rows.filter(t =>
      (t.place || '').toLowerCase().includes(q) ||
      (t.merchantKey || '').toLowerCase().includes(q) ||
      (t.category || '').toLowerCase().includes(q) ||
      (t.note || '').toLowerCase().includes(q) ||
      (t.account || '').toLowerCase().includes(q) ||
      (t.bank || '').toLowerCase().includes(q)
    );
  }
  switch (filters.sort) {
    case 'date-asc': rows.sort((a, b) => a.date.localeCompare(b.date)); break;
    case 'amount-desc': rows.sort((a, b) => b.amount - a.amount); break;
    case 'amount-asc': rows.sort((a, b) => a.amount - b.amount); break;
    default: rows.sort((a, b) => b.date.localeCompare(a.date));
  }
  return rows;
}

function renderTable() {
  const rows = getFiltered();
  const tbody = $('expenseTbody');
  $('resultCount').textContent = `${rows.length} transaction${rows.length === 1 ? '' : 's'}`;
  const empty = $('emptyState');
  if (!rows.length) {
    tbody.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  const shown = rows.slice(0, visibleCount);
  let html = shown.map(t => {
    const color = catColor(t.category);
    const method = esc(t.account || t.bank || '—');
    const isIncome = t.kind === 'income' || t.kind === 'refund' || t.kind === 'reimbursement';
    const isTransfer = t.kind === 'transfer';
    const isIgnored = !!t.ignored;
    // Manual-income marker survives classification (engine spreads raw fields and skips manualOverride rows)
    const isManualIncome = t.manualOverride === true && t.kindReason === MANUAL_INCOME_REASON;
    return `<tr data-id="${esc(t.id)}"${isIgnored ? ' class="row-ignored"' : ''}>
      <td class="date-cell" data-label="Date">${fmtDate(t.date)}</td>
      <td class="merchant-cell" data-label="Merchant">
        <div class="merchant-name">${esc(t.place || t.merchantKey || 'Unknown')}</div>
        <div class="merchant-note">${esc(t.note || t.bank || '')}</div>
      </td>
      <td data-label="Category"><span class="badge" style="background:${hexToRgba(color, 0.14)};color:${color}"><span class="dot" style="background:${color}"></span>${esc(t.category)}</span></td>
      <td class="method-cell" data-label="Payment">${method}</td>
      <td class="num ${isIncome ? 'amount-income' : ''}" data-label="Amount">${isIncome ? '+' : ''}${fmtMoney(t.amount)}</td>
      <td class="actions-col" data-label="Actions">
        ${isTransfer ? `<button class="row-transfer" title="Treat as income" data-id="${esc(t.id)}">↥</button>` : ''}
        ${isManualIncome ? `<button class="row-revert" title="Revert to expense" data-id="${esc(t.id)}">↩ Expense</button>` : ''}
        ${isIgnored
          ? `<button class="row-unignore" title="Un-ignore" data-id="${esc(t.id)}">↩</button>`
          : `<button class="row-ignore" title="Ignore (exclude from totals)" data-id="${esc(t.id)}">🚫</button>`}
        <button class="row-edit" title="Edit" data-id="${esc(t.id)}">✎</button>
        <button class="row-delete" title="Delete" data-id="${esc(t.id)}">🗑</button>
      </td>
    </tr>`;
  }).join('');
  if (rows.length > shown.length) {
    html += `<tr class="show-more-row"><td colspan="6"><button class="btn btn-ghost" id="btnShowMore">Show more (${rows.length - shown.length} remaining)</button></td></tr>`;
  }
  tbody.innerHTML = html;
}

function renderAll() {
  computeAllAnalytics();
  renderKPIs();
  renderDonut();
  renderTrend();
  renderTable();
}

/* ---------- filters ---------- */
function populateMonthFilter() {
  const sel = $('monthSelect');
  if (!sel) return;
  const months = new Set();
  for (const t of state.rawTransactions) {
    if (t.date) months.add(t.date.slice(0, 7));
  }
  const cur = currentMonthKey();
  months.add(cur);
  const sorted = [...months].sort().reverse();
  if (!filters.month || !sorted.includes(filters.month)) {
    filters.month = sorted.includes(cur) ? cur : sorted[0];
  }
  sel.value = filters.month;
}

function populateCategoryFilter() {
  const sel = $('categoryFilter');
  if (!sel) return;
  const cats = SpendEngine.DEFAULT_CATEGORIES || Object.keys(CATEGORY_COLORS);
  sel.innerHTML = '<option value="All">All categories</option>' +
    cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
}

function populateFormCategories() {
  const sel = $('fCategory');
  if (!sel) return;
  const cats = SpendEngine.DEFAULT_CATEGORIES || Object.keys(CATEGORY_COLORS);
  sel.innerHTML = cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
}

/* ---------- modal ---------- */
function openModal(tx) {
  editingTxId = tx ? tx.id : null;
  $('modalTitle').textContent = tx ? 'Edit Transaction' : 'Add Transaction';
  $('fAmount').value = tx ? tx.amount : '';
  $('fDate').value = tx ? tx.date : todayIso();
  $('fMerchant').value = tx ? (tx.place || '') : '';
  // fMethod is a fixed <select>: only set it when the tx account matches an option,
  // otherwise keep the default and preserve the original account on submit.
  const methodSel = $('fMethod');
  const origAccount = tx ? (tx.account || '') : '';
  const hasMatch = Array.prototype.some.call(methodSel.options, o => o.value === origAccount);
  fMethodTouched = false;
  if (hasMatch) methodSel.value = origAccount;
  else methodSel.selectedIndex = 0;
  $('fNote').value = tx ? (tx.note || '') : '';
  $('fCategory').value = tx ? tx.category : (SpendEngine.DEFAULT_CATEGORIES ? SpendEngine.DEFAULT_CATEGORIES[0] : 'UNCATEGORIZED');
  $('modalOverlay').classList.remove('hidden');
  $('fAmount').focus();
}
function closeModal() {
  $('modalOverlay').classList.add('hidden');
  editingTxId = null;
  fMethodTouched = false;
}

function submitForm(e) {
  if (e) e.preventDefault();
  const amount = Math.abs(Number($('fAmount').value));
  const date = $('fDate').value;
  const place = $('fMerchant').value.trim();
  const category = $('fCategory').value;
  const note = $('fNote').value.trim();

  if (!amount || amount <= 0) return showToast('Enter a valid amount.');
  if (!date) return showToast('Pick a date.');
  if (!place) return showToast('Enter a merchant or description.');

  if (editingTxId) {
    // Edit: preserve original identity fields, re-guess bank if account changed
    const rawTx = state.rawTransactions.find(t => t.id === editingTxId);
    if (!rawTx) return showToast('Transaction not found.');
    // If the fixed select was never touched, keep the original account verbatim
    const account = fMethodTouched ? ($('fMethod').value.trim() || 'Manual') : (rawTx.account || 'Manual');
    const origPlace = rawTx.place;
    const origMerchantKey = rawTx.merchantKey;
    const origAmount = rawTx.amount;
    const acctUpper = account.toUpperCase();
    const bankGuess = acctUpper.includes('HDFC') ? 'HDFC'
      : acctUpper.includes('ICICI') ? 'ICICI'
      : acctUpper.includes('SBI') ? 'SBI'
      : acctUpper.includes('AXIS') ? 'Axis'
      : acctUpper.includes('DCB') ? 'DCB'
      : acctUpper.includes('BOB') ? 'BoB'
      : acctUpper.includes('HSBC') ? 'HSBC'
      : acctUpper.includes('AU') ? 'AU'
      : (account.split(/\s+/)[0] || 'Manual');
    rawTx.amount = amount;
    rawTx.date = date;
    rawTx.timestamp = `${date}T${rawTx.time || '12:00'}:00`;
    rawTx.account = account;
    rawTx.bank = bankGuess;
    rawTx.note = note;
    rawTx.category = category;
    rawTx.manualOverride = true;
    rawTx.kindReason = 'Manually updated';
    if (place !== origPlace) {
      rawTx.place = place;
      rawTx.merchantKey = place.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
    }
    showToast('Transaction updated.');
  } else {
    // New manual transaction (shape from repo 2699–2736)
    const account = $('fMethod').value.trim() || 'Manual';
    const acctUpper = account.toUpperCase();
    const bankGuess = acctUpper.includes('HDFC') ? 'HDFC'
      : acctUpper.includes('ICICI') ? 'ICICI'
      : acctUpper.includes('SBI') ? 'SBI'
      : acctUpper.includes('AXIS') ? 'Axis'
      : acctUpper.includes('DCB') ? 'DCB'
      : acctUpper.includes('BOB') ? 'BoB'
      : acctUpper.includes('HSBC') ? 'HSBC'
      : acctUpper.includes('AU') ? 'AU'
      : (account.split(/\s+/)[0] || 'Manual');
    const id = `man_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const time24 = '12:00';
    const walletId = /swiggy money/i.test(account) ? 'swiggy_money'
      : /amazon pay/i.test(account) && !/credit/i.test(account) ? 'amazon_pay'
      : /bigbasket/i.test(account) ? 'bigbasket_wallet' : null;
    const kind = walletId ? 'wallet_spend' : 'expense';
    const tx = {
      id,
      source: 'manual',
      sources: ['manual'],
      date,
      time: time24,
      timeDisplay: time24,
      timestamp: `${date}T${time24}:00`,
      place,
      merchantKey: place.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim(),
      amount,
      drcr: 'DR',
      account,
      bank: bankGuess,
      walletId,
      axioExpense: null,
      axioIncome: null,
      axioCategory: null,
      category,
      kind,
      kindReason: 'Manual entry',
      tags: '#Manual',
      note,
      manualOverride: true,
      demo: false,
      duplicateOf: null,
      flags: [],
    };
    state.rawTransactions.push(tx);
    showToast('Transaction added.');
  }
  dataVersion++; // edit branch mutates rows in place; add branch pushes — either way classification is stale
  closeModal();
  reclassifyAndRender();
}

/* ---------- delete with undo toast (no confirm()) ---------- */
function deleteTransactionById(id) {
  const rawTx = state.rawTransactions.find(t => t.id === id);
  if (!rawTx) return;
  const rawBackup = { ...rawTx };
  const label = `${rawTx.place || 'Transaction'} (${fmtMoney(rawTx.amount || 0)})`;
  state.rawTransactions = state.rawTransactions.filter(t => t.id !== id);
  state.deletedTxIds = state.deletedTxIds || [];
  if (!state.deletedTxIds.includes(id)) state.deletedTxIds.push(id);
  dataVersion++;
  reclassifyAndRender();
  showToast(`Removed ${label}`, {
    label: 'Undo',
    onClick: () => {
      if (!state.rawTransactions.some(t => t.id === rawBackup.id)) {
        state.deletedTxIds = state.deletedTxIds.filter(x => x !== id);
        state.rawTransactions.push(rawBackup);
        dataVersion++;
        reclassifyAndRender();
        showToast('Transaction restored.');
      }
    },
  });
}

/* ---------- ignore / transfer-as-income (raw-row flags, engine-agnostic) ---------- */
const MANUAL_INCOME_REASON = 'Manually treated as income';
function treatTransferAsIncome(id) {
  const rawTx = state.rawTransactions.find(t => t.id === id);
  if (!rawTx) return;
  if (rawTx.kind === 'income' && rawTx.manualOverride) { showToast('Already treated as income.'); return; }
  // Snapshot original values onto the raw row so "Revert to expense" can restore them later.
  // Guard with !('prevKind' in rawTx) so a repeat treat never overwrites the earliest snapshot.
  if (!('prevKind' in rawTx)) {
    rawTx.prevKind = rawTx.kind;
    rawTx.prevManualOverride = rawTx.manualOverride;
    rawTx.prevKindReason = rawTx.kindReason;
  }
  rawTx.kind = 'income';
  rawTx.manualOverride = true; // engine Pass 1 skips reclassification for manualOverride rows
  rawTx.kindReason = MANUAL_INCOME_REASON;
  dataVersion++;
  reclassifyAndRender();
  showToast(`Treated ${rawTx.place || 'transaction'} as income.`, {
    label: 'Undo',
    onClick: () => revertTransferIncomeById(id, { plain: true }),
  });
}

function revertTransferIncomeById(id, opts) {
  opts = opts || {};
  const rawTx = state.rawTransactions.find(t => t.id === id);
  if (!rawTx) return;
  // Double-restore guard: only rows currently carrying the manual-income marker can be reverted.
  if (rawTx.manualOverride !== true || rawTx.kindReason !== MANUAL_INCOME_REASON) {
    if (!opts.plain) showToast('Nothing to revert.');
    return;
  }
  // Restore the snapshot; fall back to transfer semantics for rows treated before prev-fields existed.
  const hasPrev = 'prevKind' in rawTx || 'prevManualOverride' in rawTx || 'prevKindReason' in rawTx;
  rawTx.kind = hasPrev ? rawTx.prevKind : 'transfer';
  rawTx.manualOverride = hasPrev ? (rawTx.prevManualOverride === true) : false;
  if (hasPrev && rawTx.prevKindReason !== undefined) rawTx.kindReason = rawTx.prevKindReason;
  else delete rawTx.kindReason;
  delete rawTx.prevKind;
  delete rawTx.prevManualOverride;
  delete rawTx.prevKindReason;
  dataVersion++;
  reclassifyAndRender();
  if (opts.plain) { showToast('Income treatment undone.'); return; }
  showToast(`Reverted ${rawTx.place || 'transaction'} to expense.`, {
    label: 'Undo',
    onClick: () => treatTransferAsIncome(id),
  });
}

function ignoreTransactionById(id) {
  const rawTx = state.rawTransactions.find(t => t.id === id);
  if (!rawTx) return;
  rawTx.ignored = true; // lives on RAW rows; engine clone spread preserves it, app filters before analytics
  dataVersion++;
  reclassifyAndRender();
  showToast(`Ignored ${rawTx.place || 'transaction'}.`, {
    label: 'Undo',
    onClick: () => {
      const tx = state.rawTransactions.find(t => t.id === id);
      if (tx && tx.ignored) { tx.ignored = false; dataVersion++; reclassifyAndRender(); showToast('Ignore undone.'); }
    },
  });
}

function unignoreTransactionById(id) {
  const rawTx = state.rawTransactions.find(t => t.id === id);
  if (!rawTx) return;
  rawTx.ignored = false;
  dataVersion++;
  reclassifyAndRender();
  showToast(`Un-ignored ${rawTx.place || 'transaction'}.`, {
    label: 'Undo',
    onClick: () => {
      const tx = state.rawTransactions.find(t => t.id === id);
      if (tx && !tx.ignored) { tx.ignored = true; dataVersion++; reclassifyAndRender(); showToast('Un-ignore undone.'); }
    },
  });
}

/* ---------- import / export ---------- */
function restoreBackupData(data) {
  if (!data || typeof data !== 'object') throw new Error('not a SpendLens backup');
  dataVersion++; // rules / memory / colors / rows may all change classification
  removeDemoRows(); // real import replaces demo data
  if (data.ownerName) state.ownerName = data.ownerName;
  if (Array.isArray(data.rules) && data.rules.length) state.rules = normalizeRulesList(data.rules);
  if (data.merchantMemory) state.merchantMemory = { ...state.merchantMemory, ...data.merchantMemory };
  if (Array.isArray(data.wallets) && data.wallets.length) state.wallets = normalizeWalletsList(data.wallets);
  if (data.creditCards) state.creditCards = { ...state.creditCards, ...data.creditCards };
  if (Array.isArray(data.hiddenCards)) state.hiddenCards = data.hiddenCards;
  if (data.categoryColors && typeof data.categoryColors === 'object') {
    // Keep only valid #rrggbb values — colors go into inline style attributes
    const safeColors = {};
    for (const [k, v] of Object.entries(data.categoryColors)) {
      if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) safeColors[k] = v;
    }
    state.categoryColors = { ...state.categoryColors, ...safeColors };
  }
  let added = 0;
  if (Array.isArray(data.rawTransactions) && data.rawTransactions.length) {
    const res = mergeRawTransactions(data.rawTransactions);
    added = res.added;
  }
  // Union deletedTxIds so re-importing a backup never resurrects deleted rows
  if (Array.isArray(data.deletedTxIds) && data.deletedTxIds.length) {
    const delSet = new Set(state.deletedTxIds || []);
    for (const id of data.deletedTxIds) delSet.add(id);
    state.deletedTxIds = [...delSet];
  }
  if (typeof data.budget === 'number' && data.budget > 0) budget = data.budget;
  return added;
}

function handleFiles(fileList) {
  if (!fileList || !fileList.length) return;
  (async () => {
    let totalAdded = 0;
    let totalSkipped = 0;
    let filesProcessed = 0;
    for (const f of fileList) {
      try {
        const text = await f.text();
        const head = text.trimStart();
        const name = (f.name || '').toLowerCase();
        removeDemoRows();
        if (head.startsWith('{')) {
          const obj = JSON.parse(text);
          if (!obj.rawTransactions) throw new Error('not a SpendLens backup');
          const added = restoreBackupData(obj);
          totalAdded += added;
        } else if (head.startsWith('[')) {
          const arr = JSON.parse(text);
          if (!Array.isArray(arr)) throw new Error('unrecognized JSON');
          removeDemoRows();
          const incoming = [];
          let meta = 0;
          for (const item of arr) {
            if (!item || typeof item !== 'object') continue;
            if ((item.order_id || item.OrderId) && (item.order_total !== undefined || item.net_total !== undefined)) {
              const tx = SpendEngine.parseSwiggyWebOrder(item);
              if (tx) incoming.push(tx);
              continue;
            }
            if (item.amount !== undefined) {
              incoming.push(item);
              continue;
            }
            if (item.body !== undefined && item.from !== undefined) {
              const tx = SpendEngine.parseBankEmail(item);
              if (tx) incoming.push(tx);
              else meta++;
              continue;
            }
            absorbCreditCardStatement(item);
            meta++;
          }
          const res = mergeRawTransactions(incoming);
          totalAdded += res.added;
          totalSkipped += res.skipped;
        } else if (name.endsWith('.csv')) {
          removeDemoRows();
          // Try Amazon order CSV first (returns array or null), else Axio statement
          let incoming = SpendEngine.parseAmazonOrderCSV(text);
          if (incoming && incoming.length) {
            const res = mergeRawTransactions(incoming);
            totalAdded += res.added;
            totalSkipped += res.skipped;
          } else {
            const parsed = SpendEngine.parseAxioCSV(text);
            if (parsed && parsed.ownerName && !state.ownerName) state.ownerName = parsed.ownerName;
            if (parsed && Array.isArray(parsed.transactions)) {
              const res = mergeRawTransactions(parsed.transactions);
              totalAdded += res.added;
              totalSkipped += res.skipped;
            } else {
              throw new Error('unrecognized CSV');
            }
          }
        } else {
          throw new Error('unsupported file');
        }
        filesProcessed++;
      } catch (e) {
        showToast(`Failed to import ${f.name || 'file'}: ${e.message}`);
      }
    }
    if (filesProcessed) {
      reclassifyAndRender();
      showToast(`Imported ${totalAdded} transaction${totalAdded === 1 ? '' : 's'}` +
        (totalSkipped ? ` · ${totalSkipped} duplicate${totalSkipped === 1 ? '' : 's'} skipped` : '') +
        ` from ${filesProcessed} file${filesProcessed === 1 ? '' : 's'}.`);
    }
  })();
}

function exportCSV() {
  const rows = getFiltered();
  if (!rows.length) return showToast('Nothing to export for current filters.');
  const head = ['date', 'time', 'merchant', 'category', 'amount', 'payment', 'bank', 'kind', 'note'];
  const lines = [head.join(',')];
  for (const t of rows) {
    const cells = [t.date, t.time || '', t.place || t.merchantKey || '', t.category || '', t.amount, t.account || '', t.bank || '', t.kind || '', t.note || ''];
    lines.push(cells.map(c => {
      let s = String(c == null ? '' : c);
      // Neutralize CSV formula injection: prefix cells starting with =, +, - or @ with a single quote
      if (/^[=+\-@]/.test(s)) s = "'" + s;
      return `"${s.replace(/"/g, '""')}"`;
    }).join(','));
  }
  // UTF-8 BOM so Excel renders ₹ / accents correctly
  const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `spendlens_export_${filters.month || currentMonthKey()}.csv`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  showToast(`Exported ${rows.length} row${rows.length === 1 ? '' : 's'} to CSV.`);
}

/* ---------- Gmail live sync — Apps Script Web App based (ported from repo runLiveGmailSync) ---------- */
let isSyncing = false;
let syncAbortFlag = false;

function loadGmailCfg() {
  try { return JSON.parse(localStorage.getItem(GMAIL_CFG_KEY) || 'null') || {}; } catch (e) { return {}; }
}
function saveGmailCfg(cfg) {
  localStorage.setItem(GMAIL_CFG_KEY, JSON.stringify(cfg));
}
function loadGmailProgress() {
  try { return JSON.parse(localStorage.getItem(GMAIL_PROGRESS_KEY) || 'null'); } catch (e) { return null; }
}
function saveGmailProgress(p) {
  localStorage.setItem(GMAIL_PROGRESS_KEY, JSON.stringify(p));
}
function clearGmailProgress() {
  localStorage.removeItem(GMAIL_PROGRESS_KEY);
}

/* ---------- Daily Drive backup — Apps Script save_backup ---------- */
const BACKUP_META_KEY = 'spendlens.backupmeta.v1'; // { lastAutoDate: 'YYYY-MM-DD' }

function buildBackupPayload() {
  return {
    ownerName: state.ownerName,
    rawTransactions: state.rawTransactions,
    rules: state.rules,
    merchantMemory: state.merchantMemory,
    wallets: state.wallets,
    creditCards: state.creditCards,
    hiddenCards: state.hiddenCards,
    deletedTxIds: state.deletedTxIds,
    categoryColors: state.categoryColors,
    budget,
    demoData,
    backupMeta: { app: 'spendlens', savedAt: new Date().toISOString(), txCount: state.rawTransactions.length },
  };
}

/* manual=true → button/toast feedback; manual=false → silent (auto daily backup) */
async function sendBackup(manual) {
  const cfg = loadGmailCfg();
  const url = (cfg.url || '').trim();
  const token = (cfg.token || '').trim();
  if (!url || !token) {
    if (manual) { openGmailModal(); showToast('Set your Apps Script URL & token first — backup reuses the Gmail Sync settings.'); }
    return false;
  }
  const isOfficialGs = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/i.test(url);
  const isLocalTest = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?\/\S*$/i.test(url);
  if (!isOfficialGs && !isLocalTest) {
    if (manual) showToast('Blocked: URL must be an official https://script.google.com/macros/s/.../exec Web App URL (or a local test endpoint).');
    return false;
  }
  const today = isoYmd(new Date());
  const body = JSON.stringify({
    token,
    action: 'save_backup',
    content: JSON.stringify(buildBackupPayload()),
    fileName: 'spendlens_backup_' + today + '.json',
  });
  const btn = manual ? $('btnBackupNow') : null;
  const origText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Backing up…'; }
  try {
    // text/plain keeps this a CORS-simple request — Apps Script can't answer a preflight
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body,
    });
    const rawText = await resp.text();
    let data = null;
    try { data = JSON.parse(rawText); } catch (parseErr) {
      throw new Error(`HTTP ${resp.status} non-JSON: ${rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)}`);
    }
    if (resp.ok && data && data.ok === true) {
      try { localStorage.setItem(BACKUP_META_KEY, JSON.stringify({ lastAutoDate: today })); } catch (e) { /* ignore */ }
      if (manual) showToast(`Backup saved to Drive — ${data.fileName || 'today'}${data.kb != null ? ` (${data.kb} KB)` : ''}.`);
      return true;
    }
    throw new Error((data && data.error) || `HTTP ${resp.status}`);
  } catch (e) {
    if (manual) showToast('Backup failed: ' + ((e && e.message) || e));
    else console.warn('Daily auto-backup failed:', (e && e.message) || e);
    return false;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = origText; }
  }
}

/* Once-per-day auto backup — fires after state load, latest save of the day wins */
function maybeAutoBackup() {
  const cfg = loadGmailCfg();
  if (!cfg.url || !cfg.token) return; // not configured — stay silent
  const today = isoYmd(new Date());
  let lastAutoDate = '';
  try {
    const meta = JSON.parse(localStorage.getItem(BACKUP_META_KEY) || 'null');
    if (meta && meta.lastAutoDate === today) return; // already backed up today
    if (meta) lastAutoDate = meta.lastAutoDate || '';
  } catch (e) { /* corrupt meta → just try again */ }
  sendBackup(false).then(ok => {
    if (!ok) console.warn(`Auto-backup not completed (last success: ${lastAutoDate || 'never'}).`);
  });
}

function formatGmailDate(d) {
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

function openGmailModal() {
  const cfg = loadGmailCfg();
  $('gsUrl').value = cfg.url || '';
  $('gsToken').value = cfg.token || '';
  $('gsMonths').value = String(cfg.months || 12);
  $('gmailOverlay').classList.remove('hidden');
}
function closeGmailModal() {
  $('gmailOverlay').classList.add('hidden');
}
function saveGmailSettings(e) {
  if (e) e.preventDefault();
  const url = $('gsUrl').value.trim();
  const token = $('gsToken').value.trim();
  const months = Number($('gsMonths').value) || 12;
  if (!url || !token) { showToast('Both the Apps Script URL and token are required.'); return; }
  saveGmailCfg({ url, token, months });
  closeGmailModal();
  showToast('Gmail sync settings saved — starting sync…');
  runGmailSync();
}

/* Tri-state top-bar button: syncing → stop; unconfigured → settings modal; else run/resume */
function onSyncGmailClick() {
  if (isSyncing) {
    syncAbortFlag = true;
    showToast('Stopping after the current page — progress saved, click Sync again to resume.');
    return;
  }
  const cfg = loadGmailCfg();
  if (!cfg.url || !cfg.token) { openGmailModal(); return; }
  runGmailSync();
}

async function runGmailSync() {
  if (isSyncing) return;
  const cfg = loadGmailCfg();
  const url = cfg.url;
  const token = cfg.token;
  if (!url || !token) { openGmailModal(); return; }
  const trimmedUrl = url.trim();
  const isOfficialGs = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/i.test(trimmedUrl);
  const isLocalTest = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?\/\S*$/i.test(trimmedUrl);
  if (!isOfficialGs && !isLocalTest) {
    showToast('Blocked: URL must be an official https://script.google.com/macros/s/.../exec Web App URL (or a local test endpoint).');
    return;
  }
  isSyncing = true;
  syncAbortFlag = false;
  const btn = $('btnSyncGmail');
  const origText = btn.textContent;
  const totalDays = Math.max(1, Number(cfg.months) || 12) * 30;

  // Resume checkpoint from a previous paused run
  const progress = loadGmailProgress();
  const resume = !!(progress && progress.resumeRemainingDays > 0);
  const resumeRemainingDays = resume ? progress.resumeRemainingDays : 0;

  // Build 30-day date chunks (newest → oldest), starting from the resume checkpoint if resuming
  const chunks = [];
  const now = new Date();
  if (totalDays <= 35 && !resume) {
    chunks.push({ label: `Last ${totalDays} days`, params: { days: totalDays }, remainingAfter: 0, startStr: '' });
  } else {
    const CHUNK_DAYS = 30;
    let cursorEnd = (resume && progress.resumeBefore)
      ? new Date(progress.resumeBefore.replace(/\//g, '-') + 'T00:00:00')
      : new Date(now.getTime() + 86400000);
    if (isNaN(cursorEnd.getTime())) cursorEnd = new Date(now.getTime() + 86400000);
    let remaining = resume ? resumeRemainingDays : totalDays;
    while (remaining > 0) {
      const span = Math.min(CHUNK_DAYS, remaining);
      const cursorStart = new Date(cursorEnd.getTime() - span * 86400000);
      const startStr = formatGmailDate(cursorStart);
      const endStr = formatGmailDate(cursorEnd);
      remaining -= span;
      chunks.push({
        label: `${startStr} → ${endStr}`,
        params: { after: startStr, before: endStr },
        startStr,
        remainingAfter: remaining
      });
      cursorEnd = cursorStart;
    }
  }

  let totalAdded = 0;
  let totalSkipped = 0;
  let totalIgnored = 0;
  btn.textContent = '⏳ Syncing… (click to stop)';

  try {
    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      if (syncAbortFlag) break;
      const chunk = chunks[cIdx];
      let pageToken = '';
      let pageNum = 0;

      do {
        if (syncAbortFlag) break;
        pageNum++;
        btn.textContent = chunks.length > 1 ? `⏳ ${cIdx + 1}/${chunks.length} (click to stop)` : '⏳ Syncing… (click to stop)';

        const q = new URLSearchParams({ token: token.trim(), ...chunk.params });
        if (pageToken) q.set('pageToken', pageToken);
        const sep = url.includes('?') ? '&' : '?';

        // Gentle auto-retry up to 4 times with 10s / 20s / 30s cooldown on Gmail quota or network blips
        let data = null;
        for (let attempt = 1; attempt <= 4; attempt++) {
          try {
            const resp = await fetch(`${url.trim()}${sep}${q.toString()}`);
            const rawText = await resp.text();
            try {
              data = JSON.parse(rawText);
            } catch (parseErr) {
              const snippet = rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
              throw new Error(`HTTP ${resp.status} non-JSON: ${snippet}`);
            }
            if (data.error && /quota|rate|limit/i.test(data.error) && attempt < 4) {
              throw new Error(data.error);
            }
            break;
          } catch (fetchErr) {
            if (attempt === 4 || syncAbortFlag) throw fetchErr;
            const waitSec = attempt * 10;
            showToast(`Gmail cooldown (${waitSec}s) — retry ${attempt + 1}/4 on chunk ${cIdx + 1}/${chunks.length}…`);
            await new Promise(r => setTimeout(r, waitSec * 1000));
            if (syncAbortFlag) throw new Error('Sync stopped by user during cooldown.');
          }
        }
        if (!data) throw new Error('no response from sync endpoint');
        if (data.error) throw new Error(data.error);

        const items = Array.isArray(data.items) ? data.items : [];
        const parsed = [];
        let stmtUpdated = 0;
        for (const item of items) {
          if (absorbCreditCardStatement(item)) {
            stmtUpdated++;
            continue;
          }
          const p = SpendEngine.parseBankEmail(item);
          if (p) parsed.push(p);
          else totalIgnored++;
        }
        const res = mergeRawTransactions(parsed);
        totalAdded += res.added;
        totalSkipped += res.skipped;

        // Save progress after every page that added something
        if (res.added > 0 || stmtUpdated > 0) {
          reclassifyAndRender();
        }

        pageToken = data.nextPageToken || '';
        if (pageToken || cIdx < chunks.length - 1) {
          await new Promise(r => setTimeout(r, 3500));
        }
      } while (pageToken && pageNum < GMAIL_MAX_PAGES);

      // Save resume checkpoint once this 30-day chunk completes
      if (!syncAbortFlag && chunks.length > 1) {
        if (chunk.remainingAfter > 0) {
          saveGmailProgress({ resumeBefore: chunk.startStr, resumeRemainingDays: chunk.remainingAfter });
        } else {
          clearGmailProgress();
        }
      }
    }

    if (syncAbortFlag) {
      showToast(`Sync paused — saved +${totalAdded} new. Click Sync again to resume.`);
    } else {
      clearGmailProgress();
      showToast(`Gmail synced! +${totalAdded} new • ${totalSkipped} already in app${totalIgnored ? ` • ${totalIgnored} ignored` : ''}`);
    }
    // No final reclassifyAndRender() here — every page that added rows already re-rendered above.
  } catch (err) {
    showToast(`Sync paused (${err.message}) — click Sync again to resume!`);
  } finally {
    isSyncing = false;
    btn.textContent = origText;
  }
}

/* ---------- two-step inline confirm (no confirm() in sandbox) ---------- */
function armTwoStep(btn, originalLabel, action) {
  if (btn.dataset.armed === '1') {
    btn.dataset.armed = '';
    btn.textContent = originalLabel;
    btn.classList.remove('btn-danger');
    action();
    return;
  }
  btn.dataset.armed = '1';
  btn.textContent = 'Sure? Click again';
  btn.classList.add('btn-danger');
  setTimeout(() => {
    if (btn.dataset.armed === '1') {
      btn.dataset.armed = '';
      btn.textContent = originalLabel;
      btn.classList.remove('btn-danger');
    }
  }, 3000);
}

/* ---------- view switching (bottom nav) ---------- */
const VIEW_KEY = 'spendlens.view.v1';
const VIEW_IDS = ['viewDashboard', 'viewTransactions', 'viewSettings'];
function switchView(viewId) {
  if (VIEW_IDS.indexOf(viewId) === -1) viewId = 'viewDashboard';
  VIEW_IDS.forEach(id => {
    const el = $(id);
    if (el) el.classList.toggle('active', id === viewId);
  });
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === viewId);
  });
  try { localStorage.setItem(VIEW_KEY, viewId); } catch (_) { /* private mode / quota */ }
}

/* ---------- in-app updater (GitHub latest release) ---------- */
// Bump by hand with every release — must match the GitHub tag (without "v").
const APP_VERSION = '1.1.0';
const RELEASES_API = 'https://api.github.com/repos/Ayallore1995/moneygraph/releases/latest';
const UPDATE_DISMISS_KEY = 'moneygraph.update.dismissed.v1';

let latestRelease = null; // { tag, version, apkUrl, pageUrl }

function parseVersion(v) {
  return String(v || '')
    .replace(/^v/i, '')
    .split('.')
    .map(n => parseInt(n, 10) || 0);
}

// returns >0 when a > b, <0 when a < b, 0 when equal; unequal segment counts compare numerically per segment
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na !== nb) return na > nb ? 1 : -1;
  }
  return 0;
}

function isNativeApp() {
  try {
    return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  } catch (_) { return false; }
}

async function fetchLatestRelease() {
  const res = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(res.status === 403 ? 'GitHub rate limit hit' : 'HTTP ' + res.status);
  const rel = await res.json();
  if (!rel || !rel.tag_name) throw new Error('no release info');
  const tag = String(rel.tag_name).trim();
  const version = tag.replace(/^v/i, '');
  let apkUrl = '';
  let pageUrl = rel.html_url || '';
  if (Array.isArray(rel.assets)) {
    const apk = rel.assets.find(a => a && a.name && a.name.toLowerCase().endsWith('.apk'));
    if (apk) {
      apkUrl = apk.browser_download_url || '';
      if (!pageUrl) pageUrl = apk.url || '';
    }
  }
  return { tag, version, apkUrl, pageUrl };
}

function renderUpdateBanner(rel) {
  const banner = $('updateBanner');
  if (!banner) return;
  const tagEl = $('updateBannerTag');
  if (tagEl) tagEl.textContent = rel.tag;
  const btn = $('btnUpdateNow');
  if (btn) btn.textContent = isNativeApp() ? '⬇ Update now' : '🔄 Reload to update';
  banner.classList.remove('hidden');
}

function updateDismissedFor(tag) {
  try {
    const dismissed = JSON.parse(localStorage.getItem(UPDATE_DISMISS_KEY) || '[]');
    return Array.isArray(dismissed) && dismissed.includes(tag);
  } catch (_) { return false; }
}

function rememberDismissedTag(tag) {
  try {
    let list = JSON.parse(localStorage.getItem(UPDATE_DISMISS_KEY) || '[]');
    if (!Array.isArray(list)) list = [];
    if (!list.includes(tag)) list.push(tag);
    localStorage.setItem(UPDATE_DISMISS_KEY, JSON.stringify(list));
  } catch (_) { /* private mode / quota */ }
}

// isManual=true → toast feedback (from Settings); auto-check on load stays silent
async function checkForUpdate(isManual) {
  try {
    latestRelease = await fetchLatestRelease();
  } catch (err) {
    if (isManual) showToast('Couldn\'t check for updates: ' + (err && err.message ? err.message : 'network error'));
    return null;
  }
  const rel = latestRelease;
  const newer = compareVersions(rel.version, APP_VERSION) > 0;
  if (isManual) {
    if (newer) showToast('Update available: ' + rel.tag + ' — tap Update now', { label: 'Update now', onClick: () => runUpdateNow() });
    else showToast('You\'re up to date (v' + APP_VERSION + ')');
  }
  if (newer && !updateDismissedFor(rel.tag)) renderUpdateBanner(rel);
  return rel;
}

async function runUpdateNow() {
  const rel = latestRelease || await checkForUpdate(false);
  if (!rel) {
    showToast('Couldn\'t check for updates — try again.');
    return;
  }
  const url = rel.apkUrl || rel.pageUrl;
  if (!url) {
    showToast('No download link found in the release.');
    return;
  }
  if (isNativeApp()) {
    // prefer the Capacitor Browser plugin (opens in the system browser);
    // fall back to window.open when the plugin isn't registered
    try {
      const cap = window.Capacitor || {};
      const browser = cap.Browser || (cap.Plugins && cap.Plugins.Browser);
      if (browser && typeof browser.open === 'function') {
        await browser.open({ url, opensInApp: false });
        return;
      }
    } catch (_) { /* fall through */ }
    try { window.open(url, '_system'); } catch (_) { /* ignore */ }
    try { window.open(url, '_blank'); } catch (_) { /* ignore */ }
    showToast('Opening download page in your browser…');
  } else {
    // web: refresh the service-worker cache, then reload into the new build
    showToast('Updating… the page will reload.');
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.update()));
      }
    } catch (_) { /* ignore — reload anyway */ }
    window.location.reload();
  }
}

/* ---------- init ---------- */
let resizeTimer = null;
function init() {
  // filters
  $('searchInput').addEventListener('input', (e) => {
    filters.search = e.target.value;
    visibleCount = ROWS_PER_PAGE;
    renderTable();
  });
  $('categoryFilter').addEventListener('change', (e) => {
    filters.category = e.target.value;
    visibleCount = ROWS_PER_PAGE;
    renderTable();
  });
  $('monthSelect').addEventListener('change', (e) => {
    filters.month = e.target.value || currentMonthKey();
    visibleCount = ROWS_PER_PAGE;
    renderAll();
  });
  $('sortSelect').addEventListener('change', (e) => {
    filters.sort = e.target.value;
    renderTable();
  });
  $('chkShowTransfers').addEventListener('change', (e) => {
    filters.showTransfers = e.target.checked;
    visibleCount = ROWS_PER_PAGE;
    renderAll(); // tableSource composition depends on this flag
  });
  $('chkShowIgnored').addEventListener('change', (e) => {
    filters.showIgnored = e.target.checked;
    visibleCount = ROWS_PER_PAGE;
    renderAll();
  });

  // bottom nav — restore last view (falls back to dashboard)
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });
  let initialView = 'viewDashboard';
  try { initialView = localStorage.getItem(VIEW_KEY) || 'viewDashboard'; } catch (_) { /* ignore */ }
  switchView(initialView);

  // budget
  const budgetInput = $('budgetInput');
  budgetInput.value = budget;
  budgetInput.addEventListener('change', (e) => {
    const v = Math.max(0, Number(e.target.value) || 0);
    budget = v;
    e.target.value = v;
    saveState();
    renderKPIs();
    renderDonut();
  });

  // table actions (event delegation)
  $('expenseTbody').addEventListener('click', (e) => {
    const transferBtn = e.target.closest('.row-transfer');
    if (transferBtn) {
      treatTransferAsIncome(transferBtn.dataset.id);
      return;
    }
    const revertBtn = e.target.closest('.row-revert');
    if (revertBtn) {
      revertTransferIncomeById(revertBtn.dataset.id);
      return;
    }
    const ignoreBtn = e.target.closest('.row-ignore');
    if (ignoreBtn) {
      ignoreTransactionById(ignoreBtn.dataset.id);
      return;
    }
    const unignoreBtn = e.target.closest('.row-unignore');
    if (unignoreBtn) {
      unignoreTransactionById(unignoreBtn.dataset.id);
      return;
    }
    const editBtn = e.target.closest('.row-edit');
    if (editBtn) {
      const tx = transactions.find(t => t.id === editBtn.dataset.id);
      if (tx) openModal(tx);
      return;
    }
    const delBtn = e.target.closest('.row-delete');
    if (delBtn) {
      deleteTransactionById(delBtn.dataset.id);
      return;
    }
    if (e.target.id === 'btnShowMore') {
      visibleCount += ROWS_PER_PAGE;
      renderTable();
    }
  });

  // add modal
  $('btnAdd').addEventListener('click', () => openModal(null));
  $('btnCloseModal').addEventListener('click', closeModal);
  $('btnCancelModal').addEventListener('click', closeModal);
  $('modalOverlay').addEventListener('click', (e) => { if (e.target.id === 'modalOverlay') closeModal(); });
  $('expenseForm').addEventListener('submit', submitForm);
  $('fMethod').addEventListener('change', () => { fMethodTouched = true; });

  // import / export
  $('btnImport').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', (e) => {
    handleFiles(e.target.files);
    e.target.value = '';
  });
  $('btnExport').addEventListener('click', exportCSV);

  // reset / clear all — two-step inline confirm
  $('btnReset').addEventListener('click', (e) => {
    armTwoStep(e.currentTarget, '↺ Reset Demo', () => {
      state.rawTransactions = makeDemoData();
      demoData = true;
      state.rules = [];
      state.merchantMemory = {};
      state.deletedTxIds = [];
      dataVersion++;
      reclassifyAndRender();
      showToast('Reset to demo data.');
    });
  });
  $('btnClearAll').addEventListener('click', (e) => {
    armTwoStep(e.currentTarget, '🗑 Clear All', () => {
      state.rawTransactions = [];
      state.deletedTxIds = []; // consistent with Reset Demo — nothing left to resurrect
      demoData = false;
      dataVersion++;
      reclassifyAndRender();
      showToast('All transactions cleared.');
    });
  });

  // gmail sync (Apps Script Web App)
  $('btnSyncGmail').addEventListener('click', onSyncGmailClick);
  $('btnBackupNow').addEventListener('click', () => { sendBackup(true); });
  $('btnDownloadBackup').addEventListener('click', () => {
    // Dependency-free local backup: same payload as Drive backup, saved straight to disk.
    const blob = new Blob([JSON.stringify(buildBackupPayload(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    a.download = `spendlens_backup_${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    showToast('Backup JSON downloaded.');
  });
  $('btnCloseGmail').addEventListener('click', closeGmailModal);
  $('btnCancelGmail').addEventListener('click', closeGmailModal);
  $('gmailOverlay').addEventListener('click', (e) => { if (e.target.id === 'gmailOverlay') closeGmailModal(); });
  $('gmailForm').addEventListener('submit', saveGmailSettings);

  // keyboard
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      closeGmailModal();
    }
  });

  // resize → re-render trend (debounced)
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderTrend, 150);
  });

  // in-app updater — settings button + banner controls
  const aboutVersionEl = $('aboutVersion');
  if (aboutVersionEl) aboutVersionEl.textContent = 'Version ' + APP_VERSION;
  $('btnCheckUpdate').addEventListener('click', () => checkForUpdate(true));
  $('btnUpdateNow').addEventListener('click', () => runUpdateNow());
  $('btnUpdateDismiss').addEventListener('click', () => {
    const tagEl = $('updateBannerTag');
    if (tagEl && tagEl.textContent) rememberDismissedTag(tagEl.textContent);
    $('updateBanner').classList.add('hidden');
  });

  loadState();

  // silent auto-check shortly after startup (failures stay silent)
  setTimeout(() => checkForUpdate(false), 4000);
}

document.addEventListener('DOMContentLoaded', init);