'use strict';
// Radar: which accounts need attention today, and why. It reads the book the way Main view's
// Today page (today.js) and Radar page (app.js) need it: one view model per active account
// with ARR, with its bucket (SAVE, GROW, TRIAGE, SCALE), renewal flag, last contact, radar
// signals and priority, and the tasks, mail, Slack messages, meetings and calls of the feed.
// The radar criteria and the ARR threshold are the CSM's own, kept in the settings; their
// two boxes are here too (the left menu of Main view opens them, main.js).
// MiniCRM works all of this out in the browser: nothing here is stored or sent to the API.
window.Radar = (() => {
  const B = window.Book;
  const { daysBetween, maxDate } = B;

  // ---------------------------------------------------------------- constants
  const UPCOMING_DAYS = 120;
  const RISK_ABS = 15000, RISK_PCT = 0.20; // forecast risk: Worst Case loss of $15K or more, or 20% or more of the renewal
  const RISK_FLAGS = ['Confirmed Churn', 'Confirmed Downgrade', 'At Risk', 'Watch'];
  const ARR_RISK_FLAGS = ['Confirmed Churn', 'Confirmed Downgrade', 'At Risk'];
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
  // Dates, quarters and money as Today and the adoption block write them: "Nov 26, 2026",
  // "Nov 26, 00:33", "Q4 FY27", "$12.5K". A time from another year says which.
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
  function fmtMoney(n) {
    if (!has(n) || isNaN(n)) return '-';
    const a = Math.abs(n), sign = n < 0 ? '-' : '';
    if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
    if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(a >= 1e5 ? 0 : 1)}K`;
    return `${sign}$${Math.round(a)}`;
  }
  const fmtMoneyFull = n => (!has(n) || isNaN(n) ? '-' : '$' + Math.round(n).toLocaleString('en-US'));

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

  // ---------------------------------------------------------------- the radar signals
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

  // ---------------------------------------------------------------- the book, as Today and Radar see it
  // accounts: active accounts with ARR above zero, in the shape the rules above expect.
  // E: one view model per account (see enrich). The rest is what an update loaded into the
  // tasks and the feed. prep() fills it in again and answers it; the object stays the same.
  const book = {
    accounts: [], hidden: 0, E: [], byId: new Map(),
    activity: { synced: null, tasks: [], tasksOther: 0, waiting: [], waitingChecked: false },
    slack: { checked: false, items: [] },
    meetings: { synced: null, upcoming: [], calls: [] },
  };

  // One account as the rules expect it. ARR is the account's ARR, the same number as on the
  // account tables; the renewal fields come from the renewal its term end follows.
  function adapt(row) {
    const p = B.primaryRenewal(row) || {}, g = row.engagement || {};
    const span = (l, f, n) => (day(l) ? { l: day(l), f: day(f), n: typeof n === 'number' ? n : null } : null);
    return deriveAccount({
      id: row.id, sfId: row.sfId || '', name: row.name, arr: row.arr ?? 0, subdomain: row.subdomain || '', ews: row.ews ?? null,
      termEnd: row.termEnd || null, autoRenew: row.autorenew, renewalStatus: row.renewalStatus || '', renewalAmount: p.renewalAmount ?? null,
      riskML: p.riskMostLikely ?? null, riskWorst: p.riskWorst ?? null, nextStep: p.nextStep || '', nextStepDate: p.nextStepDate || null,
      currentStatus: p.currentStatus || '', currentStatusDate: p.currentStatusDate || null, csgNotes: p.csgNotes || '', oppId: p.sfId || '', oppRowId: p.id ?? null,
      teamTouch: day(row.lastGong), youTouch: day(row.lastGongMine),
      // emails you sent (eo), emails the customer sent you (ei), calls and meetings you joined (mt): last, first, count
      ac: { eo: span(g.emailOutLast, g.emailOutFirst, g.emailOutCount), ei: span(g.emailInLast, g.emailInFirst, g.emailInCount), mt: span(g.callLast, g.callFirst, g.callCount) },
      // what the CSM tracks by hand
      t: { status: row.contactStatus || 'Not contacted', lastContact: row.lastContact || null, lastChannel: row.lastChannel || '', nextFollowup: row.nextFollowup || null,
        followupNote: row.followupNote || '', replyDismissed: row.replyDismissed || null },
      recs: row.recommendations && typeof row.recommendations === 'object' ? row.recommendations : null,
    });
  }
  // The view model of every account.
  function enrich() {
    const today = todayISO(), activity = book.activity;
    return book.accounts.map(a => {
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
      const lc = maxDate(manual, a.youTouch, ac.eo && ac.eo.l, ac.mt && ac.mt.l); // your last contact, logged here or found by an update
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
      // Priority: urgency first (a live radar signal), importance second (SAVE). P1 SAVE+radar, P2 other+radar, P3 SAVE calm, P4 rest.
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
    book.accounts = active.map(adapt).filter(a => a.arr > 0);
    book.hidden = active.length - book.accounts.length;
    const ids = new Set(book.accounts.map(a => a.id)), feed = kind => d.feed.filter(i => i.kind === kind);
    // Open Salesforce tasks, soonest first; one without a due date sorts last.
    const open = d.tasks.filter(t => t.salesforce && !t.closed && t.state !== 'discarded');
    const tasks = open.filter(t => ids.has(t.accountId))
      .map(t => ({ id: B.sfTaskId(t), rowId: t.id, acct: t.accountId, name: t.accountName, subj: t.title, due: t.due || '2999-12-31' }))
      .sort((x, y) => (x.due < y.due ? -1 : x.due > y.due ? 1 : 0));
    book.activity = {
      synced: d.synced.tasks || null, tasks, tasksOther: open.length - tasks.length,
      waiting: feed('waiting').filter(i => i.accountId != null && i.startsAt).map(i => ({ id: i.id, acct: i.accountId, d: B.dayOf(i.startsAt), subj: i.title, from: i.who, url: i.url })),
      waitingChecked: d.synced.waiting != null,
    };
    book.slack = {
      checked: d.synced.slack != null,
      items: feed('slack').filter(i => !i.doneAt).map(i => ({ id: i.id, kind: (i.extra || {}).kind, day: B.dayOf(i.startsAt), ch: i.channel, who: i.who, url: i.url, text: i.body }))
        .sort((x, y) => ((x.day || '') < (y.day || '') ? 1 : -1)),
    };
    book.meetings = {
      synced: d.synced.meeting || null,
      upcoming: feed('meeting').filter(i => i.startsAt).map(i => ({ id: i.id, acct: i.accountId, name: i.accountName, subj: i.title, start: i.startsAt, end: i.endsAt, url: i.url }))
        .sort((x, y) => (x.start < y.start ? -1 : 1)),
      // newest first, so the first call of an account is its last one
      calls: feed('call').filter(i => i.startsAt).map(i => ({ id: i.id, acct: i.accountId, title: i.title, start: i.startsAt, url: i.url, brief: i.body,
        steps: Array.isArray((i.extra || {}).steps) ? i.extra.steps.filter(x => typeof x === 'string') : [], logged: !!(i.extra || {}).logged, done: !!i.doneAt }))
        .sort((x, y) => (x.start < y.start ? 1 : -1)),
    };
    book.E = enrich();
    book.byId = new Map(book.E.map(e => [e.a.id, e]));
    return book;
  }
  // Soonest renewal first inside a priority, then the largest ARR.
  function sortPriority(x, y) {
    if (x.pri !== y.pri) return x.pri - y.pri;
    const dx = x.dtr === null || x.a.isM2m ? Infinity : x.dtr, dy = y.dtr === null || y.a.isM2m ? Infinity : y.dtr;
    if (dx !== dy) return dx - dy;
    return y.a.arr - x.a.arr;
  }

  // ---------------------------------------------------------------- cells
  const REC_GROUPS = [['adopt', 'Adoption · included in their plan'], ['verify', 'To verify with the customer'], ['expand', 'Expansion · not in their plan (for the AE)']];
  // What the AI wrote for an account (its "recommendations" field): the plan in words, why it
  // needs attention, and up to three items per group. Nothing in it is worked out here.
  function recsOf(r) {
    if (!r || typeof r !== 'object') return null;
    const out = { plan: typeof r.plan === 'string' ? r.plan : '', why: typeof r.why === 'string' ? r.why : '', asOf: day(r.asOf) };
    REC_GROUPS.forEach(([k]) => { out[k] = (Array.isArray(r[k]) ? r[k] : []).filter(x => x && x.title).slice(0, 3); });
    return out;
  }
  const sigTag = s => `<span class="hn-sig ${s.cls}">${esc(s.label)}</span>`;
  // The Why cell: the first `n` signals (all of them without `n`), then the reason the AI wrote, when there is one.
  const whyCell = (e, n) => {
    const r = recsOf(e.a.recs);
    return e.signals.slice(0, n).map(sigTag).join('') + (r && r.why ? `<div class="hn-why" title="Written by the AI">AI${r.asOf ? ' · ' + fmtDate(r.asOf) : ''} · ${esc(r.why)}</div>` : '');
  };
  // An EWS score in the colour of its band; `a` needs `ews` and may name its `subdomain`.
  function ewsCell(a) {
    if (!has(a.ews)) return '<span class="muted" title="No EWS on this account">-</span>';
    const v = Math.round(a.ews), band = EWS_BAND(a.ews);
    return `<span class="hn-ews ${band.toLowerCase()}" title="EWS ${v} · ${band}${a.subdomain ? ' · ' + esc(a.subdomain) : ''}">${v}</span>`;
  }

  // ---------------------------------------------------------------- settings: the ARR line of the buckets and the radar criteria
  function parseArr(text) {
    const raw = str(text).toLowerCase().replace(/[$,\s]/g, ''), m = raw.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
    const v = m ? parseFloat(m[1]) * (m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1) : NaN;
    return v > 0 && isFinite(v) ? Math.round(v) : null;
  }
  // Saves the ARR threshold; false when the text is not an amount. The default is not
  // stored, so a later change of it reaches everyone who kept it.
  async function setArr(text) {
    const v = parseArr(text);
    if (v === null) { toast('Enter an ARR amount, for example 80000 or 80K.', true); return false; }
    if (v !== ARR_BIG) {
      try {
        await B.saveSettings({ arrThreshold: v === ARR_DEFAULT ? null : v });
        await render();
        toast(`ARR threshold set to ${fmtMoneyFull(v)}. Buckets updated.`);
      } catch (err) { fail(err); }
    }
    prep(); // whichever page is on screen, the threshold in use is the one just saved
    return true;
  }
  const RADAR_ROWS = [
    { k: 's1', label: 'Low EWS and renewing soon', desc: 'EWS under 45, renews within [renew] days, nobody has touched it in more than [touch] days', f: { renew: 'renewal within (days)', touch: 'no touch for (days)' } },
    { k: 's2', label: 'SAVE account never contacted by you', desc: 'Bucket SAVE, no contact from you, renews within [renew] days', f: { renew: 'renewal within (days)' } },
    { k: 's3', label: 'Watch or At Risk without a follow-up', desc: 'Renewal flag Watch or At Risk and no follow-up date set', f: {} },
    { k: 's4', label: 'High month-to-month, no touch', desc: 'M2M with ARR of $25K or more and no touch for more than [touch] days', f: { touch: 'no touch for (days)' } },
    { k: 's7', label: 'Stale renewal notes', desc: 'Next Step or Current Status older than 30 days on a renewal within 120 days, when the account is at risk or renews within [renew] days', f: { renew: 'renews within (days)' } },
    { k: 's6', label: 'No touch for a long time', desc: 'No touch from anyone in more than [days] days', f: { days: 'no touch for (days)' } },
    { k: 's5', label: 'Past its contact threshold (catch-all)', desc: 'When no other criterion applies, the account has gone longer than its threshold without a touch', f: { save: 'SAVE / At Risk (days)', grow: 'GROW / Watch (days)', other: 'TRIAGE / SCALE / M2M (days)' } },
  ];
  const radarRowsHtml = R => RADAR_ROWS.map(r => `<div class="hn-rc">
    <label class="hn-rc-head"><input type="checkbox" class="hn-rc-check" data-rk="${r.k}" data-rf="on"${R[r.k].on ? ' checked' : ''}><span>${esc(r.label)}</span></label>
    <div class="hn-rc-desc">${esc(r.desc.replace(/\[(\w+)\]/g, (m, f) => R[r.k][f]))}</div>
    ${Object.keys(r.f).length ? `<div class="hn-rc-fields">${Object.keys(r.f).map(f => `<label>${esc(r.f[f])}<input type="number" min="1" max="1000" step="1" data-rk="${r.k}" data-rf="${f}" value="${R[r.k][f]}"></label>`).join('')}</div>` : ''}</div>`).join('');
  // The box of the radar criteria, in the small dialog (book.js).
  function openCriteria() {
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

  return {
    // For Today (today.js) and the adoption block (adoption.js): the book and the pieces they draw with.
    book, prep, sortPriority, effectiveStatus, worstLoss, recsOf, REC_GROUPS, whyCell, ewsCell,
    str, has, day, fmtDate, fmtStamp, fmtMoney, fmtMoneyFull,
    // For the Radar page (app.js): the criteria by name, how many accounts are on radar (0
    // until the book has been read), and the ids of the accounts that meet one criterion, or
    // any of them for `any`, in the order of the radar list: priority, then most signals,
    // then largest ARR.
    any: 'On radar',
    options: () => RADAR_ROWS.map(r => r.label),
    count: () => book.E.filter(e => e.signals.length).length,
    async ids(choice) {
      await B.ensure();
      prep();
      const row = RADAR_ROWS.find(r => r.label === choice), sig = row && Number(row.k.slice(1));
      return book.E.filter(e => (row ? e.signals.some(s => s.id === sig) : e.signals.length))
        .sort((x, y) => (x.pri - y.pri) || (y.signals.length - x.signals.length) || (y.a.arr - x.a.arr)).map(e => e.a.id);
    },
    // The Why cell of one account, for the account tables (after ids() or ready()).
    async ready() { await B.ensure(); prep(); },
    why(id) { const e = book.byId.get(id); return e ? whyCell(e) : ''; },
    // For the left menu (main.js): the radar criteria box, and the ARR threshold.
    async criteria() { await B.ensure(); prep(); openCriteria(); },
    async arr() { await B.ensure(); prep(); return { value: ARR_BIG, def: ARR_DEFAULT, ews: EWS_LOW }; },
    setArr,
  };
})();
