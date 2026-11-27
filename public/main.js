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
  // First in the View list, and so the view MiniCRM opens with the first time (route in app.js).
  layoutKeys.unshift(layoutKeys.pop());
})();
