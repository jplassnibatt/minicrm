'use strict';
// The view builder. A saved view is one table of accounts with the columns, filters, sorting
// and KPI cards someone picked. The server keeps the config as it is given (/api/views); this
// file decides what it means. Saved views show in the view selector under "Saved views".
//
// A config is { scope, columns, filters, sort, kpis }:
//   scope    "active" | "all" | "inactive"
//   columns  field keys, in order (the account name is always the first column)
//   filters  [{ field, op, value }], all of which an account must match
//   sort     { key, dir }: a field key or "name", and "asc" | "desc"
//   kpis     [{ label, metric, field, where }]: metric is count | sum | avg | min | max,
//            field a number field (not for count), where an optional condition like a filter
(() => {
  const B = window.Book, NEW = 'view-new';
  const mine = key => /^view-/.test(key);
  const dash = '<span class="muted">—</span>';
  const usd = n => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n);
  const fmtNum = n => n.toLocaleString('en-US', { maximumFractionDigits: 1 });
  // "25000", "25K", "1.2M" or "$25,000" as a number; null when it is not one.
  function parseNum(s) {
    const m = /^(-?)\$?(\d+(?:\.\d+)?)([km]?)$/i.exec(String(s).replace(/[,\s]/g, ''));
    return m ? (m[1] ? -1 : 1) * Number(m[2]) * ({ k: 1e3, m: 1e6 }[m[3].toLowerCase()] || 1) : null;
  }

  // ---------------------------------------------------------------- what a view can show
  // A row is one account: `a` the account, `p` its open renewal (the one its term end
  // follows; the first one when none has a term end), `n` how many open renewals it has and
  // `tasks` its open Salesforce tasks. Types: text, pick (text with few values), num, money,
  // date, bool.
  const A = k => r => r.a[k];
  const P = k => r => (r.p ? r.p[k] : null);
  const AD = k => r => (r.a.adoption ? r.a.adoption[k] : null);
  const FIELDS = [
    ['Account', 'owner', 'Account Owner', 'pick', A('accountOwner')],
    ['Account', 'status', 'Status', 'pick', A('status')],
    ['Account', 'arr', 'ARR', 'money', A('arr')],
    ['Account', 'bucket', 'Bucket', 'pick', A('bucketName')],
    ['Account', 'country', 'Country', 'pick', A('country')],
    ['Account', 'team', 'Team', 'pick', A('team')],
    ['Account', 'subdomain', 'Subdomain', 'text', A('subdomain')],
    ['Account', 'activeSubdomains', 'Active subdomains', 'num', A('activeSubdomains')],
    ['Renewal', 'termEnd', 'Term end', 'date', A('termEnd')],
    ['Renewal', 'days', 'Days to term end', 'num', A('days')],
    ['Renewal', 'fiscalQuarter', 'Fiscal quarter', 'pick', A('fiscalQuarter')],
    ['Renewal', 'contract', 'Termed / Evergreen', 'pick', A('termType')],
    ['Renewal', 'autorenew', 'AutoRenew', 'bool', A('autorenew')],
    ['Renewal', 'renewalStatus', 'Renewal status', 'pick', A('renewalStatus')],
    ['Renewal', 'renewalManager', 'Renewal manager', 'pick', A('renewalManager')],
    ['Renewal', 'openRenewals', 'Open renewals', 'num', r => r.n],
    ['Renewal', 'renewalRep', 'Renewal rep', 'pick', P('renewalRep')],
    ['Renewal', 'renewalRepManager', 'Renewal rep manager', 'pick', P('renewalRepManager')],
    ['Renewal', 'stage', 'Stage', 'pick', P('stage')],
    ['Renewal', 'closeDate', 'Close date', 'date', P('closeDate')],
    ['Renewal', 'termType', 'Term type', 'pick', P('termType')],
    ['Renewal', 'renewalAmount', 'Renewal amount', 'money', P('renewalAmount')],
    ['Renewal', 'riskMostLikely', 'Risk, most likely', 'money', P('riskMostLikely')],
    ['Renewal', 'riskBest', 'Risk, best case', 'money', P('riskBest')],
    ['Renewal', 'riskWorst', 'Risk, worst case', 'money', P('riskWorst')],
    ['Renewal', 'nextStep', 'Next step', 'text', P('nextStep')],
    ['Renewal', 'nextStepDate', 'Next step date', 'date', P('nextStepDate')],
    ['Renewal', 'currentStatus', 'Current status', 'text', P('currentStatus')],
    ['Renewal', 'currentStatusDate', 'Current status date', 'date', P('currentStatusDate')],
    ['Renewal', 'csgNotes', 'CSG notes', 'text', P('csgNotes')],
    ['Health', 'ews', 'EWS', 'num', A('ews')],
    ['Health', 'ewsM1', 'EWS 1 month ago', 'num', A('ewsM1')],
    ['Health', 'ewsM3', 'EWS 3 months ago', 'num', A('ewsM3')],
    ['Health', 'ewsM6', 'EWS 6 months ago', 'num', A('ewsM6')],
    ['Health', 'ewsChange', 'EWS change vs 3 months ago', 'num', r => (r.a.ews == null || r.a.ewsM3 == null ? null : Math.round((r.a.ews - r.a.ewsM3) * 10) / 10)],
    ['Health', 'users', 'Users', 'num', AD('users')],
    ['Health', 'contracted', 'Contracted seats', 'num', AD('contracted')],
    ['Health', 'deployedPct', 'Seats deployed (%)', 'num', AD('deployedPct')],
    ['Health', 'incMonth', 'Incidents this month', 'num', AD('incMonth')],
    ['Engagement', 'lastEmail', 'Last email', 'date', A('lastEmail')],
    ['Engagement', 'lastGong', 'Last Gong', 'date', A('lastGong')],
    ['Engagement', 'lastGongMine', 'My last Gong call', 'date', A('lastGongMine')],
    ['Engagement', 'lastEngDate', 'Last engagement', 'date', A('lastEngDate')],
    ['Engagement', 'lastEngType', 'Last engagement type', 'pick', A('lastEngType')],
    ['Engagement', 'contactStatus', 'Contact status', 'pick', A('contactStatus')],
    ['Engagement', 'lastContact', 'Last contact', 'date', A('lastContact')],
    ['Engagement', 'lastChannel', 'Last channel', 'pick', A('lastChannel')],
    ['Engagement', 'nextFollowup', 'Next follow-up', 'date', A('nextFollowup')],
    ['Engagement', 'followupNote', 'Follow-up task', 'text', A('followupNote')],
    ['Engagement', 'openTasks', 'Open Salesforce tasks', 'num', r => r.tasks],
    ['Tracking', 'risk', 'Risk flag', 'pick', A('risk')],
    ['Tracking', 'cadence', 'Cadence', 'pick', A('cadence')],
    ['Tracking', 'noteCount', 'Notes', 'num', A('noteCount')],
    ['Tracking', 'details', 'Details', 'text', A('details')],
    ['Tracking', 'aiUpdatedAt', 'Last AI update', 'date', A('aiUpdatedAt')],
    ['Tracking', 'sfUpdatedAt', 'Last read from Salesforce', 'date', A('sfUpdatedAt')],
    ['Tracking', 'sfPushedAt', 'Last sent to Salesforce', 'date', A('sfPushedAt')],
    ['Tracking', 'sfPushedWhat', 'What was sent to Salesforce', 'text', A('sfPushedWhat')],
  ].map(([group, key, label, type, get]) => ({ group, key, label, type, get }));
  const FIELD = Object.fromEntries(FIELDS.map(f => [f.key, f]));
  FIELD.pdArr = FIELD.arr; // "PD ARR" is gone: a saved view that still names it shows ARR
  // Looking a key up in a stored config: only a name that is really in the list counts.
  const own = (obj, k) => (typeof k === 'string' && Object.hasOwn(obj, k) ? obj[k] : undefined);
  const GROUPS = [...new Set(FIELDS.map(f => f.group))];
  const isNumber = f => f.type === 'num' || f.type === 'money';

  function rowsFor(scope) {
    const tasks = new Map();
    B.data.tasks.forEach(t => {
      if (t.salesforce && !t.closed && t.state !== 'discarded' && t.accountId != null) tasks.set(t.accountId, (tasks.get(t.accountId) || 0) + 1);
    });
    return B.data.accounts.filter(a => scope === 'all' || (a.status === 'Active') === (scope === 'active')).map(a => {
      const opps = B.renewals(a);
      return { a, p: B.primaryRenewal(a) || opps[0] || null, n: opps.length, tasks: tasks.get(a.id) || 0 };
    });
  }
  const isBlank = v => v == null || v === '';
  function sortVal(key, r) {
    if (key === 'name') return r.a.name.toLowerCase();
    const f = FIELD[key], v = f.get(r);
    if (isBlank(v)) return null;
    return f.type === 'bool' ? (v ? 1 : 0) : typeof v === 'string' ? v.toLowerCase() : v;
  }
  function cellHtml(f, r) {
    const v = f.get(r);
    if (isBlank(v)) return `<td${isNumber(f) ? ' class="r"' : ''}>${dash}</td>`;
    switch (f.type) {
      case 'money': return `<td class="r num${v < 0 ? ' neg' : ''}">${usd(v)}</td>`;
      case 'num': return `<td class="r num">${fmtNum(v)}</td>`;
      case 'date': return `<td>${fmtDate(B.dayOf(v))}</td>`;
      case 'bool': return `<td>${v ? 'Yes' : 'No'}</td>`;
      case 'pick': return `<td>${f.key === 'renewalStatus' ? statusPill(v) : esc(v)}</td>`;
      default: return `<td class="vb-text" title="${esc(v)}">${esc(v)}</td>`;
    }
  }

  // ---------------------------------------------------------------- conditions
  const OPS = {
    text: ['contains', 'is', 'isnot', 'empty', 'notempty'], pick: ['is', 'isnot', 'empty', 'notempty'],
    num: ['gte', 'lte', 'is', 'empty', 'notempty'], money: ['gte', 'lte', 'is', 'empty', 'notempty'],
    date: ['nextdays', 'olderdays', 'gte', 'lte', 'empty', 'notempty'], bool: ['is', 'empty', 'notempty'],
  };
  const opLabel = (op, type) => ({
    is: 'is', isnot: 'is not', contains: 'contains', empty: 'is empty', notempty: 'is not empty',
    gte: type === 'date' ? 'is on or after' : 'is at least', lte: type === 'date' ? 'is on or before' : 'is at most',
    nextdays: 'is within the next', olderdays: 'is more than',
  }[op]);
  const noValue = op => op === 'empty' || op === 'notempty';
  const inDays = op => op === 'nextdays' || op === 'olderdays';
  function validValue(f, op, v) {
    if (inDays(op)) return /^\d{1,5}$/.test(v);
    if (f.type === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(v);
    if (isNumber(f)) return parseNum(v) !== null;
    if (f.type === 'bool') return v === 'yes' || v === 'no';
    return v !== '';
  }
  // A condition as it is stored, or null when it cannot be applied: a field or comparison
  // this version does not know, or no usable value.
  function cond(c) {
    const f = c && typeof c === 'object' ? own(FIELD, c.field) : null;
    if (!f || !OPS[f.type].includes(c.op)) return null;
    if (noValue(c.op)) return { field: c.field, op: c.op };
    const value = String(c.value ?? '').trim();
    return validValue(f, c.op, value) ? { field: c.field, op: c.op, value } : null;
  }
  // An empty value matches only "is empty" and "is not <something>".
  function matches(c, r) {
    const f = FIELD[c.field], v = f.get(r);
    if (c.op === 'empty') return isBlank(v);
    if (c.op === 'notempty') return !isBlank(v);
    if (isBlank(v)) return c.op === 'isnot';
    if (f.type === 'bool') return v === (c.value === 'yes');
    if (isNumber(f)) { const n = parseNum(c.value); return c.op === 'is' ? v === n : c.op === 'gte' ? v >= n : v <= n; }
    if (f.type === 'date') {
      const d = B.dayOf(v), t = B.today();
      if (c.op === 'nextdays') { const n = B.daysBetween(t, d); return n >= 0 && n <= Number(c.value); }
      if (c.op === 'olderdays') return B.daysBetween(d, t) > Number(c.value);
      return c.op === 'gte' ? d >= c.value : d <= c.value;
    }
    const s = String(v).toLowerCase(), q = c.value.toLowerCase();
    return c.op === 'contains' ? s.includes(q) : (s === q) === (c.op === 'is');
  }
  // A stored condition in words: "Term end is within the next 90 days".
  function condText(c) {
    const f = FIELD[c.field], v = c.value;
    const shown = noValue(c.op) ? '' : inDays(c.op) ? B.plural(Number(v), 'day') + (c.op === 'olderdays' ? ' ago' : '')
      : f.type === 'date' ? fmtDate(v) : f.type === 'money' ? usd(parseNum(v)) : f.type === 'num' ? fmtNum(parseNum(v))
        : f.type === 'bool' ? (v === 'yes' ? 'Yes' : 'No') : `“${v}”`;
    return `${f.label} ${opLabel(c.op, f.type)}${shown ? ' ' + shown : ''}`;
  }

  // ---------------------------------------------------------------- configs
  const METRICS = { count: 'Count of accounts', sum: 'Sum of', avg: 'Average of', min: 'Lowest', max: 'Highest' };
  const SCOPES = { active: 'Active accounts', all: 'All accounts', inactive: 'Inactive accounts' };
  const blank = () => ({
    scope: 'active', columns: ['owner', 'arr', 'termEnd', 'renewalStatus', 'ews'], filters: [], sort: { key: 'termEnd', dir: 'asc' },
    kpis: [{ label: 'Accounts', metric: 'count' }, { label: 'ARR', metric: 'sum', field: 'arr' }],
  });
  const autoLabel = k => (k.metric === 'count' ? 'Accounts' : `${METRICS[k.metric]} ${FIELD[k.field].label}`);
  // A card as it is stored, or null when it cannot be shown.
  function card(k) {
    if (!k || typeof k !== 'object' || !own(METRICS, k.metric)) return null;
    const counted = k.metric === 'count', f = own(FIELD, k.field);
    if (!counted && !(f && isNumber(f))) return null;
    const where = k.where ? cond(k.where) : null;
    if (k.where && !where) return null;
    const out = { label: '', metric: k.metric, ...(counted ? {} : { field: k.field }), ...(where ? { where } : {}) };
    out.label = String(k.label ?? '').trim().slice(0, 40) || autoLabel(out);
    return out;
  }
  // The part of a config that can be applied, and how many of its parts cannot. A config may
  // have been written through the API or come from an import file, so nothing is assumed.
  function usable(config) {
    const c = config && typeof config === 'object' ? config : {};
    let skipped = 0;
    const keep = (items, fn) => (Array.isArray(items) ? items : []).map(fn).filter(x => x || (skipped++, false));
    const columns = [...new Set(keep(c.columns, k => (own(FIELD, k) ? k : null)))];
    const filters = keep(c.filters, cond), kpis = keep(c.kpis, card);
    const s = c.sort && typeof c.sort === 'object' ? c.sort : {};
    const known = s.key === 'name' || !!own(FIELD, s.key);
    if (s.key && !known) skipped++;
    return { scope: own(SCOPES, c.scope) ? c.scope : 'active', columns, filters, kpis, skipped, sort: { key: known ? s.key : 'name', dir: s.dir === 'desc' ? 'desc' : 'asc' } };
  }

  // ---------------------------------------------------------------- state
  const views = {};  // layout key -> { id, name, config } as saved on the server
  const drafts = {}; // layout key -> { id, name, config, base } while its settings are open
  const uis = {};    // layout key -> { q, sort, shown } for this visit
  let cameFrom = ''; // the view on screen when "New view…" was picked
  const uiOf = key => uis[key] || (uis[key] = { q: '', sort: null, shown: 100 });
  const snapshot = d => JSON.stringify([d.name, d.config]);
  // The settings as they are edited: every condition keeps a value, even an unfinished one.
  function draftOf(v) {
    const c = usable(v.config);
    const d = { id: v.id, name: v.name, config: {
      scope: c.scope, columns: c.columns, sort: c.sort,
      filters: c.filters.map(f => ({ value: '', ...f })),
      kpis: c.kpis.map(k => ({ field: 'arr', ...k, where: k.where ? { value: '', ...k.where } : null })) } };
    d.base = snapshot(d);
    return d;
  }

  // ---------------------------------------------------------------- the settings panel
  const groupOpts = (sel, only = () => true) => GROUPS.map(g => {
    const fs = FIELDS.filter(f => f.group === g && only(f));
    return fs.length ? `<optgroup label="${g}">${fs.map(f => `<option value="${f.key}"${f.key === sel ? ' selected' : ''}>${f.label}</option>`).join('')}</optgroup>` : '';
  }).join('');
  const opts = (pairs, sel) => pairs.map(([v, l]) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(l)}</option>`).join('');
  // The values a pick field has anywhere in the book, plus the one already chosen.
  function pickValues(f, current) {
    const seen = new Set(rowsFor('all').map(r => f.get(r)).filter(v => !isBlank(v)).map(String));
    if (f.key === 'renewalStatus') B.data.picklists.renewalStatuses.forEach(s => seen.add(s));
    if (current) seen.add(current);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }
  // The controls of one condition: field, comparison and value. `at` says which condition it
  // is: "f:2" the third filter, "k:1" the condition of the second card.
  function condHtml(c, at) {
    const f = FIELD[c.field], a = `data-vb-c="${at}"`;
    let value = '';
    if (inDays(c.op)) value = `<input ${a} data-p="value" class="vb-days" type="number" min="0" step="1" value="${esc(c.value)}" aria-label="Days"><span class="muted">${c.op === 'olderdays' ? 'days ago' : 'days'}</span>`;
    else if (noValue(c.op)) value = '';
    else if (f.type === 'date') value = `<input ${a} data-p="value" type="date" value="${esc(c.value)}" aria-label="Date">`;
    else if (f.type === 'bool') value = `<select ${a} data-p="value" aria-label="Value">${opts([['yes', 'Yes'], ['no', 'No']], c.value)}</select>`;
    else if (f.type === 'pick') value = `<select ${a} data-p="value" aria-label="Value"><option value="">Choose…</option>${opts(pickValues(f, c.value).map(v => [v, v]), c.value)}</select>`;
    else value = `<input ${a} data-p="value" type="text" value="${esc(c.value)}"${isNumber(f) ? ' placeholder="for example 25000 or 25K"' : ''} aria-label="Value">`;
    return `<select ${a} data-p="field" aria-label="Field">${groupOpts(c.field)}</select>
      <select ${a} data-p="op" aria-label="Comparison">${opts(OPS[f.type].map(o => [o, opLabel(o, f.type)]), c.op)}</select>${value}`;
  }
  const removeBtn = (what, i) => `<button type="button" class="link-btn danger" data-vb="${what}" data-i="${i}">Remove</button>`;
  function colsHtml(d) {
    const cols = d.config.columns;
    const arrow = (dir, i, label, off) => `<button type="button" data-vb="col-${dir}" data-i="${i}" aria-label="Move ${label} ${dir}"${off ? ' disabled' : ''}>${dir === 'left' ? '←' : '→'}</button>`;
    return '<span class="chip vb-col">Account</span>' + cols.map((k, i) => {
      const l = FIELD[k].label;
      return `<span class="chip vb-col">${l}${arrow('left', i, l, i === 0)}${arrow('right', i, l, i === cols.length - 1)}<button type="button" data-vb="col-del" data-i="${i}" aria-label="Remove ${l}">×</button></span>`;
    }).join('') + `<select id="vb-add-col" aria-label="Add a column"><option value="">Add a column…</option>${groupOpts('', f => !cols.includes(f.key))}</select>`;
  }
  const filtersHtml = d => d.config.filters.map((f, i) => `<div class="vb-line">${condHtml(f, 'f:' + i)}${removeBtn('del-filter', i)}</div>`).join('')
    + '<button type="button" class="link-btn" data-vb="add-filter">+ Add a filter</button>';
  const kpiRowsHtml = d => d.config.kpis.map((k, i) => {
    const at = `data-vb-k="${i}"`;
    return `<div class="vb-line"><input ${at} data-p="label" class="vb-label" type="text" maxlength="40" value="${esc(k.label)}" placeholder="${esc(autoLabel(k))}" aria-label="Card label">
      <select ${at} data-p="metric" aria-label="What the card shows">${opts(Object.entries(METRICS), k.metric)}</select>
      ${k.metric === 'count' ? '' : `<select ${at} data-p="field" aria-label="Field">${groupOpts(k.field, isNumber)}</select>`}
      <label class="vb-check"><input ${at} data-p="only" type="checkbox"${k.where ? ' checked' : ''}> only where</label>
      ${k.where ? condHtml(k.where, 'k:' + i) : ''}${removeBtn('del-kpi', i)}</div>`;
  }).join('') + '<button type="button" class="link-btn" data-vb="add-kpi">+ Add a card</button>';
  function editorHtml(d) {
    const c = d.config;
    return `<section class="panel panel-pad vb-editor" aria-label="View settings">
      <div class="vb-top">
        <label class="f grow"><span>Name</span><input id="vb-name" type="text" maxlength="60" value="${esc(d.name)}" placeholder="For example: Renewals this quarter" autocomplete="off"></label>
        <label class="f"><span>Accounts</span><select id="vb-scope">${opts(Object.entries(SCOPES), c.scope)}</select></label>
        <label class="f"><span>Sorted by</span><select id="vb-sort"><option value="name"${c.sort.key === 'name' ? ' selected' : ''}>Account</option>${groupOpts(c.sort.key)}</select></label>
        <label class="f"><span>Order</span><select id="vb-dir">${opts([['asc', 'Ascending'], ['desc', 'Descending']], c.sort.dir)}</select></label>
      </div>
      <h3>Columns</h3><div class="vb-cols" id="vb-cols">${colsHtml(d)}</div>
      <h3>Filters <span class="muted">an account is shown when it matches all of them</span></h3><div id="vb-filters">${filtersHtml(d)}</div>
      <h3>KPI cards <span class="muted">worked out over the accounts shown</span></h3><div id="vb-kpi-rows">${kpiRowsHtml(d)}</div>
      <div class="vb-foot"><span id="vb-msg" role="status"></span>
        ${d.id ? '<button type="button" class="link-btn danger" data-vb="delete">Delete view</button>' : ''}
        <button type="button" class="btn secondary" data-vb="cancel">Cancel</button><button type="button" class="btn" data-vb="save">Save view</button></div>
    </section>`;
  }
  const redrawPart = (d, part) => {
    if (part === 'cols') $('#vb-cols').innerHTML = colsHtml(d);
    else if (part === 'filters') $('#vb-filters').innerHTML = filtersHtml(d);
    else $('#vb-kpi-rows').innerHTML = kpiRowsHtml(d);
  };

  // ---------------------------------------------------------------- the page
  function kpiHtml(k, list) {
    const sub = k.where ? list.filter(r => matches(k.where, r)) : list;
    let value = sub.length.toLocaleString('en-US');
    if (k.metric !== 'count') {
      const f = FIELD[k.field], vals = sub.map(r => f.get(r)).filter(v => typeof v === 'number');
      const total = vals.reduce((t, v) => t + v, 0);
      const n = k.metric === 'sum' ? total : k.metric === 'avg' ? total / vals.length : k.metric === 'min' ? Math.min(...vals) : Math.max(...vals);
      value = !vals.length ? '—' : f.type === 'money' ? usd(n) : fmtNum(n);
    }
    const note = [k.label === autoLabel(k) ? '' : autoLabel(k), k.where ? condText(k.where) : ''].filter(Boolean).join(' · ');
    return `<div class="kpi"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value">${value}</div><div class="kpi-sub">${esc(note)}</div></div>`;
  }
  // The cards, the count and the table, for the settings as they are now.
  function draw() {
    const key = state.layout, d = drafts[key], v = d || views[key], host = $('#vb-table');
    if (!v || !host) return;
    say(''); // whatever was wrong at the last save may have just been put right
    const c = usable(v.config), u = uiOf(key), sort = (!d && u.sort) || c.sort, q = u.q.trim().toLowerCase();
    const all = rowsFor(c.scope);
    const list = all.filter(r => c.filters.every(f => matches(f, r)) && (!q || [r.a.name, r.a.accountOwner, r.a.subdomain].some(s => (s || '').toLowerCase().includes(q))));
    B.sortBy(list, r => sortVal(sort.key, r), sort.dir === 'desc' ? -1 : 1);
    $('#vb-note').innerHTML = !d && c.skipped ? `<div class="notice">${B.plural(c.skipped, 'part')} of this view cannot be applied (a field this version does not know, or a condition without a value) and ${c.skipped === 1 ? 'is' : 'are'} left out. Saving it from “Edit view” removes ${c.skipped === 1 ? 'it' : 'them'}.</div>` : '';
    $('#vb-kpis').innerHTML = c.kpis.map(k => kpiHtml(k, list)).join('');
    $('#vb-count').textContent = `${list.length.toLocaleString('en-US')} of ${B.plural(all.length, 'account')}`;
    if (!list.length) {
      host.innerHTML = `<div class="empty">${all.length ? 'No accounts match this view.' : B.data.accounts.length ? 'There are no accounts of this kind.' : 'No accounts loaded yet. Use “Update data” to ask your AI assistant for them.'}</div>`;
      return;
    }
    const fields = c.columns.map(k => FIELD[k]);
    const head = B.sortHead([{ key: 'name', label: 'Account' }, ...fields.map(f => ({ key: f.key, label: f.label, right: isNumber(f) }))], { key: sort.key, dir: sort.dir === 'desc' ? -1 : 1 }, 'data-vbs');
    const body = list.slice(0, u.shown).map(r => `<tr><td><button type="button" class="acct-btn" data-vb="panel" data-i="${r.a.id}" title="${esc(r.a.name)}">${esc(r.a.name)}</button></td>${fields.map(f => cellHtml(f, r)).join('')}</tr>`).join('');
    host.innerHTML = `<div class="table-wrap" role="region" aria-label="Accounts of this view" tabindex="0"><table class="plain-rows"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
      <div class="pager">${list.length > u.shown ? `<button type="button" data-vb="more">Show more (${u.shown} of ${list.length})</button>` : `<span>${B.plural(list.length, 'account')}</span>`}</div>`;
  }
  async function renderView() {
    const key = state.layout;
    await B.ensure();
    if (state.layout !== key || !(drafts[key] || views[key])) return;
    setChrome();
    const d = drafts[key];
    $('#content').innerHTML = `<div class="stack vb">${d ? editorHtml(d) : ''}<div id="vb-note"></div><div class="kpis" id="vb-kpis"></div>
      <div class="panel filters"><label class="f grow"><span>Search account, owner or subdomain</span><input id="vb-q" type="search" autocomplete="off" value="${esc(uiOf(key).q)}"></label><span class="muted" id="vb-count"></span></div>
      <div class="panel" id="vb-table"></div></div>`;
    draw();
  }
  function subText(key) {
    if (drafts[key]) return 'What you change shows below straight away. Nothing is kept until you save.';
    const c = usable(views[key].config);
    return [SCOPES[c.scope], ...(c.filters.length ? c.filters.map(condText) : ['no filters'])].join(' · ');
  }
  const actions = () => (drafts[state.layout] ? '' : `<button type="button" class="btn secondary" data-vb="edit">Edit view</button>
    <button type="button" class="btn" data-vb="update">Update data</button>`);
  const layoutFor = v => ({ label: v.name, saved: true, pages: [{ key: 'table', title: v.name, icon: ICONS.table, render: renderView, sub: () => subText('view-' + v.id), actions }] });
  function keepView(v) {
    const key = 'view-' + v.id;
    views[key] = { id: v.id, name: v.name, config: v.config };
    registerLayout(key, layoutFor(v));
    return key;
  }
  function dropView(key) {
    delete views[key]; delete drafts[key]; delete uis[key];
    unregisterLayout(key);
  }

  // ---------------------------------------------------------------- saving
  const say = text => { const m = $('#vb-msg'); if (m) { m.textContent = text; m.className = text ? 'vb-bad' : ''; } };
  // The config to store, or the reason it cannot be stored yet.
  function checked(d) {
    const c = d.config, out = { scope: c.scope, columns: c.columns, filters: [], sort: c.sort, kpis: [] };
    for (const [i, f] of c.filters.entries()) {
      const ok = cond(f);
      if (!ok) return { error: `Filter ${i + 1} (${FIELD[f.field].label}) needs a value.` };
      out.filters.push(ok);
    }
    for (const [i, k] of c.kpis.entries()) {
      const ok = card({ ...k, where: k.where || undefined });
      if (!ok) return { error: `Card ${i + 1}: the “only where” condition needs a value.` };
      out.kpis.push(ok);
    }
    return { config: out };
  }
  async function saveView() {
    const key = state.layout, d = drafts[key], name = d.name.trim();
    if (!name) { say('Give the view a name.'); $('#vb-name').focus(); return; }
    const res = checked(d);
    if (res.error) return say(res.error);
    say('');
    let v;
    try {
      v = await api(d.id ? '/views/' + d.id : '/views', { method: d.id ? 'PATCH' : 'POST', body: { name, config: res.config } });
    } catch (err) { return say(err.message); } // a name already in use, for example
    delete drafts[key];
    if (key === NEW) unregisterLayout(NEW);
    const saved = keepView(v);
    toast(`Saved “${v.name}”`);
    if (saved === state.layout) render(); else location.hash = '#/' + saved;
  }
  async function deleteView() {
    const key = state.layout, v = views[key];
    if (!v || !window.confirm(`Delete the view “${v.name}”? Its columns, filters and cards are removed; the accounts are not touched.`)) return;
    await api('/views/' + v.id, { method: 'DELETE' });
    dropView(key);
    toast(`Deleted “${v.name}”`);
    location.hash = '#/' + layoutKeys[0];
  }
  function cancelEdit() {
    const key = state.layout, d = drafts[key];
    if (snapshot(d) !== d.base && !window.confirm('Discard the changes to this view?')) return;
    delete drafts[key];
    if (key !== NEW) return render();
    unregisterLayout(NEW);
    location.hash = '#/' + (LAYOUTS[cameFrom] ? cameFrom : layoutKeys[0]);
  }

  // ---------------------------------------------------------------- events
  const whereOf = (d, at) => { const [kind, i] = at.split(':'); return kind === 'f' ? d.config.filters[i] : d.config.kpis[i].where; };
  const partOf = at => (at[0] === 'f' ? 'filters' : 'kpis');
  const newCond = () => ({ field: 'renewalStatus', op: 'is', value: '' });
  async function act(what, el) {
    const key = state.layout, d = drafts[key], i = Number(el.dataset.i);
    switch (what) {
      case 'panel': return openDrawer(i); // the account panel every view shares
      case 'more': uiOf(key).shown += 100; return draw();
      case 'update': return B.openUpdateRequest();
      case 'edit': if (views[key]) { drafts[key] = draftOf(views[key]); render(); } return;
    }
    if (!d) return;
    const c = d.config, swap = (a, b) => { [c.columns[a], c.columns[b]] = [c.columns[b], c.columns[a]]; };
    switch (what) {
      case 'save': return saveView();
      case 'delete': return deleteView();
      case 'cancel': return cancelEdit();
      case 'col-left': if (i > 0) swap(i, i - 1); redrawPart(d, 'cols'); break;
      case 'col-right': if (i < c.columns.length - 1) swap(i, i + 1); redrawPart(d, 'cols'); break;
      case 'col-del': c.columns.splice(i, 1); redrawPart(d, 'cols'); break;
      case 'add-filter': c.filters.push(newCond()); redrawPart(d, 'filters'); break;
      case 'del-filter': c.filters.splice(i, 1); redrawPart(d, 'filters'); break;
      case 'add-kpi': c.kpis.push({ label: '', metric: 'count', field: 'arr', where: null }); redrawPart(d, 'kpis'); break;
      case 'del-kpi': c.kpis.splice(i, 1); redrawPart(d, 'kpis'); break;
      default: return;
    }
    draw();
  }
  // A column header sorts the table: for this visit on a saved view, as a setting while editing.
  function sortClick(k) {
    const key = state.layout, d = drafts[key];
    if (!d && !views[key]) return;
    const cur = d ? d.config.sort : uiOf(key).sort || usable(views[key].config).sort;
    const next = { key: k, dir: cur.key === k && cur.dir === 'asc' ? 'desc' : 'asc' };
    if (d) { d.config.sort = next; $('#vb-sort').value = next.key; $('#vb-dir').value = next.dir; } else uiOf(key).sort = next;
    draw();
  }
  document.addEventListener('click', e => {
    if (!mine(state.layout)) return;
    const el = e.target.closest('[data-vb]');
    if (el) return act(el.dataset.vb, el).catch(fail);
    const th = e.target.closest('#vb-table [data-vbs]');
    if (th) sortClick(th.dataset.vbs);
  });
  // Typing: the value is kept and the table follows; the settings are not redrawn, so the
  // box keeps the cursor.
  $('#content').addEventListener('input', e => {
    if (!mine(state.layout)) return;
    const t = e.target, d = drafts[state.layout];
    if (t.id === 'vb-q') { const u = uiOf(state.layout); u.q = t.value; u.shown = 100; return draw(); }
    if (!d || t.tagName !== 'INPUT' || t.type === 'checkbox') return;
    if (t.id === 'vb-name') d.name = t.value;
    else if (t.dataset.vbC && t.dataset.p === 'value') { whereOf(d, t.dataset.vbC).value = t.value; draw(); }
    else if (t.dataset.vbK && t.dataset.p === 'label') { d.config.kpis[t.dataset.vbK].label = t.value; draw(); }
  });
  // Picking from a list, or ticking a box: the settings that depend on it are drawn again.
  $('#content').addEventListener('change', e => {
    const t = e.target, d = drafts[state.layout];
    if (!mine(state.layout) || !d || (t.tagName !== 'SELECT' && t.type !== 'checkbox')) return;
    const c = d.config, p = t.dataset.p;
    if (t.id === 'vb-scope') c.scope = t.value;
    else if (t.id === 'vb-sort') c.sort = { key: t.value, dir: c.sort.dir };
    else if (t.id === 'vb-dir') c.sort = { key: c.sort.key, dir: t.value };
    else if (t.id === 'vb-add-col') { if (FIELD[t.value]) c.columns.push(t.value); redrawPart(d, 'cols'); }
    else if (t.dataset.vbC) {
      const w = whereOf(d, t.dataset.vbC), was = FIELD[w.field];
      if (p === 'field') {
        w.field = t.value;
        const f = FIELD[w.field];
        if (!OPS[f.type].includes(w.op)) w.op = OPS[f.type][0];
        if (f.type !== was.type || f.type === 'pick') w.value = '';
      } else if (p === 'op') {
        if (inDays(t.value) !== inDays(w.op)) w.value = '';
        w.op = t.value;
      } else w.value = t.value;
      if (FIELD[w.field].type === 'bool' && w.op === 'is' && w.value !== 'no') w.value = 'yes'; // the list shows Yes first
      if (p !== 'value') redrawPart(d, partOf(t.dataset.vbC));
    } else if (t.dataset.vbK) {
      const k = c.kpis[t.dataset.vbK];
      if (p === 'metric') k.metric = t.value;
      else if (p === 'field') k.field = t.value;
      else if (p === 'only') k.where = t.checked ? newCond() : null;
      redrawPart(d, 'kpis');
    } else return;
    draw();
  });

  // ---------------------------------------------------------------- for app.js
  // Reads the saved views and adds them to the view selector; a view that is gone is removed.
  window.loadSavedViews = async () => {
    const { items } = await api('/views');
    const keys = new Set(items.map(keepView));
    Object.keys(views).filter(k => !keys.has(k)).forEach(dropView);
  };
  // "New view…" in the view selector: a view that exists only here until it is saved.
  window.startNewView = () => {
    if (!drafts[NEW]) {
      drafts[NEW] = draftOf({ id: null, name: '', config: blank() });
      registerLayout(NEW, { label: 'New view (not saved)', unsaved: true,
        pages: [{ key: 'table', title: 'New view', icon: ICONS.table, render: renderView, sub: () => 'Pick the columns, filters, sorting and cards, then save the view under a name. ' + subText(NEW) }] });
    }
    if (state.layout !== NEW) cameFrom = state.layout;
    if (location.hash === '#/' + NEW) render(); else location.hash = '#/' + NEW;
  };
})();
