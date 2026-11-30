'use strict';
// Today, a page of Main view (main.js): what needs the CSM today. The accounts to start with
// (radar.js says which and why), the customer meetings of the week with a prep for each, the
// calls of the last days to write up, the mail and Slack messages waiting for a reply, the
// follow-ups due and the open Salesforce tasks. The quick buttons log a contact or move a
// follow-up in MiniCRM; only "Add to CSG Notes" writes to Salesforce. The look is the hn-
// classes in styles.css.
window.Today = (() => {
  const B = window.Book, R = window.Radar;
  const { daysBetween, addDays, plural } = B;
  const { str, has, fmtDate, fmtStamp, fmtMoney, worstLoss, effectiveStatus, sortPriority, whyCell, ewsCell } = R;
  const on = () => state.layout === 'main' && state.view === 'today';
  // The book as radar.js reads it: R.prep() fills this same object in again.
  const bk = R.book;
  const todayISO = () => B.today();
  const dash = '<span class="muted">-</span>';
  const https = u => /^https:\/\//.test(u || '');
  const CH_ICON = { Call: '📞', Email: '📧', Meeting: '📞', Slack: '💬', LinkedIn: '💼' };
  const MY_TASKS = '“My tasks”';

  // What the page remembers between draws.
  const ui = {
    nextFor: null,       // the follow-up just closed, while "schedule the next one?" is on screen
    open: new Set(),     // the meetings and calls left open, so a redraw keeps them open
    drafts: {},          // the call drafts the CSM edited, so a redraw keeps the edits
    csgAdded: new Set(), // calls whose CSG note was added from here; they stay listed until marked done
    meetInit: false,
  };

  // ---------------------------------------------------------------- cells
  const FLAG_CLS = { 'Confirmed Churn': 'fl-churn', 'Confirmed Downgrade': 'fl-down', 'At Risk': 'fl-atrisk', Watch: 'fl-watch', 'On Track': 'fl-ontrack', 'Auto-Renew': 'fl-auto', Upcoming: 'fl-upcoming', 'No status yet': 'fl-notstarted', 'M2M High': 'fl-m2m', M2M: 'fl-m2m' };
  const PRI_INFO = { 1: ['red', 'SAVE account with a live radar signal. Act first.'], 2: ['amber', 'Radar signal on a non-SAVE account. Act next.'], 3: ['blue', 'SAVE account with no signal today. Light maintenance.'], 4: ['gray', 'No signal today. Routine.'] };
  const priTag = e => `<span class="hn-sig ${PRI_INFO[e.pri][0]}" title="${esc(PRI_INFO[e.pri][1])}">P${e.pri}</span>`;
  const nameCell = e => `<button type="button" class="acct-btn" data-hn="acct" data-v="${e.a.id}" title="${esc(e.a.name)}">${esc(e.a.name)}</button>`;
  const bucketTag = a => (a.isM2m ? `<span class="hn-tag b-M2M">M2M ${esc(a.m2mTier)}</span>` : `<span class="hn-tag b-${a.bucket}">${a.bucket}</span>`);
  const flagTag = f => `<span class="hn-tag ${FLAG_CLS[f] || 'fl-upcoming'}">${esc(f)}</span>`;
  function expiresCell(e) {
    if (e.a.isM2m) return '<span class="muted">M2M</span>';
    if (e.dtr === null) return dash;
    if (e.dtr < 0) return `<span class="hn-red" title="Term ended ${fmtDate(e.a.termEnd)}">Expired ${-e.dtr}d</span>`;
    const cls = e.urg === 'fire' ? 'hn-red' : e.urg === 'soon' ? 'hn-amber' : '';
    return `<span class="${cls}" title="Term ends ${fmtDate(e.a.termEnd)}">${e.dtr}d</span>`;
  }
  // Days since each kind of touch: the last email you sent, the last call or meeting you
  // joined, a contact you logged on another channel, and "↩" when the customer wrote last.
  function lastContactCell(e) {
    const today = todayISO(), ac = e.ac, chips = [];
    const cls = d => (d > e.thr ? 'hn-red' : d > e.thr * 0.75 ? 'hn-amber' : '');
    const dd = iso => daysBetween(iso, today);
    if (e.mailLast) chips.push(`<span class="eng ${cls(dd(e.mailLast))}" title="Last email you sent: ${fmtDate(e.mailLast)}${ac.eo && ac.eo.n !== null && ac.eo.f ? ` · ${ac.eo.n} sent since ${fmtDate(ac.eo.f)}` : ''}">✉ ${dd(e.mailLast)}d</span>`);
    if (e.meetLast) chips.push(`<span class="eng ${cls(dd(e.meetLast))}" title="Last call or meeting you joined: ${fmtDate(e.meetLast)}${ac.mt && ac.mt.n !== null && ac.mt.f ? ` · ${plural(ac.mt.n, 'call')} since ${fmtDate(ac.mt.f)} (Gong + Salesforce Activity, each call counted once)` : ''}">📞 ${dd(e.meetLast)}d</span>`);
    const mc = e.t.lastContact && e.t.lastChannel && !['Email', 'Call', 'Meeting'].includes(e.t.lastChannel) ? e.t : null;
    if (mc) chips.push(`<span class="eng ${cls(dd(mc.lastContact))}" title="Logged by you: ${fmtDate(mc.lastContact)} · ${esc(mc.lastChannel)}">${CH_ICON[mc.lastChannel] || '•'} ${dd(mc.lastContact)}d</span>`);
    if (e.waiting) chips.push(`<span class="eng hn-amber" title="The customer wrote on ${fmtDate(e.inLast)} and there is no reply from you yet">↩</span>`);
    if (chips.length) return `<span class="hn-eng">${chips.join('')}</span>`;
    if (e.lc !== null) return `<span class="${cls(e.dsc)}" title="You · ${fmtDate(e.lc)}${e.ch ? ' · ' + esc(e.ch) : ''}">${e.dsc}d ${CH_ICON[e.ch] || ''}</span>`;
    if (e.anyLc) return `<span class="muted" title="You have no contact on record. Last PagerDuty team call (Gong): ${fmtDate(e.anyLc)}">PD team ${e.anyDsc}d</span>`;
    return '<span class="hn-red" title="No contact of yours on record and no recorded team call">Never</span>';
  }
  const qa = (label, attrs, cls = '') => `<button type="button" class="hn-qa ${cls}" data-hn="quick" ${attrs}>${label}</button>`;
  const quickBtns = e => `<span class="hn-qas">${qa('✓ Today', `data-k="contact" data-v="${e.a.id}" title="Log a contact today"`)}${qa('+7d', `data-k="snooze" data-v="${e.a.id}" title="Follow up in 7 days"`)}</span>`;
  function renewalCell(e) {
    const tag = flagTag(e.a.renewalFlag);
    if (e.a.isM2m || e.dtr === null) return tag;
    return `<span class="hn-renewal">${tag}<span class="hn-days">${expiresCell(e)}</span>${e.fq ? `<span class="hn-fq" title="Fiscal quarter of the term end">${e.fq.label}</span>` : ''}</span>`;
  }
  function table(headers, rowsHtml) {
    const th = headers.map(h => {
      const [label, num] = Array.isArray(h) ? h : [h, false];
      return `<th${num ? ' class="r"' : ''}>${label}</th>`;
    }).join('');
    return `<div class="table-wrap plain-rows"><table><thead><tr>${th}</tr></thead><tbody>${rowsHtml.join('')}</tbody></table></div>`;
  }

  // ---------------------------------------------------------------- toast with Undo, and the small popover
  // The message stays a few seconds with an Undo button; pressing it runs undoFn.
  function toastUndo(msg, undoFn) {
    const t = $('#toast'), b = document.createElement('button');
    t.textContent = msg + ' ';
    b.type = 'button'; b.className = 'hn-qa'; b.textContent = 'Undo';
    b.onclick = () => { clearTimeout(toastTimer); t.hidden = true; undoFn(); };
    t.append(b);
    t.className = 'toast';
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 8000);
  }
  // A small popover next to a quick button: choose a channel, or confirm a snooze.
  function closePop() { const o = document.getElementById('hn-pop'); if (o) o.remove(); }
  function openPop(btn, html) {
    closePop();
    const d = document.createElement('div');
    d.id = 'hn-pop';
    d.innerHTML = html;
    document.body.append(d);
    const r = btn.getBoundingClientRect();
    d.style.top = Math.min(r.bottom + 6, window.innerHeight - d.offsetHeight - 8) + 'px';
    d.style.left = Math.max(8, Math.min(r.left, window.innerWidth - d.offsetWidth - 8)) + 'px';
  }
  function emptyState() {
    return `<div class="hn"><div class="hn-empty"><h2>No accounts loaded yet</h2><p>Today shows your active accounts with ARR above zero${bk.hidden ? ` (${plural(bk.hidden, 'active account')} with no ARR ${bk.hidden === 1 ? 'is' : 'are'} not shown)` : ''}.
      Press “Update data” to read them from Salesforce or to get a request for your AI assistant.</p>
      <button type="button" class="btn" data-hn="update">Update data</button></div></div>`;
  }

  // ---------------------------------------------------------------- follow-ups and tasks
  function clipText(s, n) {
    const t = str(s).replace(/\r\n?/g, '\n');
    if (t.length <= n) return t;
    const cut = t.slice(0, n);
    return cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : n) + '…';
  }
  function followupEvidence(e) {
    if (!e.nf) return null;
    const ev = [];
    if (e.mailLast && e.mailLast >= e.nf) ev.push(`email sent ${fmtDate(e.mailLast)}`);
    if (e.meetLast && e.meetLast >= e.nf) ev.push(`call or meeting ${fmtDate(e.meetLast)}`);
    return ev.length ? ev.join(' · ') : null;
  }
  const noDue = d => d >= '2999'; // a task without a due date carries a far one, so it sorts last
  const taskLink = id => { const u = B.sfUrl('Task', id); return u ? ' ' + B.ext('↗', u, 'Open in Salesforce') : ''; };
  function taskRow(t) {
    const e = bk.byId.get(t.acct), today = todayISO();
    const d = daysBetween(t.due, today);
    const when = noDue(t.due) ? '<span class="muted">No due date</span>' : t.due < today ? `<span class="hn-red">${d}d overdue · ${fmtDate(t.due)}</span>`
      : t.due === today ? '<span class="hn-amber">Due today</span>'
      : `<span class="${t.due <= addDays(today, 3) ? 'hn-amber' : ''}">${fmtDate(t.due)}</span>`;
    return `<div class="hn-row"><div class="hn-main"><span class="hn-subj">${esc(t.subj)}</span> ${e ? nameCell(e) : esc(t.name)}</div>
      <div class="hn-side num">${when}${taskLink(t.id)}</div></div>`;
  }
  // Four or more tasks with the same subject and due date fold into one line.
  function groupTasks(list) {
    const key = t => t.subj + '|' + t.due, counts = {};
    list.forEach(t => { counts[key(t)] = (counts[key(t)] || 0) + 1; });
    const done = new Set(), out = [];
    list.forEach(t => {
      const k = key(t);
      if (counts[k] >= 4) {
        if (done.has(k)) return;
        done.add(k);
        const items = list.filter(x => key(x) === k);
        out.push(`<details class="hn-group"><summary><span class="hn-subj">${esc(t.subj)}</span> <b class="num">${items.length}</b> accounts <span class="muted">· ${noDue(t.due) ? 'no due date' : 'due ' + fmtDate(t.due)}</span></summary>${items.map(taskRow).join('')}</details>`);
      } else out.push(taskRow(t));
    });
    return out.join('');
  }

  // ---------------------------------------------------------------- meetings and post-call notes
  const TAIL = /\s+(and|or|to|the|a|an|of|with|for|in|on|by|so|that|as|at)$/i;
  const shorten = (t, n) => {
    t = str(t).replace(/\s+/g, ' ').trim();
    if (t.length <= n) return t;
    let c = t.slice(0, n);
    c = c.slice(0, c.lastIndexOf(' ') > 40 ? c.lastIndexOf(' ') : n).replace(/[,;:]$/, '');
    while (TAIL.test(c)) c = c.replace(TAIL, '');
    return c + '…';
  };
  const capFirst = t => (t ? t[0].toUpperCase() + t.slice(1) : t);
  const initialsOf = () => str(B.data.settings.csmInitials) || str(B.data.settings.csmName).split(/\s+/).filter(Boolean).map(w => w[0].toUpperCase()).join('').slice(0, 3) || 'XX';
  const firstName = () => str(B.data.settings.csmName).split(/\s+/)[0] || '';
  // Drafts from a call's summary and next steps: a note for the account, a line for the CSG
  // Notes, the CSM's own commitments, and the start of a follow-up email.
  function postCallDrafts(c) {
    const d = B.dayOf(c.start), mmddyyyy = `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;
    const sents = str(c.brief).replace(/([.!?])\s+/g, '$1\u0000').split('\u0000').filter(Boolean); // one per sentence
    const first = sents[1] || sents[0] || '';
    const fn = firstName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const reMe = fn ? new RegExp('^' + fn + '\\b', 'i') : null, reWill = fn ? new RegExp('^' + fn + '(\\s+and\\s+\\w+)?\\s+will\\s+', 'i') : null;
    const mine = reMe ? c.steps.filter(x => reMe.test(x)).map(x => capFirst(x.replace(reWill, ''))) : [];
    const stop = x => x.replace(/…$/, '').replace(/[.;,]$/, '');
    let csg = `${mmddyyyy} ${initialsOf()}: ${stop(shorten(first.replace(/^the parties agreed to\s+/i, 'Agreed to '), 120))}.`;
    if (mine[0]) csg += ` Next: ${stop(shorten(mine[0].split(/,\s| and /)[0], 80))}.`;
    const steps = c.steps.slice(0, 6);
    return {
      mine, csg,
      exec: `${c.brief}${steps.length ? '\n\nNext steps:\n' + steps.map(x => '- ' + x).join('\n') : ''}`,
      email: `Hi [Name],\n\nThanks for the time on ${fmtDate(d)}. A quick recap: ${shorten(first, 260)}\n\n${steps.length ? 'Next steps:\n' + steps.map(x => '- ' + x).join('\n') + '\n\n' : ''}Best,\n${firstName()}`,
    };
  }
  // The link to a recorded call: named after Gong when that is where it leads.
  const callLink = (url, gong) => (https(url) ? B.ext(/^https:\/\/[^/]*gong\.io\//.test(url) ? gong : 'Open the call ↗', url) : '');
  // The prep for a meeting: where the account stands, in a few lines.
  function fichaHtml(e, extra = '') {
    const a = e.a, w = worstLoss(a);
    const call = bk.meetings.calls.find(c => c.acct === a.id);
    const cell = (k, v) => `<div class="hn-fc"><span class="k">${k}</span><span class="v">${v}</span></div>`;
    const rnw = a.isM2m ? 'Month to month' : (e.dtr === null ? '-' : `${e.fq ? e.fq.label + ' · ' : ''}${e.dtr < 0 ? 'expired ' + plural(-e.dtr, 'day') + ' ago' : 'in ' + plural(e.dtr, 'day')}`);
    const lcv = e.lc !== null ? `<span class="${e.dsc > e.thr ? 'hn-red' : e.dsc > e.thr * 0.75 ? 'hn-amber' : ''}">${CH_ICON[e.ch] || ''} ${e.dsc === 0 ? 'today' : plural(e.dsc, 'day') + ' ago'}</span>` : lastContactCell(e);
    const facts = `<div class="hn-ficha-facts">${cell('ARR', fmtMoney(a.arr))}${cell('Renewal', `${rnw}${a.renewalFlag === 'No status yet' ? '' : `<span class="hn-fc-sub">${flagTag(a.renewalFlag)}</span>`}`)}${cell('EWS', has(a.ews) ? ewsCell(a) : '-')}${w ? cell('Worst case', `<span class="hn-red">−${fmtMoney(w)}</span>`) : ''}${cell('Last contact', lcv)}</div>`;
    const row = (k, v) => (v ? `<div class="hn-frow"><span class="k">${k}</span>${v}</div>` : '');
    const tk = bk.activity.tasks.filter(t => t.acct === a.id);
    const ai = R.recsOf(a.recs); // "Worth raising": the AI's first adoption and expansion items
    const recs = ai ? [...ai.adopt.map(r => ({ ...r, type: 'adopt' })), ...ai.expand.map(r => ({ ...r, type: 'expand' }))].slice(0, 3) : [];
    return `<div class="hn-ficha">${facts}
      ${row('Next step' + (a.nextStepDate ? ' · ' + fmtDate(a.nextStepDate) : ''), a.nextStep ? esc(clipText(a.nextStep, 240)) : '')}
      ${row('Current status' + (a.currentStatusDate ? ' · ' + fmtDate(a.currentStatusDate) : ''), a.currentStatus ? esc(clipText(a.currentStatus, 280)) : '')}
      ${row('Open tasks', tk.length ? tk.map(t => esc(t.subj) + ' · ' + (noDue(t.due) ? 'no due date' : fmtDate(t.due))).join(' · ') : '')}
      ${row('Last call · ' + (call ? fmtDate(B.dayOf(call.start)) : ''), call ? `${esc(clipText(call.brief, 320))} ${callLink(call.url, 'Gong ↗')}` : '')}
      ${row('Worth raising', recs.map(r => `<span class="hn-rec ${r.type}" title="${esc(r.evidence || '')}">${esc(r.title)}</span>`).join(' '))}
      <div class="hn-acts"><button type="button" class="btn ghost" data-hn="acct" data-v="${a.id}">Open full account</button>${extra}</div></div>`;
  }
  // The meetings from today to a week out, with the day each one falls on here.
  function meetingItems() {
    const today = todayISO(), lim = addDays(today, 7);
    return bk.meetings.upcoming.map(m => ({ m, d: B.dayOf(m.start) })).filter(x => x.d >= today && x.d <= lim);
  }
  function meetingsSection() {
    if (!bk.meetings.synced) return '';
    const today = todayISO(), tomorrow = addDays(today, 1), items = meetingItems();
    if (!items.length) return '';
    if (!ui.meetInit) { ui.meetInit = true; items.filter(x => x.d === today).forEach(x => ui.open.add('m:' + x.m.id)); }
    const hours = m => (m.start.length > 10 ? `${B.hhmm(m.start)}${m.end && m.end.length > 10 ? '–' + B.hhmm(m.end) : ''}` : '');
    // The hours only; the day is in the group's heading and in the tooltip.
    const row = ({ m, d }) => {
      const e = bk.byId.get(m.acct), k = 'm:' + m.id;
      const link = https(m.url) ? B.ext('Open the meeting link ↗', m.url) : '';
      return `<details class="hn-mtg" data-keep="${k}"${ui.open.has(k) ? ' open' : ''}><summary><span class="hn-time" title="${fmtDate(d)}">${hours(m) || fmtDate(d)}</span> <span class="hn-msubj">${esc(m.subj)}</span>
        ${e ? nameCell(e) : `<span class="muted">${m.name ? esc(m.name) + ' · ' : ''}not in your book</span>`}</summary>${e ? fichaHtml(e, link) : `<div class="hn-ficha muted">This account isn’t in your book, so there is nothing on it here. ${link}</div>`}</details>`;
    };
    const grp = (title, list) => (list.length ? `<div class="hn-sub">${title}</div>${list.map(row).join('')}` : '');
    return `<div class="panel"><div class="hn-head"><h2>Meetings</h2><span class="muted">Customer meetings from your calendar · open one for the prep</span></div>
      ${grp('Today', items.filter(x => x.d === today))}${grp('Tomorrow', items.filter(x => x.d === tomorrow))}${grp('Later this week', items.filter(x => x.d > tomorrow))}</div>`;
  }
  function draftBox(id, label, text, rows, extra = '') {
    return `<div class="hn-dbox"><div class="hn-dhead"><span>${label}</span><span class="hn-qas">${extra}<button type="button" class="hn-qa" data-hn="copy" data-v="${id}">Copy</button></span></div><textarea id="hn-d-${id}" rows="${rows}" spellcheck="false" aria-label="${esc(label.replace(/<[^>]+>/g, ''))}">${esc(ui.drafts[id] ?? text)}</textarea></div>`;
  }
  // A call counts as logged when the account's CSG Notes already hold an entry with my initials dated on or after the call.
  function csgLogged(a, c) {
    const ini = initialsOf().toLowerCase(), cd = B.dayOf(c.start), txt = str(a.csgNotes);
    const re = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})\]?\s*[-:\u2013]?\s*([A-Za-z]{2,4})\b/g;
    let m;
    while ((m = re.exec(txt))) {
      if (m[4].toLowerCase() !== ini) continue;
      const y = m[3].length === 2 ? '20' + m[3] : m[3], d = `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
      if (d >= cd) return true;
    }
    return false;
  }
  const sfOn = () => !state.meta || state.meta.sfSync !== false;
  // Calls of the last 7 days on accounts in the book that still need writing up.
  function callsToLog() {
    const since = addDays(todayISO(), -7);
    return bk.meetings.calls.filter(c => bk.byId.has(c.acct) && B.dayOf(c.start) >= since && !c.done && !c.logged && (ui.csgAdded.has(c.id) || !csgLogged(bk.byId.get(c.acct).a, c)));
  }
  function postCallSection() {
    const list = callsToLog();
    if (!list.length) return '';
    const row = c => {
      const e = bk.byId.get(c.acct), k = 'c:' + c.id, d = postCallDrafts(c);
      const oppUrl = B.sfUrl('Opportunity', e.a.oppId), opp = oppUrl ? B.ext('open the renewal ↗', oppUrl) : '';
      const toNotes = e.a.oppRowId === null ? '' : ui.csgAdded.has(c.id) ? '<span class="hn-ok">✓ Added to CSG Notes</span>'
        : `<button type="button" class="hn-qa ok" data-hn="csg" data-v="${c.id}" title="Puts this line at the top of the CSG Notes of the renewal">${sfOn() ? 'Add to CSG Notes in Salesforce' : 'Add to CSG Notes'}</button>`;
      return `<details class="hn-mtg" data-keep="${k}"${ui.open.has(k) ? ' open' : ''}><summary><span class="hn-time">${fmtDate(B.dayOf(c.start))}</span> <span class="hn-msubj">${esc(c.title)}</span> ${nameCell(e)}</summary>
        <div class="hn-ficha"><div class="hn-tiny">Drafts built from the call’s summary and next steps. Edit, then copy${toNotes ? ', or add the CSG note to the renewal from here' : ''}.</div>
          ${draftBox(c.id + '-exec', 'Executive summary · for the account', d.exec, 5)}
          ${draftBox(c.id + '-csg', `CSG note · add at the top of CSG Notes ${opp}`, d.csg, 2, toNotes)}
          ${d.mine.length ? `<div class="hn-frow"><span class="k">Your commitments</span>${d.mine.map((m, i) => `<div class="hn-fu"><span>${esc(m)}</span><button type="button" class="hn-qa" data-hn="fu" data-v="${c.id}" data-i="${i}">Set as follow-up (+3d)</button></div>`).join('')}</div>` : ''}
          ${draftBox(c.id + '-mail', 'Follow-up email starter', d.email, 7)}
          <div class="hn-acts">${callLink(c.url, 'Open in Gong ↗') || '<span></span>'}<button type="button" class="hn-qa ok" data-hn="pcdone" data-v="${c.id}">✓ Done logging</button></div></div></details>`;
    };
    return `<div class="panel"><div class="hn-head"><h2>Notes to log</h2><span class="muted">Calls from the last 7 days</span></div>${list.map(row).join('')}</div>`;
  }

  // ---------------------------------------------------------------- the page
  // How many things on the page are due now: the number next to its name (0 until the book
  // has been read).
  function count() {
    const today = todayISO();
    return bk.E.filter(e => (e.nf && e.nf <= today) || e.waiting).length + bk.activity.tasks.filter(t => t.due <= today).length
      + (bk.meetings.synced ? meetingItems().filter(x => x.d === today).length : 0);
  }
  function draw() {
    const c = $('#content'), { E, activity, slack } = bk;
    if (!bk.accounts.length) { c.innerHTML = emptyState(); return; }
    const today = todayISO(), week = addDays(today, 7), tasks = activity.tasks;
    const overdueT = tasks.filter(t => t.due < today), weekT = tasks.filter(t => t.due >= today && t.due <= week), laterT = tasks.filter(t => t.due > week);
    const fups = E.filter(e => e.nf && e.nf <= week).sort((x, y) => (x.nf < y.nf ? -1 : x.nf > y.nf ? 1 : y.a.arr - x.a.arr));
    const waiting = E.filter(e => e.waiting).sort((x, y) => (x.inLast < y.inLast ? 1 : -1));
    const pill = (n, label, cls) => `<span class="hn-tp ${n ? cls : ''}"><strong class="num">${n}</strong> ${label}</span>`;
    const fRow = e => {
      const ev = followupEvidence(e), d = daysBetween(e.nf, today), id = e.a.id;
      const when = e.nf < today ? `<span class="hn-red">${d}d overdue</span>` : e.nf === today ? '<span class="hn-amber">Due today</span>' : fmtDate(e.nf);
      return `<div class="hn-row"><div class="hn-main">${nameCell(e)} <span class="hn-subj">${esc(e.t.followupNote || 'Follow up')}</span>${ev ? `<div class="hn-ev">Looks done: ${esc(ev)}. Mark it done if that covers it.</div>` : ''}</div>
        <div class="hn-side"><span class="num">${when}</span><span class="hn-qas">${qa('✓ Done', `data-k="done" data-v="${id}" title="Mark done"`, 'ok')}${[1, 3, 7].map(n => qa(`+${n}d`, `data-k="snooze" data-days="${n}" data-v="${id}"`)).join('')}</span></div></div>`;
    };
    const wItems = e => (e.waitItems || []).map(w => `<div class="hn-ev"><span>${https(w.url) ? B.ext(`${esc(w.subj || 'Open the email')} ↗`, w.url) : esc(w.subj)}</span>${w.from ? ` <span class="muted">· from ${esc(w.from)}</span>` : ''} <span class="muted">· ${fmtDate(w.d)}</span></div>`).join('');
    const wRow = e => `<div class="hn-row"><div class="hn-main">${nameCell(e)} <span class="hn-subj">${daysBetween(e.inLast, today) === 0 ? 'Wrote today' : 'Waiting ' + daysBetween(e.inLast, today) + 'd for your reply'}</span>${wItems(e)}</div>
      <div class="hn-side"><span class="hn-qas">${qa('Replied', `data-k="replied" data-v="${e.a.id}" title="Hide until the customer writes again"`)}</span></div></div>`;
    const nf = ui.nextFor;
    const chooser = nf ? `<div class="hn-next"><span>Closed${nf.note ? ` “${esc(nf.note)}”` : ''} for <strong>${esc(nf.name)}</strong>. Schedule the next one?</span><span class="hn-qas">${[7, 14, 30].map(n => qa(`+${n}d`, `data-k="next" data-days="${n}" data-v="${nf.id}"`)).join('')}${qa('No', `data-k="next" data-days="0" data-v="${nf.id}"`)}</span></div>` : '';
    const sec = (title, sub, body, cls) => (body ? `<div class="panel"><div class="hn-head"><h2 class="${cls || ''}">${title}</h2><span class="muted">${sub}</span></div>${body}</div>` : '');
    const taskBody = (overdueT.length ? `<div class="hn-sub hn-red">Overdue</div>${groupTasks(overdueT)}` : '')
      + (weekT.length ? `<div class="hn-sub">Due within 7 days</div>${groupTasks(weekT)}` : '')
      + (laterT.length ? `<details class="hn-later"><summary class="muted">${laterT.length} due later</summary>${groupTasks(laterT)}</details>` : '');
    const SL_KIND = { mention: 'Mention', dm: 'DM', thread: 'Thread' };
    const slRow = i => {
      const d = i.day ? daysBetween(i.day, today) : null;
      const where = i.kind === 'dm' ? 'direct message' : i.ch ? (i.ch.startsWith('#') ? '' : '#') + esc(i.ch) : '';
      return `<div class="hn-row"><div class="hn-main"><span class="hn-sig blue">${SL_KIND[i.kind] || 'Slack'}</span> <strong>${esc(i.who)}</strong> <span class="muted">${where ? `· ${where} ` : ''}${d === null ? '' : '· ' + (d <= 0 ? 'today' : d + 'd ago')}</span>
        <div class="hn-ev"><span>${https(i.url) ? B.ext(`${esc(i.text) || 'Open in Slack'} ↗`, i.url) : esc(i.text)}</span></div></div>
        <div class="hn-side"><span class="hn-qas"><button type="button" class="hn-qa" data-hn="slack-done" data-v="${i.id}" title="Hide this item">Replied</button></span></div></div>`;
    };
    const mt = meetingsSection(), pc = postCallSection();
    const onRadar = E.filter(e => e.pri <= 2), startList = [...onRadar].sort(sortPriority).slice(0, 5);
    const startRow = e => `<tr><td>${nameCell(e)}</td><td>${priTag(e)}</td><td>${bucketTag(e.a)}</td><td class="r num">${fmtMoney(e.a.arr)}</td><td>${renewalCell(e)}</td><td class="wrap">${whyCell(e, 2)}</td><td>${quickBtns(e)}</td></tr>`;
    const startSec = startList.length ? `<div class="panel"><div class="hn-head"><h2>Start here</h2><span class="muted">${onRadar.length > 5 ? `Top 5 of ${onRadar.length} · ` : ''}P1 SAVE with a signal, then P2 any account with a signal · soonest renewal first</span></div>
      ${table(['Account', 'Priority', 'Bucket', ['ARR', true], 'Renewal', 'Why', 'Quick log'], startList.map(startRow))}
      <div class="hn-foot"><button type="button" class="hn-link" data-hn="radar-go">See every account on radar →</button></div></div>` : '';
    const empty = !fups.length && !waiting.length && !slack.items.length && !tasks.length && !nf && !mt && !pc;
    c.innerHTML = `<div class="hn">
      <div class="hn-tps">
        ${pill(tasks.length, 'open Salesforce tasks on your book', 'amber')}
        ${pill(overdueT.length, 'overdue', 'red')}
        ${pill(weekT.length, 'due this week', 'amber')}
        ${pill(waiting.length, 'waiting for your reply', 'amber')}
        ${slack.checked ? pill(slack.items.length, 'waiting on Slack', 'amber') : ''}
      </div>
      ${activity.synced ? '' : '<div class="hn-alert amber">Tasks, mail and meetings have not been loaded yet. Press “Update data” at the top right: your Salesforce tasks, meetings and calls are read right there, and the mail and Slack messages waiting for you come through your AI assistant.</div>'}
      ${startSec}${mt}${pc}
      ${sec('Waiting for your reply', activity.waitingChecked ? 'Customer wrote last · checked against your mailbox · last 21 days' : 'Customer wrote last · last 21 days', waiting.map(wRow).join(''))}
      ${sec('Slack: waiting for your reply', 'Mentions, DMs and threads waiting for you', slack.items.map(slRow).join(''))}
      ${sec('Follow-ups', 'Due within 7 days or overdue', chooser + fups.map(fRow).join(''))}
      ${sec('Salesforce tasks', 'Assigned to you · on accounts in your book', taskBody)}
      ${empty ? '<div class="panel"><div class="hn-none">Nothing pending today.</div></div>' : ''}
      ${activity.tasksOther ? `<div class="hn-other">${plural(activity.tasksOther, 'more open Salesforce task')} assigned to you ${activity.tasksOther === 1 ? 'belongs' : 'belong'} to accounts outside this book. They are under ${MY_TASKS}.</div>` : ''}
      ${activity.synced ? `<div class="hn-other">Tasks, mail and meetings loaded ${fmtStamp(activity.synced)}. A task’s status and comments can be changed under ${MY_TASKS}.</div>` : ''}
    </div>`;
  }
  async function render() {
    await B.ensure();
    if (!on()) return;
    R.prep();
    setChrome();
    draw();
  }

  // ================================================================ writes
  // After a write: everything derived again, and the page drawn again when it is on screen.
  function redraw() {
    R.prep();
    if (!on()) return;
    setChrome();
    draw();
  }
  // What the CSM tracks on an account, under the API's names and as the API last sent it.
  const TRACK = ['contactStatus', 'lastContact', 'lastChannel', 'nextFollowup', 'followupNote', 'replyDismissed'];
  // Saves tracking fields of one account and, with `log`, adds a line to its history.
  // Answers what it takes to undo both.
  async function saveTrack(id, body, log) {
    const was = B.account(id), before = Object.fromEntries(TRACK.map(k => [k, was[k] ?? null]));
    const had = new Set((was.contacts || []).map(c => c.id));
    let row = await B.patchAccount(id, body), added = null;
    if (log) {
      row = B.replaceAccount(await api(`/accounts/${id}/contacts`, { method: 'POST', body: log }));
      const fresh = (row.contacts || []).find(c => !had.has(c.id));
      added = fresh ? fresh.id : null;
    }
    redraw();
    return { before, added };
  }
  async function undoTrack(id, u) {
    try {
      await B.patchAccount(id, u.before);
      if (u.added !== null) B.replaceAccount(await api(`/accounts/${id}/contacts/${u.added}`, { method: 'DELETE' }));
      redraw();
      toast('Undone');
    } catch (err) { fail(err); }
  }
  // The quick buttons: log a contact today, move a follow-up, close one, schedule the next,
  // hide a mail that was answered. None of them touches Salesforce.
  async function quickAction(kind, id, days, ch) {
    const e = bk.byId.get(id);
    if (!e) return;
    const a = e.a, t = a.t, today = todayISO();
    try {
      if (kind === 'contact') {
        const channel = ch || t.lastChannel || 'Call', status = t.status === 'Not contacted' ? 'Contacted' : t.status;
        const body = { lastContact: today, lastChannel: channel, contactStatus: status };
        if (t.nextFollowup && t.nextFollowup <= today) { body.nextFollowup = null; body.followupNote = ''; }
        const u = await saveTrack(id, body, { date: today, channel, status, note: 'Logged from quick action' });
        toastUndo(`Logged ${channel} today · ${a.name}.`, () => undoTrack(id, u));
      } else if (kind === 'snooze') {
        const nf = addDays(today, days || 7);
        const u = await saveTrack(id, { nextFollowup: nf }, { date: today, channel: t.lastChannel || '', status: effectiveStatus(t), note: `Follow-up snoozed to ${fmtDate(nf)}` });
        toastUndo(`Follow-up set for ${fmtDate(nf)} · ${a.name}.`, () => undoTrack(id, u));
      } else if (kind === 'done') {
        const note = t.followupNote || '';
        ui.nextFor = { id, name: a.name, note };
        await saveTrack(id, { nextFollowup: null, followupNote: '' }, { date: today, channel: t.lastChannel || '', status: effectiveStatus(t), note: ('Follow-up done' + (note ? ': ' + note : '')).slice(0, 100) });
      } else if (kind === 'next') {
        ui.nextFor = null;
        if (days) { const nf = addDays(today, days); await saveTrack(id, { nextFollowup: nf }); toast(`Next follow-up set for ${fmtDate(nf)} · ${a.name}`); }
        else redraw();
      } else if (kind === 'replied') {
        if (e.inLast) { await saveTrack(id, { replyDismissed: e.inLast }); toast(`Hidden until ${a.name} writes again`); }
      }
    } catch (err) { fail(err); }
  }
  // A quick button was pressed: ask for the channel, or for a yes on an account where
  // postponing deserves a second look, before doing it.
  function quickClick(btn) {
    const k = btn.dataset.k, id = Number(btn.dataset.v), days = Number(btn.dataset.days) || 0;
    if (k === 'contact' && !btn.dataset.ch) {
      return openPop(btn, ['Call', 'Meeting', 'Email', 'Slack'].map(c => `<button type="button" class="hn-qa" data-hn="quick" data-k="contact" data-ch="${c}" data-v="${id}">${CH_ICON[c]} ${c}</button>`).join(''));
    }
    if (k === 'snooze' && !btn.dataset.ok && (days || 7) >= 7) {
      const e = bk.byId.get(id), d = e ? e.dtr : null;
      if (e && (e.a.bucket === 'SAVE' || (d !== null && d <= 30))) {
        return openPop(btn, `<span class="hn-pop-q">${esc(e.a.name)} ${d !== null && d <= 30 ? (d < 0 ? 'expired ' + plural(-d, 'day') + ' ago' : 'renews in ' + plural(d, 'day')) : 'is a SAVE account'}. Postpone ${days || 7} days?</span>
          <button type="button" class="hn-qa ok" data-hn="quick" data-k="snooze" data-ok="1" data-days="${days || 7}" data-v="${id}">Yes, postpone</button><button type="button" class="hn-qa" data-hn="pop-close">Cancel</button>`);
      }
    }
    closePop();
    quickAction(k, id, days, btn.dataset.ch);
  }
  // Marks a feed item (a Slack message, a call) as dealt with.
  async function feedDone(id, msg) {
    try {
      const item = await api('/feed/' + id, { method: 'PATCH', body: { done: true } });
      const i = B.data.feed.findIndex(x => x.id === id);
      if (i >= 0) B.data.feed[i] = item;
      redraw();
      if (msg) toast(msg);
    } catch (err) { fail(err); }
  }
  function callDone(callId) {
    const c = bk.meetings.calls.find(x => x.id === callId), e = c && bk.byId.get(c.acct);
    if (!e) return;
    Object.keys(ui.drafts).filter(k => k.startsWith(callId + '-')).forEach(k => delete ui.drafts[k]);
    feedDone(callId, `Marked as logged · ${e.a.name}`);
  }
  async function followupFromCall(callId, idx) {
    const c = bk.meetings.calls.find(x => x.id === callId), e = c && bk.byId.get(c.acct);
    if (!e) return;
    const text = postCallDrafts(c).mine[idx] || '', t = e.a.t;
    if (t.nextFollowup && !window.confirm(`${e.a.name} already has a follow-up on ${fmtDate(t.nextFollowup)}${t.followupNote ? ` (“${t.followupNote}”)` : ''}. Replace it?`)) return;
    const nf = addDays(todayISO(), 3);
    try {
      await saveTrack(e.a.id, { nextFollowup: nf, followupNote: text.slice(0, 120) });
      toast(`Follow-up set for ${fmtDate(nf)} · ${e.a.name}`);
    } catch (err) { fail(err); }
  }
  // Puts the CSG note of a call at the top of the renewal's CSG Notes. Like any edit of an
  // opportunity made by a person, it goes to Salesforce first when that is turned on.
  async function addCsgNote(callId, btn) {
    const c = bk.meetings.calls.find(x => x.id === callId), e = c && bk.byId.get(c.acct), box = document.getElementById(`hn-d-${callId}-csg`);
    if (!e || !box || e.a.oppRowId === null) return;
    const line = box.value.trim(), a = e.a;
    if (!line) return toast('The CSG note is empty.', true);
    const onTop = notes => { const rest = str(notes).replace(/\r\n?/g, '\n'); return rest ? line + '\n' + rest : line; };
    btn.disabled = true;
    try {
      let o;
      try {
        o = await api('/opportunities/' + a.oppRowId, { method: 'PATCH', body: { csgNotes: onTop(a.csgNotes) } });
      } catch (err) {
        // Salesforce holds newer notes than MiniCRM did: the line goes on top of those instead.
        const cur = err.status === 409 && err.data && err.data.conflict ? err.data.current : null;
        if (!cur || !('csgNotes' in cur)) throw err;
        o = await api(`/opportunities/${a.oppRowId}?force=1`, { method: 'PATCH', body: { csgNotes: onTop(cur.csgNotes) } });
      }
      B.replaceAccount(await api('/accounts/' + a.id));
      ui.csgAdded.add(callId);
      redraw();
      toast(o.sfSync ? o.sfSync.message : 'Added to the CSG Notes');
    } catch (err) { btn.disabled = false; fail(err); }
  }

  // ================================================================ events
  // On the document, not on the page area: the popover of a quick button is outside it.
  document.addEventListener('click', ev => {
    if (!on()) return;
    const t = ev.target;
    if (!t.closest('#hn-pop') && !t.closest('[data-hn="quick"]')) closePop();
    const el = t.closest('[data-hn]');
    if (el && !el.disabled) {
      const v = el.dataset.v;
      switch (el.dataset.hn) {
        case 'acct': closePop(); return openDrawer(v);
        case 'quick': return quickClick(el);
        case 'pop-close': return closePop();
        case 'radar-go': return window.showMainRadar();
        case 'slack-done': return feedDone(Number(v));
        case 'pcdone': return callDone(Number(v));
        case 'copy': { const box = document.getElementById('hn-d-' + v); if (box) B.copy(box.value); return; }
        case 'fu': return followupFromCall(Number(v), Number(el.dataset.i));
        case 'csg': return addCsgNote(Number(v), el);
        case 'update': return B.openUpdateRequest();
      }
      return;
    }
    // A click anywhere else on a row that names an account opens the account, as on the
    // account tables. The row's own buttons, links and boxes keep their action.
    if (t.closest('a, button, input, select, textarea, summary')) return;
    const row = t.closest('#content .hn-row, #content .hn tbody tr'), name = row && row.querySelector('[data-hn="acct"]');
    if (name) openDrawer(name.dataset.v);
  });
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape') closePop(); });
  $('#content').addEventListener('input', ev => {
    if (on() && ev.target.id.startsWith('hn-d-')) ui.drafts[ev.target.id.slice(5)] = ev.target.value; // an edited draft survives a redraw
  });
  // <details> left open stay open when the page is drawn again (toggle does not bubble).
  $('#content').addEventListener('toggle', ev => {
    const d = ev.target;
    if (!on() || !d.dataset || !d.dataset.keep) return;
    if (d.open) ui.open.add(d.dataset.keep); else ui.open.delete(d.dataset.keep);
  }, true);

  return { render, count };
})();
