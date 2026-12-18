'use strict';
// Shared by the views that work on the whole book at once: Main view's Today, Radar and My
// tasks pages, Hernan's and Haroldo's views, and the ones saved in the view builder. Felipe's pages ask the server for one table page at a time;
// these load every account, task and feed item once and filter in the browser.
window.Book = (() => {
  const data = {
    asOf: '', accounts: [], tasks: [], feed: [], synced: {}, settings: {},
    picklists: { renewalStatuses: [], taskStatuses: [], source: 'data', fetchedAt: null },
  };
  let loading = null;

  // Loads everything again when something may have changed (state.bookStale), or when forced.
  async function ensure(force) {
    if (!force && !state.bookStale) return data;
    if (loading) return loading;
    loading = (async () => {
      const accounts = [];
      let asOf = '';
      for (let offset = 0; ; offset += 1000) {
        const page = await api(`/accounts?status=all&sort=name&order=asc&limit=1000&offset=${offset}`);
        asOf = page.asOf;
        accounts.push(...page.items);
        if (!page.items.length || accounts.length >= page.total) break;
      }
      const [tasks, feed, picklists, settings] = await Promise.all([api('/tasks'), api('/feed'), api('/sf/picklists'), api('/settings')]);
      Object.assign(data, { asOf, accounts, tasks: tasks.items, feed: feed.items, synced: feed.synced, picklists, settings });
      state.bookStale = false;
      return data;
    })();
    try { return await loading; } finally { loading = null; }
  }

  // ---------------------------------------------------------------- dates
  const pad2 = n => String(n).padStart(2, '0');
  const utc = iso => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
  const daysBetween = (from, to) => Math.round((utc(to) - utc(from)) / 864e5);
  const addDays = (iso, n) => new Date(utc(iso) + n * 864e5).toISOString().slice(0, 10);
  const localDay = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  // A stored time is a day ("2026-11-25") or an instant ("2026-11-25T14:00:00Z"). Either way,
  // the day it falls on here.
  const dayOf = s => (!s ? null : s.length > 10 ? localDay(new Date(s)) : s);
  // The day the server counts from, so every view agrees with the "days to renewal" it sends.
  const today = () => data.asOf || localDay(new Date());
  // The CSM's initials, as they start an entry of the CSG notes: the ones set under About you, else those of the name.
  const initials = () => String(data.settings.csmInitials || '').trim() || String(data.settings.csmName || '').split(/\s+/).filter(Boolean).map(w => w[0].toUpperCase()).join('').slice(0, 3) || 'XX';
  const hhmm = s => { const d = new Date(s); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
  const maxDate = (...ds) => ds.filter(Boolean).sort().pop() || null;

  // The fiscal year starts in February and is named for the year it ends in: November 2026
  // is FY2027 Q4. Same rule as the server's fiscalQuarter.
  function fiscalQ(iso) {
    if (!iso) return null;
    const y = +iso.slice(0, 4), m = +iso.slice(5, 7);
    const fy = m === 1 ? y : y + 1, q = m === 1 ? 4 : Math.floor((m - 2) / 3) + 1;
    return { key: fy * 10 + q, label: `FY${fy} Q${q}` };
  }
  const fqLabel = k => `FY${Math.floor(k / 10)} Q${k % 10}`;
  const nextFq = k => (k % 10 === 4 ? (Math.floor(k / 10) + 1) * 10 + 1 : k + 1);

  // ---------------------------------------------------------------- accounts and renewals
  const active = () => data.accounts.filter(a => a.status === 'Active');
  // The active accounts and the ones that are inactive only because they have no ARR: every
  // account still on file with you.
  const onFile = () => data.accounts.filter(a => a.status === 'Active' || a.inactiveRule === 'noArr');
  const account = id => data.accounts.find(a => a.id === id) || null;
  const isRenewal = o => (state.meta && state.meta.renewalTypes || ['Renewal', 'Renewal w/ Upsell']).includes(o.type);
  // The account's open renewals, earliest close date first (the order the server sends).
  const renewals = a => (a.opportunities || []).filter(isRenewal);
  // The renewal the account's term end follows: the earliest term end, the larger amount on
  // a tie. Same rule as the server's primaryOpp.
  function primaryRenewal(a) {
    let best = null;
    for (const o of renewals(a)) {
      if (!o.termEnd) continue;
      if (!best || o.termEnd < best.termEnd || (o.termEnd === best.termEnd && (o.renewalAmount || 0) > (best.renewalAmount || 0))) best = o;
    }
    return best;
  }
  function replaceAccount(a) {
    const i = data.accounts.findIndex(x => x.id === a.id);
    if (i >= 0) data.accounts[i] = a; else data.accounts.push(a);
    return a;
  }
  const patchAccount = async (id, body) => replaceAccount(await api('/accounts/' + id, { method: 'PATCH', body }));
  // When the AI last wrote to any account, and when any account was last read from Salesforce
  // by MiniCRM itself: the nearest things to "data loaded at".
  const lastAiUpdate = () => maxDate(...data.accounts.map(a => a.aiUpdatedAt));
  const lastSfUpdate = () => maxDate(...data.accounts.map(a => a.sfUpdatedAt));

  // ---------------------------------------------------------------- Salesforce links
  // The Lightning address comes from the account links already stored; without one there is
  // nothing to link to, and the text is shown plain.
  function sfBase() {
    for (const a of data.accounts) {
      if (/^https?:\/\//i.test(a.accountLink || '')) { try { return new URL(a.accountLink).origin; } catch (e) { /* not an address */ } }
    }
    return '';
  }
  const sfUrl = (object, id, tail = 'view') => (sfBase() && id ? `${sfBase()}/lightning/r/${object}/${encodeURIComponent(id)}/${tail}` : '');
  const accountUrl = a => (/^https?:\/\//i.test(a.accountLink || '') ? a.accountLink : sfUrl('Account', a.sfId));
  const sfTaskId = t => (t.salesforce ? t.extId.slice(5) : ''); // extId is "sfdc:<Task Id>"
  const ext = (text, url, title = '') => (url ? `<a class="ext" href="${esc(url)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ''}>${text}</a>` : text);

  // ---------------------------------------------------------------- small tools
  const sum = (list, fn) => list.reduce((t, x) => t + (fn(x) || 0), 0);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const csvCell = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  function download(filename, text, type = 'text/csv') {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type })); // the mark makes Excel read it as UTF-8
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  }
  async function copy(text, done = 'Copied') {
    try { await navigator.clipboard.writeText(text); toast(done); } catch (e) { toast('Could not copy. Select the text and copy it by hand.', true); }
  }
  // Header cells for a table sorted in the browser; `sort` is { key, dir } with dir 1 or -1.
  const sortHead = (cols, sort, attr) => cols.map(c => {
    if (!c.key) return `<th class="${c.right ? 'r' : ''}">${c.label}</th>`;
    const on = sort.key === c.key;
    return `<th scope="col" class="sortable ${c.right ? 'r' : ''}" ${attr}="${c.key}"${on ? ` aria-sort="${sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button type="button">${c.label}${on ? `<span class="arrow" aria-hidden="true">${sort.dir > 0 ? '↑' : '↓'}</span>` : ''}</button></th>`;
  }).join('');
  // Sorts with empty values last, whichever the direction.
  const sortBy = (rows, val, dir) => rows.sort((x, y) => {
    const a = val(x), b = val(y);
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    return (a < b ? -1 : a > b ? 1 : 0) * dir;
  });

  // ---------------------------------------------------------------- the small dialog
  const modal = () => $('#modal');
  function openModal(html, onOpen) {
    const m = modal();
    m.innerHTML = html;
    if (!m.open) m.showModal();
    if (onOpen) onOpen(m);
  }
  const closeModal = () => { if (modal().open) modal().close(); };
  modal().addEventListener('click', e => {
    if (e.target === e.currentTarget || e.target.closest('[data-modal-close]')) closeModal();
  });
  const modalHead = (title, sub = '') => `<div class="modal-head"><div><h2>${title}</h2>${sub ? `<p class="muted">${sub}</p>` : ''}</div>
    <button class="icon-btn" type="button" data-modal-close aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>`;

  // ---------------------------------------------------------------- updating the data
  // Two ways in. What Salesforce holds, MiniCRM reads itself: the server runs the sf command
  // and updates the accounts it already has (POST /api/sf/update). Snowflake, Slack and the
  // mailbox are out of its reach, and so is adding accounts: for those the AI assistant is
  // asked, and writes the result through the API. updateRequest builds the request to give it.
  function updateRequest(a) {
    const s = data.settings, o = location.origin;
    const who = s.csmName ? `My name in Salesforce is ${s.csmName}${s.csmEmail ? ` (${s.csmEmail})` : ''}.` : '';
    const tail = `Send the header "X-MiniCRM-Source: ai" on every write, use the MiniCRM field mapping for where each value comes from, show me what will change before you write it, and tell me what changed afterwards.`;
    if (a) {
      return `Update one account in MiniCRM: ${a.name}${a.sfId ? ` (Salesforce Account Id ${a.sfId})` : ''}, MiniCRM id ${a.id}.
${who}

1. Read from Salesforce: the account, its open renewal opportunities, its EWS and adoption figures, my open tasks on it, and my last emails, calls and meetings with it. Read its EWS history from Snowflake.
2. Write the result to MiniCRM with PATCH ${o}/api/accounts/${a.id} (the "opportunities" field replaces the account's list) and POST ${o}/api/tasks/import for the tasks.
3. ${tail}`;
    }
    return `Update my whole book in MiniCRM.
${who}

1. Read from Salesforce: my accounts, their open renewal opportunities, their EWS and adoption figures, my open tasks, my upcoming customer meetings and my recent calls. Read the EWS history from Snowflake. Find the customer emails and the Slack messages from colleagues that are waiting for my reply.
2. Write the result to MiniCRM (GET ${o}/api lists every endpoint):
   - POST ${o}/api/import for the accounts and their opportunities
   - POST ${o}/api/tasks/import with "replaceSalesforce": true for my open Salesforce tasks, and for any task you detected
   - PUT ${o}/api/feed/meeting, /feed/call, /feed/waiting and /feed/slack for the rest
3. ${tail}`;
  }
  // What the update from Salesforce said, as the box shows it.
  const SF_PART = { ok: ['green', 'Read'], skipped: ['', 'Left out'], failed: ['red', 'Failed'] };
  function sfResultHtml(res, a) {
    const secs = Math.max(1, Math.round((new Date(res.finishedAt) - new Date(res.startedAt)) / 1000));
    const failed = res.parts.filter(p => p.status === 'failed').length;
    // Meetings and calls are read for the whole book only: leaving them out for one account is no fault.
    const left = res.parts.filter(p => p.status === 'skipped' && !(a && ['meetings', 'calls'].includes(p.key))).length;
    const were = n => (n === 1 ? 'was' : 'were');
    const fieldsOf = c => c.fields.map(f => esc(fieldLabel(f))).join(', ');
    let changed = 'Nothing differed from what MiniCRM already had.';
    if (a && res.changes.length) changed = `Changed: ${fieldsOf(res.changes[0])}.`;
    else if (res.changes.length) changed = `${plural(res.changes.length, 'account')} changed.`;
    const parts = res.parts.map(p => `<tr><td><span class="pill ${SF_PART[p.status][0]}">${SF_PART[p.status][1]}</span></td>
      <td><b>${esc(p.label)}</b><div class="sub">${esc(p.detail)}</div></td></tr>`).join('');
    const list = !a && res.changes.length ? `<details class="more-box"><summary>What changed</summary>
      <ul class="upd-list">${res.changes.map(c => `<li><b>${esc(c.name)}</b>: ${fieldsOf(c)}</li>`).join('')}</ul></details>` : '';
    const notes = res.notes.length ? `<ul class="upd-list">${res.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '';
    const gaps = [failed ? `${plural(failed, 'part')} could not be read` : '', left ? `${plural(left, 'part')} ${were(left)} left out` : ''].filter(Boolean).join(' and ');
    return `<div class="notice ${gaps ? '' : 'good'}" role="status">${a ? esc(a.name) : plural(res.accounts, 'account')} read from Salesforce in ${secs} s. ${changed}${gaps ? ` ${gaps}: what MiniCRM had there is unchanged.` : ''}</div>
      <table class="upd-parts"><tbody>${parts}</tbody></table>${list}${notes}
      ${res.readAs ? `<p class="muted upd-as">Your emails, calls, tasks and meetings were read as ${esc(res.readAs)}.</p>` : ''}`;
  }
  // One update at a time: the server refuses a second one, and this keeps the box in step.
  let sfRun = null; // { id, started } while an update from Salesforce is running; id is null for the whole book
  const sfRunFor = a => !!sfRun && sfRun.id === (a ? a.id : null);
  const sfWaitHtml = a => `<div class="notice info" role="status">Reading Salesforce with the sf command: <span id="sf-update-secs">0</span> s. ${a ? 'One account takes about half a minute.' : 'The whole book takes a minute or two, longer for a large one.'} You can close this box; the update goes on, and the page is drawn again when it is done.</div>`;
  async function runSfUpdate(a, after) {
    if (sfRun) return toast('An update from Salesforce is already running. Wait for it to finish.', true);
    const run = sfRun = { id: a ? a.id : null, started: Date.now() };
    // The box may be closed and opened again while this runs: write to the one on screen.
    const here = () => { const out = $('#sf-update-out'); return out && Number(out.dataset.id || 0) === (run.id || 0) ? out : null; };
    const show = html => { const out = here(); if (out) out.innerHTML = html; return !!out; };
    const busy = on => { const btn = here() && $('#sf-update-run'); if (btn) { btn.disabled = on; btn.textContent = on ? 'Reading Salesforce…' : 'Update from Salesforce'; } };
    busy(true);
    show(sfWaitHtml(a));
    const tick = setInterval(() => { const s = here() && $('#sf-update-secs'); if (s) s.textContent = Math.round((Date.now() - run.started) / 1000); }, 1000);
    let res = null, error = null;
    try { res = await api('/sf/update', { method: 'POST', body: a ? { accountId: a.id } : {} }); } catch (e) { error = e; }
    clearInterval(tick);
    sfRun = null;
    busy(false);
    if (error) {
      if (!show(`<div class="notice bad" role="alert">${esc(error.message)}</div>`)) fail(error);
      return;
    }
    const failed = res.parts.filter(p => p.status === 'failed').length;
    const fresh = res.changes.find(c => a && c.id === a.id);
    if (!show(sfResultHtml(res, a))) toast(`Updated from Salesforce: ${a ? (fresh ? plural(fresh.fields.length, 'field') : 'nothing') : plural(res.changes.length, 'account')} changed${failed ? `, ${plural(failed, 'part')} failed` : ''}`, failed > 0);
    try {
      await refreshSummary(); // the counts; it also marks the book these views hold as out of date
      await ensure();         // so load it again
      await render();         // and draw the page on screen from it
      const when = here() && $('#sf-update-when');
      if (when) when.textContent = sfWhen(a ? account(a.id) || a : null);
      // The panel every view shares, when it is open and nothing is being typed into it.
      if (state.openId && $('#drawer').open && !state.editing) {
        const open = await api('/accounts/' + state.openId);
        if (state.openId === open.id) { state.notes = open.extra_notes; redrawPanel(open); }
      }
      if (after) after(res);
    } catch (e) { fail(e); }
  }
  // When one way of updating last ran, for the box: the account's own date, or for the book the
  // date of the last update of all of it (GET /api/updates), else of the account updated last.
  function lastRun(a, kind, own, newest, done, never) {
    if (a) return own ? `${done} on ${fmtStamp(own)}` : never;
    const book = state.updates && state.updates[kind].book;
    if (book) return `Whole book ${done[0].toLowerCase()}${done.slice(1)} on ${fmtStamp(book.at)}`;
    return newest ? `${done} on ${fmtStamp(newest)} (the newest account)` : never;
  }
  const sfWhen = a => lastRun(a, 'fromSalesforce', a && a.sfUpdatedAt, lastSfUpdate(), 'Last read from Salesforce', 'Not read from Salesforce yet');
  const aiWhen = a => lastRun(a, 'fromAI', a && a.aiUpdatedAt, lastAiUpdate(), 'Last updated by the AI', 'Not updated by the AI yet');
  // The box behind "Update data", on a page and in an account's panel: `a` is one account, or nothing
  // for the whole book. `after` runs when an update from Salesforce has been applied.
  let updateFor = null; // { a, after } of the box on screen
  async function openUpdateRequest(a, after) {
    try { await ensure(); } catch (e) { return fail(e); } // the request names the CSM, and the dates come from the accounts
    a = a ? account(a.id) || a : null;
    updateFor = { a, after };
    const off = state.meta && state.meta.sfSync === false;
    const running = sfRunFor(a);
    const reads = a
      ? `MiniCRM reads ${esc(a.name)} with the sf command on this computer: its own fields, its open renewals, EWS score, plan and usage, the last email and call, your emails and calls with it, and your open Salesforce tasks on it.`
      : 'MiniCRM reads every active account that has a Salesforce id with the sf command on this computer: the account fields, open renewals, EWS score, plan and usage, the last email and call, your own emails and calls, your open Salesforce tasks, your coming meetings and your recent calls.';
    openModal(`${modalHead(a ? `Update ${esc(a.name)}` : 'Update the book', 'What Salesforce holds can be read right now. The rest comes through your AI assistant.')}
      <section class="upd-way">
        <h3>From Salesforce</h3>
        <p class="muted">${reads} Values you typed in, your notes and your tracking stay as they are. No account is added or removed, and nothing is written to Salesforce.</p>
        ${off ? '<div class="notice">Salesforce is turned off for this MiniCRM (MINICRM_SF_SYNC=off), so it cannot be read from here.</div>' : ''}
        <div class="modal-foot"><span class="muted" id="sf-update-when">${sfWhen(a)}</span>
          <button class="btn" type="button" id="sf-update-run"${off || running ? ' disabled' : ''}>${running ? 'Reading Salesforce…' : 'Update from Salesforce'}</button></div>
        <div id="sf-update-out" data-id="${a ? a.id : ''}" aria-live="polite">${running ? sfWaitHtml(a) : ''}</div>
      </section>
      <section class="upd-way">
        <h3>The rest, through your AI assistant</h3>
        <p class="muted">Salesforce does not hold everything: ${a ? 'the Slack links and channel of the account, its details, its EWS history and, when it is month-to-month, its term type' : 'new accounts, the Slack links and channels, the account details, the EWS history, the term type of a month-to-month account, and the mail and Slack messages waiting for your reply'}. Give this request to your AI assistant, the one that has the Salesforce, Snowflake and Slack connectors.</p>
        <textarea id="update-text" class="prompt-box mid" spellcheck="false" aria-label="Request for the AI assistant">${esc(updateRequest(a))}</textarea>
        <div class="modal-foot"><span class="muted">${aiWhen(a)}</span>
          <button class="btn secondary" type="button" id="update-copy">Copy request</button></div>
      </section>`);
  }
  modal().addEventListener('click', e => {
    if (e.target.closest('#update-copy')) copy($('#update-text').value, 'Copied. Paste it into your AI assistant.');
    if (e.target.closest('#sf-update-run') && updateFor) runSfUpdate(updateFor.a, updateFor.after);
  });

  // ---------------------------------------------------------------- who I am
  // Name, email and initials are used in the AI request, the health check and the note drafts.
  function openProfile(after) {
    const s = data.settings;
    const field = (id, label, hint, value, attrs = '') => `<label class="field"><span>${label} <small class="muted">${hint}</small></span><input id="${id}" type="text" value="${esc(value || '')}" autocomplete="off" ${attrs}></label>`;
    openModal(`${modalHead('About you', 'Used in the request for the AI, the health check and the note drafts.')}
      <form id="profile-form" novalidate>
        ${field('pf-name', 'Customer Success Manager', '(exactly as in Salesforce)', s.csmName)}
        ${field('pf-email', 'Email', '(finds the calls you joined)', s.csmEmail)}
        ${field('pf-ini', 'Initials', '(for your CSG notes, for example JD)', s.csmInitials, 'maxlength="4" style="width:90px"')}
        <div class="modal-foot"><button class="btn secondary" type="button" data-modal-close>Cancel</button><button class="btn" type="submit">Save</button></div>
      </form>`, m => {
      m.querySelector('#profile-form').addEventListener('submit', async e => {
        e.preventDefault();
        try {
          data.settings = await api('/settings', { method: 'PATCH', body: {
            csmName: $('#pf-name').value.trim() || null, csmEmail: $('#pf-email').value.trim() || null,
            csmInitials: $('#pf-ini').value.trim().toUpperCase() || null } });
          closeModal();
          toast('Saved');
          if (after) after();
        } catch (err) { fail(err); }
      });
      m.querySelector('#pf-name').focus();
    });
  }
  async function saveSettings(body) {
    data.settings = await api('/settings', { method: 'PATCH', body });
    return data.settings;
  }
  // The status lists for the edit boxes. Until Salesforce has been read they hold only the
  // values already in the stored records; `refresh` reads them with the sf CLI.
  async function loadPicklists(refresh) {
    data.picklists = await api('/sf/picklists' + (refresh ? '?refresh=1' : ''));
    return data.picklists;
  }

  // True while the page that asked is still the one on screen (a slow load must not draw over the next page).
  const showing = (layout, page) => state.layout === layout && state.view === page;

  return {
    data, ensure, pad2, daysBetween, addDays, localDay, dayOf, today, initials, hhmm, maxDate, fiscalQ, fqLabel, nextFq,
    active, onFile, account, isRenewal, renewals, primaryRenewal, replaceAccount, patchAccount, lastAiUpdate, lastSfUpdate,
    sfBase, sfUrl, accountUrl, sfTaskId, ext, sum, plural, csvCell, download, copy, sortHead, sortBy,
    openModal, closeModal, modalHead, openUpdateRequest, openProfile, saveSettings, loadPicklists, showing,
  };
})();
