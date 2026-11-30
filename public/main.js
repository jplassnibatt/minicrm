'use strict';
// Main view: Felipe's pages, with the Today page of Hernan view and the My tasks page of
// Haroldo view between them. Nothing is drawn here: each page is still drawn by the file it
// comes from (app.js, hernan.js, haroldo.js), which knows it may be on screen in this view.
// The look is Felipe's (the Main view part of styles.css), and the chart of ARR by fiscal
// quarter above the account tables is in app.js, next to the tables it filters.
(() => {
  const from = (layout, key) => LAYOUTS[layout].pages.find(p => p.key === key);
  const today = from('hernan', 'today'), tasks = from('haroldo', 'tasks');
  registerLayout('main', {
    label: 'Main view',
    pages: [
      { key: 'today', title: 'Today', sub: 'What needs you today: meetings, calls to write up, replies, follow-ups and Salesforce tasks.',
        icon: today.icon, render: today.render, count: today.count, actions: updateAction },
      // An account table like Felipe's (app.js), of the accounts Hernan view puts on radar.
      { key: 'radar', title: 'Radar', sub: 'Active accounts that meet a radar criterion, the most urgent first, with why each one is here.',
        icon: ICONS.activity, render: () => renderAccountsView(), search: true, mine: true, actions: updateAction, count: () => HernanRadar.count(), countClass: () => 'amber' },
      from('felipe', 'book'), from('felipe', 'buckets'), from('felipe', 'noar'),
      { key: 'tasks', title: 'My tasks', sub: 'Your open Salesforce tasks by status. A change of status or comments is saved to Salesforce.',
        icon: tasks.icon, render: tasks.render, count: tasks.count, actions: updateAction },
      from('felipe', 'notes'),
    ],
  });
  // Today: a click anywhere on a row that names an account opens the account, as on the account
  // tables. The row's own buttons and links keep their action; the name button is Hernan's.
  $('#content').addEventListener('click', e => {
    if (state.layout !== 'main' || state.view !== 'today' || e.target.closest('a, button, input, select, textarea, summary')) return;
    const row = e.target.closest('.hn-row, .hn tbody tr'), name = row && row.querySelector('[data-hn="acct"]');
    if (name) openDrawer(name.dataset.v);
  });
  // Under the pages in the left menu: About you, and the two settings of Hernan view's Today
  // and Radar page (radar criteria, ARR threshold). The boxes are Hernan view's own.
  const MENU = [
    ['profile', 'About you', '<circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/>'],
    ['criteria', 'Radar criteria', ICONS.activity],
    ['arr', 'ARR threshold', '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'],
  ];
  LAYOUTS.main.navExtra = () => {
    const unset = Book.data && Book.data.settings && !Book.data.settings.csmName;
    return '<div class="nav-sep" role="separator"></div>' + MENU.map(([k, label, icon]) =>
      `<button type="button" data-main-menu="${k}"><svg viewBox="0 0 24 24">${icon}</svg>${label}<span class="nav-count${k === 'profile' && unset ? ' amber' : ''}">${k === 'profile' && unset ? 'Not set' : ''}</span></button>`).join('');
  };
  const arrBox = async () => {
    const { value, def, ews } = await HernanRadar.arr(), money = n => '$' + n.toLocaleString('en-US');
    Book.openModal(`${Book.modalHead('ARR threshold', `The ARR line between large accounts (SAVE, GROW) and small ones (TRIAGE, SCALE) in Today and Radar. EWS under ${ews} marks SAVE and TRIAGE.`)}
      <form id="arr-form" novalidate>
        <label class="field"><span>ARR <small class="muted">(for example 80000 or 80K; ${money(def)} is the default)</small></span><input id="arr-v" type="text" inputmode="numeric" autocomplete="off" value="${value.toLocaleString('en-US')}"></label>
        <div class="modal-foot">${value !== def ? '<button class="btn secondary" type="button" id="arr-reset">Reset to default</button>' : ''}
          <button class="btn secondary" type="button" data-modal-close>Cancel</button><button class="btn" type="submit">Save</button></div>
      </form>`, m => {
      const save = async text => { if (await HernanRadar.setArr(text)) Book.closeModal(); };
      m.querySelector('#arr-form').addEventListener('submit', e => { e.preventDefault(); save(m.querySelector('#arr-v').value); });
      const reset = m.querySelector('#arr-reset');
      if (reset) reset.addEventListener('click', () => save(String(def)));
      m.querySelector('#arr-v').focus();
    });
  };
  $('#nav').addEventListener('click', e => {
    const b = e.target.closest('[data-main-menu]');
    if (!b || state.layout !== 'main') return;
    const k = b.dataset.mainMenu;
    if (k === 'profile') Book.openProfile(() => { renderNav(); render(); });
    else if (k === 'criteria') HernanRadar.criteria().catch(fail);
    else arrBox().catch(fail);
  });
  // First in the View list, and so the view MiniCRM opens with the first time (route in app.js).
  layoutKeys.unshift(layoutKeys.pop());
})();
