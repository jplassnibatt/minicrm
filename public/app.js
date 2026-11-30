'use strict';
// Front end for MiniCRM. Everything on screen comes from the REST API under /api.

const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '$' + Math.round(n || 0).toLocaleString('en-US');
const moneyShort = n => (n >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? '$' + Math.round(n / 1e3) + 'K' : money(n));
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = iso => {
  if (!iso) return '—';
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(iso);
  if (!m) return '—';
  return `${Number(m[3])} ${monthNames[Number(m[2]) - 1]}, ${m[1]}`;
};
const fmtStamp = iso => {
  if (!iso) return '';
  const d = new Date(iso);
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${d.getDate()} ${monthNames[d.getMonth()]}, ${d.getFullYear()}, ${h12}:${m} ${ampm}`;
};
const fmtDateTime = iso => {
  if (!iso) return '';
  const d = new Date(iso);
  const h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${d.getDate()} ${monthNames[d.getMonth()]}, ${d.getFullYear()}, ${h12}:${m}:${s} ${ampm}`;
};
// A length of time in words: "less than a minute", "12 min", "1 h 51 min", "3 days", "2 weeks".
const fmtSpan = ms => {
  const min = Math.round(Math.abs(ms) / 60000);
  if (min < 1) return 'less than a minute';
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  const days = Math.round(min / (24 * 60));
  return days < 14 ? `${days} day${days !== 1 ? 's' : ''}` : `${Math.round(days / 7)} weeks`;
};
// How long ago a time was: "just now", "2 h 5 min ago", "yesterday", "6 days ago", "3 weeks
// ago". From half a day on it counts the days of the calendar, the way "the 20th, and today
// is the 26th" is read, not the hours that passed.
const fmtAgo = (iso, now = new Date()) => {
  const then = new Date(iso), passed = now - then;
  const dayNo = d => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
  const days = dayNo(now) - dayNo(then);
  if (passed < 60000) return 'just now';
  if (days < 1 || passed < 12 * 3600e3) return `${fmtSpan(passed)} ago`;
  if (days === 1) return 'yesterday';
  return days < 14 ? `${days} days ago` : `${Math.round(days / 7)} weeks ago`;
};

// ------------------------------------------------------------------ views
// A view is a set of pages over the same accounts. Felipe's pages are in this file; hernan.js,
// haroldo.js and builder.js add theirs with registerLayout(), and main.js makes Main view out
// of pages of the first three. A page is
// { key, title, heading, sub, icon, render, count, countClass, search, mine }: `mine` marks the
// pages whose clicks this file handles, `search` the ones that use the search box in the top bar,
// `countClass` answers a class for the number next to the page's name, and `heading` is the
// title at the top of the page when it is not the name in the menu. A view may also
// draw the top and the foot of the sidebar itself: its `chrome` is { brand(), foot() }, each
// answering the HTML of that part (see drawOwnChrome). The selected view is on <html> as
// data-layout, for the views that have their own look.
const ICONS = {
  buckets: '<path d="M4 5h16M4 12h10M4 19h6"/>',
  book: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4zM5 17a3 3 0 0 1 3-3h11"/>',
  warn: '<path d="M12 8v5M12 16.5v.5M10.3 4.2 2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/>',
  notes: '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  api: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
  today: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3.5V7M16 3.5V7M9 15l2 2 4-4"/>',
  overview: '<rect x="3.5" y="3.5" width="7" height="9" rx="2"/><rect x="13.5" y="3.5" width="7" height="5" rx="2"/><rect x="13.5" y="11.5" width="7" height="9" rx="2"/><rect x="3.5" y="15.5" width="7" height="5" rx="2"/>',
  accounts: '<path d="M4 20V5.5A1.5 1.5 0 0 1 5.5 4h8A1.5 1.5 0 0 1 15 5.5V20M15 9h3.5A1.5 1.5 0 0 1 20 10.5V20M3 20h18M8 8h3M8 12h3M8 16h3"/>',
  convert: '<path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5M4 20v-4.5h4.5"/>',
  tasks: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M3.5 6l1.2 1.2L6.8 5M3.5 12l1.2 1.2L6.8 11M3.5 18l1.2 1.2L6.8 17"/>',
  guide: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z"/>',
  table: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9 9.5v10"/>',
};
const LAYOUTS = {};    // key -> { label, pages, saved }
const layoutKeys = []; // in the order they were added
function registerLayout(key, def) {
  if (!LAYOUTS[key]) layoutKeys.push(key);
  LAYOUTS[key] = def;
}
function unregisterLayout(key) {
  delete LAYOUTS[key];
  const i = layoutKeys.indexOf(key);
  if (i >= 0) layoutKeys.splice(i, 1);
}
// Pages every view has, listed under its own.
const SHARED_PAGES = [
  { key: 'activity', title: 'Activity', sub: 'Every change made through the app or the API.', icon: ICONS.activity, render: () => renderActivity(), mine: true },
  { key: 'api', title: 'API', sub: 'Everything this app does goes through these endpoints. Use them from scripts or other tools.', icon: ICONS.api, render: () => renderApi(), mine: true },
];
// The button on Felipe's account tables that brings data in: from Salesforce with the sf
// command, or through the AI assistant (book.js). The other views have their own.
const updateAction = () => '<button type="button" class="btn" id="update-data">Update data</button>';
registerLayout('felipe', {
  label: 'Felipe view',
  pages: [
    { key: 'buckets', title: 'Buckets', sub: 'Active accounts sorted into the priority waterfall. Pick a bucket to work it, or add your own.', icon: ICONS.buckets, render: () => renderAccountsView(), search: true, mine: true, actions: updateAction },
    { key: 'book', title: 'Book of business', sub: 'Every account assigned to you, including inactive ones.', icon: ICONS.book, render: () => renderAccountsView(), search: true, mine: true, actions: updateAction },
    { key: 'noar', title: 'No autorenew', sub: 'Active accounts with AutoRenew off and a renewal due in under 90 days, whatever their ARR.', icon: ICONS.warn, render: () => renderAccountsView(), search: true, mine: true, actions: updateAction, count: () => (state.summary ? state.summary.noAutorenewUnder90.count : 0) },
    { key: 'notes', title: 'Notes log', sub: 'Every saved note in one place, newest first.', icon: ICONS.notes, render: () => renderNotes(), mine: true, count: () => (state.summary ? state.summary.notesAdded : 0) },
  ],
});
const pagesOf = key => [...LAYOUTS[key].pages, ...SHARED_PAGES];
const currentPage = () => pagesOf(state.layout).find(p => p.key === state.view) || LAYOUTS[state.layout].pages[0];
// True on Felipe's three account tables, which reload one table page instead of redrawing.
// Main view (main.js) shows the same three pages.
const onAccountsTable = () => ['felipe', 'main'].includes(state.layout) && ['buckets', 'book', 'noar', 'radar'].includes(state.view);
// On Main view the columns of the account tables are chosen with the Columns button, and a
// filter with a `col` shows only while that column does. `main` filters are Main view's own;
// `param` turns a choice into the query parameter where the two differ.
const FILTERS = [
  { key: 'accountOwner', label: 'Account Owner', options: m => m.accountOwners }, // the Account cell names the owner
  { key: 'bucket', label: 'Bucket', col: 'bucket', main: true, options: () => state.summary.buckets.map(b => b.name),
    param: v => ['bucketId', (state.summary.buckets.find(b => b.name === v) || {}).id], only: () => state.view !== 'buckets' },
  { key: 'termType', label: 'Term type', col: 'termType', main: true, options: m => m.termTypes },
  { key: 'renewalManager', label: 'Renewal manager', col: 'renewalManager', options: m => m.renewalManagers },
  { key: 'autorenew', label: 'AutoRenew', col: 'autorenew', options: () => ['Yes', 'No'] },
  { key: 'renewalStatus', label: 'Status', col: 'renewalStatus', main: true, options: m => m.renewalStatuses },
  { key: 'fiscalQuarter', label: 'Fiscal quarter', col: 'days', options: m => m.fiscalQuarters },
  { key: 'risk', label: 'Risk flag', col: 'risk', options: () => ['Yes', 'No', 'Unset'] },
  { key: 'cadence', label: 'Cadence', col: 'cadence', main: true, options: m => [...m.cadenceOptions, 'Unset'] },
  { key: 'hasNotes', label: 'Notes', col: 'notes', main: true, options: () => ['With notes', 'Without notes'], param: v => ['hasNotes', String(v === 'With notes')] },
  // Main view's Radar page: one of Hernan view's radar criteria (hernan.js) instead of any of
  // them. The server does not know them: loadTable asks Hernan's code for the matching
  // accounts and sends their ids.
  { key: 'radar', label: 'Criterion', options: () => HernanRadar.options(), only: () => state.view === 'radar' },
];
const PAGE = 50;
// The columns Main view starts with: the ones Felipe view always shows.
const DEFAULT_COLS = ['bucket', 'arr', 'days', 'autorenew', 'renewalStatus', 'ews', 'renewalManager', 'engagement', 'risk', 'cadence', 'notes'];
const savedCols = () => { try { return JSON.parse(localStorage.getItem('csm-main-cols')); } catch (e) { return null; } };
const colOn = id => (state.layout === 'main' ? state.cols : DEFAULT_COLS).includes(id);
const filterShown = f => (state.layout === 'main' ? !f.col || colOn(f.col) : !f.main) && (!f.only || f.only()) && !(state.view === 'noar' && f.key === 'autorenew');

// What Salesforce and sf reported for the last MTM comments save or refresh, per account.
function mtmStatusHtml(a) {
  const s = state.mtmStatus;
  return s && s.id === a.id ? `<pre class="sf-status${s.status === 'failed' ? ' bad' : ''}" id="mtm-status">${esc(s.lines.join('\n'))}</pre>` : '';
}
function showMtmStatus(a) {
  if (!a || !a.mtmSync) return;
  const m = a.mtmSync;
  state.mtmStatus = { id: a.id, status: m.status, lines: m.lines && m.lines.length ? m.lines : [m.message] };
  const wrap = $('#mtm-status-wrap');
  if (wrap && state.openId === a.id) wrap.innerHTML = mtmStatusHtml(a);
}

const state = {
  layout: 'felipe', view: 'buckets', routed: false, bookStale: true, drawerGuard: null,
  bucketId: null, bookStatus: 'active', q: '', filters: {}, cols: savedCols() || DEFAULT_COLS,
  sort: null, order: null, offset: 0, notes: [], meta: null, summary: null, openId: null, tableSeq: 0, mtmStatus: null,
  selected: new Set(), pageIds: new Set(),
  updates: null, // what GET /api/updates answered: when data last moved, and which way
};

// ------------------------------------------------------------------ API client
async function api(path, opts = {}) {
  const headers = { ...(opts.body ? { 'Content-Type': 'application/json' } : {}) };
  let key = '';
  try { key = localStorage.getItem('csm-api-key') || ''; } catch (e) {}
  if (key) headers['MiniCRM-X-Key'] = key;
  const res = await fetch('/api' + path, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (res.status === 401) {
    const entered = window.prompt('This server requires an API key:');
    if (entered) { try { localStorage.setItem('csm-api-key', entered.trim()); } catch (e) {} return api(path, opts); }
  }
  const wrote = res.ok && (opts.method || 'GET') !== 'GET';
  if (wrote) updatesSoon(); // a save may have gone to Salesforce: the "last update" line follows
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // status and data let a caller tell a conflict (409, with Salesforce's current values) from a failure.
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

let toastTimer;
function toast(msg, isError) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast' + (isError ? ' error' : '');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 5000 : 1800);
}
const fail = e => toast(e.message, true);

// ------------------------------------------------------------------ small renderers
function daysPill(a) {
  if (a.days === null) return '<span class="pill">Evergreen</span>';
  if (a.days < 0) return `<span class="pill red">${-a.days}d overdue</span>`;
  const cls = a.days < 30 ? 'red' : a.days < 60 ? 'orange' : a.days <= 120 ? 'amber' : '';
  return `<span class="pill ${cls}">${a.days}d</span>`;
}
function statusPill(s) {
  if (!s) return '<span class="muted">—</span>';
  const cls = { Red: 'red', Yellow: 'amber', Purple: 'purple', Green: 'green' }[s] || (/churn|downgrade/i.test(s) ? 'red' : '');
  return `<span class="pill ${cls}">${esc(s)}</span>`;
}
const bucketOf = id => (state.summary ? state.summary.buckets.find(b => b.id === id) : null);
const bucketPill = a => `<span class="pill dot" style="--c:${esc((bucketOf(a.bucketId) || {}).color || '')}">${esc(a.bucketName)}</span>`;
const arCell = v => (v === true ? '<span class="pill green">Yes</span>' : v === false ? '<span class="pill red">No</span>' : '<span class="muted">—</span>');
const riskCell = v => (v === 'Yes' ? '<span class="pill red">At risk</span>' : v === 'No' ? '<span class="pill green">OK</span>' : '<span class="muted">—</span>');
function touch(label, date, ago, fresh, stale) {
  if (!date) return `<span class="muted">${label} —</span>`;
  const style = ago <= fresh ? 'color:var(--accent-text)' : ago > stale ? 'color:var(--red)' : '';
  return `<span style="${style}">${label} ${ago}d ago</span>`;
}
const engagementCell = a => `<div>${touch('Email', a.lastEmail, a.lastEmailDaysAgo, 14, 45)}</div><div class="sub">${touch('Gong', a.lastGong, a.lastGongDaysAgo, 30, 90)}</div>`;

// ------------------------------------------------------------------ last updates
// Data moves three ways between Salesforce and MiniCRM, and a fourth kind of change moves
// nothing: a contract outcome a person records here, which stays here. MiniCRM keeps when each
// last happened: on every account (sfUpdatedAt, aiUpdatedAt, sfPushedAt, manualUpdatedAt) and
// for the book (GET /api/updates).
const UPDATE_KINDS = {
  sf: { who: 'Update data', pill: 'blue', dir: 'Salesforce → MiniCRM', how: 'MiniCRM read Salesforce itself with the sf command, from the Update data button. No AI.' },
  ai: { who: 'AI', pill: 'purple', dir: 'Salesforce → MiniCRM', how: 'Your AI assistant wrote what it read in Salesforce, Snowflake and Slack.' },
  push: { who: 'Human', pill: 'amber', dir: 'MiniCRM → Salesforce', how: 'A change you saved in MiniCRM was written to Salesforce.' },
  local: { who: 'Human', pill: 'amber', dir: 'MiniCRM only', how: 'A contract outcome you recorded in MiniCRM under Update Contract Info. It was not sent to Salesforce.' },
};
const kindTag = k => `<span class="pill ${UPDATE_KINDS[k].pill}" title="${esc(UPDATE_KINDS[k].how)}">${UPDATE_KINDS[k].who}</span>`;
const newestOf = list => list.filter(u => u && u.at).sort((x, y) => new Date(y.at) - new Date(x.at))[0] || null;
// A date and time without the year while it is this year's: "25 Nov, 11:20 PM".
const fmtShort = iso => (new Date(iso).getFullYear() === new Date().getFullYear() ? fmtStamp(iso).replace(/, \d{4},/, ',') : fmtStamp(iso));

// When a person last changed a renewal value of the account that stayed in MiniCRM: its
// manualUpdatedAt, unless that is the very change that was written to Salesforce (one save
// sets both dates, a moment apart). Same rule as sameSave in updates.go.
const keptHereAt = a => (a.manualUpdatedAt && !(a.sfPushedAt && Math.abs(new Date(a.sfPushedAt) - new Date(a.manualUpdatedAt)) < 2000) ? a.manualUpdatedAt : null);
// The four dates one account keeps. `none` is what to say where there is no date.
const accountUpdates = a => [
  { kind: 'sf', at: a.sfUpdatedAt }, { kind: 'ai', at: a.aiUpdatedAt }, { kind: 'push', at: a.sfPushedAt, what: a.sfPushedWhat },
  // With no date of its own while the account has a change by hand, that change is the one above it, sent to Salesforce.
  { kind: 'local', at: keptHereAt(a), what: 'Renewal value changed by hand, not sent to Salesforce', none: a.manualUpdatedAt ? 'none since' : 'never' },
];
// The newest of them in one line: who, which way and when. It sits under the account's name.
function lastUpdateLine(a) {
  const u = newestOf(accountUpdates(a));
  if (!u) return '<span class="muted">Last update: none yet</span>';
  return `<span class="muted">Last update</span> ${kindTag(u.kind)} ${UPDATE_KINDS[u.kind].dir} · <time datetime="${esc(u.at)}">${fmtStamp(u.at)}</time>`;
}
// The "Last update" section of the account panel: a row for each kind, the newest in bold,
// then how the last renewal value changed by hand compares with the AI's last update.
function syncInfoHtml(a) {
  const cu = a.aiUpdatedAt, mu = a.manualUpdatedAt;
  // Which of the two came later, how long ago that was, and how long after the other one.
  // The older of the two dates is shown in red: the newer one may have replaced its values.
  let comparison = '';
  if (cu && mu) {
    const gap = fmtSpan(new Date(cu) - new Date(mu));
    comparison = new Date(cu) > new Date(mu)
      ? `Updated by the AI ${fmtAgo(cu)}, ${gap} after the last change by hand`
      : `Changed by hand ${fmtAgo(mu)}, ${gap} after the AI's last update`;
  }
  const older = cu && mu ? (new Date(cu) < new Date(mu) ? 'ai' : new Date(mu) < new Date(cu) ? 'hand' : '') : '';
  const isOlder = u => (u.kind === 'ai' ? older === 'ai' : older === 'hand' && u.at === mu);
  const list = accountUpdates(a), newest = newestOf(list);
  const row = u => `<tr${u === newest ? ' class="newest"' : ''}><td>${kindTag(u.kind)}</td>
      <td>${UPDATE_KINDS[u.kind].dir}${u.at && u.what ? `<div class="sub">${esc(u.what)}</div>` : ''}</td>
      <td class="when"${u.at && isOlder(u) ? ' style="color: var(--red)"' : ''}>${u.at ? `<time datetime="${esc(u.at)}">${fmtDateTime(u.at)}</time>` : `<span class="muted">${u.none || 'never'}</span>`}</td></tr>`;
  return `<h3 class="section-title">Last update</h3>
    <table class="upd-kinds"><tbody>${list.map(row).join('')}</tbody></table>
    <small class="muted upd-legend"><b>Update data</b> is the button at the top of this panel. <b>AI</b> is your AI assistant. <b>Human</b> is a change you saved here: one that was written to Salesforce, or a renewal value that stays in MiniCRM only. The newest of the four is in bold, and is the one shown under the account's name.</small>
    ${comparison ? `<div class="field comparison">${comparison}</div>` : ''}`;
}

// What GET /api/updates answered, as a flat list: for the Update data button and for the AI,
// the last update of the whole book and the last one of a single account when that came
// later; for a person, the last change written to Salesforce and the last one kept here.
function updateMarks() {
  const u = state.updates;
  if (!u) return [];
  const m = (kind, scope, x) => (x ? { kind, scope, ...x } : null);
  return [m('sf', 'book', u.fromSalesforce.book), m('sf', 'one', u.fromSalesforce.one), m('ai', 'book', u.fromAI.book),
    m('ai', 'one', u.fromAI.one), m('push', 'one', u.toSalesforce), m('local', 'one', u.inMiniCRM)].filter(Boolean);
}
// The line under the page title: the last update of the whole book, then whatever touched a
// single account after it. A click opens every date.
function renderLastUpdates() {
  const el = $('#last-updates'), u = state.updates;
  drawOwnChrome(); // a view that draws the sidebar's foot itself may show these dates there
  el.hidden = !u;
  if (!u) return;
  const marks = updateMarks(), book = newestOf(marks.filter(x => x.scope === 'book')), last = newestOf(marks);
  const entry = (x, where) => `<span class="lu">${kindTag(x.kind)} ${UPDATE_KINDS[x.kind].dir} · ${where} · <time datetime="${esc(x.at)}">${fmtShort(x.at)}</time></span>`;
  el.innerHTML = `<span class="lu-k">Last update</span>${
    book ? entry(book, 'whole book') : `<span class="lu muted">${last ? 'whole book: none recorded' : 'none yet'}</span>`}${
    last && last !== book ? entry(last, esc(last.account || 'one account')) : ''}`;
}
function openLastUpdates() {
  const u = state.updates;
  if (!u) return;
  const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const cell = (x, none) => {
    if (!x) return `<span class="muted">${none}</span>`;
    const acct = x.accountId ? `<button type="button" class="link-btn" data-lu-acct="${x.accountId}">${esc(x.account)}</button>` : esc(x.account || '');
    const more = [x.accounts ? n(x.accounts, 'account') : '', x.failed ? `${n(x.failed, 'part')} could not be read` : '', acct, esc(x.what || '')].filter(Boolean).join(' · ');
    return `<time datetime="${esc(x.at)}">${fmtDateTime(x.at)}</time>${more ? `<div class="sub">${more}</div>` : ''}`;
  };
  const row = (kind, book, one) => `<tr><td>${kindTag(kind)}<div class="sub">${UPDATE_KINDS[kind].dir}</div></td><td>${book}</td><td>${one}</td></tr>`;
  const both = k => [cell(k.book, 'None recorded'), cell(k.one, k.book ? 'None since' : 'Never')];
  const single = '<span class="muted">One change at a time</span>';
  Book.openModal(`${Book.modalHead('Last updates', 'When your data last changed, who did it, and which way it moved between Salesforce and MiniCRM.')}
    <table class="upd-kinds wide"><thead><tr><th scope="col">Who · which way</th><th scope="col">Whole book</th><th scope="col">Last single account</th></tr></thead><tbody>
      ${row('sf', ...both(u.fromSalesforce))}
      ${row('ai', ...both(u.fromAI))}
      ${row('push', single, cell(u.toSalesforce, 'Never'))}
      ${row('local', single, cell(u.inMiniCRM, 'Never'))}
    </tbody></table>
    <ul class="upd-list">${Object.values(UPDATE_KINDS).map(k => `<li><b>${k.who} · ${k.dir}</b>: ${esc(k.how)}</li>`).join('')}</ul>
    <p class="muted upd-as">A single account is listed for Update data and for the AI only when it was updated after the whole book. Every account keeps these four dates of its own: open an account to see them, and to update it alone.</p>
    <div class="modal-foot"><button class="btn secondary" type="button" data-modal-close>Close</button><button class="btn" type="button" id="lu-update">Update data</button></div>`);
}
$('#last-updates').addEventListener('click', openLastUpdates);
$('#modal').addEventListener('click', e => {
  const acct = e.target.closest('[data-lu-acct]');
  if (acct) { Book.closeModal(); return openDrawer(acct.dataset.luAcct); }
  if (e.target.closest('#lu-update')) Book.openUpdateRequest();
});

// Reads the dates again. A change sent to Salesforce also moves its account's own date, so
// that is carried to the copies of the account held here without loading them again.
async function refreshUpdates() {
  state.updates = await api('/updates');
  renderLastUpdates();
  const p = state.updates.toSalesforce;
  if (!p || !p.accountId) return;
  for (const acc of [window.Book && Book.account(p.accountId), state.account && state.account.id === p.accountId ? state.account : null]) {
    if (acc && (!acc.sfPushedAt || new Date(acc.sfPushedAt) < new Date(p.at))) { acc.sfPushedAt = p.at; acc.sfPushedWhat = p.what || ''; }
  }
}
let updatesTimer;
function updatesSoon() {
  clearTimeout(updatesTimer);
  updatesTimer = setTimeout(() => refreshUpdates().catch(() => {}), 250);
}

// ------------------------------------------------------------------ shell
// The view selector, and the pages of the selected view with their counts.
function renderNav() {
  const link = p => {
    const on = p.key === state.view, n = p.count ? p.count() : 0, cls = p.countClass ? p.countClass() : '';
    return `<a href="#/${esc(state.layout)}/${p.key}" class="${on ? 'active' : ''}"${on ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24">${p.icon}</svg>${esc(p.title)}<span class="nav-count${cls ? ' ' + esc(cls) : ''}">${n || ''}</span></a>`;
  };
  $('#nav').innerHTML = LAYOUTS[state.layout].pages.map(link).join('') + '<div class="nav-sep" role="separator"></div>' + SHARED_PAGES.map(link).join('')
    + (LAYOUTS[state.layout].navExtra ? LAYOUTS[state.layout].navExtra() : ''); // buttons a view adds under its pages
  const opt = k => `<option value="${esc(k)}"${k === state.layout ? ' selected' : ''}>${esc(LAYOUTS[k].label)}</option>`;
  const saved = layoutKeys.filter(k => LAYOUTS[k].saved);
  $('#layout-select').innerHTML = layoutKeys.filter(k => !LAYOUTS[k].saved).map(opt).join('')
    + (saved.length ? `<optgroup label="Saved views">${saved.map(opt).join('')}</optgroup>` : '')
    + (typeof window.startNewView === 'function' ? '<option value="+new">New view…</option>' : '');
  drawOwnChrome();
}
// The parts of the sidebar a view draws itself (its `chrome`): the heading and the foot. The
// default heading and the default buttons of the foot are hidden while such a view is
// selected. A part is written again only when its HTML changed, so a button in it keeps
// the focus.
const ownChrome = { brand: '', foot: '' };
function drawOwnChrome() {
  const own = LAYOUTS[state.layout].chrome || {};
  for (const part of ['brand', 'foot']) {
    const el = $(`#${part}-own`), html = own[part] ? own[part]() : '';
    el.hidden = !own[part];
    if (ownChrome[part] !== html) { ownChrome[part] = html; el.innerHTML = html; }
  }
  $('#brand').hidden = !!own.brand;
  $('#sidebar-foot').classList.toggle('own', !!own.foot);
}

function setChrome() {
  const page = currentPage();
  $('#view-title').textContent = page.heading || page.title;
  $('#view-sub').textContent = typeof page.sub === 'function' ? page.sub() : page.sub;
  renderNav();
  $('#page-actions').innerHTML = page.actions ? page.actions() : ''; // the page's own buttons, next to the title
  $('.search').style.display = page.search ? '' : 'none';
  const m = state.meta;
  if (m) { $('#app-version').textContent = `MiniCRM ${m.version === 'dev' ? 'dev' : 'v' + m.version}`; checkForUpdates(m.version); }
}

async function refreshSummary() {
  [state.meta, state.summary, state.updates] = await Promise.all([api('/meta'), api('/summary'), api('/updates').catch(() => null)]);
  if (!bucketOf(state.bucketId)) state.bucketId = state.summary.buckets[0].id; // the selected bucket may have been deleted
  state.bookStale = true; // whatever led here may have changed accounts the other views hold
  setChrome();
  renderLastUpdates();
}

function kpisHtml() {
  const s = state.summary;
  const k = (label, value, cls = '') => `<div class="kpi"><div class="kpi-label">${label}</div><div class="kpi-value ${cls}">${value}</div></div>`;
  return `<div class="kpis">
    ${k('Active accounts', s.active.toLocaleString())}
    ${k('Active ARR', moneyShort(s.activeArr))}
    ${k('Flagged at risk', s.flaggedAtRisk, s.flaggedAtRisk ? 'red' : '')}
    ${k('Cadence set', s.cadenceSet)}
    ${k('Accounts with notes', s.notesAdded)}
    ${k('Inactive', s.inactive)}
  </div>`;
}

function bucketsHtml() {
  const buckets = state.summary.buckets;
  const empty = buckets.every(b => b.system) ? `<div class="panel banner">
      <div><b>No buckets with conditions yet.</b> Until you add some, every account with a term end date sits in ${esc(buckets[0].name)}.</div>
      <div class="banner-actions"><button type="button" class="btn" id="add-defaults">Add the standard six</button>
        <button type="button" class="btn secondary" id="add-bucket">Add my own bucket</button></div></div>` : '';
  return `<div class="buckets-wrap">${empty}<div class="buckets">${buckets.map(b => `
    <button type="button" class="bucket ${b.id === state.bucketId ? 'active' : ''}" style="--c:${esc(b.color)}" data-bucket="${b.id}">
      <div class="bucket-name">${esc(b.name)}</div>
      <div class="bucket-count">${b.count}</div>
      <div class="bucket-arr">${moneyShort(b.arr)} ARR</div>
      <div class="bucket-cond">${esc(b.rule)}</div>
    </button>`).join('')}
    <button type="button" class="bucket add" id="add-bucket-card"><span>+</span> Add bucket</button></div></div>`;
}

function toolbarHtml() {
  const m = state.meta;
  const selects = FILTERS.filter(filterShown).map(f => {
    const cur = state.filters[f.key] || '';
    return `<select data-filter="${f.key}" class="${cur ? 'on' : ''}" aria-label="${f.label}">
      <option value="">${f.label}: all</option>
      ${f.options(m).map(o => `<option value="${esc(o)}" ${o === cur ? 'selected' : ''}>${esc(o)}</option>`).join('')}
    </select>`;
  }).join('');
  const seg = state.view !== 'book' ? '' : `<div class="seg" id="book-seg">${['active', 'inactive', 'all'].map(s =>
    `<button type="button" data-status="${s}" class="${state.bookStatus === s ? 'active' : ''}">${s[0].toUpperCase() + s.slice(1)}</button>`).join('')}</div>`;
  const any = Object.values(state.filters).some(Boolean) || state.q;
  return `<div class="toolbar">${state.layout === 'main' ? colPickerHtml() : ''}${seg}${selects}${any ? '<button type="button" class="link-btn" id="clear-filters">Clear filters</button>' : ''}
    <span class="spacer"></span><span class="count" id="table-count"></span></div>`;
}

// The Columns button of Main view: a tick shows the column, and with it its filter.
function colPickerHtml() {
  const boxes = columns(true).filter(c => c.id).map(c => `<label><input type="checkbox" data-col="${c.id}" ${colOn(c.id) ? 'checked' : ''}> ${c.label}</label>`).join('');
  return `<details class="col-picker"><summary class="btn secondary">Columns</summary><div class="col-menu">${boxes}</div></details>`;
}

function bulkBarHtml() {
  if (!state.selected.size) return '';
  return `<div class="bulk-bar">
    <span class="bulk-count">${state.selected.size} selected</span>
    <select data-bulk="risk" aria-label="Set the risk flag of the selected accounts"><option value="">Set risk…</option><option value="Yes">At risk</option><option value="No">Not at risk</option><option value="none">Not set</option></select>
    <select data-bulk="cadence" aria-label="Set the cadence of the selected accounts"><option value="">Set cadence…</option>${state.meta.cadenceOptions.map(o => `<option>${esc(o)}</option>`).join('')}<option value="none">Not set</option></select>
    <button type="button" class="link-btn bulk-action" data-bulk-clear>Clear selection</button>
  </div>`;
}

// ------------------------------------------------------------------ account table
// Every column an account table can show. `id` marks one that Main view can show or hide;
// `all` lists them whatever is chosen (for the Columns button).
function columns(all) {
  const dash = '<span class="muted">—</span>';
  const opp = a => Book.primaryRenewal(a);
  const openTasks = a => Book.data.tasks.filter(t => t.salesforce && t.accountId === a.id && ['Not Started', 'In Progress', 'Waiting on someone else'].includes(t.status)).length;
  return [
    { key: null, select: true, label: 'Select', cell: a => `<input type="checkbox" data-row-id="${a.id}" ${state.selected.has(a.id) ? 'checked' : ''}>` },
    { key: 'name', label: 'Account', cell: a => `<div class="acct" title="${esc(a.name)}">${esc(a.name)}</div><div class="sub">${a.status === 'Inactive' ? esc(a.inactiveReason || 'Inactive') : esc(a.accountOwner || 'No owner')}</div>` },
    // Radar page only: Hernan view's radar signals and the AI's line (hernan.js). Worked out in the browser, so no sorting.
    { key: null, label: 'Why', radar: true, only: () => state.view === 'radar', cell: a => HernanRadar.why(a.id) || dash },
    { id: 'accountOwner', key: 'accountOwner', label: 'Account owner', cell: a => (a.accountOwner ? esc(a.accountOwner) : dash) },
    { id: 'bucket', key: 'bucket', label: 'Bucket', cell: bucketPill, off: () => state.view === 'buckets' },
    { id: 'arr', key: 'arr', label: 'ARR', right: true, cell: a => `<span class="num">${money(a.arr)}</span>` },
    { id: 'days', key: 'days', label: 'Renewal', cell: a => `${daysPill(a)}<div class="sub">${a.termEnd ? fmtDate(a.termEnd) + ' · ' + esc(a.fiscalQuarter) : 'No term end'}</div>` },
    { id: 'termType', key: 'termType', label: 'Term type', cell: a => { const p = opp(a); return p && p.termType ? esc(p.termType) : dash; } },
    { id: 'autorenew', key: 'autorenew', label: 'AutoRenew', cell: a => arCell(a.autorenew) },
    { id: 'renewalStatus', key: 'renewalStatus', label: 'Status', cell: a => statusPill(a.renewalStatus) },
    // The primary renewal's Worst Case forecast in Salesforce: a negative number is a loss.
    { id: 'worstCase', key: 'worstCase', label: 'Worst case', right: true, cell: a => { const w = (opp(a) || {}).riskWorst; return w == null ? dash : `<span class="num${w < 0 ? ' neg' : ''}">${w < 0 ? '−' : ''}${money(Math.abs(w))}</span>`; } },
    { id: 'ews', key: 'ews', label: 'EWS', right: true, cell: a => (a.ews != null ? `<span class="num">${esc(a.ews)}</span>` : dash) },
    { id: 'activeSubdomains', key: 'activeSubdomains', label: 'Active subdomains', right: true, cell: a => (a.activeSubdomains != null ? `<span class="num">${esc(a.activeSubdomains)}</span>` : dash) },
    { id: 'renewalManager', key: 'renewalManager', label: 'Renewal manager', cell: a => (a.renewalManager ? esc(a.renewalManager) : dash) },
    { id: 'engagement', key: 'engagement', label: 'Last touch', cell: engagementCell },
    { id: 'nextFollowup', key: 'nextFollowup', label: 'Follow-up', cell: a => (!a.nextFollowup ? dash : a.nextFollowup < state.meta.today ? `<span class="pill red">${fmtDate(a.nextFollowup)}</span>` : fmtDate(a.nextFollowup)) },
    // Your open Salesforce tasks on the account. The server does not sort by it.
    { id: 'openTasks', key: null, label: 'Open tasks', right: true, book: true, cell: a => `<span class="num">${openTasks(a) || dash}</span>` },
    { id: 'risk', key: 'risk', label: 'Risk', cell: a => riskCell(a.risk) },
    { id: 'cadence', key: 'cadence', label: 'Cadence', cell: a => (a.cadence ? `<span class="pill blue">${esc(a.cadence)}</span>` : dash) },
    { id: 'notes', key: null, label: 'Notes', cell: a => (a.noteCount ? `<div class="note-preview" title="${esc(a.extra_notes[0].text)}">${esc(a.extra_notes[0].text)}</div>${a.noteCount > 1 ? `<div class="sub">${a.noteCount} notes</div>` : ''}` : dash) },
  ].filter(c => (c.id ? all || (colOn(c.id) && !(c.off && c.off())) : !c.only || c.only()));
}

// "See every account on radar" on Main view's Today: the Radar page with no filter set.
window.showMainRadar = () => {
  Object.assign(state, { filters: {}, q: '' });
  $('#search').value = '';
  location.hash = '#/main/radar';
};

function tableQuery() {
  const p = new URLSearchParams();
  if (state.view === 'buckets') { p.set('status', 'active'); p.set('bucketId', state.bucketId); }
  if (state.view === 'book') p.set('status', state.bookStatus);
  if (state.view === 'radar') p.set('status', 'active');
  if (state.view === 'noar') { p.set('status', 'active'); p.set('autorenew', 'no'); p.set('maxDays', '89'); }
  for (const [k, v] of Object.entries(state.filters)) {
    const f = FILTERS.find(x => x.key === k);
    if (!v || k === 'radar' || (f && (f.main && state.layout !== 'main' || f.only && !f.only()))) continue;
    p.set(...(f && f.param ? f.param(v) : [k, v.toLowerCase()]));
  }
  if (state.q) p.set('q', state.q);
  const defaultSort = state.view === 'noar' || state.view === 'buckets' && (bucketOf(state.bucketId) || {}).autorenew === 'no' ? ['days', 'asc'] : ['arr', 'desc'];
  p.set('sort', state.sort || defaultSort[0]);
  p.set('order', state.order || defaultSort[1]);
  p.set('limit', PAGE);
  p.set('offset', state.offset);
  return p;
}

async function loadTable() {
  const host = $('#table-host');
  if (!host) return;
  const seq = ++state.tableSeq;
  const p = tableQuery();
  let data, radarOrder = false;
  try {
    if (state.view === 'radar') {
      const ids = await HernanRadar.ids(state.filters.radar || HernanRadar.any); // in the order of Hernan view's radar list
      if (seq !== state.tableSeq) return;
      renderNav(); // the number next to Radar is known now
      p.set('id', ids.join(',') || '0'); // id 0 is no account: a radar choice that nothing matches gives an empty table
      loadQuarterChart(p, seq); // after the radar ids, so the bars follow that filter too
      radarOrder = !state.sort; // until a column header is clicked
      if (radarOrder) {
        // The server cannot sort by radar priority, so the whole list is read and ordered here.
        // shortcut: only the 1,000 largest by ARR are ordered, page through the server if a radar list ever grows past that
        p.set('limit', 1000); p.set('offset', 0);
        data = await api('/accounts?' + p);
        const rank = new Map(ids.map((id, i) => [id, i]));
        data.items.sort((x, y) => rank.get(x.id) - rank.get(y.id));
        data.items = data.items.slice(state.offset, state.offset + PAGE);
        data.offset = state.offset;
      }
    } else loadQuarterChart(p, seq);
    if (!data) data = await api('/accounts?' + p);
  } catch (e) { return fail(e); }
  if (seq !== state.tableSeq || !host.isConnected) return; // a newer request superseded this one
  const cols = columns();
  if (cols.some(c => c.book)) { // a column counted from the tasks, which only the whole book holds
    try { await Book.ensure(); } catch (e) { return fail(e); }
    if (seq !== state.tableSeq || !host.isConnected) return;
  }
  if (cols.some(c => c.radar)) {
    try { await HernanRadar.ready(); } catch (e) { return fail(e); }
    if (seq !== state.tableSeq || !host.isConnected) return;
  }
  const sortKey = radarOrder ? null : p.get('sort'), dir = p.get('order');
  $('#table-count').textContent = `${data.total.toLocaleString()} account${data.total === 1 ? '' : 's'} · ${money(data.totalArr)} ARR`;
  if (!data.total) {
    host.innerHTML = '<div class="empty">No accounts match these filters.</div>';
    return;
  }
  state.pageIds = new Set(data.items.map(a => a.id));
  const head = cols.map(c => {
    if (c.select) {
      const allSelected = data.items.length && data.items.every(a => state.selected.has(a.id));
      return `<th><input type="checkbox" data-select-all ${allSelected ? 'checked' : ''} aria-label="Select all on this page"></th>`;
    }
    const sorted = c.key === sortKey;
    const ariaDir = dir === 'desc' ? 'descending' : 'ascending';
    const ariaSort = sorted ? ` aria-sort="${ariaDir}"` : '';
    const arrow = sorted ? `<span class="arrow" aria-hidden="true">${dir === 'desc' ? '↓' : '↑'}</span>` : '';
    if (c.key) {
      return `<th scope="col" class="${c.right ? 'r' : ''}" data-sort="${c.key}"${ariaSort}>
        <button type="button">${c.label}${arrow}</button>
      </th>`;
    }
    return `<th class="${c.right ? 'r' : ''}">${c.label}</th>`;
  }).join('');
  const body = data.items.map(a => `<tr data-id="${a.id}" class="${a.id === state.openId ? 'selected' : ''}">${cols.map(c => `<td data-label="${esc(c.label)}" class="${c.select ? 'sel' : ''} ${c.right ? 'r' : ''}">${c.cell(a)}</td>`).join('')}</tr>`).join('');
  const from = data.offset + 1, to = data.offset + data.items.length;
  const captions = { buckets: 'Active accounts sorted into priority buckets', book: 'Book of business — every account including inactive ones', noar: 'No autorenew — active accounts renewing in under 90 days', radar: 'Radar — active accounts that meet a radar criterion' };
  host.innerHTML = `<div class="table-wrap" role="region" aria-labelledby="table-caption-${state.view}" tabindex="0"><table><caption id="table-caption-${state.view}" class="visually-hidden">${captions[state.view] || 'Accounts'}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
    <div class="pager"><span>${from}–${to} of ${data.total.toLocaleString()}</span>
      <button type="button" id="prev" ${data.offset ? '' : 'disabled'}>Previous</button>
      <button type="button" id="next" ${to < data.total ? '' : 'disabled'}>Next</button></div>`;
}

// Main view's Book of business only: the ARR of the accounts in the table by the fiscal quarter of their term
// end, above the table. A bar sets the table's Fiscal quarter filter, so the bars follow every
// filter but that one, and a bar counts the accounts the table lists once it is clicked.
const quarterChartHtml = () => (state.layout === 'main' && state.view === 'book'
  ? '<div class="panel fq-panel"><h2>ARR by renewal fiscal quarter (click to filter)</h2><div class="ha-bars" id="fq-bars"></div></div>' : '');
async function loadQuarterChart(query, seq) {
  const host = $('#fq-bars');
  if (!host) return;
  const p = new URLSearchParams(query), by = new Map();
  ['fiscalQuarter', 'sort', 'order'].forEach(k => p.delete(k));
  p.set('limit', 1000); // the most the API gives at once
  try {
    for (let offset = 0, total = 1; offset < total; offset += 1000) {
      p.set('offset', offset);
      const data = await api('/accounts?' + p);
      total = data.total;
      data.items.filter(a => a.fiscalQuarter).forEach(a => {
        const o = by.get(a.fiscalQuarter) || { arr: 0, n: 0 };
        o.arr += a.arr || 0; o.n++;
        by.set(a.fiscalQuarter, o);
      });
    }
  } catch (e) { return fail(e); }
  if (seq !== state.tableSeq || !host.isConnected) return; // a newer request superseded this one
  const labels = [...by.keys()].sort(), max = Math.max(1, ...labels.map(q => by.get(q).arr)); // FY2027 Q4: the names sort by time
  const now = Book.fiscalQ(Book.today()).label, cur = state.filters.fiscalQuarter || '';
  host.innerHTML = labels.map(q => {
    const b = by.get(q);
    return `<button type="button" class="ha-bar ${q === now ? 'now' : ''} ${q === cur ? 'sel' : ''}" data-fq="${esc(q)}" title="${esc(q)}: ${money(b.arr)} · ${b.n} account${b.n === 1 ? '' : 's'}" aria-pressed="${q === cur}">
      <span class="val">${moneyShort(b.arr)}</span><span class="fill" style="height:${Math.max(2, b.arr / max * 105)}px"></span><span class="lab">${esc(q)} · ${b.n}</span></button>`;
  }).join('') || '<div class="ha-empty">No renewals match these filters</div>';
}

// ------------------------------------------------------------------ views
function renderAccountsView() {
  const s = state.summary;
  const bucket = bucketOf(state.bucketId);
  const top = state.view === 'buckets' ? kpisHtml() + bucketsHtml() : state.view === 'book' ? kpisHtml() : '';
  const rule = state.view === 'buckets' ? `<div class="rule" style="--c:${esc(bucket.color)}">
      <div class="rule-head">
        <span class="rule-badge">${esc(bucket.name)}</span>
        <span class="chips">${bucket.conditions.map(c => `<span class="chip">${esc(c)}</span>`).join('')}</span>
        <button type="button" class="link-btn" data-edit-bucket="${bucket.id}">Edit bucket</button>
      </div>
      <div class="rule-desc">${esc(bucket.description)}</div>
    </div>` : '';
  $('#content').innerHTML = `${top}${quarterChartHtml()}<div class="panel">${bulkBarHtml()}${toolbarHtml()}${rule}<div id="table-host"><div class="empty">Loading…</div></div></div>`;
  loadTable();
}

async function renderNotes() {
  const data = await api('/notes');
  if (!data.total) {
    $('#content').innerHTML = '<div class="panel"><div class="empty">No notes yet. Open any account and add one — it shows up here and stays with the account even when its bucket changes.</div></div>';
    return;
  }
  let lastDay = null;
  const rows = data.items.map(n => {
    const day = n.updatedAt ? new Date(n.updatedAt).toDateString() : 'Unknown date';
    const header = day !== lastDay ? `<div class="feed-day">${esc(day)}</div>` : '';
    lastDay = day;
    return `${header}<div class="feed-item" data-id="${n.accountId}">
      <div class="feed-title">${esc(n.name)} ${bucketPill(n)}</div>
      <div class="feed-time">${esc(n.accountOwner)}${n.accountOwner ? ' · ' : ''}${fmtStamp(n.updatedAt)}</div>
      <div class="feed-text">${esc(n.note)}</div></div>`;
  }).join('');
  $('#content').innerHTML = `<div class="panel feed">${rows}</div>`;
}

const FIELD_LABELS = { apiKey: 'API key', bucket: 'Bucket', risk: 'Risk flag', cadence: 'Cadence', notes: 'Notes', details: 'Details', mtmComments: 'MTM comments', mtmSync: 'Salesforce sync', renewalManager: 'Renewal manager', renewalManagerLink: 'Renewal manager link', contract: 'Contract update', arr: 'ARR', termEnd: 'Term end', autorenew: 'AutoRenew', accountOwner: 'Account Owner', accountLink: 'Account link', accountOwnerLink: 'Account Owner link', slackChannel: 'Slack channel', renewalStatus: 'Renewal status', ews: 'EWS', import: 'Import', asOfDate: 'Day-count date', created: 'Created', deleted: 'Deleted', name: 'Name', lastEmail: 'Last email', lastGong: 'Last Gong',
  opportunities: 'Open renewals', contact: 'Contact log', sfId: 'Salesforce Id', pdArr: 'PD ARR', country: 'Country', team: 'Team', activeSubdomains: 'Active subdomains', subdomain: 'Subdomain',
  ewsM1: 'EWS 1 month ago', ewsM3: 'EWS 3 months ago', ewsM6: 'EWS 6 months ago', ewsAsOf: 'EWS date', lastGongMine: 'My last Gong call', lastEngDate: 'Last engagement', lastEngType: 'Last engagement type', lastEngSubject: 'Last engagement subject',
  contactStatus: 'Contact status', lastContact: 'Last contact', lastChannel: 'Last channel', nextFollowup: 'Next follow-up', followupNote: 'Follow-up task', replyDismissed: 'Reply dismissed', adoption: 'Adoption', engagement: 'Engagement', recommendations: 'Recommendations',
  riskMostLikely: 'Risk, most likely', riskBest: 'Risk, best case', riskWorst: 'Risk, worst case', csgNotes: 'CSG notes', stage: 'Stage', closeDate: 'Close date', termType: 'Term type', type: 'Type', renewalRep: 'Renewal rep', renewalRepManager: 'Renewal rep manager', renewalAmount: 'Renewal amount', nextStep: 'Next step', nextStepDate: 'Next step date', currentStatus: 'Current status', currentStatusDate: 'Current status date' };
// "opportunity.csgNotes" is a field of one of the account's open renewals.
const fieldLabel = f => (f.startsWith('opportunity.') ? 'Renewal: ' + (FIELD_LABELS[f.slice(12)] || f.slice(12)) : FIELD_LABELS[f] || f);
async function renderActivity() {
  const data = await api('/activity?limit=200');
  if (!data.total) { $('#content').innerHTML = '<div class="panel"><div class="empty">Nothing has changed yet.</div></div>'; return; }
  const rows = data.items.map(e => `<div class="feed-item" ${e.accountId ? `data-id="${e.accountId}"` : ''}>
      <div class="feed-title">${esc(e.accountName || 'Workspace')} <span class="pill">${esc(fieldLabel(e.field))}</span></div>
      <div class="feed-time">${fmtDateTime(e.at)}</div>
      <div class="feed-text">${e.oldValue ? `<del>${esc(e.oldValue)}</del> → ` : ''}${esc(e.newValue ?? 'cleared')}</div></div>`).join('');
  $('#content').innerHTML = `<div class="panel feed">${rows}</div>`;
}

const localKey = () => { try { return localStorage.getItem('csm-api-key') || ''; } catch (e) { return ''; } };

// API keys: create (shown once), list and revoke. state.newKey is the key just created.
function keysPanelHtml(keys) {
  const k = state.newKey, o = location.origin, mine = localKey().slice(0, 10);
  const status = !keys.required
    ? 'No key is required right now, so any program on this computer can call the API. Creating the first key turns the requirement on for every call, including this page; this browser will remember the new key.'
    : keys.envKey ? 'A key is required on every API call. The server was also started with <code>MINICRM_APIKEY</code>, which always works.'
      : 'A key is required on every API call.';
  const created = k ? `<div class="key-new" role="status">
      <b>Copy this key now. It is not stored and will not be shown again.</b>
      <div class="key-row"><code id="key-value">${esc(k.key)}</code><button type="button" class="btn secondary" id="key-copy">Copy</button></div>
      <pre>export MINICRM_APIKEY="${esc(k.key)}"
curl -H "MiniCRM-X-Key: $MINICRM_APIKEY" ${o}/api/summary</pre></div>` : '';
  const list = keys.items.length ? keys.items.map(x => `<div class="key-item">
      <div><b>${esc(x.name)}</b>${x.prefix === mine ? ' <span class="pill green">used by this browser</span>' : ''}
        <div class="sub"><code>${esc(x.prefix)}…</code> · created ${fmtStamp(x.createdAt)}</div></div>
      <button type="button" class="link-btn danger" data-key-revoke="${x.id}" data-name="${esc(x.name)}" data-prefix="${esc(x.prefix)}">Revoke</button></div>`).join('')
    : '<small class="muted">No keys created yet.</small>';
  return `<div class="panel panel-pad" id="keys-panel">
      <h3>API keys</h3>
      <p>${status}</p>
      ${created}
      <div class="key-row"><input id="key-name" type="text" maxlength="100" placeholder="What is this key for? For example: my laptop scripts" aria-label="Name for the new key">
        <button type="button" class="btn" id="key-create">Create key</button></div>
      <div class="key-list">${list}</div>
      <small class="muted">Send a key in the <code>MiniCRM-X-Key</code> header. If every key is lost, run <code>./minicrm keys-reset</code> on the computer running the server.</small>
    </div>`;
}

async function renderApi() {
  const [data, keys] = await Promise.all([api(''), api('/keys')]);
  const o = location.origin;
  const s0 = state.summary.buckets[0].id;
  const rows = data.endpoints.map(e => `<div class="api-row"><span class="method ${e.method}">${e.method}</span><code>${esc(e.path)}</code><span>${esc(e.description)}</span></div>`).join('');
  $('#content').innerHTML = `<div class="stack">
    ${keysPanelHtml(keys)}
    <div class="panel api-list">${rows}</div>
    <div class="panel panel-pad"><h3>Using a key in the examples</h3>
      <p>Every example below sends the key from the <code>MINICRM_APIKEY</code> variable in your shell. Set it once per terminal. While no key is required, the header is ignored, so the examples work either way.</p>
      <pre>export MINICRM_APIKEY="paste-your-key-here"</pre></div>
    <div class="panel panel-pad"><h3>List accounts</h3>
      <p>Filters: <code>status</code>, <code>bucketId</code>, <code>id</code> (account ids, comma-separated), <code>accountOwner</code>, <code>renewalManager</code>, <code>autorenew</code>, <code>fiscalQuarter</code>, <code>risk</code>, <code>renewalStatus</code>, <code>cadence</code> (<code>unset</code> for none), <code>termType</code>, <code>minDays</code>/<code>maxDays</code>, <code>minArr</code>/<code>maxArr</code>, <code>hasNotes</code>, <code>q</code>. Plus <code>sort</code>, <code>order</code>, <code>limit</code>, <code>offset</code>.</p>
      <p>Buckets are referred to by their numeric <code>id</code>, which <code>GET /api/buckets</code> lists. Several ids can be comma-separated.</p>
      <pre>curl -H "MiniCRM-X-Key: $MINICRM_APIKEY" ${o}/api/buckets

curl -H "MiniCRM-X-Key: $MINICRM_APIKEY" "${o}/api/accounts?bucketId=${s0}&amp;sort=days&amp;limit=10"</pre></div>
    <div class="panel panel-pad"><h3>Flag an account, set its cadence and add a note</h3>
      <p>Your own tracking: <code>risk</code>, <code>cadence</code>, <code>extra_notes</code> (adds a note; the earlier name <code>notes</code> is still read), <code>mtmComments</code> and the contact tracking of Hernan view. These are the only account fields a request without the header <code>X-MiniCRM-Source: ai</code> may change. Every other field is filled in by an update, and a change to it without that header is refused with a <code>400</code>.</p>
      <pre>curl -X PATCH ${o}/api/accounts/1 \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" \\
  -d '{"risk": "Yes", "cadence": "Weekly", "extra_notes": "Champion left; exec sync booked."}'</pre></div>
    <div class="panel panel-pad"><h3>Set links, Slack channel and details</h3>
      <p><code>accountLink</code> (Salesforce), <code>accountOwnerLink</code> and <code>renewalManagerLink</code> (Slack) must be empty, a web address starting with <code>http://</code> or <code>https://</code>, or <code>[text](https://…)</code>, of which the address is kept. <code>slackChannel</code> is text; write it as <code>[#channel](https://…)</code> to get a link. <code>details</code> is one text box, replaced each time; web addresses and <code>[text](https://…)</code> in it show as links. Send <code>null</code> to clear any of them. A <code>name</code> written as <code>[Name](https://…)</code> sets the name and <code>accountLink</code> together.</p>
      <pre>curl -X PATCH ${o}/api/accounts/1 \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" -H "X-MiniCRM-Source: ai" \\
  -d '{"accountLink": "https://example.lightning.force.com/lightning/r/Account/001XX/view", "accountOwnerLink": "https://example.slack.com/team/U111", "renewalManager": "Sam Roe", "renewalManagerLink": "https://example.slack.com/team/U222", "slackChannel": "[#cust-acme](https://example.slack.com/archives/C123)", "details": "Exec sponsor: CTO."}'</pre></div>
    <div class="panel panel-pad"><h3>Fill an account from Salesforce</h3>
      <p>MiniCRM does not fetch account data from Salesforce itself; this is the mapping to use when copying values over. <code>termEnd</code> and <code>autorenew</code> come from the account's open renewal opportunity. When you send the open renewals themselves (next example), MiniCRM fills in both, and <code>renewalStatus</code>, from them.</p>
      <table class="map"><thead><tr><th>MiniCRM field</th><th>Salesforce object</th><th>Salesforce field</th></tr></thead><tbody>
        ${[['name', 'Account', 'Name'], ['accountLink', 'Account', 'https://example.lightning.force.com/lightning/r/<Account Id>/view'], ['ews', 'PD_Data__c (active subdomain)', 'subdomain_EWS__c'], ['renewalManager', 'Account', 'Renewal_Rep_Lookup__r.Name'], ['termEnd', 'Opportunity', 'Subscription_Term_End_Date__c'], ['lastEmail', 'Task (TaskSubtype = Email)', 'ActivityDate of the newest one'], ['lastGong', 'Gong__Gong_Call__c', 'Gong__Call_Start__c of the newest one'], ['autorenew', 'Opportunity', 'Subscription_Autorenew__c']]
    .map(([f, obj, sf]) => `<tr><td><code>${f}</code></td><td>${obj}</td><td><code>${esc(sf)}</code></td></tr>`).join('')}
      </tbody></table>
      <p><code>ews</code> is a number; the numeric text Salesforce returns, such as <code>"66"</code>, is accepted.</p>
      <pre>curl -X PATCH ${o}/api/accounts/1 \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" -H "X-MiniCRM-Source: ai" \\
  -d '{"termEnd": "2027-05-22", "autorenew": true, "ews": "66", "renewalManager": "Sam Roe", "accountLink": "https://example.lightning.force.com/lightning/r/001XXXXXXXXXXXXXXX/view"}'</pre></div>
    <div class="panel panel-pad"><h3>Send an account's open renewals</h3>
      <p><code>opportunities</code> is the account's whole list of open renewal opportunities: the ones stored here that are not in it are removed. Each one needs its Salesforce id as <code>sfId</code>. The account's <code>termEnd</code>, <code>autorenew</code> and <code>renewalStatus</code> then follow its primary renewal: the opportunity of type <code>Renewal</code> or <code>Renewal w/ Upsell</code> with the earliest <code>termEnd</code>.</p>
      <p>The header <code>X-MiniCRM-Source: ai</code> says the values were copied from Salesforce: the account's "last AI update" time is set and nothing is sent back. Without it, a change to an opportunity's risk amounts, renewal status, CSG notes, next step or current status, or to a Salesforce task's status or comments, counts as typed by a person and is written to Salesforce first. A person cannot change the other fields of an opportunity or of a Salesforce task.</p>
      <pre>curl -X PATCH ${o}/api/accounts/1 \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" -H "X-MiniCRM-Source: ai" \\
  -d '{"sfId": "001XXXXXXXXXXXXXXX", "opportunities": [{"sfId": "006XXXXXXXXXXXXXXX", "name": "Acme Renewal", "type": "Renewal", "stage": "03 - Validation", "closeDate": "2027-05-22", "termEnd": "2027-05-22", "autorenew": false, "renewalStatus": "Yellow", "csgNotes": "2026-11-20 JD: pricing call booked."}]}'</pre></div>
    <div class="panel panel-pad"><h3>Load tasks, meetings, calls and messages waiting for a reply</h3>
      <p>A task is matched by its <code>extId</code>. <code>sfdc:&lt;Task Id&gt;</code> is a Salesforce task; with <code>"replaceSalesforce": true</code> the list is every open one, and the others stored here are removed. Any other <code>extId</code> is a suggestion the person accepts or discards; one already accepted or discarded is not touched again.</p>
      <p>The feed has four kinds: <code>meeting</code>, <code>call</code>, <code>waiting</code> (customer mail) and <code>slack</code>. A <code>PUT</code> replaces everything of that kind. Link a task or feed item to an account with <code>accountSfId</code>, <code>accountId</code> or <code>accountName</code>.</p>
      <pre>curl -X POST ${o}/api/tasks/import \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" -H "X-MiniCRM-Source: ai" \\
  -d '{"replaceSalesforce": true, "tasks": [{"extId": "sfdc:00TXXXXXXXXXXXXXXX", "title": "Send the QBR deck", "status": "Not Started", "due": "2026-12-03", "accountSfId": "001XXXXXXXXXXXXXXX"}]}'

curl -X PUT ${o}/api/feed/meeting \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" -H "X-MiniCRM-Source: ai" \\
  -d '{"items": [{"extId": "00UXXXXXXXXXXXXXXX", "title": "Acme QBR", "startsAt": "2026-12-03T15:00:00Z", "endsAt": "2026-12-03T16:00:00Z", "accountSfId": "001XXXXXXXXXXXXXXX"}]}'</pre></div>
    <div class="panel panel-pad"><h3>Save a view</h3>
      <p>A saved view is what "New view…" in the view selector makes: a table of accounts with its own columns, filters, sorting and cards. The README lists the field names a <code>config</code> can use.</p>
      <pre>curl -X POST ${o}/api/views \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" \\
  -d '{"name": "Renewing soon", "config": {"scope": "active", "columns": ["owner", "arr", "termEnd", "renewalStatus"], "filters": [{"field": "termEnd", "op": "nextdays", "value": "90"}], "sort": {"key": "termEnd", "dir": "asc"}, "kpis": [{"label": "Accounts", "metric": "count"}, {"label": "ARR", "metric": "sum", "field": "arr"}]}}'</pre></div>
    <div class="panel panel-pad"><h3>Add and list notes</h3>
      <p>Each note is saved with the time it was added. An account's <code>extra_notes</code> field lists all of its notes, newest first, and <code>noteCount</code> is how many it has.</p>
      <pre>curl -X POST ${o}/api/accounts/1/notes \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" \\
  -d '{"text": "QBR moved to December."}'

curl -H "MiniCRM-X-Key: $MINICRM_APIKEY" ${o}/api/accounts/1/notes</pre></div>
    <div class="panel panel-pad"><h3>Create and change buckets</h3>
      <p>An account goes into the first bucket, in position order, whose conditions it meets. Every account is re-sorted after a change. Leave a limit out for "no limit".</p>
      <pre>curl -X POST ${o}/api/buckets \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" \\
  -d '{"name": "Big and close", "color": "#c9372c", "autorenew": "no", "arrMin": 100000, "daysMin": 0, "daysMax": 45, "position": 1}'

curl -X PATCH ${o}/api/buckets/${s0} \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" \\
  -d '{"name": "Renamed bucket"}'</pre></div>
    <div class="panel panel-pad"><h3>Record a renewal</h3>
      <p>The bucket is recomputed from the new values. Send <code>{"outcome": null}</code> to undo.</p>
      <pre>curl -X PUT ${o}/api/accounts/1/contract \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" \\
  -d '{"outcome": "Renewed", "newArr": 42000, "newTermEnd": "2027-12-19", "newAutorenew": true}'</pre></div>
    <div class="panel panel-pad"><h3>Load a fresh export</h3>
      <p>An account is matched by its Salesforce id (<code>sfId</code>) when both sides have one, otherwise by name. Risk flags, cadence, notes and contract updates are kept. Accounts missing from the new list become inactive, unless the body says <code>"markMissingInactive": false</code>.</p>
      <pre>curl -X POST ${o}/api/import \\
  -H "MiniCRM-X-Key: $MINICRM_APIKEY" \\
  -d '{"snapshotDate": "2026-11-18", "accounts": [{"name": "Acme", "arr": 30000, "termEnd": "2027-03-01", "autorenew": false, "accountOwner": "Jane Doe"}]}'</pre></div>
  </div>`;
}

async function render() {
  setChrome();
  try { await currentPage().render(); } catch (e) { fail(e); }
}

// ------------------------------------------------------------------ drawer
// The computed, read-only part of the panel. Redrawn on its own after a field edit so
// the inputs below keep their focus and contents.
// Text as a link when a web address is set; plain text otherwise. Only http(s) is linked.
const linked = (text, url) => (/^https?:\/\//i.test(url || '') ? `<a class="ext" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text));
// Free text where [name](https://…) becomes a link. Escaped first, and only http(s) is linked.
// Bare web addresses become links too.
// The link text may hold one level of brackets, as call titles do: [A <> B [Planning call]](https://…).
const mdLinks = s => esc(s).replace(/\[((?:[^\[\]]|\[[^\[\]]*\])+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<]*[^\s<.,;:!?)]/gi,
  (m, text, url) => `<a class="ext" href="${url || m}" target="_blank" rel="noopener noreferrer">${text || m}</a>`);
// Boxes that hold a name and its link together as [Name](https://…); the two are stored apart.
const drawerTitleHtml = a => `<h2>${linked(a.name, a.accountLink)}</h2>
  <div class="tags">${bucketPill(a)}<span class="pill ${a.status === 'Active' ? 'green' : ''}">${a.status}</span>${a.renewalStatus ? statusPill(a.renewalStatus) : ''}</div>
  <div class="last-upd-line">${lastUpdateLine(a)}</div>`;
const drawerSummaryHtml = a => (a.inactiveReason ? `<div class="notice">${esc(a.inactiveReason)}${a.inactiveSince ? ' · since ' + fmtDate(a.inactiveSince) : ''}</div>` : '');

const outcomeHint = o => {
  if (!o) return '';
  return {
    Renewed: 'Account stays Active, renewal status shows Green, and it moves to the bucket for the new values.',
    Churned: 'Account becomes Inactive.',
    'New CSM': 'Account becomes Inactive (reassigned to a new CSM).',
  }[o] || '';
};

// Calculated values shown under the fact they derive from.
function fieldHints(a) {
  const renewed = a.contract.outcome === 'Renewed';
  const ago = n => (n === 0 ? 'Today' : n < 0 ? `In ${-n} days` : `${n} days ago`);
  return {
    arr: renewed && a.arr !== a.source.arr ? `Renewed at ${money(a.arr)}` : '',
    termEnd: a.termEnd
      ? `${renewed && a.termEnd !== a.source.termEnd ? `Renewed to ${fmtDate(a.termEnd)} · ` : ''}${a.days < 0 ? `${-a.days} days overdue` : `${a.days} days left`} · ${a.fiscalQuarter}`
      : 'No date means month-to-month',
    autorenew: renewed && a.autorenew !== a.source.autorenew ? `Renewed with AutoRenew ${a.autorenew ? 'on' : 'off'}` : '',
    renewalStatus: renewed && a.source.renewalStatus !== 'Green' ? 'Shown as Green while renewed' : '',
    lastEmail: a.lastEmail ? ago(a.lastEmailDaysAgo) : 'None logged',
    lastGong: a.lastGong ? ago(a.lastGongDaysAgo) : 'None logged',
  };
}
// Account details as plain text. They are filled in by an update and cannot be edited here.
function detailsViewHtml(a) {
  const fact = (k, v, sub = '') => `<div><dt>${k}</dt><dd>${v}</dd>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
  const h = fieldHints(a);
  const none = '<span class="muted">Not set</span>';
  return `<dl class="facts">
      ${fact('ARR', money(a.arr), h.arr && 'Renewed; export value ' + money(a.source.arr))}
      ${fact('Term end', a.termEnd ? fmtDate(a.termEnd) : 'Month-to-month', a.termEnd ? `${a.days < 0 ? `${-a.days} days overdue` : `${a.days} days left`} · ${a.fiscalQuarter}` : '')}
      ${fact('AutoRenew', a.autorenew === null ? none : a.autorenew ? 'Yes' : 'No')}
      ${fact('Renewal status', a.renewalStatus ? statusPill(a.renewalStatus) : none)}
      ${fact('Account Owner', a.accountOwner || a.accountOwnerLink ? linked(a.accountOwner || 'Open in Slack', a.accountOwnerLink) : none)}
      ${fact('Slack channel', a.slackChannel ? mdLinks(a.slackChannel) : none)}
      ${fact('Renewal manager', a.renewalManager || a.renewalManagerLink ? linked(a.renewalManager || 'Open in Slack', a.renewalManagerLink) : none)}
      ${fact('EWS', a.ews != null ? esc(a.ews) : none)}
      ${fact('Last email', a.lastEmail ? fmtDate(a.lastEmail) : 'None logged', a.lastEmail ? h.lastEmail : '')}
      ${fact('Last Gong', a.lastGong ? fmtDate(a.lastGong) : 'None logged', a.lastGong ? h.lastGong : '')}
    </dl>`;
}

// Every note on the open account, newest first, each with the time it was added.
const notesListHtml = notes => (notes.length
  ? notes.map(n => `<div class="note">
      <div class="note-head"><time>${fmtStamp(n.createdAt)}</time>
        <button type="button" class="link-btn" data-note-del="${n.id}" aria-label="Delete note from ${fmtStamp(n.createdAt)}">Delete</button></div>
      <div class="note-text">${esc(n.text)}</div></div>`).join('')
  : '<small class="muted">No notes yet. Each note you add is saved with its date and time.</small>');

// Main view's Incidents box by calendar month. The box itself is drawn by Hernan view's code
// (hernan.js), which still shows Salesforce's figures there. When the account has incAvg3m,
// sent by the AI from Snowflake, the first box (the account as a whole) shows incMonth, the
// month so far, and the average a month of the three calendar months before it. Without
// incAvg3m the box stays as it is.
function incidentsByMonth(html, a) {
  const ad = a.adoption;
  if (!ad || ad.incAvg3m == null) return html;
  const num = n => Math.round(n).toLocaleString('en-US');
  const box = /(<div class="k">Incidents<\/div><div class="v">)[^<]*(<\/div><div class="s">)[^<]*(<\/div>)/;
  return html.replace(box, (_, a1, a2, a3) =>
    `${a1}${ad.incMonth == null ? '-' : num(ad.incMonth)}${a2}${esc(`this month so far · avg ${num(ad.incAvg3m)}/mo, prev 3 months`)}${a3}`);
}

// Main view's "Adoption & recommendations" block: open when the drawer opens (Hernan view's
// code, hernan.js, draws it closed unless the account has several subdomains), with the
// Incidents box by calendar month.
function mainAdoptionHtml(a) {
  return incidentsByMonth(HernanAdoption.html(a), a)
    .replace(/<details class="hn-ctx hn-adopt"( open)?/, '<details class="hn-ctx hn-adopt" open');
}

function drawerHtml(a) {
  state.account = a;
  const c = a.contract, s = a.source;
  const seg = ['', 'Yes', 'No'].map(v => `<button type="button" data-risk="${v}" class="${(a.risk || '') === v ? 'active' : ''}">${v === '' ? 'Not set' : v === 'Yes' ? 'At risk' : 'Not at risk'}</button>`).join('');
  const renewed = c.outcome === 'Renewed';
  return `<div class="drawer-head">
      <div id="drawer-title">${drawerTitleHtml(a)}</div>
      <div class="drawer-tools">
        <button class="btn sm" id="acct-update" type="button" title="Read this account from Salesforce now, or ask your AI assistant for the rest">Update data</button>
        <button class="icon-btn" id="drawer-close" type="button" aria-label="Close" autofocus><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </div>
    </div>
    <div class="drawer-body">
      <div id="drawer-summary" class="drawer-summary">${drawerSummaryHtml(a)}</div>
      <div>
        <h3 class="section-title">Account details</h3>
        <div id="details-view">${detailsViewHtml(a)}</div>
        <small class="muted">${renewed ? 'A renewal is recorded below, so its values are what count for the bucket. ' : ''}Filled in by Update data and your AI assistant. These values cannot be edited here.</small>
      </div>
      <div>
        <h3 class="section-title">Tracking</h3>
        <div class="field"><span>Current risk</span><div class="seg" id="risk-seg">${seg}</div></div>
        <label class="field"><span>Cadence</span><select id="f-cadence"><option value="">Not set</option>${state.meta.cadenceOptions.map(o => `<option ${a.cadence === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label>
        <div class="field"><span>Details</span><div class="note-text">${a.details ? mdLinks(a.details) : '<span class="muted">None yet. Your AI assistant writes them when it updates this account.</span>'}</div></div>
        ${state.layout === 'main' ? mainAdoptionHtml(a) : ''}
      </div>
      ${a.termType === 'Evergreen' || a.mtmComments ? `<div>
        <label class="field"><span>MTM comments</span>
          <textarea data-field="mtmComments" placeholder="Why an ARR adjustment is expected on this month-to-month account, for which subdomain, with links to renewal opportunities.">${esc(a.mtmComments)}</textarea>
          <small class="muted">Start each new entry on its own line with the date, for example 11/24/26. When you leave the box it saves, and a new entry added at the top or at the end is added to Salesforce at the same end.</small></label>
        <div class="mtm-tools"><button type="button" class="link-btn" id="mtm-refresh">Refresh from Salesforce</button></div>
        <div id="mtm-status-wrap">${mtmStatusHtml(a)}</div>
      </div>` : ''}
      <div>
        <h3 class="section-title">Extra Notes</h3>
        <small class="muted">These notes live in MiniCRM only. They are never sent to Salesforce, and no update changes them.</small>
        <div class="field">
          <textarea id="f-note" aria-label="New note" placeholder="Write a note…"></textarea>
          <div><button class="btn" id="note-add" type="button">Add note</button></div>
        </div>
        <div id="note-list" class="note-list">${notesListHtml(state.notes)}</div>
      </div>
      <div id="sync-info">${syncInfoHtml(a)}</div>
      <div>
        <h3 class="section-title">Update Contract Info</h3>
        <p class="muted">Record a renewal decision. The account stays in AI's sync flow — this UI is a manual fallback. Changes here count as a change by hand: they stay in MiniCRM, and show under Last update as "Human · MiniCRM only".</p>
        <div class="box">
          <label class="field"><span>Outcome</span><select id="f-outcome">
            <option value="">No change</option>${state.meta.contractOutcomes.map(o => `<option ${c.outcome === o ? 'selected' : ''}>${o}</option>`).join('')}</select>
            <small class="muted">${outcomeHint(c.outcome)}</small></label>
          <div id="renew-fields" ${renewed ? '' : 'hidden'}>
            <div class="row2">
              <label class="field"><span>New ARR ($)</span><input id="f-newarr" type="text" inputmode="decimal" value="${c.newArr ?? ''}" placeholder="${Math.round(a.source.arr)}"></label>
              <label class="field"><span>New term end</span><input id="f-newterm" type="date" value="${c.newTermEnd || ''}">${s.termEnd ? `<small class="muted">Current: ${fmtDate(s.termEnd)}</small>` : ''}</label>
            </div>
            <label class="field"><span>New AutoRenew</span><select id="f-newar">
              <option value="">Keep current</option><option value="Yes" ${c.newAutorenew === true ? 'selected' : ''}>Yes</option><option value="No" ${c.newAutorenew === false ? 'selected' : ''}>No</option></select>${s.autorenew === null ? '' : `<small class="muted">Current: ${s.autorenew ? 'Yes' : 'No'}</small>`}</label>
          </div>
          <button class="btn" id="contract-apply" type="button">Apply</button>
          ${c.updatedAt ? `<small class="muted" style="margin-left:8px">Last change on ${fmtDateTime(c.updatedAt)}</small>` : ''}
        </div>
      </div>
    </div>`;
}

async function openDrawer(id) {
  try {
    const a = await api('/accounts/' + id);
    state.notes = a.extra_notes;
    state.openId = a.id;
    const d = $('#drawer');
    state.drawerGuard = null;
    d.innerHTML = drawerHtml(a);
    if (!d.open) d.showModal(); // another view's panel may already have it open
    document.querySelectorAll('tbody tr').forEach(tr => tr.classList.toggle('selected', Number(tr.dataset.id) === a.id));
  } catch (e) { fail(e); }
}
// Closes the side panel. A view that has unsaved edits in it sets state.drawerGuard, which
// may refuse; `force` skips the question.
function closeDrawer(force) {
  if (!force && state.drawerGuard && !state.drawerGuard()) return false;
  state.drawerGuard = null;
  state.openId = null;
  $('#drawer').close();
  document.querySelectorAll('tbody tr.selected').forEach(tr => tr.classList.remove('selected'));
  return true;
}
// Escape closes a dialog on its own; route it through closeDrawer so the same rules apply.
$('#drawer').addEventListener('cancel', e => { e.preventDefault(); closeDrawer(); });

// Full redraw of the account panel that keeps a half-written note.
function redrawPanel(a) {
  const draft = $('#f-note') ? $('#f-note').value : '';
  $('#drawer').innerHTML = drawerHtml(a);
  if (draft) $('#f-note').value = draft;
}

/** Save a change for the open account, then refresh everything that could show it. */
async function save(request, message, redrawDrawer) {
  const id = state.openId;
  try {
    const a = await request(id);
    toast(message);
    await refreshSummary();
    if (state.openId === id) {
      state.account = a;
      if (redrawDrawer) redrawPanel(a);
      else {
        $('#drawer-title').innerHTML = drawerTitleHtml(a); $('#drawer-summary').innerHTML = drawerSummaryHtml(a);
        const dv = $('#details-view'); if (dv) dv.innerHTML = detailsViewHtml(a);
        const si = $('#sync-info'); if (si) si.innerHTML = syncInfoHtml(a); // a save may have gone to Salesforce
      }
    }
    if (onAccountsTable()) {
      // Keep the page skeleton (and scroll position); just refresh numbers and rows.
      const kp = $('.kpis'); if (kp) kp.outerHTML = kpisHtml();
      const bk = $('.buckets-wrap'); if (bk) bk.outerHTML = bucketsHtml();
      loadTable();
    } else render();
    return a;
  } catch (e) { fail(e); }
}
const patch = body => id => api('/accounts/' + id, { method: 'PATCH', body });

// ------------------------------------------------------------------ events
$('#drawer').addEventListener('click', e => {
  if (e.target === e.currentTarget) return closeDrawer(); // backdrop dismiss
  if (e.target.closest('#drawer-close, #bucket-cancel')) return closeDrawer();
  const bdel = e.target.closest('#bucket-delete');
  if (bdel) {
    if (!window.confirm(`Delete the bucket "${bdel.dataset.name}"? Its accounts move to the next bucket they match. This cannot be undone.`)) return;
    return api('/buckets/' + bdel.dataset.id, { method: 'DELETE' }).then(() => afterBucketsChange('Bucket deleted. Accounts re-sorted.')).catch(fail);
  }
  if (e.target.closest('#mtm-refresh')) {
    if (!window.confirm('Replace the MTM comments here with the current text from Salesforce? Text that is not in Salesforce yet is replaced too; the old text stays in the Activity log.')) return;
    const btn = $('#mtm-refresh');
    btn.disabled = true; btn.textContent = 'Refreshing…';
    return save(async id => {
      const a = await api(`/accounts/${id}/mtm-refresh`, { method: 'POST' });
      showMtmStatus(a);
      return a;
    }, 'MTM comments refreshed from Salesforce', true).then(a => { if (!a) { btn.disabled = false; btn.textContent = 'Refresh from Salesforce'; } });
  }
  if (e.target.closest('#acct-update')) return Book.openUpdateRequest(state.account);
  if (e.target.closest('#adopt-copy')) return HernanAdoption.copy(state.account);
  const subTab = e.target.closest('[data-sub-tab]');
  if (subTab) {
    const box = subTab.closest('.hn-adopt');
    box.querySelectorAll('[data-sub-tab]').forEach(b => { b.classList.toggle('active', b === subTab); b.setAttribute('aria-pressed', b === subTab); });
    box.querySelectorAll('[data-sub-panel]').forEach(p => { p.hidden = p.dataset.subPanel !== subTab.dataset.subTab; });
    return;
  }
  const risk = e.target.closest('[data-risk]');
  if (risk) return save(patch({ risk: risk.dataset.risk || null }), 'Risk flag saved', true);
  if (e.target.closest('#note-add')) {
    const box = $('#f-note'), text = box.value.trim();
    if (!text) { toast('Write the note first', true); return box.focus(); }
    return save(async id => {
      const a = await api(`/accounts/${id}/notes`, { method: 'POST', body: { text } });
      state.notes = a.extra_notes;
      return a;
    }, 'Note added').then(a => { if (a && $('#note-list')) { $('#note-list').innerHTML = notesListHtml(state.notes); $('#f-note').value = ''; } });
  }
  const del = e.target.closest('[data-note-del]');
  if (del) {
    if (!window.confirm('Delete this note? This cannot be undone.')) return;
    return save(async id => {
      const a = await api(`/accounts/${id}/notes/${del.dataset.noteDel}`, { method: 'DELETE' });
      state.notes = a.extra_notes;
      return a;
    }, 'Note deleted').then(a => { if (a && $('#note-list')) $('#note-list').innerHTML = notesListHtml(state.notes); });
  }
  if (e.target.closest('#contract-apply')) {
    const outcome = $('#f-outcome').value || null;
    const body = { outcome };
    if (outcome === 'Renewed') Object.assign(body, { newArr: $('#f-newarr').value.trim() || null, newTermEnd: $('#f-newterm').value || null, newAutorenew: $('#f-newar').value || null });
    save(id => api(`/accounts/${id}/contract`, { method: 'PUT', body }), outcome ? `Marked ${outcome}` : 'Contract update cleared', true);
  }
});
// ------------------------------------------------------------------ bucket editor
// `b` is an existing bucket, or null for a new one.
function bucketEditorHtml(b) {
  const isNew = !b;
  b = b || { name: '', description: '', color: '#3c6fd6', autorenew: 'any', system: false };
  const ruleCount = state.summary.buckets.filter(x => !x.system).length;
  const num = (label, name, value, hint) => `<label class="field"><span>${label}</span><input name="${name}" type="text" inputmode="decimal" value="${value ?? ''}" placeholder="No limit"><small>${hint}</small></label>`;
  const ar = v => `<option value="${v}" ${b.autorenew === v ? 'selected' : ''}>${{ any: 'Any', no: 'No', yes: 'Yes' }[v]}</option>`;
  const positions = Array.from({ length: ruleCount + (isNew ? 1 : 0) }, (_, i) => i + 1);
  const conditions = b.system ? `<div class="notice">Built-in bucket. It has no conditions of its own: it takes ${b.kind === 'noterm' ? 'every account with no term end date' : 'the accounts no other bucket claims'}. You can rename and recolor it, but not delete it.</div>` : `
      <div>
        <h3 class="section-title">Conditions</h3>
        <label class="field"><span>AutoRenew</span><select name="autorenew">${['any', 'no', 'yes'].map(ar).join('')}</select></label>
        <div class="row2">
          ${num('ARR more than ($)', 'arrMin', b.arrMin, 'Above this amount')}
          ${num('ARR up to ($)', 'arrMax', b.arrMax, 'This amount or less')}
        </div>
        <div class="row2">
          ${num('Days to renewal, from', 'daysMin', b.daysMin, 'This many days or more')}
          ${num('Days to renewal, to', 'daysMax', b.daysMax, 'This many days or fewer')}
        </div>
        <label class="field"><span>Order</span><select name="position">${positions.map(p => `<option value="${p}" ${p === (isNew ? positions.length : b.position) ? 'selected' : ''}>${p}${p === 1 ? ' (checked first)' : ''}</option>`).join('')}</select>
          <small>An account must meet every condition, and goes into the first bucket in this order that it matches.</small></label>
      </div>`;
  return `<div class="drawer-head">
      <div><h2>${isNew ? 'New bucket' : esc(b.name)}</h2>
        ${isNew ? '' : `<div class="tags">${b.conditions.map(c => `<span class="chip">${esc(c)}</span>`).join('')}</div>`}</div>
      <button class="icon-btn" id="drawer-close" type="button" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    </div>
    <form class="drawer-body" id="bucket-form" data-id="${isNew ? '' : b.id}" novalidate>
      <div>
        <label class="field"><span>Name</span><input name="name" type="text" value="${esc(b.name)}" maxlength="100" autocomplete="off"></label>
        <label class="field"><span>Description</span><textarea name="description" class="short" maxlength="500">${esc(b.description)}</textarea></label>
        <label class="field"><span>Color</span><input name="color" type="color" value="${esc(b.color)}"></label>
      </div>
      ${conditions}
      <div><button class="btn" type="submit">${isNew ? 'Create bucket' : 'Save bucket'}</button> <button class="btn secondary" type="button" id="bucket-cancel">Cancel</button></div>
      ${isNew || b.system ? '' : `<div><button type="button" class="link-btn danger" id="bucket-delete" data-id="${b.id}" data-name="${esc(b.name)}">Delete this bucket</button></div>`}
    </form>`;
}

function openBucketEditor(id) {
  closeDrawer();
  const d = $('#drawer');
  d.innerHTML = bucketEditorHtml(id ? bucketOf(id) : null);
  d.showModal();
  if (!id) d.querySelector('[name="name"]').focus();
}

async function afterBucketsChange(message) {
  await refreshSummary();
  closeDrawer();
  state.offset = 0;
  await render();
  toast(message);
}

$('#drawer').addEventListener('submit', async e => {
  if (e.target.id !== 'bucket-form') return;
  e.preventDefault();
  const f = new FormData(e.target), id = e.target.dataset.id;
  const val = k => (String(f.get(k)).trim() === '' ? null : String(f.get(k)).trim());
  const body = { name: val('name') || '', description: val('description') || '', color: f.get('color') };
  if (f.has('autorenew')) {
    const days = k => (val(k) === null ? null : Number(val(k)));
    Object.assign(body, { autorenew: f.get('autorenew'), arrMin: val('arrMin'), arrMax: val('arrMax'), daysMin: days('daysMin'), daysMax: days('daysMax'), position: Number(f.get('position')) });
    if ([body.daysMin, body.daysMax].some(d => d !== null && !Number.isInteger(d))) return toast('Days must be whole numbers', true);
  }
  if (!body.name) { toast('Give the bucket a name', true); return e.target.querySelector('[name="name"]').focus(); }
  try {
    const saved = await api(id ? '/buckets/' + id : '/buckets', { method: id ? 'PATCH' : 'POST', body });
    state.bucketId = saved.id;
    await afterBucketsChange(id ? 'Bucket saved. Accounts re-sorted.' : 'Bucket created. Accounts re-sorted.');
  } catch (err) { fail(err); }
});

$('#drawer').addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.field === 'mtmComments') {
    save(patch({ mtmComments: t.value.trim() === '' ? null : t.value }), 'MTM comments saved').then(a => { if (a && a.mtmSync) { showMtmStatus(a); toast(a.mtmSync.message, a.mtmSync.status === 'failed'); } });
  } else if (t.id === 'f-cadence') save(patch({ cadence: t.value || null }), 'Cadence saved');
  else if (t.id === 'f-outcome') {
    $('#renew-fields').hidden = t.value !== 'Renewed';
    if (t.value === 'Renewed') $('#f-newarr').focus();
  }
});
$('#page-actions').addEventListener('click', e => {
  if (e.target.closest('#update-data')) Book.openUpdateRequest(); // only updateAction draws this button
});

$('#content').addEventListener('click', async e => {
  if (!currentPage().mine) return; // another view's page: its own file handles it
  if (e.target.closest('#key-create')) {
    const name = $('#key-name').value.trim();
    if (!name) { toast('Name the key first', true); return $('#key-name').focus(); }
    return api('/keys').then(async before => {
      state.newKey = await api('/keys', { method: 'POST', body: { name } });
      // Keep this page working: adopt the key if none was needed until now, or none is saved here.
      if (!before.required || !localKey()) { try { localStorage.setItem('csm-api-key', state.newKey.key); } catch (err) {} }
      await render();
      toast('Key created. Copy it now.');
    }).catch(fail);
  }
  if (e.target.closest('#key-copy')) {
    return navigator.clipboard.writeText($('#key-value').textContent).then(() => toast('Key copied'), () => toast('Could not copy. Select the key and copy it by hand.', true));
  }
  const kr = e.target.closest('[data-key-revoke]');
  if (kr) {
    if (!window.confirm(`Revoke the key "${kr.dataset.name}"? Anything using it stops working at once. This cannot be undone.`)) return;
    return api('/keys/' + kr.dataset.keyRevoke, { method: 'DELETE' }).then(async () => {
      if (kr.dataset.prefix === localKey().slice(0, 10)) { try { localStorage.removeItem('csm-api-key'); } catch (err) {} }
      state.newKey = null;
      await render();
      toast('Key revoked');
    }).catch(fail);
  }
  const eb = e.target.closest('[data-edit-bucket]');
  if (eb) return openBucketEditor(Number(eb.dataset.editBucket));
  if (e.target.closest('#add-bucket, #add-bucket-card')) return openBucketEditor(null);
  if (e.target.closest('#add-defaults')) {
    return api('/buckets/defaults', { method: 'POST' }).then(() => afterBucketsChange('Standard buckets added. Accounts sorted.')).catch(fail);
  }
  const b = e.target.closest('[data-bucket]');
  if (b) { state.bucketId = Number(b.dataset.bucket); state.offset = 0; state.sort = state.order = null; return renderAccountsView(); }
  const st = e.target.closest('[data-status]');
  if (st) { state.bookStatus = st.dataset.status; state.offset = 0; return renderAccountsView(); }
  if (e.target.closest('#clear-filters')) { state.filters = {}; state.q = ''; $('#search').value = ''; state.offset = 0; return renderAccountsView(); }
  const fq = e.target.closest('[data-fq]'); // a bar of the quarter chart: a second click takes the filter off
  if (fq) { state.filters.fiscalQuarter = state.filters.fiscalQuarter === fq.dataset.fq ? '' : fq.dataset.fq; state.offset = 0; return renderAccountsView(); }
  const th = e.target.closest('th[data-sort]');
  if (th) {
    const cur = tableQuery();
    state.order = cur.get('sort') === th.dataset.sort && cur.get('order') === 'asc' ? 'desc' : 'asc';
    state.sort = th.dataset.sort;
    state.offset = 0;
    return loadTable();
  }
  if (e.target.closest('#prev')) { state.offset = Math.max(0, state.offset - PAGE); return loadTable(); }
  if (e.target.closest('#next')) { state.offset += PAGE; return loadTable(); }
  if (e.target.closest('[data-bulk-clear]')) { state.selected.clear(); renderAccountsView(); return; }
  if (e.target.closest('input, button, select, textarea')) return; // interactive cells handled elsewhere
  const row = e.target.closest('[data-id]');
  if (row) openDrawer(row.dataset.id);
});
// A click anywhere else closes the Columns menu.
document.addEventListener('click', e => { const d = $('.col-picker[open]'); if (d && !d.contains(e.target)) d.open = false; });
$('#content').addEventListener('change', e => {
  if (!currentPage().mine) return;
  const row = e.target.closest('[data-row-id]');
  if (row) {
    const id = Number(row.dataset.rowId);
    if (row.checked) state.selected.add(id); else state.selected.delete(id);
    renderAccountsView(); // not loadTable: the bulk bar is outside the table
    return;
  }
  const sa = e.target.closest('[data-select-all]');
  if (sa) {
    if (sa.checked) state.pageIds.forEach(id => state.selected.add(id));
    else state.pageIds.forEach(id => state.selected.delete(id));
    renderAccountsView();
    return;
  }
  const bulk = e.target.dataset.bulk; // the bulk bar: one value for every selected account
  if (bulk && e.target.value) {
    const body = { [bulk]: e.target.value === 'none' ? null : e.target.value }, ids = [...state.selected];
    Promise.all(ids.map(id => api('/accounts/' + id, { method: 'PATCH', body }))).then(async () => {
      await refreshSummary();
      renderAccountsView(); // the selection stays, so a wrong choice can be changed back
      toast(`Updated ${ids.length} account${ids.length === 1 ? '' : 's'}`);
    }).catch(fail);
    return;
  }
  const col = e.target.dataset.col;
  if (col) { // the Columns button: a hidden column takes its filter and its sorting with it
    state.cols = e.target.checked ? [...state.cols, col] : state.cols.filter(c => c !== col);
    try { localStorage.setItem('csm-main-cols', JSON.stringify(state.cols)); } catch (err) {}
    if (!e.target.checked) {
      FILTERS.filter(x => x.col === col).forEach(x => delete state.filters[x.key]);
      if (state.sort === (columns(true).find(c => c.id === col) || {}).key) state.sort = state.order = null;
    }
    state.offset = 0;
    renderAccountsView();
    const picker = $('.col-picker');
    picker.open = true;
    picker.querySelector(`[data-col="${col}"]`).focus();
    return;
  }
  const f = e.target.dataset.filter;
  if (!f) return;
  state.filters[f] = e.target.value;
  if (f === 'radar') state.sort = state.order = null; // back to the radar order
  state.offset = 0;
  renderAccountsView();
});


let searchTimer;
$('#search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.q = e.target.value.trim();
    state.offset = 0;
    if (!onAccountsTable()) return;
    const hadClear = !!$('#clear-filters');
    if (hadClear === !!(state.q || Object.values(state.filters).some(Boolean))) loadTable(); else renderAccountsView();
  }, 200);
});

// Update check: compares the running build with the latest GitHub release, once per page load.
// "dev" builds (plain `go build`, no version passed in) are never checked.
const UPDATE_REPO = 'jplassnibatt/minicrm';
// Is version a greater than b? For tags like 1.0.0, 1.0.1, 1.1.0.
function versionGt(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}
let updateChecked = false;
async function checkForUpdates(current) {
  if (updateChecked || current === 'dev') return;
  updateChecked = true;
  const btn = $('#update-btn');
  try {
    const res = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return;
    const data = await res.json();
    const latest = (data.tag_name || data.name || '').replace(/^v/, '');
    if (!latest) return;
    const newer = versionGt(latest, current);
    btn.classList.toggle('update-available', newer);
    btn.dataset.state = newer ? 'update' : 'current';
    btn.textContent = newer ? `Update available (v${latest})` : versionGt(current, latest) ? `Ahead of latest version (v${latest})` : 'Up to date';
    btn.title = `You are running v${current}, latest is v${latest}`;
  } catch (e) { /* offline, rate-limited or a private repo: stay quiet */ }
}
// Opens the release page, except when the check found nothing newer to download.
$('#update-btn').addEventListener('click', e => {
  if (e.currentTarget.dataset.state !== 'current') window.open(`https://github.com/${UPDATE_REPO}/releases/latest`, '_blank', 'noopener');
});

// Export: one JSON file with every account (notes and contract updates included) and the buckets.
$('#export-btn').addEventListener('click', async () => {
  try {
    const data = await api('/export');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    link.download = `minicrm-export-${data.exportedAt.slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
    toast(`Exported ${data.accounts.length} accounts and ${data.buckets.length} buckets`);
  } catch (err) { fail(err); }
});

// Import: a file made by Export (or any { "accounts": [...] } JSON). Accounts are matched by
// Salesforce id, else by name; no account is deleted and the ones missing from the file are
// left as they are.
$('#import-btn').addEventListener('click', () => $('#import-file').click());
$('#import-file').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = ''; // so picking the same file again fires a change
  if (!file) return;
  try {
    let data;
    try { data = JSON.parse(await file.text()); } catch (err) { throw new Error(`${file.name} is not a JSON file`); }
    if (Array.isArray(data)) data = { accounts: data };
    if (!data || !Array.isArray(data.accounts) || !data.accounts.length) throw new Error(`${file.name} has no accounts in it`);
    const size = key => (Array.isArray(data[key]) ? data[key].length : 0);
    const buckets = size('buckets'), tasks = size('tasks'), views = size('views');
    const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
    const parts = [n(data.accounts.length, 'account'), buckets && n(buckets, 'bucket'), tasks && n(tasks, 'task'), views && n(views, 'saved view')].filter(Boolean);
    const what = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    const extra = `${data.accounts.some(a => a && Array.isArray(a.opportunities)) ? ' An account\'s list of open renewals becomes the one in the file.' : ''}${views ? ' A saved view with the same name is replaced.' : ''}`;
    if (!window.confirm(`Import ${what} from ${file.name}?\n\nAccounts you already have (same Salesforce id, or same name) are updated with the file's values, new ones are added, and notes are added without duplicates.${extra} No account is deleted.`)) return;
    const res = await api('/import', { method: 'POST', body: { ...data, markMissingInactive: false } });
    if (typeof window.loadSavedViews === 'function') await window.loadSavedViews(); // the file may hold saved views
    await afterBucketsChange(`Imported: ${res.created} added, ${res.updated} updated${res.bucketsCreated ? `, ${n(res.bucketsCreated, 'bucket')} added` : ''}`);
  } catch (err) { fail(err); }
});

$('#theme-btn').addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('csm-theme', root.dataset.theme); } catch (e) {}
});

// The address is #/<view>/<page>. A link from before there were views (#/book) is one of
// Felipe's pages; with no view in it, the one used last opens, or Main view the first time.
async function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  let layout = parts[0], page = parts[1];
  if (!LAYOUTS[layout]) {
    if (pagesOf('felipe').some(p => p.key === layout)) { page = layout; layout = 'felipe'; } else {
      let last = '';
      try { last = localStorage.getItem('csm-layout') || ''; } catch (e) {}
      layout = LAYOUTS[last] ? last : layoutKeys[0]; // Main view, which main.js puts first
      page = '';
    }
  }
  if (!pagesOf(layout).some(p => p.key === page)) page = LAYOUTS[layout].pages[0].key;
  const switched = state.routed && state.layout !== layout;
  state.routed = true;
  state.layout = layout;
  state.view = page;
  document.documentElement.dataset.layout = layout; // styles.css gives some views their own look
  $('#content').scrollTop = 0;                      // where the page area scrolls on its own, start at the top
  if (!LAYOUTS[layout].unsaved) { try { localStorage.setItem('csm-layout', layout); } catch (e) {} }
  state.newKey = null; // a created key is shown once, until you leave the page
  state.offset = 0;
  state.sort = state.order = null;
  closeDrawer(true);
  if (switched) await refreshSummary().catch(fail); // an edit made in the other view may have changed the counts
  render();
}
window.addEventListener('hashchange', route);
$('#layout-select').addEventListener('change', e => {
  if (e.target.value === '+new') return window.startNewView();
  location.hash = '#/' + e.target.value;
});

// Start once every script has run, so the views the other files add are known. The saved
// views come from the server (builder.js).
document.addEventListener('DOMContentLoaded', () => {
  Promise.all([refreshSummary(), typeof window.loadSavedViews === 'function' ? window.loadSavedViews() : null]).then(route).catch(fail);
});
