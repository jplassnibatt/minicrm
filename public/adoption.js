'use strict';
// The "Adoption & recommendations" block of the account panel in Main view (app.js): the
// account's usage figures, one card per open opportunity, a tab per active subdomain when
// the account has several ("bySub" in its usage figures), and what the AI recommended. The
// figures and the recommendations come with the account from the API; nothing is worked out
// or saved here, except a new line of the CSG notes of a renewal (addCsgNote).
window.Adoption = (() => {
  const B = window.Book;
  const { str, has, fmtDate, fmtMoneyFull, ewsCell, recsOf, REC_GROUPS } = window.Radar;
  const na = '-';
  const fmtDur = sec => (!has(sec) ? '-' : sec < 90 ? `${Math.round(sec)} s` : sec < 5400 ? `${Math.round(sec / 60)} min` : `${(sec / 3600).toFixed(1)} h`);
  const AD_KEYS = ['plan', 'users', 'users30', 'contracted', 'deployedPct', 'recv', 'notRecv', 'services', 'unused', 'schedules', 'usedSched', 'integN', 'mobile', 'sso',
    'atta', 'attr', 'incMonth', 'inc3m', 'incAvg3m', 'evEnt', 'evPct', 'readOnly'];
  // Usage figures with every key present: null is "not known".
  function adoptionOf(src) {
    if (!src || typeof src !== 'object') return null;
    const ad = {};
    AD_KEYS.forEach(k => { ad[k] = src[k] ?? null; });
    ad.plans = Array.isArray(src.plans) ? src.plans : [];
    ad.integ = Array.isArray(src.integ) ? src.integ : [];
    return ad;
  }
  // A request for the AI to fill in one account's recommendations.
  const prompt = name => `Update ${name} in MiniCRM and fill in its recommendations: the plan in words, and up to 3 items each for adoption (included in their plan), to verify with the customer, and expansion (not in their plan, for the AE). Each item needs a title, the evidence and a question to ask.`;
  const num = n => Math.round(n).toLocaleString('en-US');
  const box = (k, v, sub) => `<div><div class="k">${k}</div><div class="v">${esc(v)}</div><div class="s">${esc(sub) || '&nbsp;'}</div></div>`;
  // The Incidents box. With incAvg3m (by calendar month, sent by the AI from Snowflake) it
  // shows the month so far and the average a month of the three calendar months before it;
  // only the account as a whole has it (`byMonth`). Otherwise Salesforce's figures.
  const incidentsBox = (ad, byMonth) => (byMonth && ad.incAvg3m !== null
    ? box('Incidents', ad.incMonth === null ? na : num(ad.incMonth), `this month so far · avg ${num(ad.incAvg3m)}/mo, prev 3 months`)
    : box('Incidents', ad.incMonth ?? na, ad.inc3m !== null ? `this month · ${ad.inc3m} in prev 3 months` : ''));
  function grid(ad, byMonth) {
    if (!ad) return '<div class="hn-ctx-note muted">No usage data for this account.</div>';
    const act = (ad.recv || 0) + (ad.notRecv || 0);
    return `<div class="hn-ad-grid">${[
      box('Users', ad.users ?? na, ad.contracted ? `of ${ad.contracted} contracted${ad.deployedPct !== null ? ` · ${ad.deployedPct}%` : ''}` : ''),
      box('Paged users (90d)', act ? `${ad.recv ?? 0}` : na, act ? `of ${act} active users` : ''),
      box('Services', ad.services ?? na, ad.unused !== null ? `${ad.unused} unused` : ''),
      box('Schedules', ad.schedules ?? na, ad.usedSched !== null ? `${ad.usedSched} in use` : ''),
      box('Ack time (30d)', fmtDur(ad.atta), `resolve ${fmtDur(ad.attr)}`),
      incidentsBox(ad, byMonth),
      box('AIOps add-on', !has(ad.evEnt) ? na : ad.evEnt > 0 ? 'Yes' : 'No', ad.evEnt > 0 && ad.evPct !== null ? `${Math.round(ad.evPct)}% of events used` : ''),
      box('Integrations', ad.integN || na, ad.integ.slice(0, 3).join(', ')),
      box('Mobile · SSO', `${ad.mobile ?? na} · ${!has(ad.sso) ? na : ad.sso ? 'on' : 'off'}`, 'mobile apps · single sign-on'),
    ].join('')}</div>`;
  }
  const subKey = s => str(s).toLowerCase().replace(/\.pagerduty\.com$/, '');
  const amt = n => (!has(n) ? na : n < 0 ? '−' + fmtMoneyFull(-n) : fmtMoneyFull(n));
  const line = (k, t) => (str(t) ? `<div class="k">${k}</div><div class="t">${esc(t)}</div>` : '');
  const oppCard = withSub => o => {
    const url = B.sfUrl('Opportunity', o.sfId);
    return `<div class="hn-ctx-note hn-opp"><div>${url ? B.ext(esc(o.name || 'Opportunity') + ' ↗', url, 'Open in Salesforce') : `<b>${esc(o.name || 'Opportunity')}</b>`}${withSub && o.subdomain ? ` <span class="muted">· ${esc(o.subdomain)}</span>` : ''}</div>
      <div class="s">${[o.type, o.stage, o.termEnd ? 'term end ' + fmtDate(o.termEnd) : '', o.termType, has(o.autorenew) ? `auto-renew ${o.autorenew ? 'yes' : 'no'}` : '', o.renewalStatus ? 'status ' + o.renewalStatus : ''].filter(Boolean).map(esc).join(' · ')}</div>
      <div class="s">Renewal amount ${amt(o.renewalAmount)} · risk: most likely ${amt(o.riskMostLikely)}, best ${amt(o.riskBest)}, worst ${amt(o.riskWorst)}</div>
      ${line('Next step', o.nextStep)}${line('Current status', o.currentStatus)}
      <div class="k">CSG notes</div><div class="t">${str(o.csgNotes) ? esc(o.csgNotes) : '<span class="muted">No notes yet</span>'}</div>
      <div class="csg-add"><textarea rows="2" data-csg-text="${o.id}" placeholder="New CSG note: goes on top of the notes above, with today's date and your initials, and is written to Salesforce"></textarea>
        <button type="button" class="hn-qa" data-csg-add="${o.id}">Add to CSG notes</button></div></div>`;
  };
  const oppsHtml = (list, withSub) => (list.length ? `<div class="hn-rec-h">Open opportunities (${list.length})</div>${list.map(oppCard(withSub)).join('')}` : '');

  // The block for an account as the API sends it. It is open when the panel opens; the tabs
  // are switched by app.js (data-sub-tab, data-sub-panel), which also handles the button.
  function html(row) {
    const src = row.adoption && typeof row.adoption === 'object' ? row.adoption : null;
    const ad = adoptionOf(src), recs = recsOf(row.recommendations), opps = row.opportunities || [];
    const subs = src && Array.isArray(src.bySub) && src.bySub.length > 1 ? src.bySub : [];
    const tabs = subs.length ? `<div class="hn-ctx-note"><div class="seg hn-subtabs" role="group" aria-label="Subdomain">${['All', ...subs.map(s => s.sub || 'No name')].map((n, i) => `<button type="button" data-sub-tab="${i}" class="${i ? '' : 'active'}" aria-pressed="${!i}">${esc(n)}</button>`).join('')}</div></div>` : '';
    const subPanels = subs.map((s, i) => `<div data-sub-panel="${i + 1}" hidden>
      <div class="hn-ctx-note">ARR <b>${amt(s.arr)}</b> · Plan <b>${esc(s.plan || na)}</b> · EWS ${ewsCell({ ews: s.ews ?? null, subdomain: s.sub })}</div>
      ${grid(adoptionOf(s), false)}${oppsHtml(opps.filter(o => subKey(o.subdomain) && subKey(o.subdomain) === subKey(s.sub)), false) || '<div class="hn-ctx-note muted">No open opportunity names this subdomain.</div>'}</div>`).join('');
    const group = ([type, title]) => {
      const l = recs ? recs[type] : [];
      return l.length ? `<div class="hn-rec-h">${title}</div><ul>${l.map(r => `<li><b>${esc(r.title)}</b>${r.evidence ? ` <span class="muted">· ${esc(r.evidence)}</span>` : ''}${r.ask ? `<div class="ask">Ask: ${esc(r.ask)}</div>` : ''}</li>`).join('')}</ul>` : '';
    };
    const planLine = `Plan: ${recs && recs.plan ? `<b>${esc(recs.plan)}</b>` : '<span class="muted">not filled in yet</span>'}${ad && ad.plans.length > 1 ? ` <span class="muted">· mixed plans across subdomains: ${esc(ad.plans.join(', '))}</span>` : ''}`;
    const lists = REC_GROUPS.map(group).join('');
    const status = !recs ? 'Recommendations are not filled in yet. Ask the AI to update this account.'
      : `${lists ? '' : 'The AI found nothing to recommend. '}Filled in by the AI${recs.asOf ? ' on ' + fmtDate(recs.asOf) : ''}.`;
    return `<details class="hn-ctx hn-adopt" open><summary>Adoption &amp; recommendations${subs.length ? ` <span class="muted">· ${subs.length} subdomains</span>` : ''}${opps.length ? ` <span class="muted">· ${opps.length} open ${opps.length === 1 ? 'opportunity' : 'opportunities'}</span>` : ''}</summary>
      ${tabs}<div data-sub-panel="0"><div class="hn-ctx-note">${planLine}</div>${grid(ad, true)}${oppsHtml(opps, true)}</div>${subPanels}
      ${lists}
      <div class="hn-ctx-note muted">${status}</div>
      <div class="hn-ctx-note"><button type="button" class="hn-qa" id="adopt-copy">Copy a request for the AI to fill this in</button></div></details>`;
  }
  // Puts a new entry on top of the CSG notes of a renewal, the old notes kept below it, in
  // Salesforce's own form ("2026/12/18 - FR: text"). Like any edit of an opportunity made by a
  // person, MiniCRM writes it to Salesforce through sf first. If Salesforce holds newer notes
  // than MiniCRM did (409), the entry goes on top of those instead. Answers the account.
  async function addCsgNote(accountId, oppId, text) {
    const entry = `${B.today().replace(/-/g, '/')} - ${B.initials()}: ${text}`;
    const onTop = notes => { const rest = str(notes).replace(/\r\n?/g, '\n'); return rest ? entry + '\n' + rest : entry; };
    const cur = (await api('/accounts/' + accountId)).opportunities.find(o => String(o.id) === String(oppId));
    if (!cur) throw new Error('That renewal is no longer open.');
    let o;
    try {
      o = await api('/opportunities/' + oppId, { method: 'PATCH', body: { csgNotes: onTop(cur.csgNotes) } });
    } catch (err) {
      const sf = err.status === 409 && err.data && err.data.conflict ? err.data.current : null;
      if (!sf || !('csgNotes' in sf)) throw err;
      o = await api(`/opportunities/${oppId}?force=1`, { method: 'PATCH', body: { csgNotes: onTop(sf.csgNotes) } });
    }
    if (o.sfSync && o.sfSync.message) toast(o.sfSync.message, o.sfSync.status === 'failed');
    return api('/accounts/' + accountId);
  }
  return { html, addCsgNote, copy: row => B.copy(prompt(row.name), 'Copied. Paste it into your AI assistant.') };
})();
