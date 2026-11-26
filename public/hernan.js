'use strict';
// Hernan's view: what needs attention today (meetings, calls to write up, mail and Slack
// waiting for a reply, follow-ups, Salesforce tasks), the book by bucket and renewal flag,
// the month-to-month accounts to convert, and the CSM's own task list. The rules are the
// ones in the account tracker's tracker.html; the data comes from MiniCRM's API, filled in
// when the CSM asks the AI for an update, instead of from the tracker's scheduled sync.
(() => {
  const B = window.Book, KEY = 'hernan';
  // Main view (main.js) shows this view's Today page among its own. There an account opens in
  // the panel every view shares, and the other pages of this view are a view away.
  const here = () => state.layout === KEY || state.layout === 'main' && state.view === 'today';
  const on = page => here() && state.view === page;
  const myTasks = () => (state.layout === KEY ? '“My tasks” in the Haroldo view' : '“My tasks”');
  const updateBtn = () => (state.layout === KEY ? '“Update data” in the sidebar' : '“Update data” at the top right');
  const { daysBetween, addDays, maxDate, sum, plural } = B;

  // ---------------------------------------------------------------- the tracker's constants
  const STATUSES = ['Not contacted', 'Contacted', 'Following up', 'Active risk', 'Healthy'];
  const CHANNELS = ['Call', 'Email', 'Meeting', 'Slack', 'LinkedIn'];
  const BUCKETS = ['SAVE', 'GROW', 'TRIAGE', 'SCALE'];
  const UPCOMING_DAYS = 120;
  const RISK_ABS = 15000, RISK_PCT = 0.20; // forecast risk: Worst Case loss of $15K or more, or 20% or more of the renewal
  const FLAGS = ['Confirmed Churn', 'Confirmed Downgrade', 'At Risk', 'Watch', 'On Track', 'Auto-Renew', 'Upcoming', 'No status yet', 'M2M High', 'M2M'];
  const FLAG_MENU = [
    ['Risk status set in Salesforce', [['Confirmed Churn', 'status says churn'], ['Confirmed Downgrade', 'status says downgrade'], ['At Risk', 'Red, or a large worst-case loss'], ['Watch', 'Yellow']]],
    ['Marked Green', [['On Track', 'Green']]],
    ['No risk status (says nothing about health)', [['Auto-Renew', 'contract renews automatically'], ['Upcoming', 'renews within 120 days'], ['No status yet', 'renews later']]],
  ];
  const RISK_FLAGS = ['Confirmed Churn', 'Confirmed Downgrade', 'At Risk', 'Watch'];
  const ARR_RISK_FLAGS = ['Confirmed Churn', 'Confirmed Downgrade', 'At Risk'];
  const PAGE_SIZE = 30;
  const RADAR_DEF = { s1: { on: true, renew: 90, touch: 30 }, s2: { on: true, renew: 180 }, s3: { on: true }, s4: { on: true, touch: 60 }, s7: { on: true, renew: 90 }, s6: { on: true, days: 365 }, s5: { on: true, save: 30, grow: 45, other: 60 } };
  const EWS_LOW = 45, ARR_DEFAULT = 25000, M2M_HIGH = 25000, ARR_MID = 10000, NOTES_STALE_DAYS = 30;
  const clone = o => JSON.parse(JSON.stringify(o));
  // Both are the CSM's own and are kept in the settings: the bucket threshold (SAVE/GROW
  // against TRIAGE/SCALE) and what puts an account on radar.
  let ARR_BIG = ARR_DEFAULT, RADAR = clone(RADAR_DEF);

  // ---------------------------------------------------------------- small helpers
  const str = v => String(v === null || v === undefined ? '' : v).trim();
  const has = v => v !== null && v !== undefined;
  const todayISO = () => B.today();
  // The day of a stored date; null for anything that is not one.
  const day = s => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
  const dash = '<span class="muted">-</span>';
  const https = u => /^https:\/\//.test(u || '');
  // Dates, quarters and empty values are written the way the tracker writes them:
  // "Nov 26, 2026", "Nov 26, 00:33", "Q4 FY27" and "-". These stand in for app.js's own
  // fmtDate and fmtStamp everywhere in this file. A time from another year says which.
  const fmtDate = iso => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? `${monthNames[+m[2] - 1]} ${+m[3]}, ${m[1]}` : '-';
  };
  const fmtStamp = iso => {
    const d = new Date(iso || '');
    if (isNaN(d)) return '-';
    return `${monthNames[d.getMonth()]} ${d.getDate()}, ${d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + ', '}${B.pad2(d.getHours())}:${B.pad2(d.getMinutes())}`;
  };
  const fqLabel = k => `Q${k % 10} FY${String(Math.floor(k / 10)).slice(-2)}`;
  const CH_ICON = { Call: '📞', Email: '📧', Meeting: '📞', Slack: '💬', LinkedIn: '💼' };
  function fmtMoney(n) {
    if (!has(n) || isNaN(n)) return '-';
    const a = Math.abs(n), sign = n < 0 ? '-' : '';
    if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
    if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K`;
    return `${sign}$${Math.round(a)}`;
  }
  const fmtMoneyFull = n => (!has(n) || isNaN(n) ? '-' : '$' + Math.round(n).toLocaleString('en-US'));
  function bucketDesc(b) {
    const t = fmtMoney(ARR_BIG);
    return { SAVE: `ARR ≥ ${t} and EWS < ${EWS_LOW}. Highest priority.`, GROW: `ARR ≥ ${t} and healthy EWS. Expansion focus.`,
      TRIAGE: `ARR < ${t} and EWS < ${EWS_LOW}. Assess and stabilize.`, SCALE: `ARR < ${t} and healthy EWS. Scaled motion.` }[b];
  }

  // ---------------------------------------------------------------- derived fields
  function forecastRisk(a) {
    const wc = a.riskWorst;
    if (!has(wc) || !(wc < 0)) return false;
    const base = a.renewalAmount || a.arr || 0;
    return -wc >= RISK_ABS || (base > 0 && -wc / base >= RISK_PCT);
  }
  function expectedLoss(a) {
    if (has(a.riskML) && a.riskML < 0) return -a.riskML;
    return a.renewalFlag === 'Confirmed Churn' ? a.arr : 0;
  }
  function worstLoss(a) {
    if (has(a.riskWorst) && a.riskWorst < 0) return -a.riskWorst;
    return expectedLoss(a);
  }
  function daysToRenewal(a) {
    if (!a || a.isM2m || !a.termEnd) return null;
    return daysBetween(todayISO(), a.termEnd);
  }
  function computeRenewalFlag(a) {
    if (a.isM2m) return a.arr >= M2M_HIGH ? 'M2M High' : 'M2M';
    const rs = str(a.renewalStatus).toLowerCase();
    if (rs.includes('churn')) return 'Confirmed Churn';
    if (rs.includes('downgrade')) return 'Confirmed Downgrade';
    if (rs === 'red') return 'At Risk';
    if (forecastRisk(a)) return 'At Risk';
    if (rs === 'yellow') return 'Watch';
    if (rs === 'green') return 'On Track';
    // Purple is a Sales-only status: ignored here, so the account falls through like one with no status
    if (a.autoRenew === true) return 'Auto-Renew';
    const d = daysToRenewal(a);
    return d !== null && d <= UPCOMING_DAYS ? 'Upcoming' : 'No status yet';
  }
  function deriveAccount(a) {
    a.isM2m = !a.termEnd;
    const lowEws = has(a.ews) && a.ews < EWS_LOW;
    if (a.isM2m) {
      a.bucket = null;
      a.m2mTier = a.arr >= M2M_HIGH ? 'High' : (a.arr >= ARR_MID ? 'Mid' : 'Low');
    } else {
      a.m2mTier = null;
      if (a.arr >= ARR_BIG) a.bucket = lowEws ? 'SAVE' : 'GROW';
      else a.bucket = lowEws ? 'TRIAGE' : 'SCALE';
    }
    a.renewalFlag = computeRenewalFlag(a);
    a.arrTier = a.arr >= 50000 ? '$50K+ ARR' : a.arr >= 25000 ? '$25K-$50K ARR' : a.arr >= 10000 ? '$10K-$25K ARR' : '<$10K ARR';
    return a;
  }
  function renewalUrgencyTier(a) {
    const d = daysToRenewal(a);
    if (d === null) return null;
    if (d <= 30) return 'fire';
    if (d <= 90) return 'soon';
    return 'ok';
  }
  function contactThreshold(a) {
    if (a.bucket === 'SAVE' || ARR_RISK_FLAGS.includes(a.renewalFlag)) return RADAR.s5.save;
    if (a.bucket === 'GROW' || a.renewalFlag === 'Watch') return RADAR.s5.grow;
    return RADAR.s5.other; // TRIAGE / SCALE / M2M (incl. High M2M) / others
  }
  function effectiveStatus(t) {
    const s = (t && t.status) || 'Not contacted';
    return s === 'Not contacted' && t && t.lastContact ? 'Contacted' : s;
  }
  const EWS_BAND = v => (!has(v) ? '' : v <= 40 ? 'Red' : v <= 50 ? 'Orange' : v <= 65 ? 'Yellow' : 'Green');

  const SIG = {
    1: { id: 1, label: '', cls: 'red' }, 2: { id: 2, label: '', cls: 'red' },
    3: { id: 3, label: '⚠️ Watch/At Risk, no follow-up', cls: 'amber' }, 4: { id: 4, label: '', cls: 'amber' },
    7: { id: 7, label: '📝 Renewal notes stale', cls: 'amber' }, 6: { id: 6, label: '', cls: 'blue' },
    5: { id: 5, label: '📅 Past contact threshold', cls: 'gray' },
  };
  function refreshSigLabels() {
    const R = RADAR;
    SIG[1].label = `📉 Low EWS, renews ≤${R.s1.renew}d, no touch ${R.s1.touch}d`;
    SIG[2].label = `🔴 SAVE, not met, renews ≤${R.s2.renew}d`;
    SIG[4].label = `🔄 High M2M, no touch ${R.s4.touch}d`;
    SIG[6].label = `🆕 No touch in ${R.s6.days >= 360 ? Math.round(R.s6.days / 30) + ' months' : R.s6.days + ' days'}`;
  }
  refreshSigLabels();
  function radarFootText() {
    const R = RADAR.s5;
    return `Contact thresholds: SAVE/At Risk → ${R.save}d · GROW/Watch → ${R.grow}d · TRIAGE/SCALE/M2M → ${R.other}d. “Touch” counts the contacts you logged, the emails you sent, the calls and meetings you joined, and any team call recorded in Gong.`;
  }
  function radarSignals(e) {
    const R = RADAR, a = e.a, since = e.anyDsc === null ? Infinity : e.anyDsc;
    const lowEws = has(a.ews) && a.ews < EWS_LOW;
    const sig = [];
    if (R.s1.on && lowEws && e.dtr !== null && e.dtr <= R.s1.renew && since > R.s1.touch) sig.push(SIG[1]);
    if (R.s2.on && a.bucket === 'SAVE' && e.lc === null && e.dtr !== null && e.dtr <= R.s2.renew) sig.push(SIG[2]);
    if (R.s3.on && (a.renewalFlag === 'Watch' || a.renewalFlag === 'At Risk') && !e.nf) sig.push(SIG[3]);
    if (R.s4.on && a.isM2m && a.arr >= M2M_HIGH && since > R.s4.touch) sig.push(SIG[4]);
    if (R.s7.on && e.notesStale && (RISK_FLAGS.includes(a.renewalFlag) || (e.dtr !== null && e.dtr <= R.s7.renew))) sig.push(SIG[7]);
    if (R.s6.on && since > R.s6.days) sig.push(SIG[6]);
    if (R.s5.on && !sig.length && since > e.thr) sig.push(SIG[5]);
    return sig;
  }
  function notesInfo(a, today) {
    if (a.isM2m) return { stale: false };
    const d = daysToRenewal(a);
    if (d === null || d > UPCOMING_DAYS) return { stale: false };
    const nd = maxDate(a.nextStepDate, a.currentStatusDate);
    const age = nd ? daysBetween(nd, today) : null;
    return { stale: age === null || age > NOTES_STALE_DAYS, age };
  }

  // ---------------------------------------------------------------- the book, as this view sees it
  // accounts: active accounts with ARR above zero, in the shape the tracker's rules expect.
  // E: one view model per account (see enrich). The rest is what the AI loaded into the feed.
  let accounts = [], hidden = 0, E = [], byId = new Map(), anyAdoption = false;
  let activity = { synced: null, tasks: [], tasksOther: 0, waiting: [], waitingChecked: false };
  let slack = { checked: false, items: [] };
  let meetings = { synced: null, upcoming: [], calls: [] };

  // One account as the tracker's rules expect it. ARR is the account's ARR, the same number
  // as in the other views; the renewal fields come from the renewal its term end follows.
  function adapt(row) {
    const p = B.primaryRenewal(row) || {}, g = row.engagement || {};
    const span = (l, f, n) => (day(l) ? { l: day(l), f: day(f), n: typeof n === 'number' ? n : null } : null);
    return deriveAccount({
      id: row.id, sfId: row.sfId || '', name: row.name, arr: row.arr ?? 0, owner: row.accountOwner || '', country: row.country || '',
      team: row.team || '', subdomain: row.subdomain || '', ews: row.ews ?? null, termEnd: row.termEnd || null, autoRenew: row.autorenew,
      renewalStatus: row.renewalStatus || '', renewalAmount: p.renewalAmount ?? null, riskML: p.riskMostLikely ?? null, riskBest: p.riskBest ?? null,
      riskWorst: p.riskWorst ?? null, nextStep: p.nextStep || '', nextStepDate: p.nextStepDate || null, currentStatus: p.currentStatus || '',
      currentStatusDate: p.currentStatusDate || null, csgNotes: p.csgNotes || '', oppId: p.sfId || '', oppRowId: p.id ?? null,
      renewalRep: p.renewalRep || row.renewalManager || '', teamTouch: day(row.lastGong), youTouch: day(row.lastGongMine),
      // emails you sent (eo), emails the customer sent you (ei), calls and meetings you joined (mt): last, first, count
      ac: { eo: span(g.emailOutLast, g.emailOutFirst, g.emailOutCount), ei: span(g.emailInLast, g.emailInFirst, g.emailInCount), mt: span(g.callLast, g.callFirst, g.callCount) },
      // what the CSM tracks by hand
      t: { status: row.contactStatus || 'Not contacted', lastContact: row.lastContact || null, lastChannel: row.lastChannel || '', nextFollowup: row.nextFollowup || null,
        followupNote: row.followupNote || '', replyDismissed: row.replyDismissed || null, notes: row.details || '', history: row.contacts || [] },
      ad: row.adoption && typeof row.adoption === 'object' ? row.adoption : null, row,
    });
  }
  // The view model of every account.
  function enrich() {
    const today = todayISO();
    return accounts.map(a => {
      const t = a.t, ac = a.ac, manual = t.lastContact || null;
      const manualMail = manual && t.lastChannel === 'Email' ? manual : null;
      const manualMeet = manual && (t.lastChannel === 'Call' || t.lastChannel === 'Meeting') ? manual : null;
      const mailLast = maxDate(manualMail, ac.eo && ac.eo.l); // last email you sent
      const meetLast = maxDate(manualMeet, a.youTouch, ac.mt && ac.mt.l); // last call or meeting you joined
      // When the AI checked the mailbox, trust that list: it knows about replies from teammates, auto-mail and calendar replies.
      const wl = activity.waitingChecked ? activity.waiting.filter(w => w.acct === a.id).sort((x, y) => (x.d < y.d ? 1 : -1)) : null;
      const inLast = wl ? (wl[0] ? wl[0].d : null) : (ac.ei ? ac.ei.l : null); // last email from the customer
      const waiting = wl ? !!(wl.length && daysBetween(wl[0].d, today) <= 21 && !(t.replyDismissed && t.replyDismissed >= wl[0].d))
        : !!(inLast && (!mailLast || inLast > mailLast) && daysBetween(inLast, today) <= 21 && !(t.replyDismissed && t.replyDismissed >= inLast));
      const lc = maxDate(manual, a.youTouch, ac.eo && ac.eo.l, ac.mt && ac.mt.l); // your last contact, logged here or found by the AI
      const ch = lc && lc === manual ? (t.lastChannel || '') : (lc && lc === mailLast ? 'Email' : (lc ? 'Meeting' : ''));
      const anyLc = maxDate(lc, a.teamTouch); // anyone on the team
      const n = notesInfo(a, today);
      const e = {
        a, t, lc, ch, anyLc, ac, mailLast, meetLast, inLast, waiting, waitItems: wl,
        st: effectiveStatus({ ...t, lastContact: lc }),
        dsc: lc ? daysBetween(lc, today) : null,
        anyDsc: anyLc ? daysBetween(anyLc, today) : null,
        dtr: daysToRenewal(a),
        urg: renewalUrgencyTier(a),
        thr: contactThreshold(a),
        nf: t.nextFollowup || null,
        notesStale: n.stale, notesAge: n.age === undefined ? null : n.age,
      };
      const fq = a.isM2m ? null : B.fiscalQ(a.termEnd);
      e.fq = fq && { key: fq.key, label: fqLabel(fq.key) };
      e.signals = radarSignals(e);
      e.pri = e.signals.length ? (a.bucket === 'SAVE' && !a.isM2m ? 1 : 2) : (a.bucket === 'SAVE' && !a.isM2m ? 3 : 4);
      return e;
    });
  }
  // Reads everything again from what Book holds. Cheap, so it runs before every draw.
  function prep() {
    const d = B.data, s = d.settings || {};
    ARR_BIG = s.arrThreshold > 0 ? Math.round(Number(s.arrThreshold)) : ARR_DEFAULT;
    RADAR = clone(RADAR_DEF);
    if (s.radar && typeof s.radar === 'object') {
      Object.keys(RADAR_DEF).forEach(k => {
        const src = s.radar[k];
        if (!src || typeof src !== 'object') return;
        Object.keys(RADAR_DEF[k]).forEach(f => {
          const x = src[f];
          if (f === 'on') RADAR[k].on = x !== false;
          else if (Number.isFinite(Number(x)) && Number(x) >= 1 && Number(x) <= 1000) RADAR[k][f] = Math.round(Number(x));
        });
      });
    }
    refreshSigLabels();
    const active = B.active();
    accounts = active.map(adapt).filter(a => a.arr > 0);
    hidden = active.length - accounts.length;
    anyAdoption = accounts.some(a => a.ad);
    const ids = new Set(accounts.map(a => a.id)), feed = kind => d.feed.filter(i => i.kind === kind);
    // Open Salesforce tasks, soonest first; one without a due date sorts last.
    const open = d.tasks.filter(t => t.salesforce && !t.closed && t.state !== 'discarded');
    const tasks = open.filter(t => ids.has(t.accountId))
      .map(t => ({ id: B.sfTaskId(t), rowId: t.id, acct: t.accountId, name: t.accountName, subj: t.title, due: t.due || '2999-12-31' }))
      .sort((x, y) => (x.due < y.due ? -1 : x.due > y.due ? 1 : 0));
    activity = {
      synced: d.synced.tasks || null, tasks, tasksOther: open.length - tasks.length,
      waiting: feed('waiting').filter(i => i.accountId != null && i.startsAt).map(i => ({ id: i.id, acct: i.accountId, d: B.dayOf(i.startsAt), subj: i.title, from: i.who, url: i.url })),
      waitingChecked: d.synced.waiting != null,
    };
    slack = {
      checked: d.synced.slack != null,
      items: feed('slack').filter(i => !i.doneAt).map(i => ({ id: i.id, kind: (i.extra || {}).kind, day: B.dayOf(i.startsAt), ch: i.channel, who: i.who, url: i.url, text: i.body }))
        .sort((x, y) => ((x.day || '') < (y.day || '') ? 1 : -1)),
    };
    meetings = {
      synced: d.synced.meeting || null,
      upcoming: feed('meeting').filter(i => i.startsAt).map(i => ({ id: i.id, acct: i.accountId, name: i.accountName, subj: i.title, start: i.startsAt, end: i.endsAt, url: i.url }))
        .sort((x, y) => (x.start < y.start ? -1 : 1)),
      // newest first, so the first call of an account is its last one
      calls: feed('call').filter(i => i.startsAt).map(i => ({ id: i.id, acct: i.accountId, title: i.title, start: i.startsAt, url: i.url, brief: i.body,
        steps: Array.isArray((i.extra || {}).steps) ? i.extra.steps.filter(x => typeof x === 'string') : [], logged: !!(i.extra || {}).logged, done: !!i.doneAt }))
        .sort((x, y) => (x.start < y.start ? 1 : -1)),
    };
    E = enrich();
    byId = new Map(E.map(e => [e.a.id, e]));
  }
  /* Priority: urgency first (a live radar signal), importance second (SAVE). P1 SAVE+radar, P2 other+radar, P3 SAVE calm, P4 rest. */
  function sortPriority(x, y) {
    if (x.pri !== y.pri) return x.pri - y.pri;
    const dx = x.dtr === null || x.a.isM2m ? Infinity : x.dtr, dy = y.dtr === null || y.a.isM2m ? Infinity : y.dtr;
    if (dx !== dy) return dx - dy;
    return y.a.arr - x.a.arr;
  }
  const byArr = (x, y) => y.a.arr - x.a.arr;

  // ---------------------------------------------------------------- what the pages remember
  const freshAcc = over => Object.assign({ q: '', bucket: '', flag: '', status: '', ae: '', rm: '', chip: '', quarter: '', page: 1 }, over);
  const ui = {
    acc: freshAcc(), m2m: { q: '', tier: '', status: '', page: 1 },
    nextFor: null,     // the follow-up just closed, while "schedule the next one?" is on screen
    open: new Set(),   // the meetings and calls left open, so a redraw keeps them open
    drafts: {},        // the call drafts the CSM edited, so a redraw keeps the edits
    csgAdded: new Set(), // calls whose CSG note was added from here; they stay listed until marked done
    meetInit: false, guideOpen: '',
  };
  // Opens another page of this view (or draws this one again when it is already on screen).
  function goPage(page) {
    if (on(page)) return render();
    location.hash = `#/${KEY}/${page}`;
  }

  // ---------------------------------------------------------------- cells
  const STATUS_CLS = { 'Not contacted': 'st-not', Contacted: 'st-contacted', 'Following up': 'st-following', 'Active risk': 'st-risk', Healthy: 'st-healthy' };
  const FLAG_CLS = { 'Confirmed Churn': 'fl-churn', 'Confirmed Downgrade': 'fl-down', 'At Risk': 'fl-atrisk', Watch: 'fl-watch', 'On Track': 'fl-ontrack', 'Auto-Renew': 'fl-auto', Upcoming: 'fl-upcoming', 'No status yet': 'fl-notstarted', 'M2M High': 'fl-m2m', M2M: 'fl-m2m' };
  const PRI_INFO = { 1: ['red', 'SAVE account with a live radar signal. Act first.'], 2: ['amber', 'Radar signal on a non-SAVE account. Act next.'], 3: ['blue', 'SAVE account with no signal today. Light maintenance.'], 4: ['gray', 'No signal today. Routine.'] };
  const priTag = e => `<span class="hn-sig ${PRI_INFO[e.pri][0]}" title="${esc(PRI_INFO[e.pri][1])}">P${e.pri}</span>`;
  const sigTag = s => `<span class="hn-sig ${s.cls}">${esc(s.label)}</span>`;
  const nameCell = e => `<button type="button" class="acct-btn" data-hn="acct" data-v="${e.a.id}" title="${esc(e.a.name)}">${esc(e.a.name)}</button>`;
  const bucketTag = a => (a.isM2m ? `<span class="hn-tag b-M2M">M2M ${esc(a.m2mTier)}</span>` : `<span class="hn-tag b-${a.bucket}">${a.bucket}</span>`);
  const flagTag = f => `<span class="hn-tag ${FLAG_CLS[f] || 'fl-upcoming'}">${esc(f)}</span>`;
  const statusTag = s => `<span class="hn-tag ${STATUS_CLS[s] || 'st-not'}">${esc(s)}</span>`;
  function ewsCell(a) {
    if (!has(a.ews)) return '<span class="muted" title="No EWS on this account">-</span>';
    const v = Math.round(a.ews), band = EWS_BAND(a.ews);
    return `<span class="hn-ews ${band.toLowerCase()}" title="EWS ${v} · ${band}${a.subdomain ? ' · ' + esc(a.subdomain) : ''}">${v}</span>`;
  }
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
  function followupCell(e) {
    if (!e.nf) return dash;
    const today = todayISO();
    const cls = e.nf < today ? 'hn-red' : (e.nf <= addDays(today, 7) ? 'hn-amber' : '');
    return `<span class="${cls}">${fmtDate(e.nf)}</span>`;
  }
  const worstCell = e => {
    const w = worstLoss(e.a);
    return w ? `<span class="hn-red" title="Worst case ${fmtMoneyFull(-w)} · most likely ${expectedLoss(e.a) ? fmtMoneyFull(-expectedLoss(e.a)) : '$0'}">−${fmtMoney(w)}</span>` : dash;
  };
  const qa = (label, attrs, cls = '') => `<button type="button" class="hn-qa ${cls}" data-hn="quick" ${attrs}>${label}</button>`;
  const quickBtns = e => `<span class="hn-qas">${qa('✓ Today', `data-k="contact" data-v="${e.a.id}" title="Log a contact today"`)}${qa('+7d', `data-k="snooze" data-v="${e.a.id}" title="Follow up in 7 days"`)}</span>`;
  function renewalCell(e) {
    const tag = flagTag(e.a.renewalFlag);
    if (e.a.isM2m || e.dtr === null) return tag;
    return `<span class="hn-renewal">${tag}<span class="hn-days">${expiresCell(e)}</span>${e.fq ? `<span class="hn-fq" title="Fiscal quarter of the term end">${e.fq.label}</span>` : ''}</span>`;
  }
  function table(headers, rowsHtml, emptyMsg) {
    const th = headers.map(h => {
      const [label, num] = Array.isArray(h) ? h : [h, false];
      return `<th${num ? ' class="r"' : ''}>${label}</th>`;
    }).join('');
    const body = rowsHtml.length ? rowsHtml.join('') : `<tr><td colspan="${headers.length}" class="hn-none">${emptyMsg || 'Nothing here.'}</td></tr>`;
    return `<div class="table-wrap plain-rows"><table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
  }
  function pager(total, page, scope) {
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (total <= PAGE_SIZE) return '';
    const from = (page - 1) * PAGE_SIZE + 1, to = Math.min(total, page * PAGE_SIZE);
    return `<div class="hn-pager"><span>${from}–${to} of ${total}</span><span class="btns">
      <button type="button" class="btn secondary" data-hn="page" data-v="${page - 1}" data-scope="${scope}" ${page <= 1 ? 'disabled' : ''}>Previous</button>
      <span class="num">${page} / ${pages}</span>
      <button type="button" class="btn secondary" data-hn="page" data-v="${page + 1}" data-scope="${scope}" ${page >= pages ? 'disabled' : ''}>Next</button></span></div>`;
  }
  /* Standard account row, used by the Overview's follow-up list and by Accounts. `why` adds a column before the quick log. */
  const STD_HEAD = ['Account', 'Priority', 'Bucket', ['ARR', true], ['EWS', true], 'Renewal', ['Worst case', true], 'Last contact', 'Follow-up', 'Quick log'];
  function stdRow(e, why) {
    return `<tr><td>${nameCell(e)}</td><td>${priTag(e)}</td><td>${bucketTag(e.a)}</td><td class="r num">${fmtMoney(e.a.arr)}</td><td class="r num">${ewsCell(e.a)}</td>
      <td>${renewalCell(e)}</td><td class="r num">${worstCell(e)}</td>
      <td class="num">${lastContactCell(e)}</td><td class="num">${followupCell(e)}</td>${why === undefined ? '' : `<td class="wrap">${why}</td>`}<td>${quickBtns(e)}</td></tr>`;
  }

  // ---------------------------------------------------------------- fiscal quarters
  function quarterKeys(n = 5) {
    const ks = [B.fiscalQ(todayISO()).key];
    while (ks.length < n) ks.push(B.nextFq(ks[ks.length - 1]));
    return ks;
  }
  function next2Keys() { const c = quarterKeys(3); return [c[1], c[2]]; }
  function matchQuarter(e, sel) {
    if (!sel) return true;
    if (!e.fq) return false;
    if (sel === 'next2') return next2Keys().includes(e.fq.key);
    if (sel === 'later') return e.fq.key > quarterKeys().slice(-1)[0];
    return e.fq.key === Number(sel);
  }

  // The quick filters of the Accounts page.
  const CHIPS = [
    ['', 'All', () => true],
    ['risk', 'At risk', e => RISK_FLAGS.includes(e.a.renewalFlag)],
    ['upcoming', 'Renewing ≤120d', e => !e.a.isM2m && e.dtr !== null && e.dtr <= UPCOMING_DAYS],
    ['followups', 'Follow-ups ≤7d', e => e.nf && e.nf <= addDays(todayISO(), 7)],
    ['radar', 'On radar', e => e.signals.length > 0],
    ['stale', 'Notes stale', e => e.notesStale],
    ['intro', 'No contact yet', e => e.lc === null],
  ];
  function goChip(chip) {
    ui.acc = freshAcc({ chip });
    goPage('accounts');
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
  /* small popover next to a quick button: choose a channel, or confirm a snooze */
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
    return `<div class="hn"><div class="hn-empty"><h2>No accounts loaded yet</h2><p>This view shows your active accounts with ARR above zero${hidden ? ` (${plural(hidden, 'active account')} with no ARR ${hidden === 1 ? 'is' : 'are'} not shown)` : ''}.
      Press ${updateBtn()} to read them from Salesforce or to get a request for your AI assistant.</p>
      <button type="button" class="btn" data-hn="update">Update data</button></div></div>`;
  }

  // ================================================================ Today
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
  function todayTaskRow(t) {
    const e = byId.get(t.acct), today = todayISO();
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
        out.push(`<details class="hn-group"><summary><span class="hn-subj">${esc(t.subj)}</span> <b class="num">${items.length}</b> accounts <span class="muted">· ${noDue(t.due) ? 'no due date' : 'due ' + fmtDate(t.due)}</span></summary>${items.map(todayTaskRow).join('')}</details>`);
      } else out.push(todayTaskRow(t));
    });
    return out.join('');
  }
  function accountTasksHtml(id) {
    const list = activity.tasks.filter(t => t.acct === id), today = todayISO();
    if (!list.length) return '';
    return `<div class="hn-ctx"><div class="hn-ctx-note"><div class="k">Open Salesforce tasks (${list.length})</div>${list.map(t => `<div class="hn-trow"><span>${esc(t.subj)}</span><span class="num ${t.due < today ? 'hn-red' : ''}">${noDue(t.due) ? 'No due date' : fmtDate(t.due)}${taskLink(t.id)}</span></div>`).join('')}</div></div>`;
  }

  // ---------------------------------------------------------------- plans, adoption signals and recommendations (gated by plan)
  // What each plan includes comes from the vendor's public plan datasheets.
  const PLAN_MAP = {
    business_2021: { k: 'business', label: 'Business' },
    customer_service_business: { k: 'business', label: 'Customer Service Business', assumed: true },
    professional_2020_12: { k: 'professional', label: 'Professional' },
    digital_operations_2021: { k: 'digops', label: 'Digital Operations' },
    customer_service_digops: { k: 'digops', label: 'Customer Service Digital Operations', assumed: true },
    enterprise_2023_08: { k: 'enterprise', label: 'Enterprise' },
  };
  const planInfo = sku => PLAN_MAP[sku] || { k: 'legacy', label: sku ? `${sku} (legacy or special plan)` : 'Unknown plan' };
  const ENT = { // how each plan gets the feature: included, add-on, limited, or not available
    aiops: { professional: 'addon', business: 'addon', digops: 'included', enterprise: 'addon' },
    runbook: { professional: 'none', business: 'addon', digops: 'addon', enterprise: 'addon' },
    stakeholders: { professional: 'addon', business: 'addon', digops: 'included', enterprise: 'included' },
  };
  const fmtDur = sec => (!has(sec) ? '-' : sec < 90 ? `${Math.round(sec)} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${(sec / 3600).toFixed(1)} h`);
  const ratio = (a, b) => (!has(a) || !b ? null : a / b);
  const AD_KEYS = ['plan', 'users', 'users30', 'contracted', 'deployedPct', 'recv', 'notRecv', 'services', 'unused', 'schedules', 'usedSched', 'integN', 'mobile', 'sso',
    'atta', 'attr', 'incMonth', 'inc3m', 'evEnt', 'evPct', 'readOnly'];
  // The account's plan and usage figures with every key present: null is "not known", and a
  // rule that needs a figure does not fire without it.
  function adoptionOf(a) {
    if (!a.ad) return null;
    const ad = {};
    AD_KEYS.forEach(k => { ad[k] = a.ad[k] ?? null; });
    ad.plans = Array.isArray(a.ad.plans) ? a.ad.plans : [];
    ad.integ = Array.isArray(a.ad.integ) ? a.ad.integ : [];
    return ad;
  }
  function adoptionRecs(e) {
    const ad = adoptionOf(e.a);
    if (!ad) return [];
    const plan = planInfo(ad.plan), out = [];
    const add = (type, sev, title, evidence, ask) => out.push({ type, sev, title, evidence, ask });
    const act = (ad.recv || 0) + (ad.notRecv || 0);
    // seats
    if (ad.deployedPct !== null && ad.contracted) {
      if (ad.deployedPct < 70) add('adopt', ad.deployedPct < 50 ? 3 : 2, 'Licenses underused', `${ad.users} of ${ad.contracted} contracted users deployed (${ad.deployedPct}%)`, 'Which teams still need onboarding, and what is blocking them?');
      else if (ad.deployedPct > 105) add('expand', 1, 'Above contracted seats', `${ad.users} users on ${ad.contracted} contracted seats`, 'Worth a conversation with the AE about a true-up.');
    }
    if (ad.users30 && ad.users !== null && (ad.users - ad.users30) / ad.users30 <= -0.05) add('adopt', 3, 'Users are dropping', `${ad.users30} → ${ad.users} users in 30 days`, 'What changed: reorg, tool consolidation, or a competing tool?');
    // who actually gets paged
    if (act >= 20 && ad.notRecv / act >= 0.5) {
      add('adopt', 2, 'Most active users never receive alerts', `${ad.notRecv} of ${act} active users haven’t received an alert in 90 days`, 'Are they stakeholders, or missing from schedules and escalation policies?');
      if (ENT.stakeholders[plan.k] === 'addon' && ad.readOnly === 0) add('expand', 1, 'Stakeholder licenses may fit', `${ad.notRecv} active users aren’t paged and there are no stakeholder users`, 'If they only need visibility, stakeholder licenses are the add-on for that.');
    }
    // hygiene
    if (ad.services >= 10 && ratio(ad.unused, ad.services) >= 0.15) add('adopt', 1, 'Unused services', `${ad.unused} of ${ad.services} services are marked unused`, 'Clean up, or are alerts not routed to them?');
    if (ad.schedules >= 10 && has(ad.usedSched) && ratio(ad.usedSched, ad.schedules) < 0.75) add('adopt', 1, 'Schedules not in use', `${ad.usedSched} of ${ad.schedules} schedules in use`, 'Are teams still managing on-call somewhere else?');
    if (ad.atta !== null && ad.atta > 900) add('adopt', ad.atta > 3600 ? 3 : 2, 'Slow acknowledgment', `average ack ${fmtDur(ad.atta)} · resolve ${fmtDur(ad.attr)} (30 days)`, 'Where do pages go unanswered: escalation timeouts, notification rules, or noise?');
    if (ad.sso === false) add('adopt', 1, 'SSO not enabled', 'SSO is included in every plan', 'Is there a security requirement or a blocker?');
    if (ad.users >= 20 && ad.mobile !== null && ad.mobile / ad.users < 0.5) add('adopt', 1, 'Low mobile app adoption', `${ad.mobile} mobile apps for ${ad.users} users`, 'Do responders get paged reliably when away from a desk?');
    // AIOps
    const entitled = (ad.evEnt || 0) > 0;
    if (entitled) {
      if (ad.evPct !== null && ad.evPct < 30) add('adopt', 3, 'AIOps paid for but barely used', `${Math.round(ad.evPct)}% of the allocated events used this term`, 'Are alert grouping, suppression and orchestration configured?');
      else if (ad.evPct !== null && ad.evPct >= 85) add('expand', 2, 'Close to the AIOps event allowance', `${Math.round(ad.evPct)}% of allocated events used`, 'Plan the next event tier before they hit the cap.');
    } else if (has(ad.evEnt) && ENT.aiops[plan.k] === 'addon' && (ad.inc3m || 0) >= 600) {
      add('expand', 2, 'AIOps add-on fits (not in their plan)', `${ad.inc3m} incidents in the last 3 months`, 'Is alert noise a pain point? Grouping, suppression and advanced orchestration need the AIOps add-on.');
    } else if (ENT.aiops[plan.k] === 'included') {
      add('verify', 2, 'AIOps features come with this plan', 'Digital Operations includes noise reduction and event orchestration', 'Are alert grouping, suppression and event orchestration configured?');
    }
    // workflows and chat, by plan
    if (plan.k === 'professional') add('expand', 1, 'Workflows are capped on Professional', 'Professional includes one workflow (the Major Incident template, limited triggers and actions)', 'Do they need more automation than that? Business lifts the cap.');
    else if (['business', 'digops', 'enterprise'].includes(plan.k)) add('verify', 2, 'Incident Workflows and Slack/Teams are included', plan.k === 'enterprise' ? 'Includes conditionals, loops, delays and incident tasks' : 'Included in the plan', 'Which workflows run today (channels, responders, status updates)? Do responders manage incidents from Slack or Teams?');
    if (ENT.runbook[plan.k] === 'addon' && (ad.inc3m || 0) >= 1000) add('expand', 1, 'Runbook Automation add-on', `${ad.inc3m} incidents in 3 months`, 'Are there repetitive diagnostics or fixes worth automating?');
    const order = { adopt: 0, verify: 1, expand: 2 };
    return out.sort((x, y) => (y.sev - x.sev) || (order[x.type] - order[y.type])).slice(0, 8);
  }
  // A request for the AI to look deeper into one account's usage.
  function adoptionPrompt(e) {
    const ad = adoptionOf(e.a), plan = planInfo(ad.plan);
    const addon = !has(ad.evEnt) ? '' : ad.evEnt > 0 ? ' with the AIOps add-on' : ' without the AIOps add-on';
    return `Analyze ${e.a.name}’s adoption in depth from the product usage data: ack rate, alerts per incident, busiest services, alert grouping and event orchestration. They are on ${plan.label}${addon}, so only recommend features their plan includes and list the rest as expansion.`;
  }
  function adoptionHtml(e) {
    if (!anyAdoption) return '';
    const ad = adoptionOf(e.a);
    if (!ad) return '<div class="hn-ctx"><div class="hn-ctx-note muted">No plan or usage data for this account.</div></div>';
    const plan = planInfo(ad.plan), recs = adoptionRecs(e), na = '-';
    const box = (k, v, sub) => `<div><div class="k">${k}</div><div class="v">${esc(v)}</div><div class="s">${esc(sub) || '&nbsp;'}</div></div>`;
    const act = (ad.recv || 0) + (ad.notRecv || 0);
    const grid = [
      box('Users', ad.users ?? na, ad.contracted ? `of ${ad.contracted} contracted${ad.deployedPct !== null ? ` · ${ad.deployedPct}%` : ''}` : ''),
      box('Paged users (90d)', act ? `${ad.recv ?? 0}` : na, act ? `of ${act} active users` : ''),
      box('Services', ad.services ?? na, ad.unused !== null ? `${ad.unused} unused` : ''),
      box('Schedules', ad.schedules ?? na, ad.usedSched !== null ? `${ad.usedSched} in use` : ''),
      box('Ack time (30d)', fmtDur(ad.atta), `resolve ${fmtDur(ad.attr)}`),
      box('Incidents', ad.incMonth ?? na, ad.inc3m !== null ? `this month · ${ad.inc3m} in prev 3 months` : ''),
      box('AIOps add-on', !has(ad.evEnt) ? na : ad.evEnt > 0 ? 'Yes' : 'No', ad.evEnt > 0 && ad.evPct !== null ? `${Math.round(ad.evPct)}% of events used` : ''),
      box('Integrations', ad.integN || na, ad.integ.slice(0, 3).join(', ')),
      box('Mobile · SSO', `${ad.mobile ?? na} · ${!has(ad.sso) ? na : ad.sso ? 'on' : 'off'}`, 'mobile apps · single sign-on'),
    ].join('');
    const group = (type, title) => {
      const l = recs.filter(r => r.type === type);
      return l.length ? `<div class="hn-rec-h">${title}</div><ul>${l.map(r => `<li><b>${esc(r.title)}</b> <span class="muted">· ${esc(r.evidence)}</span><div class="ask">Ask: ${esc(r.ask)}</div></li>`).join('')}</ul>` : '';
    };
    const planLine = `Plan: <b>${esc(plan.label)}</b>${plan.assumed ? ' <span class="muted">(assumed Business-level with ticketing integration)</span>' : ''}${ad.plans.length > 1 ? ` <span class="muted">· mixed plans across subdomains: ${esc(ad.plans.join(', '))}</span>` : ''}`;
    return `<details class="hn-ctx hn-adopt"><summary>Adoption &amp; recommendations</summary>
      <div class="hn-ctx-note">${planLine}</div><div class="hn-ad-grid">${grid}</div>
      ${plan.k === 'legacy' ? '<div class="hn-ctx-note muted">Legacy or special plan: only the items that do not depend on the plan are shown.</div>' : ''}
      ${group('adopt', 'Adoption · included in their plan')}${group('verify', 'To verify with the customer')}${group('expand', 'Expansion · not in their plan (for the AE)')}
      ${recs.length ? '' : '<div class="hn-ctx-note muted">No flags from the data we have.</div>'}
      <div class="hn-ctx-note"><button type="button" class="hn-qa" data-hn="copyprompt" data-v="${e.a.id}">Copy a deep-dive request for the AI</button></div></details>`;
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
  // The prep for a meeting: where the account stands, in a few lines.
  function fichaHtml(e, extra = '') {
    const a = e.a, w = worstLoss(a);
    const call = meetings.calls.find(c => c.acct === a.id);
    const cell = (k, v) => `<div class="hn-fc"><span class="k">${k}</span><span class="v">${v}</span></div>`;
    const rnw = a.isM2m ? 'Month to month' : (e.dtr === null ? '-' : `${e.fq ? e.fq.label + ' · ' : ''}${e.dtr < 0 ? 'expired ' + plural(-e.dtr, 'day') + ' ago' : 'in ' + plural(e.dtr, 'day')}`);
    const lcv = e.lc !== null ? `<span class="${e.dsc > e.thr ? 'hn-red' : e.dsc > e.thr * 0.75 ? 'hn-amber' : ''}">${CH_ICON[e.ch] || ''} ${e.dsc === 0 ? 'today' : plural(e.dsc, 'day') + ' ago'}</span>` : lastContactCell(e);
    const facts = `<div class="hn-ficha-facts">${cell('ARR', fmtMoney(a.arr))}${cell('Renewal', `${rnw}${a.renewalFlag === 'No status yet' ? '' : `<span class="hn-fc-sub">${flagTag(a.renewalFlag)}</span>`}`)}${cell('EWS', has(a.ews) ? ewsCell(a) : '-')}${w ? cell('Worst case', `<span class="hn-red">−${fmtMoney(w)}</span>`) : ''}${cell('Last contact', lcv)}</div>`;
    const row = (k, v) => (v ? `<div class="hn-frow"><span class="k">${k}</span>${v}</div>` : '');
    const tk = activity.tasks.filter(t => t.acct === a.id);
    const recs = adoptionRecs(e).filter(r => r.type !== 'verify').slice(0, 3);
    return `<div class="hn-ficha">${facts}
      ${row('Next step' + (a.nextStepDate ? ' · ' + fmtDate(a.nextStepDate) : ''), a.nextStep ? esc(clipText(a.nextStep, 240)) : '')}
      ${row('Current status' + (a.currentStatusDate ? ' · ' + fmtDate(a.currentStatusDate) : ''), a.currentStatus ? esc(clipText(a.currentStatus, 280)) : '')}
      ${row('Open tasks', tk.length ? tk.map(t => esc(t.subj) + ' · ' + (noDue(t.due) ? 'no due date' : fmtDate(t.due))).join(' · ') : '')}
      ${row('Last call · ' + (call ? fmtDate(B.dayOf(call.start)) : ''), call ? `${esc(clipText(call.brief, 320))} ${callLink(call.url, 'Gong ↗')}` : '')}
      ${row('Worth raising', recs.map(r => `<span class="hn-rec ${r.type}" title="${esc(r.evidence)}">${esc(r.title)}</span>`).join(' '))}
      <div class="hn-acts"><button type="button" class="btn ghost" data-hn="acct" data-v="${a.id}">Open full account</button>${extra}</div></div>`;
  }
  // The link to a recorded call: named after Gong when that is where it leads.
  const callLink = (url, gong) => (https(url) ? B.ext(/^https:\/\/[^/]*gong\.io\//.test(url) ? gong : 'Open the call ↗', url) : '');
  // The meetings from today to a week out, with the day each one falls on here.
  function meetingItems() {
    const today = todayISO(), lim = addDays(today, 7);
    return meetings.upcoming.map(m => ({ m, d: B.dayOf(m.start) })).filter(x => x.d >= today && x.d <= lim);
  }
  function meetingsSection() {
    if (!meetings.synced) return '';
    const today = todayISO(), tomorrow = addDays(today, 1), items = meetingItems();
    if (!items.length) return '';
    if (!ui.meetInit) { ui.meetInit = true; items.filter(x => x.d === today).forEach(x => ui.open.add('m:' + x.m.id)); }
    const hours = m => (m.start.length > 10 ? `${B.hhmm(m.start)}${m.end && m.end.length > 10 ? '–' + B.hhmm(m.end) : ''}` : '');
    // The hours only, as in the tracker; the day is in the group's heading and in the tooltip.
    const row = ({ m, d }) => {
      const e = byId.get(m.acct), k = 'm:' + m.id;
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
    return meetings.calls.filter(c => byId.has(c.acct) && B.dayOf(c.start) >= since && !c.done && !c.logged && (ui.csgAdded.has(c.id) || !csgLogged(byId.get(c.acct).a, c)));
  }
  function postCallSection() {
    const list = callsToLog();
    if (!list.length) return '';
    const row = c => {
      const e = byId.get(c.acct), k = 'c:' + c.id, d = postCallDrafts(c);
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
  // How many things on the Today page are due now: the number next to its name.
  function todayCount() {
    const today = todayISO();
    return E.filter(e => (e.nf && e.nf <= today) || e.waiting).length + activity.tasks.filter(t => t.due <= today).length
      + (meetings.synced ? meetingItems().filter(x => x.d === today).length : 0);
  }
  function drawToday() {
    const c = $('#content');
    if (!accounts.length) { c.innerHTML = emptyState(); return; }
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
    // data-demo marks the text Demo mode replaces (see demoScrub).
    const wItems = e => (e.waitItems || []).map(w => `<div class="hn-ev"><span data-demo="subj">${https(w.url) ? B.ext(`${esc(w.subj || 'Open the email')} ↗`, w.url) : esc(w.subj)}</span>${w.from ? ` <span class="muted" data-demo="from">· from ${esc(w.from)}</span>` : ''} <span class="muted">· ${fmtDate(w.d)}</span></div>`).join('');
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
      return `<div class="hn-row"><div class="hn-main"><span class="hn-sig blue">${SL_KIND[i.kind] || 'Slack'}</span> <strong data-demo="who">${esc(i.who)}</strong> <span class="muted">${where ? `· <span data-demo="chan">${where}</span> ` : ''}${d === null ? '' : '· ' + (d <= 0 ? 'today' : d + 'd ago')}</span>
        <div class="hn-ev"><span data-demo="slack">${https(i.url) ? B.ext(`${esc(i.text) || 'Open in Slack'} ↗`, i.url) : esc(i.text)}</span></div></div>
        <div class="hn-side"><span class="hn-qas"><button type="button" class="hn-qa" data-hn="slack-done" data-v="${i.id}" title="Hide this item">Replied</button></span></div></div>`;
    };
    const mt = meetingsSection(), pc = postCallSection();
    const onRadar = E.filter(e => e.pri <= 2), startList = [...onRadar].sort(sortPriority).slice(0, 5);
    const startRow = e => `<tr><td>${nameCell(e)}</td><td>${priTag(e)}</td><td>${bucketTag(e.a)}</td><td class="r num">${fmtMoney(e.a.arr)}</td><td>${renewalCell(e)}</td><td class="wrap">${e.signals.slice(0, 2).map(sigTag).join('')}</td><td>${quickBtns(e)}</td></tr>`;
    const startSec = startList.length ? `<div class="panel"><div class="hn-head"><h2>Start here</h2><span class="muted">${onRadar.length > 5 ? `Top 5 of ${onRadar.length} · ` : ''}P1 SAVE with a signal, then P2 any account with a signal · soonest renewal first</span></div>
      ${table(['Account', 'Priority', 'Bucket', ['ARR', true], 'Renewal', 'Why', 'Quick log'], startList.map(startRow))}
      <div class="hn-foot"><button type="button" class="hn-link" data-hn="chip-go" data-v="radar">See every account on radar →</button></div></div>` : '';
    const empty = !fups.length && !waiting.length && !slack.items.length && !tasks.length && !nf && !mt && !pc;
    c.innerHTML = `<div class="hn">
      <div class="hn-tps">
        ${pill(tasks.length, 'open Salesforce tasks on your book', 'amber')}
        ${pill(overdueT.length, 'overdue', 'red')}
        ${pill(weekT.length, 'due this week', 'amber')}
        ${pill(waiting.length, 'waiting for your reply', 'amber')}
        ${slack.checked ? pill(slack.items.length, 'waiting on Slack', 'amber') : ''}
      </div>
      ${activity.synced ? '' : '<div class="hn-alert amber">Tasks, mail and meetings have not been loaded yet. Press ${updateBtn()}: your Salesforce tasks, meetings and calls are read right there, and the mail and Slack messages waiting for you come through your AI assistant.</div>'}
      ${startSec}${mt}${pc}
      ${sec('Waiting for your reply', activity.waitingChecked ? 'Customer wrote last · checked against your mailbox · last 21 days' : 'Customer wrote last · last 21 days', waiting.map(wRow).join(''))}
      ${sec('Slack: waiting for your reply', 'Mentions, DMs and threads waiting for you', slack.items.map(slRow).join(''))}
      ${sec('Follow-ups', 'Due within 7 days or overdue', chooser + fups.map(fRow).join(''))}
      ${sec('Salesforce tasks', 'Assigned to you · on accounts in your book', taskBody)}
      ${empty ? '<div class="panel"><div class="hn-none">Nothing pending today.</div></div>' : ''}
      ${activity.tasksOther ? `<div class="hn-other">${plural(activity.tasksOther, 'more open Salesforce task')} assigned to you ${activity.tasksOther === 1 ? 'belongs' : 'belong'} to accounts outside this book. They are under ${myTasks()}.</div>` : ''}
      ${activity.synced ? `<div class="hn-other">Tasks, mail and meetings loaded ${fmtStamp(activity.synced)}. A task’s status and comments can be changed under ${myTasks()}.</div>` : ''}
    </div>`;
  }
  async function renderToday() {
    await B.ensure();
    if (!on('today')) return;
    prep();
    setChrome();
    drawToday();
  }

  // ================================================================ Overview
  function drawOverview() {
    const c = $('#content');
    if (!accounts.length) { c.innerHTML = emptyState(); return; }
    const today = todayISO();
    const totalArr = sum(E, e => e.a.arr);
    const m2m = E.filter(e => e.a.isM2m);
    const contacted = E.filter(e => e.st !== 'Not contacted').length;
    const pct = E.length ? Math.round(contacted / E.length * 100) : 0;
    const overdue = E.filter(e => e.nf && e.nf < today).sort((x, y) => (x.nf < y.nf ? -1 : 1));
    const radar = E.filter(e => e.signals.length);
    const kpi = (label, value, sub, o = {}) => {
      const tag = o.go ? 'button type="button"' : 'div';
      return `<${tag} class="kpi${o.go ? ' hn-click' : ''}"${o.go ? ` data-hn="chip-go" data-v="${o.go}"` : ''}${o.title ? ` title="${esc(o.title)}"` : ''}><div class="kpi-label">${label}</div><div class="kpi-value ${o.cls || ''}">${value}</div><div class="kpi-sub">${sub}</div>${o.more || ''}</${o.go ? 'button' : 'div'}>`;
    };
    const kpis = `<div class="kpis">
      ${kpi('Total ARR', fmtMoney(totalArr), plural(E.length, 'account'))}
      ${kpi('M2M ARR', fmtMoney(sum(m2m, e => e.a.arr)), plural(m2m.length, 'account'))}
      ${kpi('ARR at risk', fmtMoney(sum(E, e => worstLoss(e.a))), `Worst case · most likely ${fmtMoney(sum(E, e => expectedLoss(e.a)))}`, { cls: 'red', title: 'Sum of each renewal’s Worst Case risk forecast in Salesforce (full ARR for confirmed churn without a forecast)' })}
      ${kpi('Outreach', pct + '%', `${contacted} of ${E.length} contacted`, { more: `<div class="hn-progress"><div style="width:${pct}%"></div></div>` })}
      ${kpi('Overdue follow-ups', overdue.length, `Due before today · ${E.filter(e => e.nf && e.nf >= today && e.nf <= addDays(today, 7)).length} due in 7 days`, { cls: overdue.length ? 'red' : '', go: 'followups', title: 'Show follow-ups (overdue and due in the next 7 days)' })}
      ${kpi('On Radar', radar.length, `${fmtMoney(sum(radar, e => e.a.arr))} ARR with signals`, { cls: 'hn-amber', go: 'radar', title: 'Show accounts on radar' })}
    </div>`;
    const buckets = `<div class="hn-buckets">${BUCKETS.map(b => {
      const list = E.filter(e => e.a.bucket === b);
      const fire = list.filter(e => e.urg === 'fire'), soon = list.filter(e => e.urg === 'soon');
      const pills = [
        fire.length ? `<span class="hn-pill fire" title="Expiring in 30 days or less">🔥 ${fire.length} · ${fmtMoney(sum(fire, e => e.a.arr))}</span>` : '',
        soon.length ? `<span class="hn-pill soon" title="Expiring in 31–90 days">⏰ ${soon.length} · ${fmtMoney(sum(soon, e => e.a.arr))}</span>` : '',
      ].join('');
      return `<button type="button" class="hn-bucket b-${b}" data-hn="bucket-go" data-v="${b}" title="Show ${b} accounts">
        <span class="bc-name">${b}</span>
        <span class="bc-row"><span class="bc-count num">${list.length}</span><span class="bc-arr num">${fmtMoney(sum(list, e => e.a.arr))}</span></span>
        <span class="bc-desc">${bucketDesc(b)}</span>
        ${pills ? `<span class="bc-pills">${pills}</span>` : ''}
      </button>`;
    }).join('')}</div>`;
    // A row that opens the accounts behind it: the whole row is the target, as in the
    // tracker, and the label is a button so the keyboard reaches it too.
    const goRow = (action, v, label, cells) => `<tr class="hn-qrow" data-hn="${action}" data-v="${esc(v)}" title="Show these accounts"><td><button type="button" class="hn-go">${label}</button></td>${cells}</tr>`;
    const flagRows = FLAGS.filter(f => !f.startsWith('M2M')).map(f => {
      const list = E.filter(e => e.a.renewalFlag === f);
      if (!list.length) return '';
      const wl = sum(list, e => worstLoss(e.a));
      return goRow('flag-go', f, flagTag(f), `<td class="r num">${list.length}</td><td class="r num">${fmtMoney(sum(list, e => e.a.arr))}</td><td class="r num">${wl ? `<span class="hn-red">−${fmtMoney(wl)}</span>` : dash}</td>`);
    }).filter(Boolean);
    const m2mRow = (label, list, tier) => goRow('m2m-go', tier, label, `<td class="r num">${list.length}</td><td class="r num">${fmtMoney(sum(list, e => e.a.arr))}</td>`);
    const sideTables = `<div class="hn-two">
      <div class="panel"><div class="hn-head"><h2>Renewal alerts</h2><span class="muted">Annual contracts · click a row to see the accounts</span></div>
        ${table(['Type', ['Accounts', true], ['ARR', true], ['Worst case', true]], flagRows, 'No annual contracts loaded.')}</div>
      <div class="panel"><div class="hn-head"><h2>M2M by size</h2><button type="button" class="btn ghost" data-hn="m2m-go" data-v="">Open M2M</button></div>
        ${table(['Segment', ['Accounts', true], ['ARR', true]], [
          m2mRow('High · $25K+', m2m.filter(e => e.a.m2mTier === 'High'), 'High'),
          m2mRow('Mid · $10K–$25K', m2m.filter(e => e.a.m2mTier === 'Mid'), 'Mid'),
          m2mRow('<span class="muted">Under $10K</span>', m2m.filter(e => e.a.m2mTier === 'Low'), 'Low'),
          m2mRow('<strong>Total</strong>', m2m, ''),
        ])}</div>
    </div>`;
    const overdueSec = overdue.length ? `<div class="panel"><div class="hn-head"><h2 class="hn-red">Overdue follow-ups</h2><span class="muted">${plural(overdue.length, 'account')}</span></div>
      ${table(STD_HEAD, overdue.slice(0, 12).map(e => stdRow(e)))}
      ${overdue.length > 12 ? `<div class="hn-foot">${overdue.length - 12} more in <button type="button" class="hn-link" data-hn="chip-go" data-v="followups">Accounts → Follow-ups</button></div>` : ''}</div>` : '';
    const qk = quarterKeys();
    const qRows = [...qk.map(k => [String(k), fqLabel(k) + (k === qk[0] ? ' <span class="muted">(current)</span>' : '')]), ['later', 'Later']].map(([k, label]) => {
      const list = E.filter(e => matchQuarter(e, k));
      if (!list.length) return '';
      const risk = list.filter(e => RISK_FLAGS.includes(e.a.renewalFlag)), wl = sum(list, e => worstLoss(e.a)), ml = sum(list, e => expectedLoss(e.a));
      return goRow('quarter-go', k, label, `<td class="r num">${list.length}</td><td class="r num">${fmtMoney(sum(list, e => e.a.arr))}</td>
        <td class="r num">${risk.length ? `<span class="hn-red">${risk.length}</span>` : '0'}</td><td class="r num">${wl ? `<span class="hn-red">−${fmtMoney(wl)}</span>` : '-'}</td><td class="r num">${ml ? `<span class="muted">−${fmtMoney(ml)}</span>` : dash}</td>`);
    }).filter(Boolean);
    const quarterSec = `<div class="panel"><div class="hn-head"><h2>Renewals by fiscal quarter</h2><span class="muted">FY runs Feb–Jan · click a quarter to open it in Accounts</span></div>
      ${table(['Quarter', ['Renewals', true], ['ARR', true], ['At risk / Watch', true], ['Risk (worst case)', true], ['Most likely', true]], qRows, 'No termed renewals loaded.')}</div>`;
    c.innerHTML = `<div class="hn">${kpis}${buckets}${quarterSec}${sideTables}${overdueSec}</div>`;
  }
  async function renderOverview() {
    await B.ensure();
    if (!on('overview')) return;
    prep();
    setChrome();
    drawOverview();
  }

  // ================================================================ Accounts (the filters are drawn once; only the table is drawn again)
  // Account Executive is the Account Owner in Salesforce.
  function peopleList(field) {
    const m = new Map();
    accounts.forEach(a => { const v = str(a[field]); if (v) m.set(v, (m.get(v) || 0) + 1); });
    return [...m.entries()].sort((x, y) => x[0].localeCompare(y[0]));
  }
  const peopleOpts = (all, list, cur) => `<option value="">${all}</option>` + list.map(([n, c]) => `<option value="${esc(n)}"${n === cur ? ' selected' : ''}>${esc(n)} (${c})</option>`).join('');
  function quarterFilterLabel(v) {
    if (v === 'next2') return `${fqLabel(next2Keys()[0])} + ${fqLabel(next2Keys()[1])}`;
    if (v === 'later') return 'Later';
    return fqLabel(Number(v));
  }
  // The filters that are set, as [key, label].
  function accFilterItems() {
    const f = ui.acc, items = [];
    if (f.chip) items.push(['chip', `View: ${(CHIPS.find(c => c[0] === f.chip) || [, ''])[1]}`]);
    if (f.q.trim()) items.push(['q', `Search: “${f.q.trim()}”`]);
    if (f.bucket) items.push(['bucket', `Bucket: ${f.bucket}`]);
    if (f.flag) items.push(['flag', `Renewal: ${f.flag}`]);
    if (f.status) items.push(['status', `Status: ${f.status}`]);
    if (f.quarter) items.push(['quarter', `Quarter: ${quarterFilterLabel(f.quarter)}`]);
    if (f.ae) items.push(['ae', `Account Executive: ${f.ae}`]);
    if (f.rm) items.push(['rm', `Renewal Manager: ${f.rm}`]);
    return items;
  }
  function accList() {
    const f = ui.acc, q = f.q.trim().toLowerCase();
    const chipFn = (CHIPS.find(c => c[0] === f.chip) || CHIPS[0])[2];
    return E.filter(e => {
      const a = e.a;
      if (!chipFn(e)) return false;
      if (f.bucket === 'M2M' ? !a.isM2m : (f.bucket && a.bucket !== f.bucket)) return false;
      if (f.flag && a.renewalFlag !== f.flag) return false;
      if (f.status && e.st !== f.status) return false;
      if (!matchQuarter(e, f.quarter)) return false;
      if (f.ae && str(a.owner) !== f.ae) return false;
      if (f.rm && str(a.renewalRep) !== f.rm) return false;
      if (q && ![a.name, a.owner, a.renewalRep, a.country].some(v => str(v).toLowerCase().includes(q))) return false;
      return true;
    }).sort(f.chip === 'followups' ? ((x, y) => (x.nf < y.nf ? -1 : x.nf > y.nf ? 1 : y.a.arr - x.a.arr))
      : f.chip === 'radar' ? ((x, y) => (x.pri - y.pri) || (y.signals.length - x.signals.length) || (y.a.arr - x.a.arr))
      : f.chip === 'upcoming' ? ((x, y) => x.dtr - y.dtr)
      : (f.chip === 'risk' || RISK_FLAGS.includes(f.flag)) ? ((x, y) => (worstLoss(y.a) - worstLoss(x.a)) || (y.a.arr - x.a.arr)) : sortPriority);
  }
  const accCount = () => (accFilterItems().length ? `${accList().length}/${E.length}` : E.length);
  // One row of controls, as in the tracker: a control's first option is its name.
  function accToolbar() {
    const f = ui.acc, qk = quarterKeys(), n2 = next2Keys();
    const sel = (k, label, body) => `<select data-hnf="${k}" aria-label="Filter by ${esc(label.toLowerCase())}">${body}</select>`;
    const opt = (v, label, cur) => `<option value="${esc(v)}"${String(v) === cur ? ' selected' : ''}>${esc(label)}</option>`;
    return `<div class="hn-chips" id="hn-chips">${CHIPS.map(([k, label]) => `<button type="button" class="hn-chip" data-hn="chip" data-v="${k}">${label}<span class="chip-n num" data-chip-n="${k}"></span></button>`).join('')}</div>
      <div class="hn-toolbar">
        <input data-hnf="q" id="hn-q" type="search" autocomplete="off" placeholder="Search accounts, owners, reps…" aria-label="Search accounts" value="${esc(f.q)}">
        ${sel('bucket', 'Bucket', opt('', 'Bucket', f.bucket) + BUCKETS.map(b => opt(b, b, f.bucket)).join('') + opt('M2M', 'M2M', f.bucket))}
        ${sel('flag', 'Renewal flag', opt('', 'Renewal flag', f.flag) + FLAG_MENU.map(g => `<optgroup label="${esc(g[0])}">${g[1].map(([v, hint]) => opt(v, `${v} · ${hint}`, f.flag)).join('')}</optgroup>`).join(''))}
        ${sel('status', 'Status', opt('', 'Status', f.status) + STATUSES.map(s => opt(s, s, f.status)).join(''))}
        ${sel('quarter', 'Renewal quarter', opt('', 'Quarter', f.quarter) + opt('next2', `${fqLabel(n2[0])} + ${fqLabel(n2[1])}`, f.quarter) + qk.map(k => opt(k, fqLabel(k) + (k === qk[0] ? ' (current)' : ''), f.quarter)).join('') + opt('later', 'Later', f.quarter))}
        ${sel('ae', 'Account Executive', '')}
        ${sel('rm', 'Renewal Manager', '')}
        <button type="button" class="hn-flaglink" data-hn="flag-help">What do the flags mean?</button> <span class="hn-count" id="hn-count"></span>
      </div>
      <div class="hn-active" id="hn-active" role="status" aria-live="polite"></div>
      <div class="panel" id="hn-acc-table"></div>`;
  }
  function drawAccTable() {
    const wrap = $('#hn-acc-table');
    if (!wrap) return;
    const f = ui.acc, box = $('#content');
    // the people lists follow the data; the other controls follow what is set
    [['ae', 'Account Executive', 'owner'], ['rm', 'Renewal Manager', 'renewalRep']].forEach(([k, all, field]) => {
      const el = box.querySelector(`[data-hnf="${k}"]`), list = peopleList(field), key = list.map(x => x.join(':')).join('|');
      if (el.dataset.key !== key) { el.dataset.key = key; el.innerHTML = peopleOpts(all, list, f[k]); }
    });
    box.querySelectorAll('[data-hnf]').forEach(el => {
      const v = f[el.dataset.hnf] || '';
      if (el.value !== v && document.activeElement !== el) el.value = v;
      el.classList.toggle('on', !!String(v).trim());
    });
    box.querySelectorAll('#hn-chips .hn-chip').forEach(b => { const sel = b.dataset.v === f.chip; b.classList.toggle('active', sel); b.setAttribute('aria-pressed', sel); });
    CHIPS.forEach(([k, , fn]) => { const el = box.querySelector(`[data-chip-n="${k}"]`); if (el) el.textContent = E.filter(fn).length; });
    const list = accList();
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    if (f.page > pages) f.page = pages;
    const slice = list.slice((f.page - 1) * PAGE_SIZE, f.page * PAGE_SIZE);
    const wlSum = sum(list, e => worstLoss(e.a)), items = accFilterItems();
    $('#hn-active').innerHTML = items.length ? `<span class="af-label">⚠ Filtered · showing ${list.length} of ${E.length} accounts</span>`
      + items.map(([k, l]) => `<button type="button" class="af-pill" data-hn="clear" data-v="${k}" title="Remove this filter">${esc(l)} <span aria-hidden="true">×</span></button>`).join('')
      + '<button type="button" class="af-clear" data-hn="clear" data-v="all">Clear all filters</button>' : '';
    $('#hn-count').textContent = `${plural(list.length, 'account')} · ${fmtMoney(sum(list, e => e.a.arr))} ARR${wlSum ? ` · worst case −${fmtMoney(wlSum)}` : ''}`;
    const withWhy = f.chip === 'radar' || f.chip === 'stale';
    const head = withWhy ? [...STD_HEAD.slice(0, -1), 'Why', 'Quick log'] : STD_HEAD;
    const row = e => {
      if (!withWhy) return stdRow(e);
      return stdRow(e, f.chip === 'radar' ? e.signals.map(sigTag).join('')
        : `<span class="hn-sig amber">${e.notesAge === null ? 'No Next Step / Current Status' : `Last update ${e.notesAge}d ago`}</span>`);
    };
    wrap.innerHTML = table(head, slice.map(row), 'No accounts match these filters.') + pager(list.length, f.page, 'acc')
      + (f.chip === 'radar' ? `<div class="hn-foot">${esc(radarFootText())} <button type="button" class="btn ghost" data-hn="radar">Edit radar criteria</button></div>` : '');
    renderNav(); // the number next to "Accounts" follows the filters
  }
  function drawAccounts() {
    const c = $('#content');
    if (!accounts.length) { c.innerHTML = emptyState(); return; }
    if (!$('#hn-acc-table')) c.innerHTML = `<div class="hn">${accToolbar()}</div>`;
    drawAccTable();
  }
  async function renderAccounts() {
    await B.ensure();
    if (!on('accounts')) return;
    prep();
    setChrome();
    drawAccounts();
  }

  // ================================================================ M2M · Convert
  function drawM2mTable() {
    const wrap = $('#hn-m2m-table');
    if (!wrap) return;
    const f = ui.m2m, q = f.q.trim().toLowerCase();
    const list = E.filter(e => e.a.isM2m).filter(e => {
      if (f.tier && e.a.m2mTier !== f.tier) return false;
      if (f.status && e.st !== f.status) return false;
      if (q && ![e.a.name, e.a.owner].some(v => str(v).toLowerCase().includes(q))) return false;
      return true;
    }).sort(byArr);
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    if (f.page > pages) f.page = pages;
    const slice = list.slice((f.page - 1) * PAGE_SIZE, f.page * PAGE_SIZE);
    $('#content').querySelectorAll('[data-hnm]').forEach(el => {
      const v = f[el.dataset.hnm] || '';
      if (el.value !== v && document.activeElement !== el) el.value = v;
      el.classList.toggle('on', !!String(v).trim());
    });
    $('#hn-m2m-count').textContent = `${plural(list.length, 'account')} · ${fmtMoney(sum(list, e => e.a.arr))} ARR`;
    const rows = slice.map(e => `<tr><td>${nameCell(e)}</td><td>${bucketTag(e.a)}</td><td class="r num">${fmtMoney(e.a.arr)}</td>
      <td>${esc(e.a.owner) || dash}</td><td>${statusTag(e.st)}</td><td class="num">${lastContactCell(e)}</td>
      <td>${e.a.m2mTier === 'High' ? '<span class="hn-amber">Discovery + Proposal</span>' : 'Conversion outreach'}</td></tr>`);
    wrap.innerHTML = table(['Account', 'Size', ['ARR', true], 'Account Owner', 'Status', 'Last contact', 'Suggested action'], rows, 'No M2M accounts match these filters.') + pager(list.length, f.page, 'm2m');
  }
  function drawM2m() {
    const c = $('#content');
    if (!accounts.length) { c.innerHTML = emptyState(); return; }
    if (!$('#hn-m2m-table')) {
      const f = ui.m2m, opt = (v, label, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
      c.innerHTML = `<div class="hn">
        <div class="hn-alert blue"><strong>M2M Workflow:</strong> Consultative Discovery with RM → Termed Proposal → Contract Execution (RM)</div>
        <div class="hn-toolbar">
          <input data-hnm="q" type="search" autocomplete="off" placeholder="Search account or owner" aria-label="Search M2M accounts" value="${esc(f.q)}">
          <select data-hnm="tier" aria-label="Filter by size">${opt('', 'All sizes', f.tier)}${opt('High', 'High · $25K+', f.tier)}${opt('Mid', 'Mid · $10K–$25K', f.tier)}${opt('Low', 'Under $10K', f.tier)}</select>
          <select data-hnm="status" aria-label="Filter by status">${opt('', 'All statuses', f.status)}${STATUSES.map(s => opt(s, s, f.status)).join('')}</select>
          <span class="hn-count" id="hn-m2m-count"></span>
        </div>
        <div class="panel" id="hn-m2m-table"></div></div>`;
    }
    drawM2mTable();
  }
  async function renderM2m() {
    await B.ensure();
    if (!on('m2m')) return;
    prep();
    setChrome();
    drawM2m();
  }

  // ================================================================ Tasks (the CSM's own list; Salesforce tasks are on Today)
  const TK_SOURCES = ['Zoom', 'Slack', 'Email', 'Salesforce', 'Gong', 'Other']; // the server's lists
  const TK_STATUSES = ['Pending', 'In progress', 'Done'];
  const tkUi = { filter: 'all', sort: { key: 'due', dir: 1 }, from: '', to: '' };
  const own = () => B.data.tasks.filter(t => !t.salesforce);
  const tkKind = t => (t.kind === 'customer' ? 'customer' : 'internal');
  const tkDone = t => t.status === 'Done';
  const tkOverdue = t => !!t.due && !tkDone(t) && t.due < todayISO();
  const tkSoon = t => { if (!t.due || tkDone(t) || tkOverdue(t)) return false; const d = daysBetween(todayISO(), t.due); return d >= 0 && d <= 5; };
  // Candidates to review plus overdue tasks: the number next to "Tasks".
  const tasksCount = () => own().filter(t => t.state === 'candidate' || (t.state === 'task' && tkOverdue(t))).length;
  const tkTag = t => `<span class="hn-tag tk-${tkKind(t)}">${tkKind(t) === 'customer' ? 'Customer' : 'Internal'}</span>${t.accountName ? `<div class="hn-tk-acct">${esc(t.accountName)}</div>` : ''}`;
  function tkList() {
    let v = own().filter(t => t.state === 'task');
    const f = tkUi.filter;
    if (f === 'done') v = v.filter(tkDone);
    else {
      v = v.filter(t => !tkDone(t)); // Done tasks live only under the Done filter
      if (f === 'customer' || f === 'internal') v = v.filter(t => tkKind(t) === f);
      else if (f === 'overdue') v = v.filter(tkOverdue);
    }
    const order = { Pending: 0, 'In progress': 1, Done: 2 }, dir = tkUi.sort.dir;
    return v.sort((a, b) => {
      if (tkUi.sort.key === 'status') return ((order[a.status] ?? 9) - (order[b.status] ?? 9)) * dir;
      if (!a.due && !b.due) return 0;
      if (!a.due) return 1; // no due date: last, whichever the direction
      if (!b.due) return -1;
      return a.due.localeCompare(b.due) * dir;
    });
  }
  function fillTasks() {
    if (!$('#hn-tk-list')) return;
    const all = own(), tasks = all.filter(t => t.state === 'task'), cands = all.filter(t => t.state === 'candidate');
    const disc = all.filter(t => t.state === 'discarded').sort((a, b) => ((a.discardedAt || '') < (b.discardedAt || '') ? 1 : -1));
    const open = tasks.filter(t => !tkDone(t)), od = tasks.filter(tkOverdue).length, cust = open.filter(t => tkKind(t) === 'customer').length;
    const kpi = (label, n, cls = '') => `<div class="kpi"><div class="kpi-label">${label}</div><div class="kpi-value ${cls}">${n}</div></div>`;
    $('#hn-tk-kpis').innerHTML = kpi('Total tasks', tasks.length) + kpi('Open', open.length) + kpi('Overdue', od, od ? 'red' : '') + kpi('Customer, open', cust);
    const act = (a, t, label, cls = 'btn ghost') => `<button type="button" class="${cls}" data-tk="${a}" data-id="${t.id}">${label}</button>`;
    const candRows = cands.map(t => `<tr><td class="wrap">${esc(t.title)}</td><td>${tkTag(t)}</td><td class="muted">${esc(t.source) || '-'}</td>
      <td><span class="hn-tk-acts">${act('accept', t, 'Accept', 'btn hn-accept')}${act('discard', t, 'Discard')}</span></td></tr>`);
    const discRows = disc.map(t => `<tr><td class="wrap">${esc(t.title)}</td><td>${tkTag(t)}</td><td class="muted">${esc(t.source) || '-'}</td><td class="num muted">${t.discardedAt ? fmtDate(B.dayOf(t.discardedAt)) : '-'}</td>
      <td>${act('restore', t, 'Restore')}</td></tr>`);
    const loaded = B.data.synced.tasks;
    $('#hn-tk-cands').innerHTML = `<div class="hn-head"><h2>Detected tasks (${cands.length})</h2><span class="muted">${loaded ? 'The AI last loaded tasks ' + fmtStamp(loaded) : 'The AI has not loaded any tasks yet.'}</span></div>
      ${table(['Description', 'Type / Account', 'Source', ''], candRows, 'No new tasks to review.')}
      <details class="hn-disc" data-keep="tk-detect"${ui.open.has('tk-detect') ? ' open' : ''}><summary>Detection details</summary>
        <div class="hn-foot">When you ask the AI for an update, it can add here the tasks it finds in your email, Slack, Salesforce, Zoom and Gong calls. Nothing runs on a schedule. Anything you accept or discard does not come back.</div></details>
      ${disc.length ? `<details class="hn-disc" data-keep="tk-disc"${ui.open.has('tk-disc') ? ' open' : ''}><summary>Discarded (${disc.length})</summary>${table(['Description', 'Type / Account', 'Source', 'Discarded', ''], discRows)}</details>` : ''}`;
    const chipN = { all: open.length, customer: cust, internal: open.length - cust, overdue: od, done: tasks.length - open.length };
    const chips = [['all', 'All'], ['customer', 'Customer'], ['internal', 'Internal'], ['overdue', 'Overdue'], ['done', 'Done']]
      .map(([k, l]) => `<button type="button" class="hn-chip${tkUi.filter === k ? ' active' : ''}" data-tk="filter" data-v="${k}" aria-pressed="${tkUi.filter === k}">${l}<span class="chip-n num">${chipN[k]}</span></button>`).join('');
    const rows = tkList().map(t => `<tr class="${tkDone(t) ? 'hn-done' : ''}"><td class="wrap">${esc(t.title)}</td><td>${tkTag(t)}</td><td class="muted">${esc(t.source) || '-'}</td>
      <td><input type="date" class="hn-due${tkOverdue(t) ? ' over' : tkSoon(t) ? ' soon' : ''}" data-tk="due" data-id="${t.id}" value="${esc(t.due || '')}" aria-label="Due date"></td>
      <td><select data-tk="status" data-id="${t.id}" aria-label="Status">${TK_STATUSES.map(s => `<option${t.status === s ? ' selected' : ''}>${s}</option>`).join('')}</select></td>
      <td>${act('delete', t, 'Delete')}</td></tr>`);
    // The two headings that sort show the direction the way the tracker does: ▲ or ▼.
    const head = (label, key) => {
      if (!key) return `<th>${label}</th>`;
      const cur = tkUi.sort.key === key;
      return `<th class="hn-sort"${cur ? ` aria-sort="${tkUi.sort.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button type="button" data-tks="${key}">${label}${cur ? (tkUi.sort.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`;
    };
    $('#hn-tk-list').innerHTML = `<div class="hn-head"><h2>Tasks</h2></div>
      <div class="hn-body" style="padding-bottom:0"><div class="hn-chips" style="margin-bottom:0">${chips}</div></div>
      <div class="table-wrap plain-rows"><table><thead><tr>${head('Description')}${head('Type / Account')}${head('Source')}${head('Due date', 'due')}${head('Status', 'status')}${head('')}</tr></thead>
        <tbody>${rows.length ? rows.join('') : `<tr><td colspan="6" class="hn-none">${tkUi.filter === 'done' ? 'No completed tasks yet.' : 'No open tasks in this view.'}</td></tr>`}</tbody></table></div>
      <div class="hn-foot hn-export"><span>Export tasks created between</span>
        <input type="date" id="hn-tk-from" value="${esc(tkUi.from || addDays(todayISO(), -365))}" aria-label="From"> <span>and</span> <input type="date" id="hn-tk-to" value="${esc(tkUi.to || todayISO())}" aria-label="To">
        <button type="button" class="btn ghost" data-tk="export">Export CSV</button></div>`;
    renderNav();
  }
  function drawTasks() {
    if (!$('#hn-tk-list')) {
      $('#content').innerHTML = `<div class="hn">
        <div class="kpis four" id="hn-tk-kpis"></div>
        <div class="panel" id="hn-tk-cands"></div>
        <div class="panel"><div class="hn-head"><h2>Add task</h2></div><div class="hn-body">
          <form id="hn-tk-form" class="hn-tk-form" novalidate>
            <label class="field wide"><span>Description</span><input type="text" id="hn-tk-desc" maxlength="500" autocomplete="off"></label>
            <label class="field"><span>Type</span><select id="hn-tk-kind"><option value="customer">Customer</option><option value="internal">Internal</option></select></label>
            <label class="field"><span>Account</span><input type="text" id="hn-tk-acct" list="hn-tk-accts" maxlength="300" autocomplete="off"><datalist id="hn-tk-accts">${demoOn() ? '' : B.active().map(a => `<option value="${esc(a.name)}">`).join('')}</datalist></label>
            <label class="field"><span>Source</span><select id="hn-tk-src">${TK_SOURCES.map(o => `<option>${o}</option>`).join('')}</select></label>
            <label class="field"><span>Due date</span><input type="date" id="hn-tk-due"></label>
            <button class="btn" type="submit">Add</button>
          </form></div></div>
        <div class="panel" id="hn-tk-list"></div></div>`;
    }
    fillTasks();
  }
  async function renderTasks() {
    await B.ensure();
    if (!on('tasks')) return;
    prep();
    setChrome();
    drawTasks();
  }
  // What PATCH /tasks/:id answers goes into the list Book holds.
  async function tkPatch(id, body) {
    const res = await api('/tasks/' + id, { method: 'PATCH', body });
    const i = B.data.tasks.findIndex(x => x.id === id);
    if (i >= 0) B.data.tasks[i] = res.task;
    fillTasks();
    return res.task;
  }
  const nowStamp = () => new Date().toISOString().slice(0, 19) + 'Z';
  // A cell of free text that a spreadsheet would otherwise read as a formula.
  const csvText = v => { const s = str(v); return B.csvCell(/^[=+\-@]/.test(s) ? "'" + s : s); };
  function tkExport() {
    const from = $('#hn-tk-from').value || '', to = $('#hn-tk-to').value || '';
    const made = t => B.dayOf(t.createdAt) || '';
    const rows = own().filter(t => t.state === 'task' && made(t) >= from && made(t) <= to).sort((a, b) => made(a).localeCompare(made(b)))
      .map(t => [csvText(t.title), tkKind(t) === 'customer' ? 'Customer' : 'Internal', csvText(t.accountName), t.source, t.due || '', t.status, made(t)].join(','));
    B.download(`tasks_${from}_to_${to}.csv`, ['Description,Type,Account,Source,Due date,Status,Created'].concat(rows).join('\r\n'));
  }
  async function tkAction(a, el) {
    const id = Number(el.dataset.id), t = B.data.tasks.find(x => x.id === id);
    if (a === 'filter') { tkUi.filter = el.dataset.v; return fillTasks(); }
    if (a === 'export') return tkExport();
    if (!t) return;
    // An accepted task starts today, as a pending one.
    if (a === 'accept') await tkPatch(id, { state: 'task', createdAt: nowStamp(), ...(t.source ? {} : { source: 'Other' }) });
    else if (a === 'discard') await tkPatch(id, { state: 'discarded' });
    else if (a === 'restore') await tkPatch(id, { state: 'candidate' });
    else if (a === 'delete') {
      if (!window.confirm(`Delete the task “${t.title}”?`)) return;
      await api('/tasks/' + id, { method: 'DELETE' });
      B.data.tasks.splice(B.data.tasks.indexOf(t), 1);
      fillTasks();
    }
  }
  async function tkChange(el) {
    const id = Number(el.dataset.id), t = B.data.tasks.find(x => x.id === id);
    if (!t) return;
    if (el.dataset.tk === 'due') await tkPatch(id, { due: el.value || null });
    else if (el.dataset.tk === 'status') {
      const was = t.status;
      await tkPatch(id, { status: el.value });
      if (el.value === 'Done' && was !== 'Done') toast('Task moved to Done.');
      else if (was === 'Done' && el.value !== 'Done') toast('Task moved back to open tasks.');
    }
  }
  async function tkAdd() {
    const title = $('#hn-tk-desc').value.replace(/\s+/g, ' ').trim();
    if (!title) { $('#hn-tk-desc').focus(); return; }
    const task = await api('/tasks', { method: 'POST', body: { title, kind: $('#hn-tk-kind').value, accountName: $('#hn-tk-acct').value.replace(/\s+/g, ' ').trim(),
      source: $('#hn-tk-src').value, due: $('#hn-tk-due').value || null } });
    B.data.tasks.push(task);
    $('#hn-tk-form').reset();
    fillTasks();
  }

  // ================================================================ Guide
  const RADAR_ROWS = [
    { k: 's1', label: 'Low EWS and renewing soon', desc: 'EWS under 45, renews within [renew] days, nobody has touched it in more than [touch] days', f: { renew: 'renewal within (days)', touch: 'no touch for (days)' } },
    { k: 's2', label: 'SAVE account never contacted by you', desc: 'Bucket SAVE, no contact from you, renews within [renew] days', f: { renew: 'renewal within (days)' } },
    { k: 's3', label: 'Watch or At Risk without a follow-up', desc: 'Renewal flag Watch or At Risk and no follow-up date set', f: {} },
    { k: 's4', label: 'High month-to-month, no touch', desc: 'M2M with ARR of $25K or more and no touch for more than [touch] days', f: { touch: 'no touch for (days)' } },
    { k: 's7', label: 'Stale renewal notes', desc: 'Next Step or Current Status older than 30 days on a renewal within 120 days, when the account is at risk or renews within [renew] days', f: { renew: 'renews within (days)' } },
    { k: 's6', label: 'No touch for a long time', desc: 'No touch from anyone in more than [days] days', f: { days: 'no touch for (days)' } },
    { k: 's5', label: 'Past its contact threshold (catch-all)', desc: 'When no other criterion applies, the account has gone longer than its threshold without a touch', f: { save: 'SAVE / At Risk (days)', grow: 'GROW / Watch (days)', other: 'TRIAGE / SCALE / M2M (days)' } },
  ];
  // The values in the texts are the ones in use now: the ARR threshold and the radar criteria.
  function guideSections() {
    const M = fmtMoney(ARR_BIG), R = RADAR;
    const radarRows = RADAR_ROWS.map(r => {
      const live = R[r.k].on, txt = esc(r.desc).replace(/\[(\w+)\]/g, (m, k) => `<b>${R[r.k][k]}</b>`);
      return `<li>${live ? '' : '<s>'}<b>${esc(r.label)}</b>: ${txt}${live ? '' : '</s> <i>(off)</i>'}</li>`;
    }).join('');
    return [
      { id: 'priority', title: 'Priority: what to work on first', body: `
<p>Two ideas, two questions. <b>Bucket</b> (SAVE, GROW, TRIAGE, SCALE) says how <i>important</i> an account is, from ARR and EWS. <b>On radar</b> says whether something <i>needs action today</i>. Priority combines them: urgency first, importance as the tiebreaker.</p>
<ul><li><b>P1</b>: SAVE account that is On radar. Act first.</li>
<li><b>P2</b>: any other account that is On radar (GROW, TRIAGE, SCALE).</li>
<li><b>P3</b>: SAVE account with no signal today. A light touch is enough.</li>
<li><b>P4</b>: everything else. Routine.</li></ul>
<p>Inside each level, accounts are ordered by <b>soonest renewal</b>, then by ARR. Accounts and “Start here” in Today use this order, so the first row is the answer to “what do I do first?”. A GROW account that is on radar goes before a SAVE account that is calm, because something is happening now.</p>` },
      { id: 'buckets', title: 'Buckets: SAVE / GROW / TRIAGE / SCALE', body: `
<p>Each account lands in a bucket based on its <b>ARR</b> and <b>EWS</b> (Early Warning Score). The current ARR threshold is <b>${M}</b> (change it under <b>Settings</b> in the sidebar).</p>
<ul><li><b>SAVE</b>: ARR ≥ ${M} and EWS &lt; ${EWS_LOW}. Large account at risk. <b>Act first.</b></li>
<li><b>GROW</b>: ARR ≥ ${M} and EWS ≥ ${EWS_LOW}. Large healthy account: expansion opportunity.</li>
<li><b>TRIAGE</b>: ARR &lt; ${M} and EWS &lt; ${EWS_LOW}. Small account at risk: prioritize by renewal date and effort.</li>
<li><b>SCALE</b>: ARR &lt; ${M} and EWS ≥ ${EWS_LOW}. Small healthy account: low-touch coverage (programs, one-to-many emails).</li></ul>
<p>An account with no EWS counts as healthy here. <b>Suggested order:</b> SAVE → GROW → TRIAGE → SCALE. Within each bucket, work the earliest renewals first (see the renewal markers).</p>` },
      { id: 'symbols', title: 'Renewal markers on the bucket cards', body: `
<ul><li><b>🔥 N · $X</b>: N accounts in the bucket <b>renew in 30 days or less</b>; $X is their combined ARR.</li>
<li><b>⏰ N · $X</b>: N accounts in the bucket <b>renew in 31 to 90 days</b>.</li>
<li>No marker: renewing in more than 90 days. M2M accounts (no term end date) don’t show one either.</li></ul>
<p>The bucket says <i>what kind of action</i>; the marker says <i>how soon</i>.</p>` },
      { id: 'kpis', title: 'Overview KPIs', body: `
<ul><li><b>Total ARR / M2M ARR</b>: sum of your book’s ARR; M2M is the month-to-month portion.</li>
<li><b>ARR at risk</b>: sum of each renewal’s <i>Worst Case</i> risk forecast in Salesforce (full ARR for confirmed churn without a forecast). Below it, <i>most likely</i> is the probable scenario. It’s a ceiling, not a prediction.</li>
<li><b>Outreach %</b>: accounts with at least one touch from you, or a status other than Not contacted, over the total.</li>
<li><b>Overdue follow-ups</b>: follow-up dates before today.</li>
<li><b>On Radar</b>: accounts with at least one attention signal (see the On Radar section).</li></ul>` },
      { id: 'radar', title: 'On Radar', body: `<p>An account is On Radar if it meets <b>any</b> of these signals. The values shown are your current ones; edit them with <b>Radar criteria</b>, under <b>Settings</b> in the sidebar.</p><ul>${radarRows}</ul>` },
      { id: 'contact', title: 'What counts as a touch', body: `
<p>A touch from you is any of: a <b>contact you logged here</b>, an <b>email you sent</b>, or a <b>call or meeting you joined</b>. The emails and calls are filled in from Salesforce when you update the data; a call that appears in both Gong and Salesforce Activity counts <b>once</b>. A recorded call by someone else on the team is not a touch from you, but it does count for the radar signals that measure the time without a touch.</p>` },
      { id: 'lists', title: 'Action lists in Today', body: `
<ul><li><b>Meetings</b>: your customer meetings as the last update loaded them, from today to a week out. An update from Salesforce takes them from your Salesforce calendar; the AI also checks them against your Google Calendar. Open one for the prep. A meeting on an account outside your book is listed without a prep.</li>
<li><b>Notes to log</b>: calls from the last 7 days with no note logged. One leaves the list when the AI found it logged in Salesforce, when the renewal’s CSG Notes hold an entry with your initials dated on or after the call, or when you press <b>Done logging</b>.</li>
<li><b>Slack: waiting for your reply</b>: the Slack mentions, direct messages and threads the AI found that ask you something and have no reply from you yet. Use the <b>Replied</b> button to clear an item.</li>
<li><b>Waiting for your reply</b>: customer emails from the last 21 days with no reply from you. A row links to the email when the AI stored its address.</li>
<li><b>Follow-ups / Salesforce tasks</b>: follow-up dates due within 7 days or overdue, and your open Salesforce tasks on accounts in your book.</li></ul>` },
      { id: 'sources', title: 'Sources and refresh', body: `
<p>The data comes from Salesforce, Snowflake, Gong, your mail, your calendar and Slack. <b>Update data</b> at the foot of the sidebar brings it in for the whole book, and <b>Update data</b> at the top of an account’s box for that one account. The line above the button says when the book was last updated, which way and by whom; press it for the full list. There are two ways to update, both in that box:</p>
<ul><li><b>Update from Salesforce</b>: MiniCRM reads Salesforce itself, with the sf command on this computer. It brings the account fields, the open renewals, the EWS score, plan and usage, the last email and call, your own emails and calls, your open Salesforce tasks and, for the whole book, your coming meetings and recent calls (Gong keeps those in Salesforce). It does not add accounts and writes nothing to Salesforce.</li>
<li><b>The request for your AI assistant</b>: for what Salesforce does not hold. New accounts, the Slack links, the account details, the EWS history from Snowflake, and the mail and Slack messages waiting for your reply.</li></ul>
<p>Nothing runs on a schedule, so a change in Salesforce shows up after the next update you ask for. Your contacts, follow-ups, statuses and thresholds are stored in MiniCRM, and no update changes them. The figures of an account and its details come from an update and cannot be edited here.</p>` },
      { id: 'faq-risk', title: 'FAQ · Renewals and risk', body: `
<p><b>Is a renewal flag the same as account health?</b><br>No. A flag is only what Salesforce says about the renewal: the status someone set (Red, Yellow, Green), the forecast, and how the contract renews. <b>Auto-Renew</b>, <b>Upcoming</b> and <b>No status yet</b> mean that nobody has set a risk status, not that the account is healthy. An Auto-Renew account can have a low EWS or no contact for months. For real health, look at EWS, bucket, Priority and On radar.</p>
<p><b>What does “At Risk” mean?</b><br>An account is flagged <b>At Risk</b> when either of these is true: (1) its renewal status in Salesforce is <b>Red</b>, or (2) its renewal forecast shows a <b>Worst Case loss of ${fmtMoney(RISK_ABS)} or more, or ${Math.round(RISK_PCT * 100)}% or more of the renewal amount</b>, even if the status is not Red. Confirmed Churn and Confirmed Downgrade are stronger flags and take priority over it.</p>
<p><b>Why does the “At risk” filter in Accounts show more accounts than the At Risk flag?</b><br>The <b>At risk</b> filter groups four flags: Confirmed Churn, Confirmed Downgrade, At Risk and Watch. The At Risk flag is only one of them.</p>
<p><b>What is Watch?</b><br>The renewal status in Salesforce is <b>Yellow</b>. It is a warning, not yet a risk.</p>
<p><b>What do Confirmed Churn and Confirmed Downgrade mean?</b><br>The renewal status text in Salesforce says churn or downgrade. For Confirmed Churn with no forecast, the full ARR counts as ARR at risk.</p>
<p><b>What do On Track, Auto-Renew, Upcoming and No status yet mean?</b><br><b>On Track</b>: status Green. <b>Auto-Renew</b>: the contract renews automatically and there is no Red, Yellow or Green status. <b>Upcoming</b>: no status yet and the term ends in ${UPCOMING_DAYS} days or less. <b>No status yet</b>: no renewal status in Salesforce and the term ends later.</p>
<p><b>What is the difference between At Risk, ARR at risk and the SAVE bucket?</b><br><b>At Risk</b> is a renewal flag (above). <b>ARR at risk</b> is a dollar figure: the sum of the Worst Case forecast of every renewal. <b>SAVE</b> is a bucket: large accounts (ARR of ${M} or more) with an EWS under ${EWS_LOW}. An account can be in SAVE without being At Risk, and the other way around.</p>
<p><b>What are Most likely, Best case and Worst case?</b><br>They come from the forecast fields of the open renewal opportunity in Salesforce. A negative number is revenue you expect to lose. <b>Most likely</b> is the expected scenario and <b>Worst case</b> the pessimistic one. ARR at risk uses the Worst case, so it is a ceiling, not a prediction.</p>
<p><b>Why do the risk fields show a dash?</b><br>The field is empty in Salesforce, or the account has no open renewal opportunity. M2M accounts normally show a dash. If an account renews in 90 days or less and the forecast is incomplete, the account detail shows an amber warning.</p>
<p><b>What is EWS and what do the colors mean?</b><br>Early Warning Score, the account’s health score. <b>Red</b>: 40 or below. <b>Orange</b>: 41 to 50. <b>Yellow</b>: 51 to 65. <b>Green</b>: above 65. Buckets use a cut at ${EWS_LOW}: below it is “low EWS”.</p>
<p><b>What is M2M and why does it have no bucket?</b><br>Month to month: the account has no contract end date, so renewal buckets do not apply. <b>M2M High</b> means ARR of ${fmtMoney(M2M_HIGH)} or more. These accounts live on the M2M · Convert page.</p>
<p><b>What does a Purple renewal status mean?</b><br>Purple is a Sales-only status. This view ignores it, so the account is treated as if it had no status.</p>
<p><b>Which renewal does an account follow when it has several?</b><br>The open opportunity of type Renewal or Renewal w/ Upsell with the earliest term end. Its status, forecast and notes are the ones shown here.</p>` },
      { id: 'faq-contact', title: 'FAQ · Contacts and follow-ups', body: `
<p><b>What does the Last contact column show?</b><br>Days since your last touch, with an icon for how: ✉ email, 📞 call or meeting, or the icon of the channel you logged. Red means you are past the contact limit for that account (SAVE and At Risk ${R.s5.save} days, GROW and Watch ${R.s5.grow} days, everything else ${R.s5.other} days). Amber means you are close to it.</p>
<p><b>What does “PD team 37d” mean?</b><br>You have no touch, but someone else at PagerDuty had a recorded call with the customer 37 days ago. It is shown in gray because it is information, not a warning.</p>
<p><b>What does “Never” mean?</b><br>There is no touch from you and no recorded team call.</p>
<p><b>What does the ↩ symbol mean?</b><br>The customer wrote last and you have not replied yet.</p>
<p><b>What do ✓ Today and +7d do?</b><br><b>✓ Today</b> logs a contact today (you pick the channel) and clears a follow-up that was due. <b>+7d</b> sets a follow-up one week out. Neither changes Salesforce, both can be undone for a few seconds, and +7d asks for confirmation on SAVE accounts and renewals within 30 days.</p>
<p><b>Why did an account leave “Waiting for your reply”?</b><br>The AI found your reply at the last update, you pressed <b>Replied</b> (it stays hidden until the customer writes again), or the email is older than 21 days.</p>
<p><b>What does “Notes stale” mean?</b><br>The account renews within ${UPCOMING_DAYS} days and its Next Step or Current Status in Salesforce is older than ${NOTES_STALE_DAYS} days, or empty.</p>
<p><b>What does the “No contact yet” filter show?</b><br>Accounts with no touch from you: none logged here, no email sent, no call or meeting joined.</p>
<p><b>Why isn’t a meeting in my Meetings list?</b><br>The list holds the customer meetings loaded at the last update, from today to a week out. A meeting added to your calendar since then appears after the next update.</p>` },
      { id: 'faq-data', title: 'FAQ · Tasks and data', body: `
<p><b>Where do detected tasks come from?</b><br>When you ask the AI for an update, it can propose tasks from your email, Slack, Salesforce, Zoom and Gong. You accept or discard each one. One you accepted or discarded does not come back.</p>
<p><b>Why doesn’t something I just changed in Salesforce show up?</b><br>MiniCRM holds what the last update brought. Press <b>Update data</b> and then <b>Update from Salesforce</b>.</p>
<p><b>Why does my account count differ from Salesforce?</b><br>This view shows your active accounts with ARR above zero.</p>
<p><b>Does this view change anything in Salesforce?</b><br>Only <b>Add to CSG Notes</b> under Notes to log, which puts the line at the top of the renewal’s CSG Notes in Salesforce when saving to Salesforce is turned on. Contacts, follow-ups and statuses you set here stay in MiniCRM. The <b>Full record</b> panel and the other views have their own rules.</p>
<p><b>What is Demo mode?</b><br>A switch in Settings that replaces customer names on screen with “Account 01, 02…”. It is for recordings and screen sharing and does not change any data.</p>
<p><b>Are my appearance settings saved?</b><br>Yes, in your browser: light, dark or auto mode, and accent color. The ARR threshold and the radar criteria are saved in MiniCRM’s settings, with your name and initials.</p>` },
    ];
  }
  function filterGuide() {
    const q = $('#hn-guide-q').value.trim().toLowerCase();
    let shown = 0;
    document.querySelectorAll('.hn-guide').forEach(d => {
      const hit = !q || d.textContent.toLowerCase().includes(q);
      d.hidden = !hit;
      if (hit) shown++;
      if (q && hit) d.open = true;
    });
    $('#hn-guide-none').hidden = shown > 0;
  }
  async function renderGuide() {
    await B.ensure();
    if (!on('guide')) return;
    prep();
    setChrome();
    const q = $('#hn-guide-q') ? $('#hn-guide-q').value : '';
    $('#content').innerHTML = `<div class="hn hn-guide-page">
      <p>How this view works and where every number comes from. Open a section to read it.</p>
      <div class="hn-guide-q"><input id="hn-guide-q" type="search" autocomplete="off" placeholder="Search the guide…" aria-label="Search the guide" value="${esc(q)}"></div>
      <p id="hn-guide-none" hidden>No section of the guide mentions that.</p>
      ${guideSections().map(s => `<details class="hn-guide" id="hn-g-${s.id}"${ui.guideOpen === s.id ? ' open' : ''}><summary>${s.title}</summary><div class="hn-guide-body">${s.body}</div></details>`).join('')}</div>`;
    if (q) filterGuide();
    if (ui.guideOpen) { const el = $('#hn-g-' + ui.guideOpen); ui.guideOpen = ''; if (el) el.scrollIntoView({ block: 'start' }); }
  }

  // ================================================================ writes
  // After a write: everything derived again, and the page on screen drawn again.
  function redraw() {
    prep();
    if (!here()) return;
    setChrome();
    const draw = { today: drawToday, overview: drawOverview, accounts: drawAccounts, m2m: drawM2m, tasks: fillTasks }[state.view];
    if (draw) draw();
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
    const e = byId.get(id);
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
      const e = byId.get(id), d = e ? e.dtr : null;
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
    const c = meetings.calls.find(x => x.id === callId), e = c && byId.get(c.acct);
    if (!e) return;
    Object.keys(ui.drafts).filter(k => k.startsWith(callId + '-')).forEach(k => delete ui.drafts[k]);
    feedDone(callId, `Marked as logged · ${e.a.name}`);
  }
  async function followupFromCall(callId, idx) {
    const c = meetings.calls.find(x => x.id === callId), e = c && byId.get(c.acct);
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
    const c = meetings.calls.find(x => x.id === callId), e = c && byId.get(c.acct), box = document.getElementById(`hn-d-${callId}-csg`);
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

  // ================================================================ the account box
  // The tracker shows an account in a box in the middle of the page. Here the side panel
  // every view shares holds that box (hn-box); while it does, the style sheet turns the panel
  // into the dimmed layer around the box, which is what scrolls.
  let panel = null; // { id, base } while this view's account is in the box
  const boxShown = () => $('#drawer').open && !!$('#drawer > .hn-acct');
  // However it was closed. The event can arrive after the next account was opened.
  $('#drawer').addEventListener('close', () => { if (!boxShown()) panel = null; });
  const closeBtn = '<button class="icon-btn" id="drawer-close" type="button" aria-label="Close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';
  // Who last updated the account, which way and when: the line every view shows under the
  // account's name, in this view's tags and date format.
  const UP_CLS = { sf: 'up-sf', ai: 'up-ai', push: 'up-human', local: 'up-human' };
  function lastUpdateHtml(row) {
    const u = newestOf(accountUpdates(row));
    if (!u) return 'Last update: none yet';
    const k = UPDATE_KINDS[u.kind];
    return `Last update <span class="hn-tag ${UP_CLS[u.kind]}" title="${esc(k.how)}">${k.who}</span> ${k.dir} · <time datetime="${esc(u.at)}">${fmtStamp(u.at)}</time>`;
  }
  function renewalContext(a) {
    if (a.isM2m) return '';
    const cash = v => (!has(v) ? '-' : v < 0 ? `<span class="hn-red">−${fmtMoneyFull(-v)}</span>` : fmtMoneyFull(v));
    const note = (label, text, date) => (text ? `<div class="hn-ctx-note"><div class="k"><span>${label}</span>${date ? `<span class="num">${fmtDate(date)}</span>` : ''}</div><div class="t">${esc(text)}</div></div>` : '');
    const flag = forecastRisk(a) && str(a.renewalStatus).toLowerCase() !== 'red'
      ? `<div class="hn-ctx-flag">Marked At Risk by the renewal forecast: Worst Case loss of ${fmtMoneyFull(-a.riskWorst)}${a.renewalAmount ? ` (${Math.round(-a.riskWorst / a.renewalAmount * 100)}% of the renewal)` : ''}.</div>` : '';
    const notes = note('Next Step', a.nextStep, a.nextStepDate) + note('Current Status', a.currentStatus, a.currentStatusDate) + note('CSG Notes', a.csgNotes, '');
    const dr = daysToRenewal(a);
    const missing = dr !== null && dr <= 90 && (!has(a.riskWorst) || !has(a.riskML));
    const missFlag = missing ? `<div class="hn-ctx-flag amber">${dr < 0 ? `The term ended ${-dr} days ago` : `Renews in ${dr} days`} and the risk forecast is incomplete in Salesforce (${[!has(a.riskML) ? 'Most likely' : '', !has(a.riskBest) ? 'Best case' : '', !has(a.riskWorst) ? 'Worst case' : ''].filter(Boolean).join(', ')} empty).</div>` : '';
    if (!has(a.riskML) && !has(a.riskWorst) && !notes && !missing) return '';
    return `<div class="hn-ctx">${flag}${missFlag}
      <div class="hn-ctx-risk"><div><div class="k">Risk · most likely</div><div class="v num">${cash(a.riskML)}</div></div>
        <div><div class="k">Best case</div><div class="v num">${cash(a.riskBest)}</div></div>
        <div><div class="k">Worst case</div><div class="v num">${cash(a.riskWorst)}</div></div></div>
      ${notes}</div>`;
  }
  // What the form of the panel holds.
  const formVals = () => ({ nf: $('#hn-nf').value, fn: $('#hn-fn').value, status: $('#hn-status').value, channel: $('#hn-channel').value, lc: $('#hn-lc').value });
  const panelDirty = () => !!panel && !!$('#hn-nf') && JSON.stringify(formVals()) !== panel.base;
  function openAccount(id) {
    const e = byId.get(id);
    if (!e) return;
    const a = e.a, t = a.t, today = todayISO();
    const hist = t.history.slice(0, 5); // the API sends the newest first
    const fact = (k, v) => `<div class="hn-fact"><div class="k">${k}</div><div class="v">${v}</div></div>`;
    const ewsTxt = !has(a.ews) ? '-' : `<span class="hn-ews ${EWS_BAND(a.ews).toLowerCase()}" title="EWS band: ${EWS_BAND(a.ews)}">${Math.round(a.ews)}</span>`;
    const sf = B.accountUrl(a.row);
    const links = [sf ? B.ext('Open in Salesforce ↗', sf) : '', '<button type="button" class="link-btn" data-hn="full">Full record</button>'].filter(Boolean).join(' · ');
    const d = $('#drawer');
    d.innerHTML = `<div class="hn-box hn-acct"><div class="drawer-head"><div><h2>${esc(a.name)}</h2>
        <div class="tags">${bucketTag(a)} ${flagTag(a.renewalFlag)} ${statusTag(e.st)} ${e.signals.length ? `<span class="hn-tag fl-watch" title="${esc(e.signals.map(s => s.label).join(' · '))}">On radar · ${e.signals.length}</span>` : ''}</div>
        <div class="tags links">${links}</div>
        <div class="hn-upd">${lastUpdateHtml(B.account(id) || a.row)}</div></div>
      <div class="drawer-tools"><button class="btn secondary sm" type="button" data-hn="update-acct" title="Read this account from Salesforce now, or ask your AI assistant for the rest">Update data</button>${closeBtn}</div></div>
      <div class="drawer-body">
        <div class="hn-facts">
          ${fact('ARR', fmtMoneyFull(a.arr))}
          ${fact('EWS Score', ewsTxt)}
          ${fact('ARR Tier', esc(a.arrTier))}
          ${fact('Term End Date', a.isM2m ? 'M2M' : `${fmtDate(a.termEnd)}${e.dtr !== null ? ` (${e.dtr < 0 ? 'expired' : e.dtr + 'd'})` : ''}${e.fq ? ` · ${e.fq.label}` : ''}`)}
          ${fact('Account Owner', esc(a.owner) || '-')}
          ${fact('Renewal Rep', esc(a.renewalRep) || '-')}
          ${fact('Renewal Status', a.renewalStatus === 'Purple' ? 'Purple <span class="muted">(Sales)</span>' : (esc(a.renewalStatus) || '-'))}
          ${fact('Renewal Amount', fmtMoneyFull(a.renewalAmount))}
        </div>
        ${accountTasksHtml(a.id)}${renewalContext(a)}${adoptionHtml(e)}
        <div class="hn-grid">
          <label class="field"><span>Next follow-up</span><input type="date" id="hn-nf" value="${esc(t.nextFollowup || '')}"></label>
          <label class="field"><span>Follow-up task <span class="muted">(what you need to send or do)</span></span><input type="text" id="hn-fn" maxlength="120" value="${esc(t.followupNote)}" placeholder="e.g. Send the adoption summary and propose a date" autocomplete="off"></label>
        </div>
        <details class="hn-ctx hn-fold"><summary>Edit contact details <span class="muted">(optional; emails and calls are filled in by an update)</span></summary>
          <div class="hn-grid hn-fold-body">
            <label class="field"><span>Status</span><select id="hn-status">${STATUSES.map(s => `<option${s === t.status ? ' selected' : ''}>${s}</option>`).join('')}</select></label>
            <label class="field"><span>Channel</span><select id="hn-channel">${CHANNELS.map(ch => `<option${ch === (t.lastChannel || 'Call') ? ' selected' : ''}>${ch}</option>`).join('')}</select></label>
            <label class="field"><span>Last contact</span><input type="date" id="hn-lc" value="${esc(t.lastContact || '')}" max="${today}"></label>
          </div></details>
        <details class="hn-ctx hn-fold"${t.notes ? ' open' : ''}><summary>Details <span class="muted">(written by your AI assistant; not editable here)</span></summary>
          <div class="hn-fold-body"><div class="note-text" title="The account’s details: the same text the full record shows">${t.notes ? mdLinks(t.notes) : '<span class="muted">None yet. Your AI assistant writes them when it updates this account.</span>'}</div></div></details>
        <div class="hn-history"><h3>History</h3>
          ${hist.length ? hist.map(h => `<div class="hn-h"><div class="h-note">${esc(h.note) || '<span class="muted">No note</span>'}</div>
            <div class="h-meta"><span class="num">${fmtDate(h.date)}</span> · <span>${CH_ICON[h.channel] || ''} ${esc(h.channel) || '-'}</span>${h.status ? ' · ' + statusTag(h.status) : ''}</div></div>`).join('')
            : '<div class="hn-tiny">No history yet. Saving a contact date or a status change adds an entry.</div>'}
        </div>
      </div>
      <div class="drawer-foot"><span class="muted" id="hn-msg">${esc([a.country, a.team].filter(Boolean).join(' · '))}</span>
        <button type="button" class="btn ghost" data-hn="cancel">Cancel</button><button type="button" class="btn" id="hn-save" data-hn="save">Save</button></div></div>`;
    if (!d.open) d.showModal();
    panel = { id, base: '' };
    panel.base = JSON.stringify(formVals());
    state.drawerGuard = () => !panelDirty() || window.confirm('You have unsaved changes. Close anyway?');
    d.scrollTop = 0;
    $('#hn-nf').focus({ preventScroll: true });
  }
  async function saveAccount() {
    if (!panel || !boxShown()) return;
    const e = byId.get(panel.id);
    if (!e) return;
    const a = e.a, t = a.t, f = formVals(), today = todayISO();
    const lc = f.lc || null, nf = f.nf || null;
    if (lc && lc > today) { const m = $('#hn-msg'); m.textContent = 'The last contact cannot be after today.'; m.className = 'hn-red'; return; }
    let status = f.status;
    if (status === 'Not contacted' && lc) status = 'Contacted';
    // only what changed is sent
    const body = {}, set = (k, v, was) => { if (v !== was) body[k] = v; };
    set('nextFollowup', nf, t.nextFollowup);
    set('followupNote', nf ? f.fn.trim().slice(0, 120) : '', t.followupNote);
    set('contactStatus', status, t.status);
    set('lastContact', lc, t.lastContact);
    if (f.channel !== JSON.parse(panel.base).channel || (lc && lc !== t.lastContact)) set('lastChannel', f.channel, t.lastChannel);
    // a new contact date or a new status goes into the history
    const prevStatus = effectiveStatus(t), prevLc = t.lastContact || null;
    const log = lc !== prevLc || status !== prevStatus
      ? { date: lc || today, channel: f.channel, status, note: lc !== prevLc && lc ? `${f.channel} logged` : `Status set to ${status}` } : null;
    const btn = $('#hn-save');
    btn.disabled = true;
    try {
      if (Object.keys(body).length) await B.patchAccount(a.id, body);
      if (log) B.replaceAccount(await api(`/accounts/${a.id}/contacts`, { method: 'POST', body: log }));
      panel = null;
      closeDrawer(true);
      toast(`Saved ${a.name}`);
      redraw();
    } catch (err) { btn.disabled = false; fail(err); }
  }
  // The panel every view shares, with everything MiniCRM holds on the account.
  function openFull() {
    if (!panel || (panelDirty() && !window.confirm('You have unsaved changes. Open the full record anyway?'))) return;
    const id = panel.id;
    panel = null;
    openDrawer(id); // replaces the box, so the side panel is a side panel again
  }

  // ================================================================ settings: the ARR line of the buckets and the radar criteria
  function parseArr(text) {
    const raw = str(text).toLowerCase().replace(/[$,\s]/g, ''), m = raw.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
    const v = m ? parseFloat(m[1]) * (m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1) : NaN;
    return v > 0 && isFinite(v) ? Math.round(v) : null;
  }
  // The ARR threshold is saved as soon as the box under Settings changes. The default is not
  // stored, so a later change of it reaches everyone who kept it.
  async function setArrThreshold(text) {
    const v = parseArr(text);
    if (v === null) toast('Enter an ARR amount, for example 80000 or 80K.', true);
    else if (v !== ARR_BIG) {
      try {
        await B.saveSettings({ arrThreshold: v === ARR_DEFAULT ? null : v });
        await render();
        toast(`ARR threshold set to ${fmtMoneyFull(v)}. Buckets updated.`);
      } catch (err) { fail(err); }
    }
    prep(); // the box shows the threshold in use, whichever page is on screen
    drawSettings();
  }
  const radarRowsHtml = R => RADAR_ROWS.map(r => `<div class="hn-rc">
    <label class="hn-rc-head"><input type="checkbox" class="hn-rc-check" data-rk="${r.k}" data-rf="on"${R[r.k].on ? ' checked' : ''}><span>${esc(r.label)}</span></label>
    <div class="hn-rc-desc">${esc(r.desc.replace(/\[(\w+)\]/g, (m, f) => R[r.k][f]))}</div>
    ${Object.keys(r.f).length ? `<div class="hn-rc-fields">${Object.keys(r.f).map(f => `<label>${esc(r.f[f])}<input type="number" min="1" max="1000" step="1" data-rk="${r.k}" data-rf="${f}" value="${R[r.k][f]}"></label>`).join('')}</div>` : ''}</div>`).join('');
  // The box of the radar criteria, in the dialog every view shares (see the account box).
  function openRadar() {
    closeSettings();
    B.openModal(`<div class="hn-box hn-radar">${B.modalHead('Radar criteria', 'An account is On Radar when it meets any criterion that is switched on. Defaults are shown; change them to fit how you work.')}
      <form id="hn-rc-form" novalidate>
        <div class="hn-rc-list" id="hn-rc-list">${radarRowsHtml(RADAR)}</div>
        <div class="modal-foot"><button class="btn ghost" type="button" id="hn-rc-reset">Reset to defaults</button>
          <button class="btn ghost" type="button" data-modal-close>Cancel</button><button class="btn" type="submit">Save</button></div>
      </form></div>`, m => {
      $('#hn-rc-reset', m).addEventListener('click', () => { $('#hn-rc-list', m).innerHTML = radarRowsHtml(RADAR_DEF); });
      $('#hn-rc-form', m).addEventListener('submit', async ev => {
        ev.preventDefault();
        const next = clone(RADAR_DEF);
        let bad = false;
        m.querySelectorAll('[data-rk]').forEach(el => {
          const k = el.dataset.rk, f = el.dataset.rf;
          if (f === 'on') next[k].on = el.checked;
          else { const n = Number(el.value); if (Number.isInteger(n) && n >= 1 && n <= 1000) next[k][f] = n; else bad = true; }
        });
        if (bad) return toast('Use whole numbers between 1 and 1000', true);
        try {
          await B.saveSettings({ radar: JSON.stringify(next) === JSON.stringify(RADAR_DEF) ? null : next });
          B.closeModal();
          toast('Radar criteria saved');
          render();
        } catch (err) { fail(err); }
      });
    });
  }

  // ---------------------------------------------------------------- the look: light or dark, and the accent colour (kept in this browser)
  const ACCENTS = {
    green: { label: 'PagerDuty green', side: '#0a2418', light: ['#048a24', '#036f1c', '#ffffff'], dark: ['#3ecf6a', '#62dd86', '#06210f'] },
    blue: { label: 'Blue', side: '#0b1d3d', light: ['#1d5fd1', '#164cab', '#ffffff'], dark: ['#7db0ff', '#a1c6ff', '#07142e'] },
    teal: { label: 'Teal', side: '#06282c', light: ['#0a7f86', '#07666c', '#ffffff'], dark: ['#3fd0d8', '#68dde3', '#04222a'] },
    purple: { label: 'Purple', side: '#1d1340', light: ['#6d35d6', '#5a28b5', '#ffffff'], dark: ['#b99cff', '#cdb8ff', '#1b0b3d'] },
    orange: { label: 'Orange', side: '#2c1608', light: ['#b8480a', '#963a07', '#ffffff'], dark: ['#fb9a55', '#fdb27c', '#2e1303'] },
    slate: { label: 'Slate', side: '#141d29', light: ['#3b4a5a', '#2c3846', '#ffffff'], dark: ['#b6c4d3', '#cfd9e4', '#0f1720'] },
  };
  const stored = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const store = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) { /* private browsing: the choice lasts until the page closes */ } };
  let accent = ACCENTS[stored('csm-hn-accent')] ? stored('csm-hn-accent') : 'green';
  // The accent's colours go on <html> as --hn-*; only this view's rules in styles.css use them.
  function applyAccent() {
    const A = ACCENTS[accent], st = document.documentElement.style;
    [['al', A.light[0]], ['hl', A.light[1]], ['ol', A.light[2]], ['ad', A.dark[0]], ['hd', A.dark[1]], ['od', A.dark[2]], ['side', A.side]].forEach(([k, v]) => st.setProperty('--hn-' + k, v));
  }
  applyAccent();
  // Light, dark, or whatever the computer uses: the same setting as "Toggle theme" in the other views.
  const themeMode = () => document.documentElement.dataset.theme || 'auto';
  function setThemeMode(mode) {
    const root = document.documentElement;
    if (mode === 'auto') delete root.dataset.theme; else root.dataset.theme = mode;
    store('csm-theme', mode === 'auto' ? '' : mode);
  }

  // ---------------------------------------------------------------- demo mode: other names on screen, for a recording or a shared screen
  // Nothing is saved or changed: the customer names are replaced where they are drawn, in
  // this view only, and the page is drawn again with the real ones when it is switched off.
  let demo = stored('csm-hn-demo') === '1';
  const demoOn = () => demo && state.layout === KEY;
  const DEMO_STOP = new Set(['the', 'group', 'global', 'american', 'united', 'national', 'digital', 'data', 'tech', 'team', 'pager', 'duty', 'account', 'accounts', 'first', 'new', 'north', 'south', 'east', 'west', 'general', 'international', 'systems', 'solutions', 'services', 'software', 'capital', 'health', 'medical']);
  const DEMO_UI = new Set(['mode', 'demo', 'today', 'overview', 'accounts', 'account', 'tasks', 'guide', 'settings', 'radar', 'light', 'dark', 'auto', 'save', 'grow', 'triage', 'scale', 'upcoming', 'watch', 'risk', 'status', 'priority', 'bucket', 'renewal', 'follow', 'contact', 'meetings', 'meeting', 'email', 'calls', 'call', 'notes', 'north', 'start', 'here']);
  const DEMO_SKIP = '.sidebar,.hn-settings,thead,.hn-chips,.hn-tp,.hn-head h2,.drawer-foot,.modal-foot,.hn-guide-page,.hn-toolbar,script,style,textarea';
  let demoRx = null, demoMap = new Map(), demoSig = '';
  // Every account is "Account 01", "Account 02"… by ARR; its name is also caught without the
  // company suffix and by its first word, when that word is not an everyday one.
  function demoBuild() {
    const sig = accounts.map(a => a.id).join(',') + '|' + meetings.upcoming.length;
    if (sig === demoSig) return;
    demoSig = sig; demoMap = new Map();
    const names = [...accounts].sort((x, y) => y.arr - x.arr).map(a => a.name).filter(Boolean), forms = [];
    meetings.upcoming.forEach(m => { if (m.name && !names.includes(m.name)) names.push(m.name); });
    names.forEach((nm, i) => {
      const label = 'Account ' + String(i + 1).padStart(2, '0'), base = str(nm);
      const stripped = base.replace(/[,]?\s+(inc\.?|llc|corporation|corp\.?|ltd\.?|limited|co\.?|company|plc|gmbh|usa|u\.s\.a\.?)(?=[\s,.]|$)/gi, '').trim();
      const first = base.split(/\s+/)[0].replace(/[^A-Za-z0-9]/g, '');
      [base, stripped, base.split(/\s+/).length > 1 && first.length >= 4 && !DEMO_STOP.has(first.toLowerCase()) ? first : ''].forEach(f => {
        if (f && f.length >= 3 && !DEMO_UI.has(f.toLowerCase()) && !demoMap.has(f.toLowerCase())) { demoMap.set(f.toLowerCase(), label); forms.push(f); }
      });
    });
    forms.sort((a, b) => b.length - a.length);
    demoRx = forms.length ? new RegExp('(?<![A-Za-z0-9])(' + forms.map(f => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![A-Za-z0-9])', 'gi') : null;
  }
  const DEMO_TEXT = { subj: 'Re: Follow-up on open items ↗', slack: 'Question about an open item ↗', who: 'Teammate', chan: '#team-channel', from: '· from Customer contact' };
  function demoScrub(root) {
    if (!demoOn() || !root) return;
    demoBuild();
    const doText = n => {
      if (!demoRx || !n.nodeValue || !n.nodeValue.trim()) return;
      const v = n.nodeValue.replace(demoRx, m => demoMap.get(m.toLowerCase()) || m);
      if (v !== n.nodeValue) n.nodeValue = v;
    };
    const skipped = el => !el || !!el.closest(DEMO_SKIP);
    if (root.nodeType === 3) { if (!skipped(root.parentElement)) doText(root); return; }
    if (root.nodeType !== 1 || root.matches('input') || skipped(root)) return;
    // the text of a mail or a Slack message, and who sent it (a link keeps its address)
    root.querySelectorAll('[data-demo]').forEach(el => {
      const k = el.dataset.demo, t = el.querySelector('a') || el;
      if (k === 'chan' && el.textContent === 'direct message') return;
      if (t.textContent !== DEMO_TEXT[k]) t.textContent = DEMO_TEXT[k];
    });
    // the account names in a title (a tooltip) and in the text
    [root, ...root.querySelectorAll('[title]')].forEach(el => {
      const t = el.getAttribute && el.getAttribute('title');
      if (t && demoRx && !skipped(el)) { const v = t.replace(demoRx, m => demoMap.get(m.toLowerCase()) || m); if (v !== t) el.setAttribute('title', v); }
    });
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (skipped(n.parentElement) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const list = [];
    while (tw.nextNode()) list.push(tw.currentNode);
    list.forEach(doText);
  }
  // Switched on or off, the page is drawn from nothing: with the other names, or with the
  // real ones again.
  function setDemo(on) {
    demo = !!on;
    store('csm-hn-demo', demo ? '1' : '');
    closePop();
    closeDrawer(true);
    $('#content').innerHTML = '';
    renderNav(); // the foot of the sidebar names the account that was updated last
    render();
  }
  // Whatever is drawn while demo mode is on gets the other names. The mark next to the date
  // at the top (body[data-demo]) follows the switch and the view on screen.
  new MutationObserver(ms => {
    const on = demoOn();
    if ((document.body.dataset.demo === '1') !== on) document.body.dataset.demo = on ? '1' : '0';
    if (!on) return;
    ms.forEach(m => { if (m.type === 'characterData') demoScrub(m.target); else m.addedNodes.forEach(n => demoScrub(n)); });
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  // ---------------------------------------------------------------- the sidebar of this view, and Settings
  const svg = (body, w) => `<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const GEAR = '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5h0a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>';
  // The heading: the tracker's, then who the book belongs to (About you).
  function brandHtml() {
    const name = str(((B.data || {}).settings || {}).csmName);
    return `<div class="hn-brand"><div class="hn-brand-row"><span class="hn-mark" aria-hidden="true">${svg('<path d="M3 12h4l3-7 4 14 3-7h4"/>', 18)}</span>
        <div><div class="hn-brand-title">PagerDuty CSM</div><div class="hn-brand-sub">Account Tracker</div></div></div>
      <div><div class="hn-brand-name">${name ? esc(name) : 'Your name is not set'}</div><div class="hn-brand-sub">Customer Success · CSM</div>
        <div class="hn-book-line"><button type="button" data-hn="profile">About you</button></div></div></div>`;
  }
  // The foot: when the book was last updated, by whom and which way (a click lists every
  // date), then Update data and Settings.
  function footHtml() {
    const marks = updateMarks(), book = newestOf(marks.filter(x => x.scope === 'book')), last = newestOf(marks);
    const fresh = book && Date.now() - new Date(book.at) < 26 * 3600e3;
    const who = x => `${UPDATE_KINDS[x.kind].who} · ${UPDATE_KINDS[x.kind].dir}`;
    const status = !state.updates ? ''
      : `<button type="button" class="hn-status ${book ? (fresh ? 'ok' : 'busy') : ''}" data-hn="last-updates" aria-haspopup="dialog" title="Show every date"><span class="dot"></span>${book ? `Updated ${fmtStamp(book.at)}` : 'Not updated yet'}
          ${book ? `<span class="hn-status-who">${who(book)} · whole book</span>` : ''}
          ${last && last !== book ? `<span class="hn-status-who">${esc((!demoOn() && last.account) || 'One account')}: ${who(last)} · ${fmtStamp(last.at)}</span>` : ''}</button>`;
    return `${status}
      <button type="button" class="hn-side-btn" data-hn="update" title="Read the book from Salesforce now, or ask your AI assistant for the rest">${svg('<path d="M4 12a8 8 0 0 1 13.7-5.6L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.6L4 15.5M4 20v-4.5h4.5"/>', 17)}<span>Update data</span></button>
      <button type="button" class="hn-side-btn" id="hn-gear" data-hn="settings" aria-haspopup="true" aria-expanded="${settingsOpen()}">${svg(GEAR, 17)}<span>Settings</span></button>`;
  }
  // Settings opens next to its button: the look, the ARR line of the buckets, the radar
  // criteria and demo mode, as in the tracker, then what MiniCRM keeps in its own sidebar.
  const settingsBox = document.createElement('div');
  settingsBox.className = 'hn-settings';
  settingsBox.id = 'hn-settings';
  settingsBox.setAttribute('role', 'dialog');
  settingsBox.setAttribute('aria-label', 'Settings');
  settingsBox.hidden = true;
  document.body.append(settingsBox);
  const settingsOpen = () => !settingsBox.hidden;
  function drawSettings() {
    if (!settingsOpen()) return;
    const mode = themeMode(), custom = ARR_BIG !== ARR_DEFAULT, upd = $('#update-btn');
    const row = (action, label, hint) => `<button class="sp-row" type="button" data-hn="${action}">${esc(label)}<span class="muted">${esc(hint)}</span></button>`;
    settingsBox.innerHTML = `<div class="sp-title">Appearance</div>
      <div class="hn-seg" role="group" aria-label="Color mode">${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => `<button type="button" data-hn="mode" data-v="${k}" aria-pressed="${mode === k}">${l}</button>`).join('')}</div>
      <div class="sp-label">Accent</div>
      <div class="swatches" role="group" aria-label="Accent color">${Object.entries(ACCENTS).map(([k, A]) => `<button type="button" class="swatch" data-hn="accent" data-v="${k}" title="${A.label}" aria-label="${A.label}" aria-pressed="${accent === k}" style="background:linear-gradient(135deg,${A.light[0]} 50%,${A.side} 50%)"></button>`).join('')}</div>
      <div class="sp-sep"></div>
      <div class="sp-label">Buckets</div>
      <div class="sp-thr"><label for="hn-arr" class="sp-fieldlabel">ARR threshold</label>
        <div class="thr-row"><span class="thr-cur">$</span><input type="text" id="hn-arr" inputmode="numeric" autocomplete="off" value="${ARR_BIG.toLocaleString('en-US')}"${custom ? ' class="on"' : ''} aria-describedby="hn-arr-hint"></div>
        <div class="thr-hint" id="hn-arr-hint">At or above: SAVE / GROW. Below: TRIAGE / SCALE. EWS under ${EWS_LOW} marks SAVE and TRIAGE.${custom ? ` <button type="button" data-hn="arr-reset">Reset to $${ARR_DEFAULT / 1000}K</button>` : ''}</div></div>
      <div class="sp-sep"></div>
      ${row('radar', 'Radar criteria', 'Choose what puts an account on radar')}
      <label class="sp-switch" for="hn-demo"><span class="sp-switch-t">Demo mode<span class="muted">Hide customer names for screen recordings</span></span><input type="checkbox" id="hn-demo" role="switch"${demo ? ' checked' : ''}></label>
      <div class="sp-sep"></div>
      <div class="sp-label">MiniCRM</div>
      ${row('export', 'Export data', 'One file with every account, its notes and the buckets')}
      ${row('import', 'Import data', 'Load a file exported from MiniCRM')}
      ${row('version', upd.textContent, upd.title || 'Looks for a newer version of MiniCRM')}
      <div class="sp-foot">${esc($('#app-version').textContent)} · <a href="https://github.com/jplassnibatt/minicrm/issues" target="_blank" rel="noopener noreferrer">Open an issue on GitHub</a></div>`;
  }
  function openSettings() {
    settingsBox.hidden = false;
    drawSettings();
    const gear = $('#hn-gear');
    if (gear) gear.setAttribute('aria-expanded', 'true');
    // on Activity and API nothing of this view has read the settings yet
    B.ensure().then(() => { prep(); drawSettings(); }).catch(fail);
  }
  function closeSettings() {
    if (!settingsOpen()) return;
    settingsBox.hidden = true;
    const gear = $('#hn-gear');
    if (gear) gear.setAttribute('aria-expanded', 'false');
  }
  settingsBox.addEventListener('change', ev => {
    if (ev.target.id === 'hn-arr') setArrThreshold(ev.target.value);
    if (ev.target.id === 'hn-demo') setDemo(ev.target.checked);
  });
  settingsBox.addEventListener('keydown', ev => { if (ev.key === 'Enter' && ev.target.id === 'hn-arr') ev.target.blur(); });
  // Leaving the view closes Settings.
  window.addEventListener('hashchange', () => setTimeout(() => { if (state.layout !== KEY) closeSettings(); }, 0));

  // ================================================================ events
  document.addEventListener('click', ev => {
    if (!here()) return;
    const t = ev.target;
    if (!t.closest('#hn-pop')) { const q = t.closest('[data-hn="quick"]'); if (!q) closePop(); }
    if (!t.closest('#hn-settings, [data-hn="settings"]')) closeSettings(); // a click anywhere else closes Settings
    const tk = t.closest('#content [data-tk]');
    if (tk) { if (tk.tagName !== 'INPUT' && tk.tagName !== 'SELECT') tkAction(tk.dataset.tk, tk).catch(fail); return; }
    const th = t.closest('#content [data-tks]');
    if (th) { const k = th.dataset.tks; tkUi.sort = { key: k, dir: tkUi.sort.key === k ? -tkUi.sort.dir : 1 }; return fillTasks(); }
    const el = t.closest('[data-hn]');
    if (!el || el.disabled) return;
    const v = el.dataset.v;
    switch (el.dataset.hn) {
      case 'acct': closePop(); return state.layout === KEY ? openAccount(Number(v)) : openDrawer(v);
      case 'quick': return quickClick(el);
      case 'pop-close': return closePop();
      case 'chip-go': return goChip(v);
      case 'bucket-go': ui.acc = freshAcc({ bucket: v }); return goPage('accounts');
      case 'flag-go': ui.acc = freshAcc({ flag: v }); return goPage('accounts');
      case 'quarter-go': ui.acc = freshAcc({ quarter: v }); return goPage('accounts');
      case 'm2m-go': ui.m2m = { q: '', tier: v, status: '', page: 1 }; return goPage('m2m');
      case 'flag-help': ui.guideOpen = 'faq-risk'; return goPage('guide');
      case 'chip': ui.acc.chip = v; ui.acc.page = 1; return drawAccTable();
      case 'clear': if (v === 'all') ui.acc = freshAcc(); else { ui.acc[v] = ''; ui.acc.page = 1; } return drawAccTable();
      case 'page':
        if (el.dataset.scope === 'acc') { ui.acc.page = Number(v); drawAccTable(); } else { ui.m2m.page = Number(v); drawM2mTable(); }
        return el.closest('.panel').scrollIntoView({ block: 'start' });
      case 'slack-done': return feedDone(Number(v));
      case 'pcdone': return callDone(Number(v));
      case 'copy': { const box = document.getElementById('hn-d-' + v); if (box) B.copy(box.value); return; }
      case 'copyprompt': { const e = byId.get(Number(v)); if (e) B.copy(adoptionPrompt(e), 'Copied. Paste it into your AI assistant.'); return; }
      case 'fu': return followupFromCall(Number(v), Number(el.dataset.i));
      case 'csg': return addCsgNote(Number(v), el);
      case 'settings': return settingsOpen() ? closeSettings() : openSettings();
      case 'mode': setThemeMode(v); return drawSettings();
      case 'accent': if (ACCENTS[v]) { accent = v; store('csm-hn-accent', v); applyAccent(); } return drawSettings();
      case 'arr-reset': return setArrThreshold(String(ARR_DEFAULT));
      case 'radar': return openRadar();
      // what the other views keep at the foot of the sidebar: the buttons are there, not shown
      case 'export': closeSettings(); return $('#export-btn').click();
      case 'import': closeSettings(); return $('#import-btn').click();
      case 'version': return $('#update-btn').click();
      case 'last-updates': return openLastUpdates();
      case 'profile': return B.openProfile(() => render());
      case 'update': return B.openUpdateRequest();
      case 'update-acct': {
        const a = panel && B.account(panel.id);
        // After an update from Salesforce the panel shows the new figures, unless something typed into it is not saved yet.
        if (a) B.openUpdateRequest(a, () => { if (panel && panel.id === a.id && !panelDirty()) openAccount(a.id); });
        return;
      }
      case 'full': return openFull();
      case 'cancel': return closeDrawer();
      case 'save': return saveAccount();
    }
  });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') { closePop(); closeSettings(); }
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey) && panel && boxShown() && !$('#modal').open) saveAccount();
  });
  $('#content').addEventListener('input', ev => {
    if (!here()) return;
    const t = ev.target;
    if (t.dataset.hnf === 'q') { ui.acc.q = t.value; ui.acc.page = 1; drawAccTable(); }
    if (t.dataset.hnm === 'q') { ui.m2m.q = t.value; ui.m2m.page = 1; drawM2mTable(); }
    if (t.id === 'hn-guide-q') filterGuide();
    if (t.id.startsWith('hn-d-')) ui.drafts[t.id.slice(5)] = t.value; // an edited draft survives a redraw
  });
  $('#content').addEventListener('change', ev => {
    if (!here()) return;
    const t = ev.target;
    if (t.dataset.hnf && t.dataset.hnf !== 'q') { ui.acc[t.dataset.hnf] = t.value; ui.acc.page = 1; drawAccTable(); }
    if (t.dataset.hnm && t.dataset.hnm !== 'q') { ui.m2m[t.dataset.hnm] = t.value; ui.m2m.page = 1; drawM2mTable(); }
    if (t.dataset.tk === 'due' || t.dataset.tk === 'status') tkChange(t).catch(err => { fail(err); fillTasks(); });
    if (t.id === 'hn-tk-from') tkUi.from = t.value;
    if (t.id === 'hn-tk-to') tkUi.to = t.value;
  });
  $('#content').addEventListener('submit', ev => {
    if (!here() || ev.target.id !== 'hn-tk-form') return;
    ev.preventDefault();
    tkAdd().catch(fail);
  });
  // <details> left open stay open when the page is drawn again (toggle does not bubble).
  $('#content').addEventListener('toggle', ev => {
    const d = ev.target;
    if (!here() || !d.dataset || !d.dataset.keep) return;
    if (d.open) ui.open.add(d.dataset.keep); else ui.open.delete(d.dataset.keep);
  }, true);
  $('#drawer').addEventListener('change', ev => {
    // a contact date on an account marked "Not contacted" makes it "Contacted"
    if (panel && ev.target.id === 'hn-lc' && ev.target.value && $('#hn-status').value === 'Not contacted') $('#hn-status').value = 'Contacted';
  });

  // ================================================================ the view
  const sub = () => (E.length || hidden ? `${plural(E.length, 'account')} · ${fmtDate(todayISO())}${hidden ? ` · ${plural(hidden, 'active account')} with no ARR not shown` : ''}` : '');
  // The number next to a page's name is amber when it asks for something: what is due
  // today, the tasks waiting, and the accounts while a filter is set.
  // For the Radar filter of Main view's Buckets page (app.js): the choices, and the ids of the
  // accounts that match one. The first choice is any signal; the others are one criterion each.
  const RADAR_ANY = 'On radar';
  window.HernanRadar = {
    options: () => [RADAR_ANY, ...RADAR_ROWS.map(r => r.label)],
    async ids(choice) {
      await B.ensure();
      prep();
      const row = RADAR_ROWS.find(r => r.label === choice), sig = row && Number(row.k.slice(1));
      return E.filter(e => (row ? e.signals.some(s => s.id === sig) : e.signals.length)).map(e => e.a.id);
    },
  };
  const amber = () => 'amber';
  const page = (key, title, icon, render, count, countClass) => ({ key, title, sub, icon, render, count, countClass });
  registerLayout(KEY, {
    label: 'Hernan view',
    // This view draws the heading and the foot of the sidebar itself (app.js, drawOwnChrome).
    chrome: { brand: brandHtml, foot: footHtml },
    pages: [
      page('today', 'Today', ICONS.today, renderToday, todayCount, amber),
      page('overview', 'Overview', ICONS.overview, renderOverview),
      page('accounts', 'Accounts', ICONS.accounts, renderAccounts, accCount, () => (accFilterItems().length ? 'amber' : '')),
      page('m2m', 'M2M · Convert', ICONS.convert, renderM2m, () => E.filter(e => e.a.isM2m).length),
      page('tasks', 'Tasks', ICONS.tasks, renderTasks, tasksCount, amber),
      page('guide', 'Guide', ICONS.guide, renderGuide),
    ],
  });
})();
