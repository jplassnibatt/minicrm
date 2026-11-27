package main

// SQLite access. The schema is identical to the one the original Node server created,
// so an existing data/crm.db keeps working.

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	_ "modernc.org/sqlite" // pure-Go SQLite driver (no cgo, cross-compiles cleanly)
)

const schema = `
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  arr REAL NOT NULL DEFAULT 0,
  term_end TEXT,
  autorenew INTEGER,
  account_owner TEXT NOT NULL DEFAULT '',
  account_link TEXT NOT NULL DEFAULT '',
  account_owner_link TEXT NOT NULL DEFAULT '',
  slack_channel TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  mtm_comments TEXT NOT NULL DEFAULT '',
  mtm_synced_text TEXT,
  renewal_manager_link TEXT NOT NULL DEFAULT '',
  renewal_status TEXT NOT NULL DEFAULT '',
  ews TEXT NOT NULL DEFAULT '',
  renewal_manager TEXT NOT NULL DEFAULT '',
  last_email TEXT,
  last_gong TEXT,
  source_active INTEGER NOT NULL DEFAULT 1,
  dropped_at TEXT,
  risk TEXT,
  cadence TEXT,
  renewal_manager_override TEXT,
  contract_outcome TEXT,
  contract_new_arr REAL,
  contract_new_term_end TEXT,
  contract_new_autorenew INTEGER,
  contract_updated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ai_updated_at TEXT,
  manual_updated_at TEXT
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER,
  account_name TEXT,
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_account ON activity(account_id);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_account ON notes(account_id);
CREATE TABLE IF NOT EXISTS buckets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#3c6fd6',
  kind TEXT NOT NULL DEFAULT 'rule',
  position INTEGER NOT NULL DEFAULT 0,
  autorenew TEXT NOT NULL DEFAULT 'any',
  arr_min REAL,
  arr_max REAL,
  days_min INTEGER,
  days_max INTEGER
);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  prefix TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS opportunities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  sf_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT '',
  close_date TEXT,
  term_end TEXT,
  term_type TEXT NOT NULL DEFAULT '',
  autorenew INTEGER,
  subdomain TEXT NOT NULL DEFAULT '',
  renewal_rep TEXT NOT NULL DEFAULT '',
  renewal_rep_manager TEXT NOT NULL DEFAULT '',
  renewal_amount REAL,
  risk_most_likely REAL,
  risk_best REAL,
  risk_worst REAL,
  renewal_status TEXT NOT NULL DEFAULT '',
  csg_notes TEXT NOT NULL DEFAULT '',
  next_step TEXT NOT NULL DEFAULT '',
  next_step_date TEXT,
  current_status TEXT NOT NULL DEFAULT '',
  current_status_date TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS opportunities_account ON opportunities(account_id);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ext_id TEXT NOT NULL UNIQUE,
  account_id INTEGER,
  account_sf_id TEXT NOT NULL DEFAULT '',
  account_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'customer',
  source TEXT NOT NULL DEFAULT 'Other',
  state TEXT NOT NULL DEFAULT 'task',
  status TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT '',
  due TEXT,
  comments TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT '',
  related TEXT NOT NULL DEFAULT '',
  closed INTEGER NOT NULL DEFAULT 0,
  discarded_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS feed (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  ext_id TEXT NOT NULL,
  account_id INTEGER,
  account_sf_id TEXT NOT NULL DEFAULT '',
  account_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  starts_at TEXT,
  ends_at TEXT,
  url TEXT NOT NULL DEFAULT '',
  who TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  extra TEXT NOT NULL DEFAULT '',
  done_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(kind, ext_id)
);
CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS contacts_account ON contacts(account_id);
CREATE TABLE IF NOT EXISTS views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  config TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`

// addedColumns are the account columns the Hernan and Haroldo views brought in, with their
// SQL types. They are added to every database on open (new ones included), so the accounts
// table above stays as the first release made it.
var addedColumns = [][2]string{
	{"sf_id", "TEXT NOT NULL DEFAULT ''"},
	{"pd_arr", "REAL"},
	{"country", "TEXT NOT NULL DEFAULT ''"},
	{"team", "TEXT NOT NULL DEFAULT ''"},
	{"active_subdomains", "INTEGER"},
	{"subdomain", "TEXT NOT NULL DEFAULT ''"},
	{"ews_m1", "REAL"},
	{"ews_m3", "REAL"},
	{"ews_m6", "REAL"},
	{"ews_as_of", "TEXT"},
	{"last_gong_mine", "TEXT"},
	{"last_eng_date", "TEXT"},
	{"last_eng_type", "TEXT NOT NULL DEFAULT ''"},
	{"last_eng_subject", "TEXT NOT NULL DEFAULT ''"},
	{"contact_status", "TEXT"},
	{"last_contact", "TEXT"},
	{"last_channel", "TEXT"},
	{"next_followup", "TEXT"},
	{"followup_note", "TEXT NOT NULL DEFAULT ''"},
	{"reply_dismissed", "TEXT"},
	{"adoption", "TEXT NOT NULL DEFAULT ''"},
	{"engagement", "TEXT NOT NULL DEFAULT ''"},
	{"sf_updated_at", "TEXT"}, // last time the account was read from Salesforce with the sf CLI
	{"sf_pushed_at", "TEXT"},  // last time a change typed here was written to Salesforce
	{"sf_pushed_what", "TEXT NOT NULL DEFAULT ''"},
	{"recommendations", "TEXT NOT NULL DEFAULT ''"}, // written by the AI, shown in the Hernan view
}

const accountCols = `id, name, arr, term_end, autorenew, account_owner, renewal_status, ews, renewal_manager,
  last_email, last_gong, source_active, dropped_at, risk, cadence,
  renewal_manager_override, contract_outcome, contract_new_arr, contract_new_term_end,
  contract_new_autorenew, contract_updated_at, created_at, updated_at, ai_updated_at, manual_updated_at,
  account_link, account_owner_link, slack_channel, details, renewal_manager_link, mtm_comments, mtm_synced_text,
  sf_id, pd_arr, country, team, active_subdomains, subdomain, ews_m1, ews_m3, ews_m6, ews_as_of,
  last_gong_mine, last_eng_date, last_eng_type, last_eng_subject,
  contact_status, last_contact, last_channel, next_followup, followup_note, reply_dismissed,
  adoption, engagement, sf_updated_at, sf_pushed_at, sf_pushed_what, recommendations`

// querier is satisfied by both *sql.DB and *sql.Tx.
type querier interface {
	Exec(query string, args ...any) (sql.Result, error)
	Query(query string, args ...any) (*sql.Rows, error)
	QueryRow(query string, args ...any) *sql.Row
}

func openDB(path string) (*sql.DB, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1) // one writer; keeps transactions simple and avoids SQLITE_BUSY
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("creating schema: %w", err)
	}
	// Columns added after the first release: add them to databases created before that.
	for _, c := range []string{"account_link", "account_owner_link", "slack_channel", "details", "renewal_manager_link", "mtm_comments"} {
		if _, err := db.Exec("ALTER TABLE accounts ADD COLUMN " + c + " TEXT NOT NULL DEFAULT ''"); err != nil && !strings.Contains(err.Error(), "duplicate column") {
			db.Close()
			return nil, fmt.Errorf("adding column %s: %w", c, err)
		}
	}
	// The channel used to be a name plus a link column; fold any such pair into one markdown
	// value. Databases that never had the link column fail here with "no such column".
	if _, err := db.Exec(`UPDATE accounts SET slack_channel = '[' || COALESCE(NULLIF(slack_channel, ''), slack_channel_link) || '](' || slack_channel_link || ')',
		slack_channel_link = '' WHERE slack_channel_link != ''`); err != nil && !strings.Contains(err.Error(), "no such column") {
		db.Close()
		return nil, fmt.Errorf("merging slack channel links: %w", err)
	}
	// The column used to be called claude_updated_at. Renaming keeps the stored times; a database
	// that never had it (or was already renamed) answers "no such column".
	if _, err := db.Exec("ALTER TABLE accounts RENAME COLUMN claude_updated_at TO ai_updated_at"); err != nil && !strings.Contains(err.Error(), "no such column") {
		db.Close()
		return nil, fmt.Errorf("renaming column claude_updated_at: %w", err)
	}
	// Columns added after the first release: add them to databases created before that.
	for _, c := range []string{"ai_updated_at", "manual_updated_at"} {
		if _, err := db.Exec("ALTER TABLE accounts ADD COLUMN " + c + " TEXT"); err != nil && !strings.Contains(err.Error(), "duplicate column") {
			db.Close()
			return nil, fmt.Errorf("adding column %s: %w", c, err)
		}
	}
	// The MTM comments as last sent to Salesforce; NULL until the first edit (see sfsync.go).
	if _, err := db.Exec("ALTER TABLE accounts ADD COLUMN mtm_synced_text TEXT"); err != nil && !strings.Contains(err.Error(), "duplicate column") {
		db.Close()
		return nil, fmt.Errorf("adding column mtm_synced_text: %w", err)
	}
	for _, c := range addedColumns {
		if _, err := db.Exec("ALTER TABLE accounts ADD COLUMN " + c[0] + " " + c[1]); err != nil && !strings.Contains(err.Error(), "duplicate column") {
			db.Close()
			return nil, fmt.Errorf("adding column %s: %w", c[0], err)
		}
	}
	if err := backfillSfIDs(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("reading Salesforce ids from account links: %w", err)
	}
	if err := seedSystemBuckets(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("creating built-in buckets: %w", err)
	}
	return db, nil
}

// sfIDFromLink returns the Salesforce record id inside a Lightning link, or "".
func sfIDFromLink(link string) string {
	if m := reSFAcct.FindStringSubmatch(link); m != nil {
		return m[1]
	}
	return ""
}

// backfillSfIDs fills sf_id from the Salesforce link on accounts saved before the column
// existed, so opportunities and tasks can be matched to them by id.
func backfillSfIDs(db *sql.DB) error {
	rows, err := db.Query("SELECT id, account_link FROM accounts WHERE sf_id = '' AND account_link != ''")
	if err != nil {
		return err
	}
	found := map[int64]string{}
	for rows.Next() {
		var id int64
		var link string
		if err := rows.Scan(&id, &link); err != nil {
			rows.Close()
			return err
		}
		if sf := sfIDFromLink(link); sf != "" {
			found[id] = sf
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for id, sf := range found {
		if _, err := db.Exec("UPDATE accounts SET sf_id = ? WHERE id = ?", sf, id); err != nil {
			return err
		}
	}
	return nil
}

type scanner interface{ Scan(dest ...any) error }

func scanRow(s scanner) (row, error) {
	var r row
	err := s.Scan(&r.ID, &r.Name, &r.Arr, &r.TermEnd, &r.Autorenew, &r.AccountOwner, &r.RenewalStatus, &r.Ews,
		&r.RenewalManager, &r.LastEmail, &r.LastGong, &r.SourceActive, &r.DroppedAt, &r.Risk,
		&r.Cadence, &r.RenewalManagerOverride, &r.ContractOutcome,
		&r.ContractNewArr, &r.ContractNewTermEnd, &r.ContractNewAutorenew, &r.ContractUpdatedAt,
		&r.CreatedAt, &r.UpdatedAt,
		&r.AiUpdatedAt, &r.ManualUpdatedAt,
		&r.AccountLink, &r.AccountOwnerLink, &r.SlackChannel, &r.Details, &r.RenewalManagerLink, &r.MtmComments, &r.MtmSyncedText,
		&r.SfID, &r.PdArr, &r.Country, &r.Team, &r.ActiveSubdomains, &r.Subdomain, &r.EwsM1, &r.EwsM3, &r.EwsM6, &r.EwsAsOf,
		&r.LastGongMine, &r.LastEngDate, &r.LastEngType, &r.LastEngSubject,
		&r.ContactStatus, &r.LastContact, &r.LastChannel, &r.NextFollowup, &r.FollowupNote, &r.ReplyDismissed,
		&r.Adoption, &r.Engagement, &r.SfUpdatedAt, &r.SfPushedAt, &r.SfPushedWhat, &r.Recommendations)
	return r, err
}

func allRows(q querier) ([]row, error) {
	rs, err := q.Query("SELECT " + accountCols + " FROM accounts")
	if err != nil {
		return nil, err
	}
	defer rs.Close()
	var out []row
	for rs.Next() {
		r, err := scanRow(rs)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := rs.Err(); err != nil {
		return nil, err
	}
	rs.Close() // release the single connection before the notes query
	notes, err := listNotes(q, "ORDER BY id DESC")
	if err != nil {
		return nil, err
	}
	byAccount := map[int64][]noteItem{}
	for _, n := range notes {
		byAccount[n.AccountID] = append(byAccount[n.AccountID], n)
	}
	opps, err := listOpps(q, "")
	if err != nil {
		return nil, err
	}
	oppsByAccount := map[int64][]Opportunity{}
	for _, o := range opps {
		oppsByAccount[o.AccountID] = append(oppsByAccount[o.AccountID], o)
	}
	contacts, err := listContacts(q, 0)
	if err != nil {
		return nil, err
	}
	contactsByAccount := map[int64][]contactItem{}
	for _, c := range contacts {
		contactsByAccount[c.AccountID] = append(contactsByAccount[c.AccountID], c)
	}
	for i := range out {
		out[i].Notes = byAccount[out[i].ID]
		out[i].Opps = oppsByAccount[out[i].ID]
		out[i].Contacts = contactsByAccount[out[i].ID]
	}
	return out, nil
}

// noteItem is one timestamped note on an account.
type noteItem struct {
	ID        int64  `json:"id"`
	AccountID int64  `json:"accountId"`
	Text      string `json:"text"`
	CreatedAt string `json:"createdAt"`
}

func listNotes(q querier, clause string, args ...any) ([]noteItem, error) {
	rows, err := q.Query("SELECT id, account_id, body, created_at FROM notes "+clause, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []noteItem{}
	for rows.Next() {
		var n noteItem
		if err := rows.Scan(&n.ID, &n.AccountID, &n.Text, &n.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

func allAccounts(q querier, asOf string) ([]Account, error) {
	rows, err := allRows(q)
	if err != nil {
		return nil, err
	}
	out := make([]Account, len(rows))
	for i, r := range rows {
		out[i] = present(r, asOf)
	}
	return out, nil
}

// getRow looks an account up by its numeric id; a missing or malformed id is a 404.
func getRow(q querier, id string) (row, error) {
	n, err := strconv.ParseInt(id, 10, 64)
	if err == nil && n >= 0 {
		r, err := scanRow(q.QueryRow("SELECT "+accountCols+" FROM accounts WHERE id = ?", n))
		if err == nil {
			if r.Notes, err = listNotes(q, "WHERE account_id = ? ORDER BY id DESC", r.ID); err != nil {
				return r, err
			}
			if r.Opps, err = listOpps(q, "WHERE account_id = ?", r.ID); err != nil {
				return r, err
			}
			r.Contacts, err = listContacts(q, r.ID)
			return r, err
		}
		if err != sql.ErrNoRows {
			return row{}, err
		}
	}
	return row{}, &httpError{404, fmt.Sprintf("Account %s not found", id)}
}

func nameExists(q querier, name string) (bool, error) {
	var one int
	err := q.QueryRow("SELECT 1 FROM accounts WHERE name = ?", name).Scan(&one)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return err == nil, err
}

func getSetting(q querier, key string) (*string, error) {
	var v *string
	err := q.QueryRow("SELECT value FROM settings WHERE key = ?", key).Scan(&v)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return v, err
}

func setSetting(q querier, key string, value *string) error {
	if value == nil {
		_, err := q.Exec("DELETE FROM settings WHERE key = ?", key)
		return err
	}
	_, err := q.Exec("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, *value)
	return err
}

// logActivity records a change. id 0 means a workspace-level event (import, settings).
func logActivity(q querier, id int64, name string, field string, oldV, newV any) error {
	var aid, aname any
	if id != 0 {
		aid, aname = id, name
	}
	_, err := q.Exec("INSERT INTO activity(account_id, account_name, field, old_value, new_value, at) VALUES(?,?,?,?,?,?)",
		aid, aname, field, displayValue(oldV), displayValue(newV), nowISO())
	return err
}

// displayValue renders a column value for the activity log (nil stays NULL).
func displayValue(v any) any {
	switch x := v.(type) {
	case nil:
		return nil
	case string:
		return x
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int64:
		return strconv.FormatInt(x, 10)
	}
	return fmt.Sprint(v)
}

// addNote appends a timestamped note to an account and records it in the activity log.
func addNote(q querier, acct row, body string) error {
	ts := nowISO()
	if _, err := q.Exec("INSERT INTO notes(account_id, body, created_at) VALUES(?,?,?)", acct.ID, body, ts); err != nil {
		return err
	}
	if _, err := q.Exec("UPDATE accounts SET updated_at = ? WHERE id = ?", ts, acct.ID); err != nil {
		return err
	}
	return logActivity(q, acct.ID, acct.Name, "notes", nil, body)
}

// addNotes adds the given notes, skipping any that are already on the account (matched by
// id). The list is newest first, as GET returns it, so it is stored oldest first.
func addNotes(q querier, acct row, list []newNote) error {
	have := map[int64]bool{}
	for _, n := range acct.Notes {
		have[n.ID] = true
	}
	for i := len(list) - 1; i >= 0; i-- {
		if have[list[i].ID] {
			continue
		}
		if err := addNote(q, acct, list[i].Text); err != nil {
			return err
		}
	}
	return nil
}

func inTx(db *sql.DB, fn func(tx *sql.Tx) error) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		tx.Rollback()
		return err
	}
	return tx.Commit()
}
