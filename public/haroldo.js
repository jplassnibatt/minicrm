'use strict';
// Haroldo's view: every account on file with its open renewal, an edit panel that writes the
// risk forecast, renewal status and CSG notes to Salesforce, a health-check request for the
// AI, and a board of the CSM's open Salesforce tasks. The rules and the look of the page area
// are the ones in csm-dashboard's index.html (the ha- classes in styles.css); the data comes
// from MiniCRM's API instead of its server.py, and the left menu stays MiniCRM's.
(() => {
  const B = window.Book, KEY = 'haroldo';
  // Main view (main.js) shows this view's My tasks page among its own.
  const here = () => state.layout === KEY || state.layout === 'main' && state.view === 'tasks';
  const on = page => here() && state.view === page;

  // ---------------------------------------------------------------- shared bits
  const usd = n => (n == null ? '' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n));
  const norm = s => (s ?? '').replace(/\r\n/g, '\n');
  const dash = '<span class="ha-muted">—</span>';
  const ACTIVE = ['Not Started', 'In Progress', 'Waiting on someone else'];
  const ARCHIVED = ['Deferred', 'Completed No Response', 'Not Applicable'];
  // Days since a date; null without one. Negative for a date still to come.
  const daysAgo = d => (d ? B.daysBetween(d, B.today()) : null);
  // Dates are written the way that page writes them: 2026-11-20, and 2026-11-20 14:05:09.
  const day = s => esc(String(s || '').slice(0, 10));
  const stamp = iso => { const d = new Date(iso); return `${B.localDay(d)} ${B.hhmm(iso)}:${B.pad2(d.getSeconds())}`; };
  // A fiscal quarter with that page's short name: FY27 Q4.
  const fq = iso => { const f = B.fiscalQ(iso); return f && { key: f.key, label: `FY${String(Math.floor(f.key / 10)).slice(2)} Q${f.key % 10}` }; };
  const nowQ = () => fq(B.today());
  const sfTasks = () => B.data.tasks.filter(t => t.salesforce);
  const openTasks = () => sfTasks().filter(t => !ARCHIVED.includes(t.status)).length;
  // A link that opens in a new tab; without an address, the text alone.
  const link = (html, url, title = '', cls = '') => (url
    ? `<a${cls ? ` class="${cls}"` : ''} href="${esc(url)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ''}>${html}</a>`
    : cls ? `<span class="${cls}">${html}</span>` : html);
  const onlyLinks = (...list) => list.filter(x => x.startsWith('<a')); // the ones that lead somewhere
  // A renewal status with its colour dot. The colour comes from the status name (styles.css).
  const slug = s => String(s).replace(/[^\w]+/g, '-');
  const pill = s => (s ? `<span class="ha-pill ha-st-${slug(s)}"><i></i>${esc(s)}</span>` : dash);
  // The two tabs under the heading; the left menu lists the same pages.
  const tasksTab = () => `My tasks (${openTasks()})`;
  const tabsHtml = page => `<nav class="ha-tabs" aria-label="Accounts and tasks">${[['accounts', 'Accounts'], ['tasks', tasksTab()]].map(([k, label]) =>
    `<a class="ha-tab${k === page ? ' on' : ''}" id="ha-tab-${k}" href="#/${KEY}/${k}"${k === page ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
  const sfOn = () => !state.meta || state.meta.sfSync !== false;
  const saveLabel = () => (sfOn() ? 'Save to Salesforce' : 'Save here only');
  const listsNote = what => (B.data.picklists.source === 'salesforce' ? '' : `<div class="notice lists-note">The ${what} list has not been read from Salesforce yet, so only the values already in use are offered.
    <button type="button" class="link-btn" data-ha="lists">Read the lists from Salesforce</button></div>`);

  // ================================================================ Accounts
  let ROWS = [];
  const F = { q: '', mgr: '', owner: '', rep: '', qtr: '', status: '', term: '', auto: '', open: '', trend: '', eng: '' };
  let SORT = { key: 'date', dir: 1 }, SHOWN = 100;

  // EWS trend: the latest score against 3 months ago (1 month ago when there is no older one).
  function ewsTrend(a) {
    if (a.ews == null) return null;
    const ref = a.ewsM3 ?? a.ewsM1;
    if (ref == null) return { dir: 'new', d: null };
    const d = a.ews - ref;
    return { dir: d >= 3 ? 'up' : d <= -3 ? 'down' : 'flat', d: Math.round(d * 10) / 10, base: a.ewsM3 != null ? '3 mo' : '1 mo' };
  }
  function prep() {
    const byAccount = new Map();
    sfTasks().filter(t => t.accountId != null && ACTIVE.includes(t.status)).forEach(t => byAccount.set(t.accountId, [...(byAccount.get(t.accountId) || []), t]));
    // That page lists an account with no ARR too, so this view does, unlike the other views.
    ROWS = B.onFile().map(a => {
      const opps = B.renewals(a), p = opps[0] || null, items = byAccount.get(a.id);
      const n = s => items.filter(t => t.status === s).length;
      return {
        a, opps, p, fq: p ? fq(p.closeDate) : null, tr: ewsTrend(a),
        mgr: p ? p.renewalRepManager : '', rep: a.renewalManager || (p ? p.renewalRep : '') || '',
        tasks: items ? { ns: n('Not Started'), ip: n('In Progress'), w: n('Waiting on someone else'), items } : null,
      };
    });
  }
  const sign = n => (n > 0 ? '+' : '') + n;
  const na = v => v ?? 'n/a';
  const ewsTip = a => `Now ${a.ews} · 1 mo ago ${na(a.ewsM1)} · 3 mo ago ${na(a.ewsM3)} · 6 mo ago ${na(a.ewsM6)}`;
  function ewsCell(r) {
    if (r.a.ews == null) return dash;
    const t = r.tr;
    const tr = t.dir === 'new' ? '<span class="ha-muted">new</span>'
      : `<span class="ha-tr ${t.dir}">${t.dir === 'up' ? '▲ Improving' : t.dir === 'down' ? '▼ Declining' : '▬ Stable'} ${sign(t.d)}</span>`;
    return `<span title="${esc(ewsTip(r.a))}"><b>${esc(r.a.ews)}</b> ${tr}</span>`;
  }
  function engCell(a) {
    if (!a.lastEngDate) return '<span class="ha-muted" title="No completed task or past event owned by you on this account">—</span>';
    const d = daysAgo(a.lastEngDate), rel = d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d}d ago`;
    return `<span title="${esc(`${a.lastEngDate} · ${a.lastEngType} · ${a.lastEngSubject}`)}">${day(a.lastEngDate)} <span class="ha-muted">· ${rel}</span><br><span class="ha-muted">${esc(a.lastEngType)}</span></span>`;
  }
  function tasksCell(r) {
    const url = B.sfUrl('Account', r.a.sfId, 'related/OpenActivities/view'), t = r.tasks;
    if (!t) return link('0', url, 'No open tasks owned by you. Open the activity list.', 'ha-muted');
    const parts = [t.ns && `${t.ns} not started`, t.ip && `${t.ip} in progress`, t.w && `${t.w} waiting`].filter(Boolean).join(' · ');
    const tip = t.items.slice(0, 12).map(i => `• [${i.status}] ${i.title}${i.due ? ' (due ' + i.due + ')' : ''}`).join('\n');
    return url ? link(parts + ' ↗', url, tip) : `<span title="${esc(tip)}">${parts}</span>`;
  }
  // The last column is MiniCRM's own: the account's record, which that page does not have.
  const COLS = [
    { key: 'name', label: 'Account' }, { key: 'owner', label: 'Account Owner' }, { key: 'rep', label: 'Renewal Rep' },
    { key: 'subs', label: 'Active subdomains', right: true }, { key: 'arr', label: 'ARR', right: true }, { key: 'ews', label: 'EWS (trend vs 3 mo)', right: true },
    { key: 'eng', label: 'Last engagement' }, { key: 'tasks', label: 'Open tasks' }, { key: 'date', label: 'Renewal date' }, { key: 'qtr', label: 'Fiscal qtr' },
    { key: 'term', label: 'Term type' }, { key: 'auto', label: 'Auto renew?' }, { key: 'status', label: 'Renewal status' }, { key: 'risk', label: 'Risk (worst case)', right: true },
    { label: 'Salesforce links' }, { label: '' }, { label: '' }, { label: '' },
  ];
  // The header cells: a click on a name sorts by it, a second click turns the order round.
  const headHtml = () => COLS.map(c => (c.key
    ? `<th scope="col"${c.right ? ' class="ha-num"' : ''} data-hsort="${c.key}" aria-sort="${SORT.key === c.key ? (SORT.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button type="button">${c.label}</button></th>`
    : `<th scope="col">${c.label}</th>`)).join('');
  function sortVal(r, k) {
    const p = r.p;
    switch (k) {
      case 'name': return r.a.name.toLowerCase();
      case 'owner': return (r.a.accountOwner || '').toLowerCase() || null;
      case 'rep': return r.rep.toLowerCase() || null;
      case 'subs': return r.a.activeSubdomains;
      case 'arr': return r.a.arr;
      case 'date': case 'qtr': return p ? p.closeDate : null;
      case 'term': return p ? p.termType || null : null;
      case 'auto': return p && p.autorenew != null ? (p.autorenew ? 1 : 0) : null;
      case 'status': return p ? p.renewalStatus || null : null;
      case 'risk': return p ? p.riskWorst : null;
      case 'ews': return r.a.ews;
      case 'eng': return r.a.lastEngDate;
      case 'tasks': return r.tasks ? r.tasks.ns + r.tasks.ip + r.tasks.w : null;
    }
    return null;
  }
  // `skip` leaves one filter out: a chart ignores the filter it sets itself.
  function filtered(skip) {
    const f = { ...F, ...(skip ? { [skip]: '' } : {}) }, q = f.q.trim().toLowerCase();
    const rows = ROWS.filter(r => {
      const p = r.p;
      if (q && !(r.a.name.toLowerCase().includes(q) || (p ? p.subdomain : '').toLowerCase().includes(q) || (r.a.subdomain || '').toLowerCase().includes(q))) return false;
      if (f.mgr && r.mgr !== f.mgr) return false;
      if (f.owner && r.a.accountOwner !== f.owner) return false;
      if (f.rep && r.rep !== f.rep) return false;
      if (f.qtr === '__none__' ? p : (f.qtr && (!r.fq || r.fq.label !== f.qtr))) return false;
      if (f.status && ((p ? p.renewalStatus : '') || '') !== (f.status === '__none__' ? '' : f.status)) return false;
      if (f.term && (!p || p.termType !== f.term)) return false;
      if (f.auto && (!p || String(!!p.autorenew) !== f.auto)) return false;
      if (f.eng) {
        const d = daysAgo(r.a.lastEngDate);
        if (f.eng === 'never' ? d != null : f.eng === 'gt30' ? !(d == null || d > 30) : f.eng === 'gt60' ? !(d == null || d > 60)
          : f.eng === 'gt90' ? !(d == null || d > 90) : f.eng === 'le30' ? !(d != null && d <= 30) : false) return false;
      }
      if (f.trend && (r.tr ? r.tr.dir : 'none') !== f.trend) return false;
      if (f.open === 'with' && !p) return false;
      if (f.open === 'without' && p) return false;
      return true;
    });
    return B.sortBy(rows, r => sortVal(r, SORT.key), SORT.dir);
  }
  const uniq = fn => [...new Set(ROWS.map(fn).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const statuses = () => [...new Set([...B.data.picklists.renewalStatuses, ...ROWS.map(r => (r.p ? r.p.renewalStatus : '')).filter(Boolean)])];

  function filtersHtml() {
    const sel = (id, label, opts, extra = '') => `<label class="ha-f"><span>${label}</span><select data-hf="${id}"><option value="">All</option>${extra}${opts.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}</select></label>`;
    const fixed = (id, label, opts) => `<label class="ha-f"><span>${label}</span><select data-hf="${id}"><option value="">All</option>${opts.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>`;
    const qs = [...new Map(ROWS.filter(r => r.fq).map(r => [r.fq.key, r.fq.label])).entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
    return `<label class="ha-f grow"><span>Search account or subdomain</span><input data-hf="q" type="search" placeholder="Account name or subdomain" autocomplete="off"></label>`
      + sel('mgr', 'Renewal Manager', uniq(r => r.mgr)) + sel('owner', 'Account Owner', uniq(r => r.a.accountOwner)) + sel('rep', 'Renewal Rep', uniq(r => r.rep))
      + sel('qtr', 'Renewal fiscal quarter', qs, '<option value="__none__">No open renewal</option>')
      + sel('status', 'Renewal Status', statuses(), '<option value="__none__">(no status)</option>')
      + sel('term', 'Term type', uniq(r => (r.p ? r.p.termType : '')))
      + fixed('auto', 'Auto renew?', [['true', 'Yes'], ['false', 'No']])
      + fixed('eng', 'My last engagement', [['le30', 'Within 30 days'], ['gt30', 'Over 30 days / never'], ['gt60', 'Over 60 days / never'], ['gt90', 'Over 90 days / never'], ['never', 'Never (no record)']])
      + fixed('trend', 'EWS trend (3 mo)', [['down', 'Declining'], ['flat', 'Stable'], ['up', 'Improving'], ['new', 'New (no history)'], ['none', 'No EWS']])
      + fixed('open', 'Open renewal', [['with', 'With opportunity'], ['without', 'Without opportunity']])
      + '<button type="button" class="ha-btn" data-ha="clear">Clear filters</button>';
  }
  const syncFilters = () => document.querySelectorAll('[data-hf]').forEach(el => { el.value = F[el.dataset.hf]; });
  const kpi = (label, value, sub = '') => `<div class="ha-card ha-kpi"><div class="l">${label}</div><div class="v">${esc(value)}</div><div class="s">${esc(sub)}</div></div>`;

  function drawAccounts() {
    const rows = filtered(), withOpp = rows.filter(r => r.p);
    $('#ha-kpis').innerHTML = [
      kpi('Accounts', rows.length.toLocaleString(), `of ${ROWS.length.toLocaleString()} active`),
      kpi('Account ARR', usd(B.sum(rows, r => r.a.arr)), 'Customer Hierarchy Total ARR'),
      kpi('Open renewals', B.sum(rows, r => r.opps.length).toLocaleString(), `${withOpp.length} with an open opportunity`),
      kpi('ARR with open renewal', usd(B.sum(withOpp, r => r.a.arr))),
      kpi('Worst-case risk', usd(B.sum(withOpp, r => r.p.riskWorst)), 'sum of Renewal Risk – Worst Case'),
      kpi('Red / Confirmed', withOpp.filter(r => ['Red', 'Confirmed Churn', 'Confirmed Downgrade'].includes(r.p.renewalStatus)).length, 'Red + Confirmed churn/downgrade'),
    ].join('');
    drawCharts();
    drawTable(rows);
  }
  // Each chart respects every filter except the one it sets itself.
  function drawCharts() {
    const by = new Map();
    filtered('qtr').filter(r => r.fq).forEach(r => {
      const o = by.get(r.fq.key) || { label: r.fq.label, arr: 0, n: 0 };
      o.arr += r.a.arr || 0; o.n++;
      by.set(r.fq.key, o);
    });
    const list = [...by.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]), max = Math.max(1, ...list.map(x => x.arr)), now = nowQ().label;
    $('#ha-bars').innerHTML = list.length ? list.map(b => `<button type="button" class="ha-bar ${b.label === now ? 'now' : ''} ${F.qtr === b.label ? 'sel' : ''}" data-ha="qtr" data-v="${b.label}" title="${b.label}: ${usd(b.arr)} · ${b.n} renewals" aria-pressed="${F.qtr === b.label}">
      <span class="val">${usd(b.arr)}</span><span class="fill" style="height:${Math.max(2, b.arr / max * 105)}px"></span><span class="lab">${b.label} · ${b.n}</span></button>`).join('') : '<div class="ha-empty">No renewals match these filters</div>';
    const cnt = new Map();
    filtered('status').forEach(r => { if (r.p) { const s = r.p.renewalStatus || '__none__'; cnt.set(s, (cnt.get(s) || 0) + 1); } });
    $('#ha-chips').innerHTML = [...statuses(), '__none__'].filter(s => cnt.has(s) || F.status === s).map(s =>
      `<button type="button" class="ha-chip ha-st-${slug(s)} ${F.status === s ? 'sel' : ''}" data-ha="status" data-v="${esc(s)}" aria-pressed="${F.status === s}"><span class="ha-dot"></span>${s === '__none__' ? '(no status)' : esc(s)} <b>${cnt.get(s) || 0}</b></button>`).join('') || dash;
  }
  function drawTable(rows) {
    const table = body => `<div class="ha-tablewrap" role="region" aria-label="Accounts and their open renewal" tabindex="0"><table class="ha-tbl"><thead><tr>${headHtml()}</tr></thead><tbody>${body}</tbody></table></div>`;
    if (!rows.length) {
      $('#ha-table').innerHTML = `${table(`<tr><td colspan="${COLS.length}" class="ha-empty">No accounts match the filters.</td></tr>`)}<div class="ha-more"></div>`;
      return;
    }
    const body = rows.slice(0, SHOWN).map(r => {
      const a = r.a, p = r.p, multi = r.opps.length > 1;
      const sf = onlyLinks(link('Cases', B.sfUrl('Account', a.sfId, 'related/Cases/view')),
        p ? link(`Opps${multi ? ` (${r.opps.length})` : ''}`, multi ? B.sfUrl('Account', a.sfId, 'related/Opportunities/view') : B.sfUrl('Opportunity', p.sfId)) : '').join('');
      return `<tr>
        <td class="ha-name" title="${esc(a.name)}">${link(esc(a.name), B.accountUrl(a))}</td>
        <td>${esc(a.accountOwner)}</td><td>${esc(r.rep) || dash}</td>
        <td class="ha-num">${a.activeSubdomains ?? ''}</td><td class="ha-num">${usd(a.arr)}</td><td class="ha-num">${ewsCell(r)}</td>
        <td>${engCell(a)}</td><td>${tasksCell(r)}</td>
        <td>${p && p.closeDate ? day(p.closeDate) : dash}</td><td>${r.fq ? esc(r.fq.label) : dash}</td>
        <td>${p && p.termType ? esc(p.termType) : dash}</td><td>${p && p.autorenew != null ? (p.autorenew ? 'Yes' : 'No') : dash}</td>
        <td>${p ? pill(p.renewalStatus) : ''}</td>
        <td class="ha-num ${p && p.riskWorst < 0 ? 'neg' : ''}">${p ? usd(p.riskWorst) : ''}</td>
        <td class="ha-links">${sf}</td>
        <td>${p ? `<button type="button" class="ha-btn" data-ha="edit" data-v="${a.id}">Edit</button>` : ''}</td>
        <td><button type="button" class="ha-btn" data-ha="health" data-v="${a.id}" title="Build a health check request for the AI">Health check</button></td>
        <td><button type="button" class="ha-btn" data-ha="panel" data-v="${a.id}" title="Open this account's record in MiniCRM">Record</button></td></tr>`;
    }).join('');
    $('#ha-table').innerHTML = `${table(body)}
      <div class="ha-more">${rows.length > SHOWN ? `<button type="button" class="ha-btn" data-ha="more">Show more (${SHOWN} of ${rows.length})</button>` : `<span class="ha-sub">${B.plural(rows.length, 'account')}</span>`}</div>`;
  }
  async function renderAccounts() {
    await B.ensure();
    if (!on('accounts')) return;
    prep();
    setChrome(); // the line under the title and the counts need the data just loaded
    $('#content').innerHTML = `<div class="ha">${tabsHtml('accounts')}
      <section class="ha-kpis" id="ha-kpis" aria-label="Key metrics"></section>
      <section class="ha-panels">
        <div class="ha-card ha-panel"><h2>ARR by renewal fiscal quarter (click to filter)</h2><div class="ha-bars" id="ha-bars"></div></div>
        <div class="ha-card ha-panel"><h2>Renewal Status (click to filter)</h2><div class="ha-chips" id="ha-chips"></div></div>
      </section>
      <section class="ha-card ha-filters" id="ha-filters">${filtersHtml()}</section>
      <section class="ha-card" id="ha-table"></section></div>`;
    syncFilters();
    drawAccounts();
  }
  // The line under the heading, the same on both pages. Salesforce is read by Update data or
  // by the AI: the later of the two is when the data was loaded.
  function headSub() {
    const d = B.data, loaded = B.maxDate(B.lastSfUpdate(), B.lastAiUpdate()), ews = B.maxDate(...d.accounts.map(a => a.ewsAsOf));
    if (!d.asOf) return 'Loading…';
    return [d.settings.csmName || d.settings.csmEmail, loaded ? `Salesforce data loaded ${stamp(loaded)}` : 'Salesforce data not loaded yet',
      `fiscal year starts in February (today: ${nowQ().label})`, ews ? `EWS snapshot ${String(ews).slice(0, 10)}` : ''].filter(Boolean).join(' · ');
  }
  function exportCsv() {
    const head = ['Account', 'Account Owner', 'Renewal Rep', 'Active subdomains', 'ARR', 'EWS', 'EWS 1 mo ago', 'EWS 3 mo ago', 'EWS 6 mo ago', 'EWS trend (3 mo)', 'Last engagement date', 'Last engagement type',
      'Open tasks not started', 'Open tasks in progress', 'Open tasks waiting', 'Renewal date', 'Fiscal qtr', 'Term type', 'Auto renew', 'Renewal status', 'Risk most likely', 'Risk best', 'Risk worst', 'Account link', 'Cases link', 'Opportunity link'];
    const lines = filtered().map(r => {
      const a = r.a, p = r.p, t = r.tasks;
      return [a.name, a.accountOwner, r.rep, a.activeSubdomains, a.arr, a.ews, a.ewsM1, a.ewsM3, a.ewsM6, r.tr ? r.tr.dir + (r.tr.d != null ? ' ' + r.tr.d : '') : '', a.lastEngDate, a.lastEngType,
        t ? t.ns : 0, t ? t.ip : 0, t ? t.w : 0, p ? p.closeDate : '', r.fq ? r.fq.label : '', p ? p.termType : '', p && p.autorenew != null ? (p.autorenew ? 'Yes' : 'No') : '', p ? p.renewalStatus : '',
        p ? p.riskMostLikely : '', p ? p.riskBest : '', p ? p.riskWorst : '', B.accountUrl(a), B.sfUrl('Account', a.sfId, 'related/Cases/view'), p ? B.sfUrl('Opportunity', p.sfId) : ''].map(B.csvCell).join(',');
    });
    B.download('my-accounts.csv', [head.map(B.csvCell).join(','), ...lines].join('\n'));
  }

  // ================================================================ edit panels (opportunity, task)
  // `edit` is what the side panel is editing: { kind: 'opp' | 'task', … }, or null.
  let edit = null;
  const FIELD_NAMES = { riskMostLikely: 'Renewal Risk – Most Likely', riskBest: 'Renewal Risk – Best Case', riskWorst: 'Renewal Risk – Worst Case', renewalStatus: 'Renewal Status', csgNotes: 'CSG Notes', nextStep: 'Next Step', currentStatus: 'Current Status', status: 'Status', comments: 'Comments' };
  const closeBtn = '<button class="ha-btn" id="drawer-close" type="button" aria-label="Close">✕</button>';
  const panelHead = (kind, title, linksHtml) => `<header class="ha-dhead"><div><div class="ha-sub">${kind}</div><h2>${esc(title)}</h2><div class="ha-links ha-sub">${linksHtml}</div></div>${closeBtn}</header>`;
  const footHtml = () => `<footer class="ha-dfoot"><span class="ha-sub" id="ha-msg"></span>
    <button type="button" class="ha-btn" data-ha="cancel">Cancel</button><button type="button" class="ha-btn primary" id="ha-save" data-ha="save" disabled>${saveLabel()}</button></footer>`;
  // A text box with its "Insert date at top" button, as that page has under CSG notes and comments.
  const textField = (k, label, value) => `<div class="ha-field" data-k="${k}"><label for="ha-text-${k}">${label}</label><textarea id="ha-text-${k}" data-hk="${k}">${esc(norm(value))}</textarea>
    <div><button type="button" class="ha-btn" data-ha="stamp" data-v="${k}">Insert date at top</button></div></div>`;
  // A short text box of the renewal with the day Salesforce last saw it change. That day is
  // Salesforce's own: it is read back after a save and cannot be typed.
  const shortField = (k, value, changed) => `<div class="ha-field short" data-k="${k}"><label for="ha-text-${k}">${FIELD_NAMES[k]}</label><textarea id="ha-text-${k}" data-hk="${k}">${esc(norm(value))}</textarea>
    <div class="ha-sub">${changed ? `Last changed in Salesforce on ${day(changed)}` : 'No change date in Salesforce yet'}</div></div>`;
  function showPanel(html) {
    const d = $('#drawer');
    d.innerHTML = html;
    if (!d.open) d.showModal();
    state.drawerGuard = () => !edit || !Object.keys(edit.dirty).length || window.confirm('You have unsaved changes. Close anyway?');
  }
  $('#drawer').addEventListener('close', () => { edit = null; }); // however it was closed

  function openOpp(accountId, oppId) {
    const r = ROWS.find(x => x.a.id === accountId);
    if (!r || !r.opps.length) return;
    const o = r.opps.find(x => x.id === oppId) || r.opps[0];
    edit = { kind: 'opp', r, o, dirty: {} };
    const sw = r.opps.length > 1 ? `<label class="ha-field"><span>Opportunity (${r.opps.length} open)</span><select id="ha-opp">${r.opps.map(x => `<option value="${x.id}" ${x.id === o.id ? 'selected' : ''}>${esc(x.name || x.sfId)} · ${x.closeDate ? day(x.closeDate) : 'no date'}</option>`).join('')}</select></label>` : '';
    const num = (k, label) => `<label class="ha-field" data-k="${k}"><span>${label}</span><input data-hk="${k}" type="number" step="0.01" inputmode="decimal" value="${o[k] ?? ''}"></label>`;
    const options = [...new Set([...B.data.picklists.renewalStatuses, o.renewalStatus].filter(Boolean))];
    showPanel(`${panelHead('Open renewal opportunity', r.a.name, onlyLinks(link('Open opportunity in Salesforce ↗', B.sfUrl('Opportunity', o.sfId)), link('Cases', B.sfUrl('Account', r.a.sfId, 'related/Cases/view'))).join(' · '))}
      <div class="ha-dbody" id="ha-body">${sw}
        <dl class="ha-info"><dt>Opportunity</dt><dd>${esc(o.name) || dash}</dd><dt>Stage</dt><dd>${esc(o.stage) || dash}</dd>
          <dt>Renewal date</dt><dd>${o.closeDate ? `${day(o.closeDate)} (${fq(o.closeDate).label})` : dash}</dd><dt>Account ARR</dt><dd>${usd(r.a.arr)}</dd></dl>
        <div id="ha-conflict"></div>
        <div class="ha-row3">${num('riskMostLikely', FIELD_NAMES.riskMostLikely)}${num('riskBest', FIELD_NAMES.riskBest)}${num('riskWorst', FIELD_NAMES.riskWorst)}</div>
        <div class="ha-sub ha-hint">Use negative values for ARR at risk (e.g. -38888.64), same as in Salesforce.</div>
        <div><label class="ha-field" data-k="renewalStatus"><span>Renewal Status</span><select data-hk="renewalStatus"><option value=""></option>${options.map(s => `<option ${s === o.renewalStatus ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>${listsNote('renewal status')}</div>
        ${shortField('nextStep', o.nextStep, o.nextStepDate)}
        ${shortField('currentStatus', o.currentStatus, o.currentStatusDate)}
        ${textField('csgNotes', 'CSG Notes', o.csgNotes)}
      </div>${footHtml()}`);
    checkDirty();
    $('[data-hk="riskMostLikely"]').focus();
  }
  // The account of a task in Salesforce, also when the account is not in the book.
  const taskAcctUrl = t => { const a = t.accountId != null ? B.account(t.accountId) : null; return a ? B.accountUrl(a) : B.sfUrl('Account', t.accountSfId); };
  function openTask(id) {
    const t = B.data.tasks.find(x => x.id === id);
    if (!t) return;
    edit = { kind: 'task', t, dirty: {} };
    showPanel(`${panelHead('Task assigned to me', t.title, onlyLinks(link('Open task in Salesforce ↗', B.sfUrl('Task', B.sfTaskId(t))), t.accountName ? link(esc(t.accountName) + ' ↗', taskAcctUrl(t)) : '').join(' · '))}
      <div class="ha-dbody" id="ha-body">
        <dl class="ha-info"><dt>Related to</dt><dd>${esc(t.related || t.accountName) || dash}</dd><dt>Type</dt><dd>${esc(t.type) || dash}</dd>
          <dt>Due date</dt><dd>${t.due ? day(t.due) : 'none'}</dd><dt>Priority</dt><dd>${esc(t.priority) || dash}</dd></dl>
        <div id="ha-conflict"></div>
        <div><label class="ha-field" data-k="status"><span>Status</span><select data-hk="status">${statusNames(t.status).map(s => `<option ${s === t.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>${listsNote('task status')}</div>
        ${textField('comments', 'Comments', t.comments)}
      </div>${footHtml()}`);
    checkDirty();
    $('[data-hk="comments"]').focus();
  }
  // Puts a value in a box of the form; a list gets the value added when it does not offer it.
  function setBox(box, v) {
    const s = v == null ? '' : typeof v === 'string' ? norm(v) : String(v);
    if (box.tagName === 'SELECT' && ![...box.options].some(o => o.value === s)) box.add(new Option(s, s));
    box.value = s;
  }
  // What the form holds, in the shape the API takes.
  function formVals() {
    const v = {};
    document.querySelectorAll('#ha-body [data-hk]').forEach(el => {
      const k = el.dataset.hk;
      v[k] = el.type === 'number' ? (el.value === '' ? null : Number(el.value)) : k === 'renewalStatus' ? el.value || null : el.value;
    });
    return v;
  }
  function checkDirty() {
    if (!edit) return;
    const rec = edit.kind === 'opp' ? edit.o : edit.t, v = formVals(), d = {};
    for (const k in v) {
      const was = typeof v[k] === 'string' ? norm(rec[k]) : (rec[k] === '' ? null : rec[k] ?? null);
      if (v[k] !== was) d[k] = v[k];
    }
    edit.dirty = d;
    const n = Object.keys(d).length;
    document.querySelectorAll('#ha-body .ha-field[data-k]').forEach(el => el.classList.toggle('changed', el.dataset.k in d));
    $('#ha-save').disabled = !n;
    $('#ha-msg').textContent = n ? `${n} field${n === 1 ? '' : 's'} changed` : '';
  }
  // Salesforce holds something newer than MiniCRM did: show it and let the CSM choose.
  function showConflict(current) {
    const show = v => (v == null || v === '' ? '(empty)' : String(v)), one = Object.keys(current).length === 1;
    $('#ha-conflict').innerHTML = `<div class="notice bad" role="alert"><b>Salesforce has a newer value.</b> Someone changed ${one ? 'this field' : 'these fields'} in Salesforce after MiniCRM last read ${one ? 'it' : 'them'}. Nothing was saved.
      ${Object.entries(current).map(([k, v]) => `<div class="conflict"><span>${esc(FIELD_NAMES[k] || k)}</span><pre>${esc(show(v))}</pre></div>`).join('')}
      <div class="banner-actions"><button type="button" class="ha-btn sm" data-ha="take">Use Salesforce's value</button><button type="button" class="ha-btn sm" data-ha="force">Overwrite Salesforce with mine</button></div></div>`;
    edit.current = current;
    $('#ha-conflict').scrollIntoView({ block: 'nearest' });
  }
  async function savePanel(force) {
    if (!edit || !Object.keys(edit.dirty).length) return;
    const btn = $('#ha-save'), q = force ? '?force=1' : '';
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
      let message;
      if (edit.kind === 'opp') {
        const o = await api(`/opportunities/${edit.o.id}${q}`, { method: 'PATCH', body: edit.dirty });
        B.replaceAccount(await api('/accounts/' + edit.r.a.id)); // its renewal status follows the renewal
        message = o.sfSync ? o.sfSync.message : 'Saved';
      } else {
        const res = await api(`/tasks/${edit.t.id}${q}`, { method: 'PATCH', body: edit.dirty });
        applyTask(res);
        message = res.removed ? 'Task completed. Removed from open tasks.' : res.task.sfSync ? res.task.sfSync.message : 'Task saved';
      }
      edit.dirty = {};
      closeDrawer(true);
      toast(message);
      prep();
      setChrome();
      if (on('accounts')) drawAccounts(); else if (on('tasks')) drawTasks();
    } catch (e) {
      btn.disabled = false; btn.textContent = saveLabel();
      if (e.status === 409 && e.data && e.data.conflict) showConflict(e.data.current || {}); else fail(e);
    }
  }
  function stampDate(k) {
    const d = new Date(), y = String(d.getFullYear());
    // CSG notes carry the full year and task comments the short one, as csm-dashboard wrote them.
    const s = `${B.pad2(d.getMonth() + 1)}/${B.pad2(d.getDate())}/${k === 'csgNotes' ? y : y.slice(2)} - `;
    const ta = $(`[data-hk="${k}"]`);
    ta.value = s + '\n' + ta.value;
    ta.focus();
    ta.setSelectionRange(s.length, s.length);
    checkDirty();
  }
  // After the lists were read from Salesforce: offer them in the open form, keeping what was typed.
  function refillStatus() {
    const opp = edit.kind === 'opp', box = $(`[data-hk="${opp ? 'renewalStatus' : 'status'}"]`), cur = box.value;
    const names = opp ? [...new Set([...B.data.picklists.renewalStatuses, edit.o.renewalStatus, cur].filter(Boolean))] : statusNames(cur);
    box.innerHTML = (opp ? '<option value=""></option>' : '') + names.map(s => `<option ${s === cur ? 'selected' : ''}>${esc(s)}</option>`).join('');
    document.querySelectorAll('#ha-body .lists-note').forEach(n => n.remove());
  }

  // ================================================================ Health check request
  // What the health check tells the AI to read. The names of a company's own tables belong
  // with its data, not in this file: the CSM writes them once and they are kept in the settings.
  const GENERAL_SOURCES = `1. Snowflake: the customer health score of this account (match on the Salesforce Account Id above): user deployment and responder reach, product adoption, the overall health score and NPS.
2. Salesforce: open Cases for this account (count, priority, age, subjects) and the open renewal opportunity above.`;
  const sources = () => B.data.settings.healthSources || GENERAL_SOURCES;
  function buildPrompt(r) {
    const a = r.a, p = r.p, t = r.tasks, me = B.data.settings.csmName || B.data.settings.csmEmail || 'n/a';
    const lines = [
      `Account: ${a.name}`, `Salesforce Account Id: ${a.sfId || 'n/a'}`,
      `Account Owner: ${a.accountOwner || 'n/a'} | Renewal Rep: ${r.rep || 'n/a'} | CSM: ${me}`,
      `Account ARR: ${usd(a.arr)} | Active subdomains: ${a.activeSubdomains ?? 'n/a'}${p && p.subdomain ? ' (' + p.subdomain + ')' : ''}`,
      p ? `Open renewal opportunity: ${p.name} (${p.sfId}) | stage ${p.stage} | renewal date ${p.closeDate} (${r.fq ? r.fq.label : 'n/a'}) | term ${p.termType || 'n/a'} | auto-renew ${p.autorenew ? 'yes' : 'no'}`
        : 'Open renewal opportunity: none found',
      p ? `Renewal status: ${p.renewalStatus || 'none'} | Renewal Risk most likely/best/worst: ${na(p.riskMostLikely)} / ${na(p.riskBest)} / ${na(p.riskWorst)}` : null,
      a.ews != null ? `EWS (0-100): now ${a.ews}, 1 mo ago ${na(a.ewsM1)}, 3 mo ago ${na(a.ewsM3)}, 6 mo ago ${na(a.ewsM6)} -> ${r.tr.dir + (r.tr.d != null ? ' ' + sign(r.tr.d) + ' vs ' + r.tr.base : '')} (snapshot ${a.ewsAsOf || 'n/a'})` : 'EWS: no data',
      a.lastEngDate ? `My last engagement: ${a.lastEngDate} (${a.lastEngType}) "${a.lastEngSubject}"` : 'My last engagement: no record owned by me',
      t ? `My open tasks: ${t.ns} not started, ${t.ip} in progress, ${t.w} waiting on someone else` : 'My open tasks: none',
      p && p.csgNotes ? `Latest CSG notes (most recent first):\n${norm(p.csgNotes).slice(0, 900)}` : null,
    ].filter(Boolean).join('\n');
    return `You are helping me, a Customer Success Manager, run a quick health check on one account. Keep the answer short and specific.

## Account context (from my CSM dashboard)
${lines}

## What to pull live before answering
${sources()}

## Output format
1. **Account status** - 3 sentences max: where the account stands today and what changed recently.
2. **Risk: Low / Medium / High / Critical (score 0-100)** with a 3-row table showing the signal, the evidence and the sub-score:
   - Deployment (weight 40%)
   - Adoption (weight 35%)
   - Open cases (weight 25%)
   Then adjust by up to +/-10 for renewal proximity (renewal within 90 days raises risk) and the EWS trend, and say which adjustment you applied.
3. **Recommended next steps for the CSM** - 3 to 5 prioritized actions, each with a concrete owner and timing (this week / before renewal).

Rules: only use numbers you actually retrieved or that are in the context above; say "not available" if a source returns nothing. Do not invent customer facts.`;
  }
  let healthRow = null;
  function openHealth(id) {
    const r = ROWS.find(x => x.a.id === id);
    if (!r) return;
    healthRow = r;
    const own = !!B.data.settings.healthSources;
    B.openModal(`<div class="ha-hc"><div class="ha-hc-head"><h2>Health check</h2><button type="button" class="ha-btn" data-modal-close aria-label="Close">✕</button></div>
      <p class="ha-sub">${esc(r.a.name)}: copy this prompt and paste it into an AI chat that has your Snowflake and Salesforce connectors. It already includes the account context from this page.</p>
      <textarea id="ha-prompt" spellcheck="false" aria-label="Health check prompt">${esc(buildPrompt(r))}</textarea>
      <details class="more-box" ${own ? '' : 'open'}><summary>What the AI is told to read${own ? '' : ' (a general description for now)'}</summary>
        <p class="ha-sub">Name the tables and fields your team uses for the health score, so the AI reads exactly those. The text is kept in MiniCRM's database, not in the program, and goes into every health check.</p>
        <textarea id="ha-src-text" class="prompt-box short" spellcheck="false" aria-label="What the AI is told to read">${esc(sources())}</textarea>
        <div class="banner-actions"><button type="button" class="ha-btn sm" id="ha-src-save">Save for every health check</button><button type="button" class="ha-btn sm" id="ha-src-reset">Back to the general description</button></div>
      </details>
      <div class="ha-hc-foot"><span class="ha-sub" id="ha-hc-msg" role="status"></span><button type="button" class="ha-btn primary" id="ha-prompt-copy">Copy prompt</button></div></div>`);
  }
  // Copies the prompt and says so next to the button, as that page does.
  async function copyHealth() {
    const say = text => { const m = $('#ha-hc-msg'); if (m) m.textContent = text; };
    try { await navigator.clipboard.writeText($('#ha-prompt').value); say('Copied. Paste it into your AI chat.'); } catch (e) { say('Could not copy. Select the text and copy it by hand.'); }
  }
  async function saveSources(text) {
    try {
      await B.saveSettings({ healthSources: text.trim() || null });
      $('#ha-src-text').value = sources();
      $('#ha-prompt').value = buildPrompt(healthRow);
      toast('Saved');
    } catch (e) { fail(e); }
  }

  // ================================================================ My tasks
  const TF = { q: '', due: '', prio: '', archived: false, account: '' };
  const DUP = { onlyFlagged: false, sort: 'count', cap: 25, open: new Set() };
  const COLCAP = {};
  // A task's account, also for accounts that are not in the book: the Salesforce id when
  // there is one.
  const acctKey = t => t.accountSfId || (t.accountId != null ? 'id:' + t.accountId : '');
  const nz = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const segs = s => nz(s).split('|').map(x => x.trim()).filter(Boolean);
  // The statuses a task can be given: Salesforce's list once it has been read, otherwise the
  // three open ones and whatever is already in use.
  function statusNames(current) {
    const p = B.data.picklists, labels = p.taskStatuses.map(s => s.label);
    return [...new Set([...(p.source === 'salesforce' ? labels : [...ACTIVE, ...labels]), ...sfTasks().map(t => t.status), current].filter(Boolean))];
  }
  const dueBadge = d => {
    if (!d) return '<span>No due date</span>';
    const n = daysAgo(d);
    return n > 0 ? `<span class="ha-overdue">Due ${day(d)} · ${n}d overdue</span>` : `<span>Due ${day(d)}</span>`;
  };
  function filteredTasks() {
    const q = TF.q.trim().toLowerCase();
    return sfTasks().filter(t => {
      if (TF.account && acctKey(t) !== TF.account) return false;
      if (!TF.archived && ARCHIVED.includes(t.status)) return false;
      if (q && !`${t.title} ${t.accountName} ${t.related} ${t.comments}`.toLowerCase().includes(q)) return false;
      const n = daysAgo(t.due);
      if (TF.due === 'overdue' && !(t.due && n > 0)) return false;
      if (TF.due === 'week' && !(t.due && n <= 0 && n >= -7)) return false;
      if (TF.due === 'none' && t.due) return false;
      if (TF.prio && t.priority !== TF.prio) return false;
      return true;
    });
  }
  // Accounts with two or more active tasks, with the ones that repeat a subject (duplicates)
  // or share a "|" segment of it (overlaps).
  function dupGroups() {
    const by = new Map();
    sfTasks().filter(t => ACTIVE.includes(t.status) && acctKey(t)).forEach(t => by.set(acctKey(t), [...(by.get(acctKey(t)) || []), t]));
    const out = [];
    by.forEach((list, key) => {
      if (list.length < 2) return;
      const exact = new Map(), overlap = new Map(), flagged = new Set(), bySeg = new Map();
      list.forEach(t => exact.set(nz(t.title), [...(exact.get(nz(t.title)) || []), t]));
      exact.forEach(ts => { if (ts.length > 1) ts.forEach(t => flagged.add(t.id)); });
      list.forEach(t => new Set(segs(t.title)).forEach(sg => bySeg.set(sg, [...(bySeg.get(sg) || []), t])));
      bySeg.forEach((ts, sg) => {
        if (ts.length > 1 && new Set(ts.map(t => nz(t.title))).size > 1) { overlap.set(sg, ts); ts.forEach(t => flagged.add(t.id)); }
      });
      const n = s => list.filter(t => t.status === s).length;
      out.push({
        key, account: list[0].accountName, url: taskAcctUrl(list[0]), inBook: list[0].accountId != null && !!B.account(list[0].accountId), list, flagged: flagged.size,
        dups: [...exact.values()].filter(ts => ts.length > 1).map(ts => ({ subject: ts[0].title, n: ts.length })), overs: [...overlap.keys()],
        oldest: list.map(t => t.due).filter(Boolean).sort()[0] || null,
        ns: n('Not Started'), ip: n('In Progress'), w: n('Waiting on someone else'), overdue: list.filter(t => t.due && daysAgo(t.due) > 0).length,
      });
    });
    return out;
  }
  const byDue = (a, b) => ((a.due || '9999') < (b.due || '9999') ? -1 : 1);
  function drawDupes() {
    let g = dupGroups();
    const total = g.length, withFlag = g.filter(x => x.dups.length || x.overs.length).length, exactN = g.filter(x => x.dups.length).length;
    if (DUP.onlyFlagged) g = g.filter(x => x.dups.length || x.overs.length);
    g.sort(DUP.sort === 'overdue' ? (a, b) => b.overdue - a.overdue || b.list.length - a.list.length
      : DUP.sort === 'flagged' ? (a, b) => b.flagged - a.flagged || b.list.length - a.list.length
        : (a, b) => b.list.length - a.list.length || b.overdue - a.overdue);
    const max = Math.max(1, ...g.map(x => x.list.length));
    const rows = g.slice(0, DUP.cap).map(x => {
      const flags = x.dups.map(d => `<span class="ha-flag d" title="Same subject ${d.n} times">Duplicate: ${esc(d.subject)} ×${d.n}</span>`).join('')
        + x.overs.map(o => `<span class="ha-flag o" title="Different tasks that share this topic">Overlap: ${esc(o)}</span>`).join('') || dash;
      const open = DUP.open.has(x.key);
      const od = x.oldest ? (daysAgo(x.oldest) > 0 ? `<span class="ha-overdue">${day(x.oldest)} · ${daysAgo(x.oldest)}d overdue</span>` : day(x.oldest)) : dash;
      return `<tr><td>${link(`<b>${esc(x.account)}</b>`, x.url)}${x.inBook ? '' : ' <span class="ha-muted">· not in your book</span>'}<div class="ha-dbar" style="width:${Math.round(x.list.length / max * 100)}%"></div></td>
        <td class="ha-num"><b>${x.list.length}</b></td><td class="ha-num">${x.ns}</td><td class="ha-num">${x.ip}</td><td class="ha-num">${x.w}</td><td>${flags}</td><td>${od}</td>
        <td><button type="button" class="ha-btn" data-ha="dup-open" data-v="${esc(x.key)}" aria-expanded="${open}">${open ? 'Hide' : 'Show'} tasks</button> <button type="button" class="ha-btn" data-ha="dup-filter" data-v="${esc(x.key)}" title="Show only this account in the board below">Filter board</button></td></tr>`
        + (open ? `<tr class="ha-dsub"><td colspan="8"><ul>${[...x.list].sort(byDue).map(t =>
          `<li>${link(esc(t.title), B.sfUrl('Task', B.sfTaskId(t)))} · ${esc(t.status)} · ${dueBadge(t.due)} <button type="button" class="ha-btn xs" data-ha="task" data-v="${t.id}">Edit</button></li>`).join('')}</ul></td></tr>` : '');
    }).join('');
    $('#ha-dupes').innerHTML = `<div class="hd"><h2>Accounts with multiple active tasks <span class="ha-muted">(Not Started, In Progress, Waiting on someone else)</span></h2>
        <div class="ctl"><label class="ha-check"><input type="checkbox" id="ha-dup-only" ${DUP.onlyFlagged ? 'checked' : ''}> Only duplicates / overlaps</label>
          <label>Sort <select id="ha-dup-sort">${[['count', 'Most tasks'], ['flagged', 'Most duplicated'], ['overdue', 'Most overdue']].map(([v, l]) => `<option value="${v}" ${DUP.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div></div>
      <div class="ha-sub lead"><b>${total}</b> accounts have 2+ active tasks · <b>${withFlag}</b> have duplicates or overlaps (${exactN} with identical subjects). "Overlap" means different tasks that share a topic, such as the same segment between "|" in the subject.</div>`
      + (g.length ? `<div class="ha-tablewrap"><table class="ha-tbl"><thead><tr><th>Account</th><th class="ha-num">Active</th><th class="ha-num">Not started</th><th class="ha-num">In progress</th><th class="ha-num">Waiting</th><th>Duplicates / overlaps</th><th>Oldest due</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
        + (g.length > DUP.cap ? `<div class="ha-more"><button type="button" class="ha-btn" data-ha="dup-more">Show more (${DUP.cap} of ${g.length})</button></div>` : '')
        : '<div class="ha-empty">No accounts match.</div>');
  }
  function taskCard(t) {
    const meta = [t.accountName ? link(esc(t.accountName), taskAcctUrl(t), '', 'ha-acct') : '',
      t.related && t.related !== t.accountName ? `<span>${esc(t.related)}</span>` : '', dueBadge(t.due),
      t.priority && t.priority !== 'Normal' ? `<span class="ha-badge ${t.priority === 'High' ? 'high' : ''}">${esc(t.priority)}</span>` : '', t.type ? `<span>${esc(t.type)}</span>` : ''].join('');
    return `<div class="ha-tcard" data-tid="${t.id}">
      <div class="subj">${link(esc(t.title), B.sfUrl('Task', B.sfTaskId(t)))}</div>
      <div class="meta">${meta}</div>
      ${t.comments ? `<div class="cm">${esc(norm(t.comments))}</div>` : ''}
      <div class="acts"><select data-hstatus="${t.id}" aria-label="Status">${statusNames(t.status).map(s => `<option ${s === t.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select><button type="button" class="ha-btn" data-ha="task" data-v="${t.id}">Edit</button></div></div>`;
  }
  function drawTasks() {
    drawDupes();
    const all = filteredTasks(), tasks = sfTasks();
    const chipTask = TF.account ? tasks.find(t => acctKey(t) === TF.account) : null;
    const tab = $('#ha-tab-tasks'); // Main view has no tabs
    if (tab) tab.textContent = tasksTab(); // a task that was closed is no longer counted
    $('#ha-tchip').innerHTML = TF.account ? `<span class="ha-chipx">Account: ${esc(chipTask ? chipTask.accountName : 'account')} <button type="button" class="ha-btn" data-ha="chip-clear" aria-label="Show every account">✕</button></span>` : '';
    const over = all.filter(t => t.due && daysAgo(t.due) > 0).length, wk = all.filter(t => t.due && daysAgo(t.due) <= 0 && daysAgo(t.due) >= -7).length;
    $('#ha-tkpis').innerHTML = kpi('Tasks shown', all.length, `of ${tasks.length} open tasks assigned to me`) + kpi('Overdue', over, 'due date in the past')
      + kpi('Due in 7 days', wk) + kpi('No due date', all.filter(t => !t.due).length);
    const by = new Map();
    all.forEach(t => by.set(t.status, [...(by.get(t.status) || []), t]));
    $('#ha-board').innerHTML = statusNames().filter(n => ACTIVE.includes(n) || by.has(n)).map(n => {
      const list = (by.get(n) || []).sort(byDue), cap = COLCAP[n] || 40;
      return `<section class="ha-col" aria-label="${esc(n)}"><h3><span>${esc(n)}</span><span class="ha-badge">${list.length}</span></h3><div class="cards">`
        + (list.slice(0, cap).map(taskCard).join('') || '<div class="none">No tasks</div>')
        + (list.length > cap ? `<button type="button" class="ha-btn" data-ha="col-more" data-v="${esc(n)}">Show more (${cap} of ${list.length})</button>` : '') + '</div></section>';
    }).join('');
  }
  async function renderTasks() {
    await B.ensure();
    if (!on('tasks')) return;
    prep();
    setChrome();
    const prios = [...new Set(sfTasks().map(t => t.priority).filter(Boolean))], synced = B.data.synced.tasks;
    $('#content').innerHTML = `<div class="ha">${state.layout === KEY ? tabsHtml('tasks') : ''}${listsNote('task status')}
      <section class="ha-kpis" id="ha-tkpis" aria-label="Task metrics"></section>
      <section class="ha-card ha-panel ha-dup" id="ha-dupes" aria-label="Accounts with multiple active tasks"></section>
      <section class="ha-card ha-filters">
        <label class="ha-f grow"><span>Search subject, account or comments</span><input data-htf="q" type="search" autocomplete="off" value="${esc(TF.q)}"></label>
        <label class="ha-f"><span>Due date</span><select data-htf="due">${[['', 'All'], ['overdue', 'Overdue'], ['week', 'Due in next 7 days'], ['none', 'No due date']].map(([v, l]) => `<option value="${v}" ${TF.due === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="ha-f"><span>Priority</span><select data-htf="prio"><option value="">All</option>${prios.map(p => `<option ${TF.prio === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></label>
        <span id="ha-tchip"></span>
        <label class="ha-check"><input type="checkbox" data-htf="archived" ${TF.archived ? 'checked' : ''}> Show Deferred, Completed No Response and Not Applicable</label>
      </section>
      <section class="ha-board" id="ha-board" aria-label="Tasks by status"></section>
      <p class="ha-sub ha-foot">${synced ? `Tasks loaded ${stamp(synced)}.` : 'No Salesforce tasks have been loaded yet. Use "Update data" to read them from Salesforce.'} A status that closes the task in Salesforce takes it off this board.</p></div>`;
    drawTasks();
  }
  // Puts the result of a task save into the loaded data: changed, or gone when it was closed.
  function applyTask(res) {
    const i = B.data.tasks.findIndex(x => x.id === res.task.id);
    if (i < 0) return;
    if (res.removed) B.data.tasks.splice(i, 1); else B.data.tasks[i] = res.task;
  }
  async function quickStatus(id, status, sel) {
    const t = B.data.tasks.find(x => x.id === id), card = sel.closest('.ha-tcard');
    if (!t || status === t.status) return;
    card.classList.add('saving');
    const send = force => api(`/tasks/${id}${force ? '?force=1' : ''}`, { method: 'PATCH', body: { status } });
    try {
      let res;
      try { res = await send(false); } catch (e) {
        // Someone changed it in Salesforce meanwhile: ask before overwriting.
        if (!(e.status === 409 && e.data && e.data.conflict)) throw e;
        if (!window.confirm(`In Salesforce this task is now "${e.data.current.status}". Set it to "${status}" anyway?`)) throw new Error('Left as it is in Salesforce. Use "Update data" to bring the change in.');
        res = await send(true);
      }
      applyTask(res);
      toast(res.removed ? `Marked ${status}. Removed from open tasks.` : `Status set to ${status}`);
      prep();
      setChrome();
      drawTasks();
    } catch (e) {
      card.classList.remove('saving');
      sel.value = t.status;
      fail(e);
    }
  }

  // ================================================================ events
  $('#content').addEventListener('click', e => {
    if (!here()) return;
    const th = e.target.closest('th[data-hsort]');
    if (th) { const k = th.dataset.hsort; SORT = { key: k, dir: SORT.key === k ? -SORT.dir : 1 }; return drawAccounts(); }
    const el = e.target.closest('[data-ha]');
    if (!el) return;
    const v = el.dataset.v;
    switch (el.dataset.ha) {
      case 'qtr': F.qtr = F.qtr === v ? '' : v; SHOWN = 100; syncFilters(); return drawAccounts();
      case 'status': F.status = F.status === v ? '' : v; SHOWN = 100; syncFilters(); return drawAccounts();
      case 'clear': Object.keys(F).forEach(k => { F[k] = ''; }); SHOWN = 100; syncFilters(); return drawAccounts();
      case 'more': SHOWN += 200; return drawAccounts();
      case 'edit': return openOpp(Number(v));
      case 'health': return openHealth(Number(v));
      case 'panel': return openDrawer(v); // the account panel every view shares
      case 'task': return openTask(Number(v));
      case 'dup-open': DUP.open.has(v) ? DUP.open.delete(v) : DUP.open.add(v); return drawDupes();
      case 'dup-filter': TF.account = v; drawTasks(); return $('#ha-board').scrollIntoView({ behavior: 'smooth' });
      case 'dup-more': DUP.cap += 25; return drawDupes();
      case 'chip-clear': TF.account = ''; return drawTasks();
      case 'col-more': COLCAP[v] = (COLCAP[v] || 40) + 80; return drawTasks();
      case 'lists': return readLists();
    }
  });
  $('#content').addEventListener('input', e => {
    if (!here()) return;
    const t = e.target;
    if (t.dataset.hf) { F[t.dataset.hf] = t.value; SHOWN = 100; drawAccounts(); }
    if (t.dataset.htf === 'q') { TF.q = t.value; drawTasks(); }
  });
  $('#content').addEventListener('change', e => {
    if (!here()) return;
    const t = e.target;
    if (t.id === 'ha-dup-only') { DUP.onlyFlagged = t.checked; drawDupes(); }
    if (t.id === 'ha-dup-sort') { DUP.sort = t.value; drawDupes(); }
    if (t.dataset.htf && t.dataset.htf !== 'q') { TF[t.dataset.htf] = t.dataset.htf === 'archived' ? t.checked : t.value; drawTasks(); }
    if (t.dataset.hstatus) quickStatus(Number(t.dataset.hstatus), t.value, t);
  });
  async function readLists() {
    try {
      const p = await B.loadPicklists(true);
      if (p.source !== 'salesforce') throw new Error(p.error || 'Salesforce could not be read');
      toast('Status lists read from Salesforce');
      if (edit) refillStatus();
      if (on('tasks')) renderTasks(); else if (on('accounts')) renderAccounts();
    } catch (e) { fail(e); }
  }
  $('#drawer').addEventListener('click', e => {
    const el = e.target.closest('[data-ha]');
    if (!el || !edit) return;
    switch (el.dataset.ha) {
      case 'cancel': return closeDrawer();
      case 'save': return savePanel(false);
      case 'force': return savePanel(true);
      case 'stamp': return stampDate(el.dataset.v);
      case 'lists': return readLists();
      case 'take': // put Salesforce's values in the form; saving then stores them here too
        Object.entries(edit.current || {}).forEach(([k, v]) => { const box = $(`[data-hk="${k}"]`); if (box) setBox(box, v); });
        $('#ha-conflict').innerHTML = '';
        return checkDirty();
    }
  });
  const onEdit = e => {
    if (!edit) return;
    if (e.target.id === 'ha-opp') {
      if (e.type !== 'change') return;
      if (Object.keys(edit.dirty).length && !window.confirm('You have unsaved changes. Switch opportunity?')) { e.target.value = edit.o.id; return; }
      return openOpp(edit.r.a.id, Number(e.target.value));
    }
    if (e.target.closest('#ha-body')) checkDirty();
  };
  $('#drawer').addEventListener('input', onEdit);
  $('#drawer').addEventListener('change', onEdit);
  $('#modal').addEventListener('click', e => {
    if (e.target.closest('#ha-prompt-copy')) copyHealth();
    if (e.target.closest('#ha-src-save')) saveSources($('#ha-src-text').value);
    if (e.target.closest('#ha-src-reset')) saveSources('');
  });
  $('#page-actions').addEventListener('click', e => {
    if (!here()) return;
    const el = e.target.closest('[data-ha]');
    if (!el) return;
    if (el.dataset.ha === 'csv') exportCsv();
    if (el.dataset.ha === 'update') B.openUpdateRequest();
    if (el.dataset.ha === 'profile') B.openProfile(() => render());
  });

  // The buttons at the top right. "Update data" stands where that page has "Refresh from Salesforce".
  const actions = csv => () => `${csv ? '<button type="button" class="ha-btn" data-ha="csv">Export CSV</button>' : ''}
    <button type="button" class="ha-btn" data-ha="profile">About you</button><button type="button" class="ha-btn primary" data-ha="update">Update data</button>`;
  registerLayout(KEY, {
    label: 'Haroldo view',
    pages: [
      { key: 'accounts', title: 'My accounts', heading: 'My Accounts · Customer Success Manager', sub: headSub, icon: ICONS.accounts, render: renderAccounts, actions: actions(true) },
      { key: 'tasks', title: 'My tasks', heading: 'My Tasks · Customer Success Manager', sub: headSub, icon: ICONS.tasks, render: renderTasks, actions: actions(false), count: openTasks },
    ],
  });
})();
