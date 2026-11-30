'use strict';
// My tasks, a page of Main view (main.js): a board of the CSM's open Salesforce tasks by
// status, the accounts with several active tasks (duplicates and overlaps), and a panel to
// change a task's status and comments, which are saved to Salesforce. The look is the ha-
// classes in styles.css.
window.MyTasks = (() => {
  const B = window.Book;
  const on = () => state.layout === 'main' && state.view === 'tasks';

  // ---------------------------------------------------------------- shared bits
  const norm = s => (s ?? '').replace(/\r\n/g, '\n');
  const dash = '<span class="ha-muted">—</span>';
  const ACTIVE = ['Not Started', 'In Progress', 'Waiting on someone else'];
  const ARCHIVED = ['Deferred', 'Completed No Response', 'Not Applicable'];
  // Days since a date; null without one. Negative for a date still to come.
  const daysAgo = d => (d ? B.daysBetween(d, B.today()) : null);
  // Dates are written 2026-11-20, and 2026-11-20 14:05:09.
  const day = s => esc(String(s || '').slice(0, 10));
  const stamp = iso => { const d = new Date(iso); return `${B.localDay(d)} ${B.hhmm(iso)}:${B.pad2(d.getSeconds())}`; };
  const sfTasks = () => B.data.tasks.filter(t => t.salesforce);
  const openTasks = () => sfTasks().filter(t => !ARCHIVED.includes(t.status)).length;
  // A link that opens in a new tab; without an address, the text alone.
  const link = (html, url, title = '', cls = '') => (url
    ? `<a${cls ? ` class="${cls}"` : ''} href="${esc(url)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${esc(title)}"` : ''}>${html}</a>`
    : cls ? `<span class="${cls}">${html}</span>` : html);
  const onlyLinks = (...list) => list.filter(x => x.startsWith('<a')); // the ones that lead somewhere
  const sfOn = () => !state.meta || state.meta.sfSync !== false;
  const saveLabel = () => (sfOn() ? 'Save to Salesforce' : 'Save here only');
  const listsNote = what => (B.data.picklists.source === 'salesforce' ? '' : `<div class="notice lists-note">The ${what} list has not been read from Salesforce yet, so only the values already in use are offered.
    <button type="button" class="link-btn" data-ha="lists">Read the lists from Salesforce</button></div>`);
  const kpi = (label, value, sub = '') => `<div class="ha-card ha-kpi"><div class="l">${label}</div><div class="v">${esc(value)}</div><div class="s">${esc(sub)}</div></div>`;

  // ================================================================ the task panel
  // `edit` is the task the side panel is editing: { t, dirty }, or null.
  let edit = null;
  const FIELD_NAMES = { status: 'Status', comments: 'Comments' };
  const closeBtn = '<button class="ha-btn" id="drawer-close" type="button" aria-label="Close">✕</button>';
  const panelHead = (kind, title, linksHtml) => `<header class="ha-dhead"><div><div class="ha-sub">${kind}</div><h2>${esc(title)}</h2><div class="ha-links ha-sub">${linksHtml}</div></div>${closeBtn}</header>`;
  const footHtml = () => `<footer class="ha-dfoot"><span class="ha-sub" id="ha-msg"></span>
    <button type="button" class="ha-btn" data-ha="cancel">Cancel</button><button type="button" class="ha-btn primary" id="ha-save" data-ha="save" disabled>${saveLabel()}</button></footer>`;
  // A text box with its "Insert date at top" button.
  const textField = (k, label, value) => `<div class="ha-field" data-k="${k}"><label for="ha-text-${k}">${label}</label><textarea id="ha-text-${k}" data-hk="${k}">${esc(norm(value))}</textarea>
    <div><button type="button" class="ha-btn" data-ha="stamp" data-v="${k}">Insert date at top</button></div></div>`;
  function showPanel(html) {
    const d = $('#drawer');
    d.innerHTML = html;
    if (!d.open) d.showModal();
    state.drawerGuard = () => !edit || !Object.keys(edit.dirty).length || window.confirm('You have unsaved changes. Close anyway?');
  }
  $('#drawer').addEventListener('close', () => { edit = null; }); // however it was closed

  // The account of a task in Salesforce, also when the account is not in the book.
  const taskAcctUrl = t => { const a = t.accountId != null ? B.account(t.accountId) : null; return a ? B.accountUrl(a) : B.sfUrl('Account', t.accountSfId); };
  function openTask(id) {
    const t = B.data.tasks.find(x => x.id === id);
    if (!t) return;
    edit = { t, dirty: {} };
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
    document.querySelectorAll('#ha-body [data-hk]').forEach(el => { v[el.dataset.hk] = el.value; });
    return v;
  }
  function checkDirty() {
    if (!edit) return;
    const v = formVals(), d = {};
    for (const k in v) if (v[k] !== norm(edit.t[k])) d[k] = v[k];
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
    const btn = $('#ha-save');
    btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const res = await api(`/tasks/${edit.t.id}${force ? '?force=1' : ''}`, { method: 'PATCH', body: edit.dirty });
      applyTask(res);
      edit.dirty = {};
      closeDrawer(true);
      toast(res.removed ? 'Task completed. Removed from open tasks.' : res.task.sfSync ? res.task.sfSync.message : 'Task saved');
      setChrome();
      if (on()) drawTasks();
    } catch (e) {
      btn.disabled = false; btn.textContent = saveLabel();
      if (e.status === 409 && e.data && e.data.conflict) showConflict(e.data.current || {}); else fail(e);
    }
  }
  // Task comments carry the short year: 11/30/26.
  function stampDate(k) {
    const d = new Date();
    const s = `${B.pad2(d.getMonth() + 1)}/${B.pad2(d.getDate())}/${String(d.getFullYear()).slice(2)} - `;
    const ta = $(`[data-hk="${k}"]`);
    ta.value = s + '\n' + ta.value;
    ta.focus();
    ta.setSelectionRange(s.length, s.length);
    checkDirty();
  }
  // After the lists were read from Salesforce: offer them in the open form, keeping what was typed.
  function refillStatus() {
    const box = $('[data-hk="status"]'), cur = box.value;
    box.innerHTML = statusNames(cur).map(s => `<option ${s === cur ? 'selected' : ''}>${esc(s)}</option>`).join('');
    document.querySelectorAll('#ha-body .lists-note').forEach(n => n.remove());
  }

  // ================================================================ the page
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
  async function render() {
    await B.ensure();
    if (!on()) return;
    setChrome(); // the count next to the page's name needs the data just loaded
    const prios = [...new Set(sfTasks().map(t => t.priority).filter(Boolean))], synced = B.data.synced.tasks;
    $('#content').innerHTML = `<div class="ha">${listsNote('task status')}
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
      setChrome();
      drawTasks();
    } catch (e) {
      card.classList.remove('saving');
      sel.value = t.status;
      fail(e);
    }
  }
  async function readLists() {
    try {
      const p = await B.loadPicklists(true);
      if (p.source !== 'salesforce') throw new Error(p.error || 'Salesforce could not be read');
      toast('Status lists read from Salesforce');
      if (edit) refillStatus();
      if (on()) render();
    } catch (e) { fail(e); }
  }

  // ================================================================ events
  $('#content').addEventListener('click', e => {
    if (!on()) return;
    const el = e.target.closest('[data-ha]');
    if (!el) return;
    const v = el.dataset.v;
    switch (el.dataset.ha) {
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
    if (on() && e.target.dataset.htf === 'q') { TF.q = e.target.value; drawTasks(); }
  });
  $('#content').addEventListener('change', e => {
    if (!on()) return;
    const t = e.target;
    if (t.id === 'ha-dup-only') { DUP.onlyFlagged = t.checked; drawDupes(); }
    if (t.id === 'ha-dup-sort') { DUP.sort = t.value; drawDupes(); }
    if (t.dataset.htf && t.dataset.htf !== 'q') { TF[t.dataset.htf] = t.dataset.htf === 'archived' ? t.checked : t.value; drawTasks(); }
    if (t.dataset.hstatus) quickStatus(Number(t.dataset.hstatus), t.value, t);
  });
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
  const onEdit = e => { if (edit && e.target.closest('#ha-body')) checkDirty(); };
  $('#drawer').addEventListener('input', onEdit);
  $('#drawer').addEventListener('change', onEdit);

  // count: the open tasks, the number next to the page's name.
  return { render, count: openTasks };
})();
