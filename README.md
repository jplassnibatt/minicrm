# MiniCRM

MiniCRM is a small app for working your book of business. It runs on your own computer and opens in your web browser. It sorts your accounts into priority groups ("buckets") by renewal date, ARR and AutoRenew, and lets you keep a risk flag, a cadence, notes and contract updates on each account.

The same accounts can be looked at in several ways, called [views](#views): three built-in ones and any number you make yourself.

Your data stays on your computer. The one exception is what you choose to save to Salesforce: MTM comments, and edits to a renewal or to a Salesforce task (see [Saving to Salesforce](#saving-to-salesforce)).

## Get it and start it
### OPTION 1: Create a macOS app bundle (.app)

If you'd rather double-click a normal Mac app icon instead of running from
Terminal, you can package the binary into a `.app` bundle:

Download this repository, open Terminal in the repository folder and run
the following commands:

```sh
./make-mac-app.sh              # Apple Silicon (default), version 1.0.0
./make-mac-app.sh amd64        # Intel Mac
./make-mac-app.sh arm64 1.0.0  # Custom architecture and version
```

This creates `MiniCRM.app`. Double-click it, then open
<http://127.0.0.1:4300> in your browser.


### OPTION 2: Download a pre-compiled binary
Download the file for your computer from the [latest release](https://github.com/jplassnibatt/minicrm/releases/latest):

| Your computer | File to download |
| --- | --- |
| Mac with an Apple chip (M1, M2, M3…) | `minicrm-darwin-arm64` |
| Mac with an Intel processor | `minicrm-darwin-amd64` |

**Give it a home.** Make a folder called `MiniCRM` in your home folder and move the downloaded file into it. On a Mac, MiniCRM keeps your data in `~/Library/Application Support/minicrm/` (the standard macOS location for app data).

**Start it (Mac).** Open the Terminal app and run these three lines, one at a time:

```bash
cd ~/MiniCRM
chmod +x minicrm-darwin-arm64                       # use your file name if it differs
xattr -d com.apple.quarantine minicrm-darwin-arm64  # remove the quarantine flag
./minicrm-darwin-arm64                              # run the app
```

You only need the `chmod` and `xattr` lines the first time. When it is running, Terminal shows a line that starts with `MiniCRM … running at http://127.0.0.1:4300`.

**Open it.** In your browser, go to <http://127.0.0.1:4300>. Bookmark it.

**Keep the Terminal window open** while you use MiniCRM. Closing it stops the app. To stop it on purpose, click that window and press `Ctrl` + `C`. Your data is saved as you go, so stopping loses nothing.

### macOS: first launch warning

If  `xattr -d com.apple.quarantine minicrm-darwin-arm64` is not run, Mac may say the file can't be opened or is from an unidentified developer (files downloaded from the internet). Open **System Settings → Privacy & Security**, scroll down to the message about `minicrm-darwin-arm64`, click **Open Anyway**, and start it again.

## The first time you open it

A new MiniCRM is empty: no accounts and no buckets of your own.

1. **Add the buckets.** On the **Buckets** page, click **Add the standard six**. This adds the usual priority groups (see [Buckets](#buckets)). You can change them later.
2. **Bring in your accounts.** There is no "new account" button. Accounts arrive in one of two ways:
   - **From a file.** Ask a teammate for their export file, then click **Import data** at the bottom of the left menu and pick it. See [Back up, move or share your data](#back-up-move-or-share-your-data).
   - **Through AI or a script.** If your team has set that up, it adds your accounts from Salesforce for you. See [Updating your data](#updating-your-data) and the [technical reference](#technical-reference).

   Once an account is here with its Salesforce link, **Update data** refreshes it straight from Salesforce, with no AI.
3. **Pick a view.** The **View** list at the top of the left menu switches between the [views](#views). MiniCRM remembers the one you used last.

## Finding your way around

The **View** list at the top of the left menu chooses the view; the pages of that view are listed under it. Every view ends with the same two pages, **Activity** and **API**. The first time, MiniCRM opens with **Main view**; after that it opens with the view you used last. This section and the next two describe **Felipe view**, whose pages Main view shows too; every view is under [Views](#views).

In Felipe view the menu has six pages:

| Page | What it shows |
| --- | --- |
| **Buckets** | Your active accounts sorted into priority groups |
| **Book of business** | Every account, including inactive ones |
| **No autorenew** | Active accounts with AutoRenew off that renew in under 90 days |
| **Notes log** | Every note you have saved, newest first |
| **Activity** | A history of every change made in the app |
| **API** | For scripts and tools. You can ignore it |

On the account pages:

- **Search** (top right) finds accounts by name, account owner or renewal manager.
- **Filters** narrow the list by Account Owner, Renewal manager, AutoRenew, Fiscal quarter and Risk flag.
- **Active / Inactive / All** switches which accounts are listed.
- **Column headings** sort the list when you click them.
- **Click an account** to open its panel on the right.
- **Update data** (top right) refreshes the accounts from Salesforce. See [Updating your data](#updating-your-data).

**Days to renewal** are always counted from today, so the numbers and buckets move forward on their own each day.

**Fiscal quarters** start in February: Q1 is Feb–Apr, Q2 May–Jul, Q3 Aug–Oct, Q4 Nov–Jan.

**Inactive** means one of three things: the account has $0 ARR and no renewal due in the next 30 days, you marked it Churned or New CSM, or it was dropped by a data load. Inactive accounts are hidden from Buckets. Find them under **Book of business → Inactive**.

## Working an account

Click an account to open its panel. It has four parts.

### Account details

Shows ARR, term end, AutoRenew, renewal status, account owner, renewal manager, Slack channel, EWS, last email and last Gong. Names shown in green with an underline are links: the account name opens Salesforce, people open Slack.

These values cannot be edited here. They are filled in by an update: **Update data** reads them from Salesforce, and your AI assistant writes the rest (see [Updating your data](#updating-your-data)). When one is wrong, correct it at its source and update again.

### What you can edit

| What | Where | Where it is kept |
| --- | --- | --- |
| Risk flag, cadence, notes | The account panel | MiniCRM only |
| Contact status, last contact, channel, follow-up date and task | Hernan view | MiniCRM only |
| Contract outcome (Renewed, Churned, New CSM) | The API only (`PUT /api/accounts/:id/contract`); the account panel no longer has a form for it | MiniCRM only |
| A new line of a renewal's CSG notes | The account panel, **Adoption & recommendations**, **Add to CSG notes** | Salesforce first, then MiniCRM |
| MTM comments | The account panel | MiniCRM, and Salesforce |
| A renewal's risk amounts, renewal status, CSG notes, next step and current status | Haroldo view, **Edit** | Salesforce first, then MiniCRM |
| A Salesforce task's status and comments | Haroldo view, **My tasks** | Salesforce first, then MiniCRM |
| Suggested tasks (accept, discard) and your own tasks | Hernan view, **Tasks** | MiniCRM only |

Everything else is filled in by an update and is read-only on every page: the account's name, links, owner, renewal manager, ARR, term end, AutoRenew, renewal status, Slack channel, details, EWS, the dates of the last email and call, plan and usage, the other fields of a renewal and of a Salesforce task, meetings, calls and the messages waiting for your reply. The API applies the same rule to a request that does not come from the AI (see [Calling the API](#calling-the-api)).

### Tracking

- **Current risk:** At risk, Not at risk, or Not set.
- **Cadence:** how often you meet the account.
- **Details:** standing information about the account, written by your AI assistant when it updates the account. Web addresses in it become clickable. It cannot be edited here.

Use Extra Notes for what you want to write down yourself. Details is the AI's summary of the account.

- **MTM comments:** shown on month-to-month accounts (no term end), and on any account that already has some. One free-text box for why an ARR adjustment is expected, for which subdomain, with links to renewal opportunities. Start each new entry on its own line with the date. It saves when you leave the box and is included in Export data. If the Salesforce CLI (`sf`) is installed and logged in, a new entry you add at the top or at the end is also added to the Salesforce Account Summary's MTM Comments (see [Sending MTM comments to Salesforce](#sending-mtm-comments-to-salesforce)).

### Extra Notes

These notes live in MiniCRM only: they are never sent to Salesforce, and no update changes them. Write a note and click **Add note**. Each note is saved with its date and time, and you can keep as many as you like. **Delete** removes one. Notes never overwrite each other.

### Sync and change tracking

Account data arrives in two ways. **Update from Salesforce** reads it with the `sf` command, with no AI. An AI assistant brings what Salesforce does not hold: it calls `PATCH /api/accounts/<id>` (or `PUT /api/accounts/<id>/contract`) with the right fields, and MiniCRM stores it. Both are described in [Updating your data](#updating-your-data). The UI contract section below is a manual fallback — you don't need it if the data comes from an update.

#### Last update: when, which way, and who

An account's data changes in four ways, and MiniCRM shows each with a label that says who did it and in which direction:

| Label | Direction | What happened | Field on the account |
| --- | --- | --- | --- |
| **Update data** | Salesforce → MiniCRM | MiniCRM read the account from Salesforce itself (the **Update from Salesforce** button). No AI | `sfUpdatedAt` |
| **AI** | Salesforce → MiniCRM | Your AI assistant wrote what it read in Salesforce, Snowflake and Slack (API calls with header `X-MiniCRM-Source: ai`; the older value `claude-code` still works) | `aiUpdatedAt` |
| **Human** | MiniCRM → Salesforce | A change you saved here was written to Salesforce: a renewal's risk amounts, status, CSG notes, next step or current status, a task's status or comments, or MTM comments. The fields are named under the date | `sfPushedAt`, `sfPushedWhat` |
| **Human** | MiniCRM only | A contract outcome was recorded through the API (the account panel has no form for it any more). It was not sent to Salesforce | `manualUpdatedAt` |

You see them in three places:

- **Under the page title, on every page:** the last update of the whole book, and after it the latest thing that touched a single account since, if anything did. For example: `Update data · Salesforce → MiniCRM · whole book · 25 Nov, 11:23 PM` and `Human · MiniCRM → Salesforce · Acme · 25 Nov, 11:25 PM`. Click the line for every date: one row for each of the four ways, for the whole book and for the last single account. In Hernan view the same line is at the bottom of the left menu.
- **Under the account's name, in the account panel:** the newest of the account's four dates, with its label and direction.
- **In the Last update section of the account panel:** all four dates of the account, the newest in bold. It is the same one as under the account's name.

Things to know:

- A save that Salesforce refused, or one made while Salesforce is turned off (`MINICRM_SF_SYNC=off`), does not count as **MiniCRM → Salesforce**: nothing reached Salesforce.
- A renewal status you change in Haroldo view goes to Salesforce and becomes the account's own renewal status too. That is one change, shown as **MiniCRM → Salesforce**; the **MiniCRM only** row then says "none since".
- Notes, the risk flag, the cadence and your contact tracking are yours alone and are not counted as updates.
- An update of the whole book is recorded when you run one with **Update from Salesforce**, or when the AI imports more than one account in one call. Until one of those has run, the line says "whole book: none recorded" and shows the account that was updated last.
- **Update data** at the top of the account panel updates that one account.

`manualUpdatedAt` is set whenever a person changes a renewal value: a contract outcome recorded through the API, or a renewal status changed in Haroldo view, which also goes to Salesforce. Neither kind of update from Salesforce sets it. When an account has both this date and the AI's, a line under the four dates says which came later, how long ago that was, and how long after the other one — for example "Changed by hand 6 days ago, 1 h 51 min after the AI's last update" or "Updated by the AI yesterday, 3 days after the last change by hand". The older of the two is shown in red: the newer one may have replaced its values. The **Activity** page lists exactly what changed.

#### Contract outcome (API only)

The account panel no longer has an **Update Contract Info** section. A renewal decision is still recorded with `PUT /api/accounts/:id/contract` (see below), and an account that has one keeps showing it: **Renewed** keeps the account Active with renewal status Green and the new ARR, term end and AutoRenew; **Churned** and **New CSM** make it Inactive; `{"outcome": null}` clears it. A new data import overwrites these values. The call sets `manualUpdatedAt` and shows under **Last update** as **Human · MiniCRM only**.

#### Via the API (curl)

```bash
# AI sync: stamps aiUpdatedAt
curl -X PATCH http://127.0.0.1:4300/api/accounts/1 \
  -H "Content-Type: application/json" \
  -H "X-MiniCRM-Source: ai" \
  -d '{"arr": 7000, "termEnd": "2031-01-31", "autorenew": true}'

# Without the header it is a person's change: only your own tracking is accepted.
# A field an update fills in, such as arr, is refused with a 400.
curl -X PATCH http://127.0.0.1:4300/api/accounts/1 \
  -H "Content-Type: application/json" \
  -d '{"risk": "Yes", "cadence": "Weekly"}'

# Record a contract outcome (API only, no form in the app): stamps manualUpdatedAt (unless X-MiniCRM-Source: ai is sent)
curl -X PUT http://127.0.0.1:4300/api/accounts/1/contract \
  -H "Content-Type: application/json" \
  -d '{"outcome": "Renewed", "newArr": 7000, "newTermEnd": "2031-01-31", "newAutorenew": true}'
```

If an API key is set, add `-H "MiniCRM-X-Key: <your-key>"` (or `Authorization: Bearer <key>`).

See the [technical reference](#technical-reference) for the full API.

## Buckets

A bucket is a group of accounts that share a rule, for example "AutoRenew off, more than $25k ARR, renewing in 30 to 60 days". MiniCRM checks your buckets from first to last and puts each account in the first one whose rule it fits. When an account's renewal date, ARR or AutoRenew changes, it moves to the right bucket by itself.

**The standard six** that the button adds:

| Bucket | AutoRenew | ARR | Renews in |
| --- | --- | --- | --- |
| First Priority Risk | Off | More than $25k | 30 to 60 days |
| Second Priority Risk | Off | Any | 59 days or less |
| Third Priority Risk | Off | More than $25k | 61 days or more |
| Fourth Priority Risk | Off | $25k or less | 151 days or more |
| First Priority Expansion | Any | More than $25k | 60 to 120 days |
| Second Priority Expansion | Any | More than $10k | 30 to 150 days |

Two more buckets are always there and can't be deleted:

- **Month-to-Month:** every account with no term end date.
- **Future Watch:** every account with a term end date that fits none of your buckets.

**To add or change a bucket,** open the **Buckets** page and click **Add bucket**, or open a bucket and click **Edit bucket**. Give it a name, a colour and its limits. Leave a limit empty to mean "no limit". The position decides which bucket is checked first.

## Views

A view is a set of pages over the same accounts. Switching views changes nothing in your data, and an edit made in one view shows in the others. Choose a view in the **View** list at the top of the left menu.

| View | What it is for |
| --- | --- |
| **Main view** | Felipe view with a Today page (what needs you today), a Radar page, a My tasks page (your Salesforce tasks), and a chart of ARR by fiscal quarter above the Book of business table |
| **Felipe view** | Buckets by priority, the whole book, notes and contract updates. It is the one described in the sections above |
| **Haroldo view** | One table of your accounts with their open renewal, and a board of your Salesforce tasks. You can edit the renewal and the tasks, and the edits are saved to Salesforce |
| **Hernan view** | A daily work list: what needs you today, an overview of the book, month-to-month accounts to convert, and your tasks |
| **Saved views** | Tables you build yourself, with your own columns, filters, sorting and summary cards |

Much of what Haroldo view and Hernan view show (open renewals, Salesforce tasks, meetings, usage, EWS history) is loaded when you update the data: most of it straight from Salesforce, the rest by your AI assistant (see [Updating your data](#updating-your-data)). Until the first update those parts are empty.

### Main view

Main view has the look of Felipe view, and its menu has seven pages: **Today**, **Radar**, **Book of business**, **Buckets**, **No autorenew**, **My tasks** and **Notes log**.

- **Buckets**, **Book of business**, **No autorenew** and **Notes log** are the pages of Felipe view.
- The four account tables (those three and **Radar**) have a **Columns** button at the left of the filters. It lists every column the tables can show: the ones of Felipe view, which are ticked to start with, and **Account owner**, **Term type**, **Worst case**, **Active subdomains**, **Follow-up** and **Open tasks** from Haroldo view and Hernan view. Tick a column to show it and untick it to hide it; **Account** always shows. The choice is the same for the four tables and is remembered by the browser. Term type and Worst case are those of the account's primary open renewal, and Open tasks counts your open Salesforce tasks on the account; that column and Notes cannot be sorted.
- A filter shows only while its column does, and hiding a column takes its filter off: **Bucket** (not on Buckets), **Term type**, **Renewal manager**, **AutoRenew**, **Status**, **Fiscal quarter** (with the Renewal column), **Risk flag**, **Cadence** and **Notes** (with or without notes). **Account Owner** always shows, as the Account column names the owner.
- Above the table of **Book of business** is the chart **ARR by renewal fiscal quarter**: one bar per quarter, by the term end of the accounts, with the ARR and the number of accounts. Clicking a bar sets the table's **Fiscal quarter** filter, and clicking it again takes the filter off. The bars follow the other filters and the search, so a bar counts the accounts the table lists once you click it. The darker bar is the current quarter.
- **Radar** is the same account table for the active accounts that meet any radar criterion, with one more column that is always shown, **Why**: the signals each account meets and, under them, the line the AI wrote with its date. No other table has that column. Its filters have one more list, **Criterion**, which keeps the accounts that meet that one criterion. The table is in radar order (P1 before P2, then the accounts that meet most criteria, then the largest ARR) until you click a column header; opening the page again brings that order back. The criteria and their values are the ones set under **Radar criteria** in the left menu. Accounts with no ARR are never on radar. The number next to **Radar** in the menu is how many accounts are on radar.
- **Today** is the daily work list: the accounts to start with, the week's meetings, calls to write up, mail and Slack messages waiting for your reply, follow-ups and Salesforce tasks, with buttons to log a contact or move a follow-up. Clicking anywhere on an account's row (in Start here, Waiting for your reply, Follow-ups and Salesforce tasks) opens the account panel; the buttons and links in the row keep their own action. **See every account on radar** opens the **Radar** page.
- In the account panel, **Adoption & recommendations** lists the account's **open opportunities**, one card each: type, stage, term end, auto-renew, status, renewal amount, the three risk amounts, next step, current status and CSG notes. Under the CSG notes of each opportunity, **Add to CSG notes** puts a new entry on top (`2026/12/18 - JD: text`, today's date and your initials) and keeps the old notes below it; it is written to Salesforce with `sf` like any edit of a renewal (if Salesforce holds newer notes, the entry goes on top of those). When the account has several active subdomains, the block opens by itself and has a tab per subdomain after **All**: a subdomain's tab shows its ARR, plan and EWS, its own usage figures and the opportunities that name it. An opportunity that names no active subdomain is listed under **All** only. The tabs appear after the account's next **Update data**. The recommendations are for the whole account and show under every tab.
- Under the pages, the left menu has three buttons: **About you** (the name, email and initials that Update data and the AI request use; **Not set** shows in amber until the name is filled in), **Radar criteria** and **ARR threshold**. The threshold and the criteria shape Today and Radar. They are the same two settings as in Hernan view's Settings, so the two views always agree.
- **My tasks** is the board of your open Salesforce tasks, where a change of status or comments is saved to Salesforce. Above it, the accounts with several active tasks show which ones are duplicates or overlap.

Today and Radar count only active accounts with ARR above zero and have their own buckets (SAVE, GROW, TRIAGE, SCALE, from the ARR threshold and EWS), so their numbers can differ from the Buckets page. [Hernan view](#hernan-view) uses the same rules and describes them. Main view does not use the code of Hernan view or Haroldo view: its pages are in `radar.js`, `today.js`, `tasks.js` and `adoption.js`. The numbers next to **Today**, **Radar** and **My tasks** in the menu appear once one of those two pages has been opened.

### Haroldo view

- **My accounts** has one row per account with its open renewal: ARR, EWS and its trend, last engagement, open tasks, renewal date, fiscal quarter, term type, AutoRenew, renewal status and worst-case risk. The cards and the two charts above the table follow the filters, and clicking a quarter or a status filters the table. **Export CSV** saves the rows that match the filters.
- The account's name opens the account in Salesforce. **Record**, at the end of the row, opens the account's record in MiniCRM, the same panel as in Felipe view.
- **Edit** on a row opens the renewal's three risk amounts, renewal status, next step, current status and CSG notes. Saving writes them to Salesforce (see [Saving to Salesforce](#saving-to-salesforce)). **Insert date at top** starts a new dated entry in the notes. Under the next step and the current status is the day Salesforce last saw each one change; you cannot set it, and it is read again from Salesforce after you save.
- **Health check** on a row builds a request to copy into an AI chat that has your Snowflake and Salesforce connectors. The first time, open **What the AI is told to read** in that window and name the tables your team uses for the health score. That text is kept with your data, not in the program.
- **My tasks** shows your open Salesforce tasks as a board, one column per status. Changing a status, or editing the comments, writes to Salesforce. It also lists accounts that have several active tasks and marks the ones that look like duplicates.

When an account has more than one open renewal, the table shows the first one by close date, and the edit window lets you pick another.

This view also lists the accounts that are inactive only because they have $0 ARR, which the other views leave out. Accounts you marked Churned or New CSM, and accounts a data load dropped, stay out.

The line under the heading shows your name from **About you**, or your email when no name is set.

The page area of this view looks like the dashboard it comes from: the same heading, cards, charts, filters, table, board and edit panels, in that dashboard's colours, and the **Accounts** and **My tasks** tabs under the heading open the same two pages as the left menu. Dates are written as `2026-11-20` and quarters as `FY27 Q4`. The left menu stays MiniCRM's, and so does light or dark. **Update data**, at the top right, stands where that dashboard has "Refresh from Salesforce"; **About you** is next to it, and the **Last update** line is under the heading.

### Hernan view

- **Today** lists what needs you now: accounts to start with, customer meetings, calls with no note logged, customer email and Slack messages waiting for your reply, follow-ups that are due and your Salesforce tasks.
- **Overview** has the totals of the book and the four buckets this view uses: SAVE, GROW, TRIAGE and SCALE, from ARR and EWS.
- **Accounts** is the book in priority order, with buttons to log a contact or set a follow-up in one click.
- **M2M · Convert** lists the month-to-month accounts.
- **Tasks** holds your own tasks and the ones the AI proposed, which you accept or discard.
- **Guide** explains every rule, flag and number of this view. Start there.

This view uses the same ARR as the other views, but it has its own buckets and it leaves out active accounts with no ARR, so its totals can differ from Felipe view.

Clicking an account opens a box in the middle of the page with its figures and your contact tracking. **Full record** in that box opens the account panel of Felipe view.

This view looks like the tracker it comes from, so its left menu is laid out differently from the other views:

- **About you** is under the heading at the top.
- The line at the bottom says when the book was last updated, by whom and which way. Click it for every date. **Update data** is under it.
- **Settings**, at the very bottom, holds what the other views keep at the bottom of the left menu, and this view's own choices:

| In Settings | What it does |
| --- | --- |
| **Appearance** and **Accent** | Automatic, light or dark, and the colour of this view. Light or dark is the same choice as in the other views |
| **ARR threshold** | The ARR line between large accounts (SAVE, GROW) and small ones (TRIAGE, SCALE). It starts at $25K |
| **Radar criteria** | The signals that put an account "on radar". Each has an on/off switch, and most have a number of days you can change |
| **Demo mode** | Shows "Account 01", "Account 02"… instead of customer names, and a stand-in for email subjects, Slack messages and their senders, for a screen recording or a shared screen. Nothing in your data changes, and it applies to this view only |
| **Export data**, **Import data**, **Check for updates** | The same as in the other views; see [Back up, move or share your data](#back-up-move-or-share-your-data) and [Updating MiniCRM](#updating-minicrm) |

Demo mode leaves text boxes as they are: a meeting's draft, your notes and the request for the AI keep the real names, because that text is yours to edit or copy. Keep them closed while you record.

Contacts, follow-ups and statuses you set here stay in MiniCRM. The only thing this view writes to Salesforce is **Add to CSG Notes**.

### Your own views

Choose **New view…** at the end of the **View** list.

1. **Columns:** add the ones you want and put them in order. The account name is always the first column.
2. **Filters:** an account is listed when it matches all of them, for example "Term end is within the next 90 days" and "AutoRenew is No".
3. **Sorting:** the column to sort by and the direction.
4. **Cards:** the numbers above the table, each a count of accounts or the sum, average, lowest or highest of a number column, optionally only for the accounts that match one more condition.
5. Give the view a name and click **Save view**.

The table below the settings shows the result as you go. Nothing is kept until you save. A saved view appears in the **View** list under **Saved views**; **Edit view** changes, renames or deletes it. Clicking an account opens the same panel as in Felipe view.

Things to know:

- "Is within the next 90 days" means from today to 90 days ahead. A date already in the past does not match.
- Clicking a column heading on a saved view sorts it for that visit only. To keep the order, set it under **Edit view**.
- Saved views are part of **Export data**, so you can pass one to a teammate.

## Updating your data

Nothing runs on a schedule: a change in Salesforce shows here after the next update you ask for. There are two ways to update, and they start from the same place:

- **The whole book:** click **Update data** at the top right of Buckets, Book of business or No autorenew in Felipe view, of those pages, Today or My tasks in Main view, or of Haroldo view or a saved view. In Hernan view the button is at the bottom of the left menu.
- **One account:** open the account and click **Update data** at the top right of its panel, in any view.

The window that opens offers both ways and says when each one last ran. The line under the page title (in Hernan view, at the bottom of the left menu) says when the book was last updated, which way and by whom; see [Last update](#last-update-when-which-way-and-who).

### From Salesforce, with one button

**Update from Salesforce** makes MiniCRM read Salesforce itself, with the Salesforce CLI (`sf`) under your own login. No AI takes part, and nothing is written to Salesforce.

| What is read | What it fills in |
| --- | --- |
| The account | Account owner, ARR, country, team, number of active subdomains, renewal manager |
| Its open renewals | The list of open renewals, and from the primary one the account's term end, AutoRenew and renewal status |
| Its active subdomains | The EWS score, and the plan and usage figures |
| Logged emails and recorded calls | The day of the newest email and of the newest call with the account, by anyone |
| Your own activity on the account | The emails you sent and received and the calls you joined in the last two years (days and counts, never the text of an email), your newest call, and your newest completed task or past meeting |
| Your open Salesforce tasks | The task board. A task that is no longer open in Salesforce is removed |
| Your calendar and your calls, for the whole book only | Customer meetings from yesterday to 14 days ahead, and your recorded calls of the last 14 days with their summary, next steps and whether you logged a note |

When it finishes, the window lists every part as **Read**, **Left out** or **Failed**, the accounts where something changed, and notes about anything it could not do. Each part is read on its own: a part that fails leaves its values as they were, and the others are still saved.

Things to know:

- **Which accounts:** every account that has a Salesforce id, which comes from its Salesforce link, and that is not inactive because a data load dropped it or because you marked it Churned or New CSM. The notes say what was left out. An update never adds, removes or renames an account.
- **Whose activity:** the Salesforce user who has the email in **About you** (next to **Update data** in Haroldo view, and under the heading of the left menu in Hernan view). When that email is empty, it is the user logged in to `sf`. The window says who it read as.
- **What you keep:** notes, risk, cadence, details, MTM comments, Slack links, your contact tracking and the EWS history are never touched. A renewal manager set through the API stays the one shown, until the AI sends `"renewalManager": null` for the account.
- **Empty in Salesforce:** an empty ARR leaves the ARR here as it was, and a note says so. The other fields of the account become empty here too.
- **EWS score:** the score of the subdomain of the primary renewal. Without one, the score of the subdomain the account already has here. Without that, the score of the active subdomain with the highest ARR.
- **A renewal that just closed:** when an account has no open renewal with a term end any more, its term end is kept and a note names the account. Whether it is now month-to-month is for the AI update to settle.
- **Meetings** are taken from your Salesforce calendar as they are. Only the AI update checks them against your own calendar and mail. An update of the whole book replaces the meetings and calls an earlier update loaded.
- **How long:** each question to Salesforce takes a few seconds and an update asks more than a dozen, so allow up to a minute, more for a large book. The window counts the seconds. One update runs at a time.
- **Set up once**, as for [Saving to Salesforce](#saving-to-salesforce): install the Salesforce CLI and log in. `minicrm sf-check` in Terminal then tries the login and every query of the update without reading a record, and says which one fails.
- **Turn it off:** start MiniCRM with `MINICRM_SF_SYNC=off`. The button is then disabled.

### The rest, with your AI assistant

Salesforce does not hold everything. New accounts, the Slack links and channel, the account details, the EWS history, the term type of a month-to-month account, and the mail and Slack messages waiting for your reply come from an AI assistant that has the Salesforce, Snowflake, Slack, mail and calendar connections. It collects them when you ask it and writes what it found into MiniCRM.

- The lower half of the same window shows a request, for the whole book or for the one account. Click **Copy request** and paste it into your AI assistant.
- **About you** stores your name as it is in Salesforce, your email and your initials. They go into the request, so the AI knows whose book to read.

The assistant needs two things. The first is the address and format of every call, which is in the [technical reference](#technical-reference). The second is where each value lives in your other systems. That depends on your company, so it is not part of this program: keep that field mapping with your assistant's instructions. The Salesforce objects and fields that **Update from Salesforce** reads are part of the program, in `sfread.go`; a company whose Salesforce is set up differently has to change them there.

## Saving to Salesforce

Three kinds of edits made by you are written to Salesforce, all with the Salesforce CLI (`sf`) under your own login:

| What you edit | Where | What is written in Salesforce |
| --- | --- | --- |
| A renewal's risk amounts, renewal status, CSG notes, next step and current status | Haroldo view, **Edit** | The same fields of the Opportunity |
| A line added with **Add to CSG Notes** | Hernan view, Today | The top of the Opportunity's CSG notes |
| A line added with **Add to CSG notes** | The account panel, under each open opportunity | The top of the Opportunity's CSG notes |
| A Salesforce task's status and comments | Haroldo view, **My tasks** | Status and Comments of the Task |
| MTM comments | The account panel in Felipe view | See [Sending MTM comments to Salesforce](#sending-mtm-comments-to-salesforce) |

For a renewal or a task, Salesforce comes first: MiniCRM reads what Salesforce holds now, writes your change, and only then saves it here.

- **If someone changed the same field in Salesforce** since MiniCRM last read it, nothing is saved and a message shows Salesforce's value. Choose **Use Salesforce's value** or **Overwrite Salesforce with mine**.
- **If Salesforce cannot be reached** (not logged in, offline), nothing is saved and the message says why. Your text stays in the form.
- **Status lists:** the status boxes offer the values already in your data. **Read the lists from Salesforce** in the edit window loads the full lists.
- **A task you close** leaves the board.
- **Set up once**, as for MTM comments below: install the Salesforce CLI and log in.
- **Turn it off:** start MiniCRM with `MINICRM_SF_SYNC=off`. Edits are then saved here only.

What an update brings into MiniCRM, from Salesforce directly or through the AI, is never sent on to Salesforce: it came from there.

### Sending MTM comments to Salesforce

When you add a new entry to an account's MTM comments, at the top (newest first) or at the end (oldest first), MiniCRM adds it to the same account's **MTM Comments** in Salesforce (Account Summary record) with the `sf` command, at the same end. It reads the value Salesforce holds right now and adds to it, so anything others added there is kept.

- **Set up once:** install the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli), log in with `sf org login web`, and make that org the default with `sf config set target-org <username or alias>`. To use another org, start MiniCRM with `MINICRM_SF_ORG=<username or alias>`. If `sf` is somewhere unusual, set `MINICRM_SF_BIN` to its path.
- **Needs:** the account's Salesforce link (the `.../lightning/r/<Account Id>/view` address) and exactly one Micro Account Summary record in Salesforce for it.
- **If it fails** (not logged in, offline, no record), your text is still saved here, a message says why, and the entry is sent with your next edit.
- **If you change earlier text** instead of adding a new entry, Salesforce is left unchanged; update it there by hand. Later new entries sync again.
- **What you see:** under the MTM comments box a small panel shows what Salesforce reported for your last save, for example `Successfully updated record: aH24W000000PLQtSAO.`, where the entry was added and `Salesforce replied: HTTP/1.1 204`, or why nothing was sent.
- **Refresh from Salesforce:** the button under the box replaces the MTM comments here with what Salesforce holds now. It asks first, because text that is not in Salesforce yet is replaced too; the old text stays in the Activity log. It never writes to Salesforce.
- **Turn it off:** start MiniCRM with `MINICRM_SF_SYNC=off` (this also disables the Refresh button).
- Imports and writes from the AI assistant do not send anything to Salesforce.

## Back up, move or share your data

Both buttons are at the bottom of the left menu. In Hernan view they are inside **Settings**.

**Export data** saves one file, `minicrm-darwin-export-<date>.json`, to wherever your browser saves downloads (usually the Downloads folder). It holds every account with its notes, contract updates, open renewals and contact log, plus your buckets, tasks, saved views and settings.

**Import data** reads such a file. It asks you to confirm first, then:

- updates the accounts you already have with the values in the file. An account is the same one when it has the same Salesforce id, or else the same name,
- adds accounts you don't have yet,
- adds notes and contact log entries without creating duplicates,
- adds buckets and tasks you don't have yet,
- adds the saved views, replacing one of yours that has the same name,
- takes the thresholds and the health check sources from the file, but only the ones you have not set yourself.

Import never deletes an account, and accounts that are not in the file are left alone. For an account that is in the file, the list of open renewals becomes the one in the file.

Your name, email and initials (**About you**) are never taken from a file, because the file may be a teammate's. After moving to a new laptop, fill them in again.

Use them to:

- **Back up:** click Export data now and then, and keep the file somewhere safe.
- **Move to a new laptop:** Export on the old one, Import on the new one.
- **Share with a teammate:** send them your export file. They click Import data.

The export file contains customer names and ARR. Keep it inside the company.

## Updating MiniCRM

The bottom of the left menu shows your version and a **Check for updates** button (in Hernan view, the end of **Settings**). It tells you where you stand:

| The button says | Meaning | What to do |
| --- | --- | --- |
| **Update available (v1.2.0)** | A newer version exists | Click it and follow the steps below |
| **Up to date** | You have the latest | Nothing |
| **Ahead of latest version** | You have a newer test build | Nothing |
| **Check for updates** | It couldn't check | Click it to open the download page and compare yourself |

To update:

1. Stop MiniCRM (`Ctrl` + `C` in its window).
2. Download the new file for your computer, as in [Get it and start it](#get-it-and-start-it).
3. Put it in your `MiniCRM` folder in place of the old file.
4. Start it again.

Your data lives outside the app file (on a Mac, in `~/Library/Application Support/minicrm/`), so updating does not touch it. Clicking Export data before you update gives you a backup anyway.

MiniCRM never updates itself. Checking for updates only asks GitHub which version is the latest.

## If it asks for an API key

An API key is a password for MiniCRM. You only meet it if someone created one on the **API** page of your MiniCRM. From then on the app asks for it.

- **Your browser shows "This server requires an API key":** paste the key and click OK. The browser remembers it.
- **It asks again although you already entered it:** you probably opened a different address. `http://127.0.0.1:4300` and `http://localhost:4300` look alike, but the browser treats them as two sites and remembers the key separately for each. Use one address always, or enter the key once for the other.
- **You lost the key:** stop MiniCRM, then run `./minicrm-darwin-arm64 keys-reset` in Terminal from your `MiniCRM` folder (use your own file name) and start MiniCRM again. It removes every key, so the app stops asking.

If you never created a key, MiniCRM never asks for one.

## When something goes wrong

| What you see | What to do |
| --- | --- |
| The browser says the page can't be reached | MiniCRM isn't running. Start it again ([Get it and start it](#get-it-and-start-it)) and keep its window open |
| Terminal says `address already in use` | MiniCRM is already running in another window. Use that one, or close it first |
| An account is missing from Buckets | It is probably Inactive. Look under **Book of business → Inactive** |
| An account is in Month-to-Month and you expected another bucket | It has no term end date. The term end comes from the account's open renewal: run **Update data**, or ask your AI assistant to update the account |
| A link shows as plain text | It needs the `[text](address)` form, and the address must start with `https://` |
| It asks for an API key | See [If it asks for an API key](#if-it-asks-for-an-api-key) |
| **Update from Salesforce** says Salesforce could not be read | The `sf` command is missing or not logged in. Run `sf org login web`, then `minicrm sf-check` in Terminal to see what fails |
| **Update from Salesforce** shows a part as **Failed** | The other parts were saved. The line gives Salesforce's reason; `minicrm sf-check` tries every query and names the one that fails |
| Your emails, calls, tasks and meetings were **Left out** | No Salesforce user has the email in **About you**. Correct it there, or clear it to use your `sf` login |

## Where your data lives

Everything is in one file on your computer. On a Mac, MiniCRM keeps it in `~/Library/Application Support/minicrm/crm.db`

It is not shared with anyone and is not backed up for you. Use **Export data** for backups.

## Technical reference

For scripts, and for the AI assistant that loads your data. Everything the app does goes through its API under `/api`. The **API** page in the app lists every endpoint with examples, and `GET /api` returns the same list.

### Starting options

| Variable | What it does | Without it |
| --- | --- | --- |
| `HOST`, `PORT` | The address MiniCRM listens on | `127.0.0.1`, `4300` |
| `DB_PATH` | The database file | `~/Library/Application Support/minicrm/crm.db`, or `data/crm.db` in the current folder when that file exists |
| `MINICRM_APIKEY` | A key that always works, besides the ones made on the **API** page | No such key |
| `MINICRM_SF_BIN` | Where the `sf` command is | It is looked for on your `PATH` |
| `MINICRM_SF_ORG` | The Salesforce username or alias to use | The default org of `sf` |
| `MINICRM_SF_SYNC=off` | Nothing is written to or read from Salesforce | Saving to Salesforce and **Update from Salesforce** are on |
| `PUBLIC_DIR` | Serve the pages from this folder, for work on the interface | The pages built into the program |

Three commands besides starting the server: `minicrm version` prints the version, `minicrm keys-reset` removes every API key, and `minicrm sf-check` tries the `sf` login and every query of [Update from Salesforce](#from-salesforce-with-one-button) with ids that no record has. Salesforce then checks the object and field names and returns nothing; the command prints `ok` or `FAILED` with the reason for each, and ends with an error when one failed.

### Calling the API

- **Key:** once a key exists, send it as `MiniCRM-X-Key: <key>` (or `Authorization: Bearer <key>`).
- **Body:** JSON. Send only the fields you want to change. `null` clears a field. A field name MiniCRM does not know is refused with a `400` that names it.
- **Source:** send `X-MiniCRM-Source: ai` on every write that copies values from Salesforce or another system. The account's `aiUpdatedAt` is set, and nothing is sent back to Salesforce. Without the header a request counts as typed by a person, and a person changes only what is theirs. On an account (`PATCH /api/accounts/:id`) that is `risk`, `cadence`, `extra_notes`, `mtmComments` and the contact tracking; a change to any other field is refused with a `400` that names it. A change to an opportunity's `riskMostLikely`, `riskBest`, `riskWorst`, `renewalStatus`, `csgNotes`, `nextStep` or `currentStatus`, or to a Salesforce task's `status` or `comments`, is written to Salesforce first. A person cannot change the other fields of an opportunity or of a Salesforce task. `POST /api/accounts` and `POST /api/import` take every field with or without the header, so a file from **Export data** can be loaded back. The source `salesforce` belongs to MiniCRM's own update from Salesforce: a request that sends it is treated as having no source.
- **Formats:** a date is `YYYY-MM-DD`; money is a number, or text such as `$44,921.53`; a Salesforce id has 15 or 18 characters.
- **Errors:** `{"error": "..."}` with `400` (a value is not valid), `401` (key), `404`, `409` (a name is taken, or Salesforce holds a newer value: then `"conflict": true` and `"current"` with Salesforce's values; add `?force=1` to overwrite) or `502` (Salesforce could not be reached).

### Accounts

`POST /api/accounts` creates one (`name` is required), `PATCH /api/accounts/:id` changes one, and `POST /api/import` adds or updates many: `{"accounts": [...]}`. In an import an account is matched by `sfId`, else by `name`, and the accounts missing from the list become inactive unless the body has `"markMissingInactive": false`.

| Field | Format | Meaning |
| --- | --- | --- |
| `name` | text | Account name. `[Name](https://…)` sets `accountLink` too |
| `sfId` | Salesforce id | The Account id. Taken from `accountLink` when that is a Salesforce address |
| `accountLink` | web address | The account in Salesforce |
| `arr` | money | ARR of the account, the one every view uses. From Salesforce it is the account's Total ARR. The earlier second field `pdArr` is gone: a request that still sends it is accepted and the value is ignored |
| `termEnd`, `autorenew`, `renewalStatus` | date, true/false, text | The renewal. Filled in from `opportunities` when those are sent |
| `accountOwner`, `accountOwnerLink` | text, web address | The account owner and their Slack profile |
| `renewalManager`, `renewalManagerLink` | text, web address | The renewal rep and their Slack profile |
| `slackChannel` | text | `[#channel](https://…)` gives a link |
| `country`, `team` | text | Billing country and the owner's team |
| `subdomain`, `activeSubdomains` | text, whole number | The main subdomain and how many are active |
| `ews` | number | Early Warning Score now |
| `ewsM1`, `ewsM3`, `ewsM6`, `ewsAsOf` | numbers, date | The score 1, 3 and 6 months ago, and the day of that snapshot |
| `lastEmail`, `lastGong` | dates | Newest email and newest recorded call with the account, by anyone |
| `lastGongMine` | date | Newest recorded call you were in |
| `lastEngDate`, `lastEngType`, `lastEngSubject` | date, text, text | Your newest completed task or past event on the account |
| `adoption` | object | Plan and usage figures, see below |
| `engagement` | object | Email and call dates and counts, see below |
| `recommendations` | object | What the AI recommends for the account, see below. Only the AI's updates can change it |
| `opportunities` | list | The open renewals, see below. Replaces the whole list |
| `risk`, `cadence` | `Yes` / `No`; a cadence such as `Monthly` | Your own tracking |
| `details`, `mtmComments` | text | Standing information; month-to-month comments |
| `extra_notes` | text, or a list of texts | Adds a note. In an answer it is the list of every note of the account, newest first. Notes live in MiniCRM only. The earlier name `notes` is still read in a request and in an export file |
| `contactStatus`, `lastContact`, `lastChannel`, `nextFollowup`, `followupNote`, `replyDismissed` | text, dates | Your contact tracking in Hernan view. `GET /api/meta` lists the statuses and channels |

MiniCRM works these out itself and ignores them in a request: `id`, `days`, `bucketId`, `bucketName`, `termType`, `fiscalQuarter`, `status`, `inactiveReason`, `inactiveRule`, `inactiveSince`, `lastEmailDaysAgo`, `lastGongDaysAgo`, `noteCount`, `contract`, `source`, `contacts`, `createdAt`, `updatedAt`.

For an inactive account, `inactiveReason` is the sentence shown on the page and `inactiveRule` names the rule behind it: `noArr` ($0 ARR and no renewal due within 30 days), `churned` or `reassigned` (you marked it Churned or New CSM), or `dropped` (a data load left it out). It is empty for an active account.

**`adoption`** takes these keys, all optional: `plan` and `plans` (the main plan, and the list of every plan), `sub` and `subs` (the main subdomain, and how many), `users`, `users30` (users 30 days ago), `contracted`, `billable`, `deployedPct` (percent of contracted seats in use), `recv` and `notRecv` (active users who do and do not receive alerts), `services`, `unused` (unused services), `schedules`, `usedSched` (schedules in use), `eps` (escalation policies), `integ` and `integN` (a list of integration names, and how many there are), `mobile`, `readOnly`, `sso` (true/false), `atta` and `attr` (average seconds to acknowledge and to resolve, last 30 days), `incMonth` and `inc3m` (from Salesforce: incidents this month, and in the last 90 days), `incAvg3m` (the average incidents a month over the three calendar months before this one; only the AI sends it, from Snowflake. When an account has it, an update from Salesforce keeps it and `incMonth` as they are, because Salesforce counts rolling 30 and 90 days and its "this month" restarts at 0 each month), `evEnt`, `evUsed` and `evPct` (events allowed per year, used so far, and the percent used), `support` (support level). On an account with several active subdomains it also takes `bySub`: a list with one object per subdomain, the one with the highest ARR first, holding the same keys for that subdomain alone (without `plans` and `subs`) plus `arr` and `ews`. Update data fills it in.

**`recommendations`** is written by the AI and shown in the Hernan view under **Adoption & recommendations**, below the usage figures. MiniCRM works out none of it: an account the AI has not filled in shows "not filled in yet". It takes `plan` (the plan in words, up to 200 characters), `asOf` (the day it was written), `why` (one line, up to 200 characters, on why the account needs attention now: the **Why** column of Today and of the On radar list shows it under the signals MiniCRM works out, marked "AI") and three lists, `adopt` (included in their plan), `verify` (to verify with the customer) and `expand` (not in their plan, for the AE). Each list holds up to 3 items, and an item has a `title` (required), the `evidence` and a question to `ask`, each up to 500 characters. It is replaced as a whole, and `null` clears it. The meeting prep card shows the first adoption and expansion titles as **Worth raising**.

**`engagement`** takes: `emailOutLast`, `emailOutFirst`, `emailOutCount` (emails you sent: newest, oldest, how many), `emailInLast`, `emailInFirst`, `emailInCount` (emails the customer sent you), `callLast`, `callFirst`, `callCount` (calls and meetings you joined), `callGong` and `callSf` (how many of those came from call recordings and from Salesforce activities). Dates are days. Count a call that is in both places once.

### Open renewals

Each item of `opportunities`:

| Field | Format | Meaning |
| --- | --- | --- |
| `sfId` | Salesforce id, required | The Opportunity id |
| `name`, `type`, `stage` | text | `type` decides whether it counts as a renewal: `Renewal` or `Renewal w/ Upsell` |
| `closeDate`, `termEnd` | dates | Close date, and the day the subscription term ends |
| `termType`, `autorenew`, `subdomain` | text, true/false, text | |
| `renewalRep`, `renewalRepManager` | text | |
| `renewalAmount` | number | |
| `riskMostLikely`, `riskBest`, `riskWorst` | numbers | The risk forecast. A person can edit them |
| `renewalStatus` | text | A person can edit it |
| `csgNotes` | text | A person can edit it |
| `nextStep`, `currentStatus` | text | A person can edit them |
| `nextStepDate`, `currentStatusDate` | dates | The day Salesforce last saw the text change. Read back from Salesforce after a person's edit |

The account's `termEnd`, `autorenew` and `renewalStatus` follow its primary renewal: among the opportunities of a renewal type that have a `termEnd`, the earliest one. When the list has no such opportunity, an account that had one before loses its `termEnd` and becomes month-to-month, unless the same request sends a `termEnd` for the account. `PATCH /api/opportunities/:id` changes one opportunity.

### Tasks and the feed

`POST /api/tasks/import` takes `{"tasks": [...]}`. Each task needs an `extId` and a `title`.

- `extId` `sfdc:<Task Id>` is a Salesforce task. Send `status`, `priority`, `due`, `comments`, `type`, `related` and `closed` as Salesforce has them. With `"replaceSalesforce": true` the list is every open Salesforce task, and the ones stored here that are not in it are removed.
- Any other `extId` (for example `gmail:<message id>` or `slack:<channel>:<time>`) is a suggestion. It shows in Hernan view until the person accepts or discards it, and is never changed again after that. Give it a `kind` (`customer` or `internal`) and a `source` (`GET /api/meta` lists them).
- Link a task to an account with `accountSfId`, `accountId` or `accountName`. MiniCRM tries `accountId` first, then `accountSfId`, then `accountName`. A task about an account that is not here keeps the id and name it came with. When `accountSfId` is sent and no account has it, the name only matches an account that has no Salesforce id, so a task never lands on a different Salesforce account that has the same name.

`PUT /api/feed/:kind` takes `{"items": [...]}` and replaces everything of that kind. Each item needs an `extId`; an item that was already here keeps its "done" mark.

| Kind | What it holds | Fields used |
| --- | --- | --- |
| `meeting` | Upcoming customer meetings | `title`, `startsAt`, `endsAt`, `url`, the account |
| `call` | Recent recorded calls | `title`, `startsAt`, `url`, `body` (a short summary), `extra.minutes`, `extra.steps` (a list of next steps), `extra.logged` (true when a note is already in Salesforce), the account |
| `waiting` | Customer email waiting for your reply | `title` (the subject), `startsAt` (the day the customer wrote), `who`, `url`, the account |
| `slack` | Slack messages waiting for your reply | `body` (the text), `startsAt`, `who`, `channel`, `url`, `extra.kind` (`mention`, `thread` or `dm`) |

`startsAt` and `endsAt` take a day or a time (`2026-12-03T15:00:00Z`). "The account" is `accountSfId`, `accountId` or `accountName`, matched the same way as for a task.

### Updating from Salesforce

`POST /api/sf/update` is what the **Update from Salesforce** button calls. MiniCRM reads Salesforce with the `sf` command and updates its own accounts; see [From Salesforce, with one button](#from-salesforce-with-one-button) for what is read. The body is `{}` for every active account that has a Salesforce id, or `{"accountId": 12}` for one. The request returns when the update is done, which can take a minute or more, so give the client a long timeout.

```bash
curl -X POST http://127.0.0.1:4300/api/sf/update \
  -H "Content-Type: application/json" \
  -d '{"accountId": 12}'
```

The answer:

| Field | Meaning |
| --- | --- |
| `scope` | `all` or `account` |
| `accounts` | How many accounts were read from Salesforce |
| `readAs` | Whose emails, calls, tasks and meetings were read. Empty when the user is not known |
| `parts` | One item per part: `key`, `label`, `status` (`ok`, `skipped` or `failed`) and `detail`. The keys are `account`, `renewals`, `ews`, `adoption`, `lastEmail`, `lastGong`, `engagement`, `lastEng`, `tasks`, `meetings` and `calls` |
| `changes` | The accounts where something differed: `id`, `name` and `fields`, the names of the fields that changed |
| `tasks` | The counts of the task import: `created`, `updated`, `skipped`, `removed`, `total` |
| `notes` | Sentences about what was left out or kept |
| `startedAt`, `finishedAt` | When the update ran |

A part with the status `failed` or `skipped` left its fields as they were. Each account read gets a new `sfUpdatedAt`; `aiUpdatedAt`, `manualUpdatedAt` and `sfPushedAt` do not move.

Errors: `409` when Salesforce is turned off, when another update is running, when the account has no Salesforce id or when Salesforce does not have it; `502` when Salesforce could not be read at all.

### When data last changed

`GET /api/updates` answers what the line under the page title shows: when the data last changed, who did it, and which way it moved between Salesforce and MiniCRM.

```json
{
  "fromSalesforce": {
    "book": {"at": "2026-11-26T02:23:21.000Z", "accounts": 11, "failed": 1},
    "one": {"at": "2026-11-26T02:25:27.000Z", "accountId": 9, "account": "Acme"}
  },
  "fromAI": {"book": null, "one": null},
  "toSalesforce": {"at": "2026-11-26T02:25:00.000Z", "accountId": 9, "account": "Acme", "what": "Renewal status"},
  "inMiniCRM": {"at": "2026-11-20T20:22:48.000Z", "accountId": 4, "account": "Globex"}
}
```

| Field | Meaning |
| --- | --- |
| `fromSalesforce` | MiniCRM read Salesforce itself (`POST /api/sf/update`) |
| `fromAI` | The AI assistant wrote, with the header `X-MiniCRM-Source: ai` |
| `book` | The last update of the whole book: `at`, the number of `accounts`, and for a read from Salesforce the number of parts that `failed`. For the AI it is the last `POST /api/import` with more than one account. `null` when none is recorded |
| `one` | The account updated last, when that was after `book`: `at`, `accountId`, `account`. `null` otherwise |
| `toSalesforce` | The last change made by a person that was written to Salesforce: `at`, `accountId` and `account` (the id is missing for a task of an account that is not in your book), and `what`, the fields written |
| `inMiniCRM` | The account where a person last changed a renewal value that was not written to Salesforce: `at`, `accountId`, `account`. `null` when there is none |

Each account carries its own dates: `sfUpdatedAt`, `aiUpdatedAt`, `sfPushedAt` with `sfPushedWhat`, and `manualUpdatedAt`. They are set by MiniCRM and cannot be written through the API. A `manualUpdatedAt` within two seconds of the account's `sfPushedAt` is the same change, the one written to Salesforce.

### Saved views

`POST /api/views` takes `{"name": "...", "config": {...}}`. MiniCRM stores the config as it is, and the page skips the parts it does not know.

```json
{
  "scope": "active",
  "columns": ["owner", "arr", "termEnd", "renewalStatus"],
  "filters": [{"field": "termEnd", "op": "nextdays", "value": "90"}],
  "sort": {"key": "termEnd", "dir": "asc"},
  "kpis": [
    {"label": "Accounts", "metric": "count"},
    {"label": "ARR at risk", "metric": "sum", "field": "arr", "where": {"field": "renewalStatus", "op": "is", "value": "Red"}}
  ]
}
```

- `scope`: `active`, `inactive` or `all`.
- `sort.key`: a field, or `name`. `sort.dir`: `asc` or `desc`.
- `kpis[].metric`: `count`, `sum`, `avg`, `min` or `max`. All but `count` need a number `field`. `where` is one optional condition.
- A condition is `{field, op, value}`. The `op` depends on the kind of field:

| Kind of field | `op` | `value` |
| --- | --- | --- |
| Text | `contains`, `is`, `isnot`, `empty`, `notempty` | text |
| Number, money | `gte`, `lte`, `is`, `empty`, `notempty` | a number; `25K` and `1.2M` work |
| Date | `nextdays`, `olderdays`, `gte`, `lte`, `empty`, `notempty` | a number of days for the first two, else `YYYY-MM-DD` |
| Yes / No | `is`, `empty`, `notempty` | `yes` or `no` |

`empty` and `notempty` take no `value`.

Fields, by kind:

- **Text:** `owner`, `status`, `bucket`, `country`, `team`, `subdomain`, `fiscalQuarter`, `contract` (Termed or Evergreen), `renewalStatus`, `renewalManager`, `renewalRep`, `renewalRepManager`, `stage`, `termType`, `nextStep`, `currentStatus`, `csgNotes`, `lastEngType`, `contactStatus`, `lastChannel`, `followupNote`, `risk`, `cadence`, `details`. Only `subdomain`, `nextStep`, `currentStatus`, `csgNotes`, `followupNote` and `details` take `contains`.
- **Number:** `activeSubdomains`, `days` (days to term end), `openRenewals`, `ews`, `ewsM1`, `ewsM3`, `ewsM6`, `ewsChange` (now against 3 months ago), `users`, `contracted`, `deployedPct`, `incMonth`, `incAvg3m`, `openTasks` (open Salesforce tasks), `noteCount`.
- **Money:** `arr`, `renewalAmount`, `riskMostLikely`, `riskBest`, `riskWorst`.
- **Date:** `termEnd`, `closeDate`, `nextStepDate`, `currentStatusDate`, `lastEmail`, `lastGong`, `lastGongMine`, `lastEngDate`, `lastContact`, `nextFollowup`, `aiUpdatedAt`, `sfUpdatedAt`, `sfPushedAt` (last sent to Salesforce).
- **Yes / No:** `autorenew`.

These come from the account's primary renewal (its first open renewal when none has a term end): `renewalRep`, `renewalRepManager`, `stage`, `closeDate`, `termType`, `renewalAmount`, the three risk amounts, `nextStep`, `nextStepDate`, `currentStatus`, `currentStatusDate` and `csgNotes`.

### Settings

`GET` and `PATCH /api/settings`: `csmName`, `csmEmail`, `csmInitials` (who you are, as in Salesforce), `arrThreshold` (the line between large and small accounts in Hernan view), `radar` (the radar signals of Hernan view) and `healthSources` (what the health check of Haroldo view tells the AI to read). `null` clears one.

## Found a bug, or have an idea?

Click **Open an issue on GitHub** at the bottom of the left menu (in Hernan view, at the end of **Settings**), or go to <https://github.com/jplassnibatt/minicrm/issues>. Say what you did, what you expected and what happened instead. Please don't paste customer names or ARR into an issue.
