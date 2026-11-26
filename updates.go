package main

// Who updated what last, and in which direction (GET /api/updates, and four dates on every
// account).
//
// Three things move data between Salesforce and MiniCRM, and each leaves a date:
//
//   - MiniCRM reads Salesforce itself with the sf CLI (sfread.go): accounts.sf_updated_at,
//     and the setting last.sfBook when every account was read.
//   - The AI assistant writes what it read in Salesforce and the other systems:
//     accounts.ai_updated_at, and the setting last.aiBook for an import of several accounts.
//   - A person changes a field that belongs to Salesforce and MiniCRM writes it there
//     (sfwrite.go, sfsync.go): accounts.sf_pushed_at with sf_pushed_what, and the setting
//     last.push.
//
// The fourth date is of a change that moves nothing: a person changes a renewal value here
// (ARR, term end, AutoRenew, renewal status, the contract outcome) and it stays here. That is
// accounts.manual_updated_at, when it is not the date of a change that went to Salesforce.

import (
	"database/sql"
	"encoding/json"
	"sort"
	"strings"
	"time"
)

// updateMark is one update: when it was and what it covered.
type updateMark struct {
	At        string `json:"at"`
	Accounts  int    `json:"accounts,omitempty"`  // accounts covered, for an update of the whole book
	Failed    int    `json:"failed,omitempty"`    // parts of it that could not be read
	AccountID int64  `json:"accountId,omitempty"` // the account, for an update of one
	Account   string `json:"account,omitempty"`
	What      string `json:"what,omitempty"` // the fields written to Salesforce
}

// updateKind is the last update of the whole book and, when one came after it, the last
// update of a single account.
type updateKind struct {
	Book *updateMark `json:"book"`
	One  *updateMark `json:"one"`
}

type lastUpdates struct {
	FromSalesforce updateKind  `json:"fromSalesforce"` // read by MiniCRM itself with the sf CLI
	FromAI         updateKind  `json:"fromAI"`         // written by the AI assistant
	ToSalesforce   *updateMark `json:"toSalesforce"`   // a person's change written to Salesforce
	InMiniCRM      *updateMark `json:"inMiniCRM"`      // a person's change of a renewal value that stayed here
}

// The settings that hold the marks. They are not among settingKeys: no request can set them,
// and an export file does not carry them.
const (
	markSFBook = "last.sfBook"
	markAIBook = "last.aiBook"
	markPush   = "last.push"
)

func setMark(q querier, key string, m updateMark) error {
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	s := string(b)
	return setSetting(q, key, &s)
}

func getMark(q querier, key string) (*updateMark, error) {
	raw, err := getSetting(q, key)
	if err != nil || raw == nil {
		return nil, err
	}
	var m updateMark
	if json.Unmarshal([]byte(*raw), &m) != nil || m.At == "" {
		return nil, nil
	}
	return &m, nil
}

// pushLabels name the Salesforce fields a person can change from here, as the pages call them.
var pushLabels = map[string]string{
	"riskMostLikely": "Risk, most likely", "riskBest": "Risk, best case", "riskWorst": "Risk, worst case",
	"renewalStatus": "Renewal status", "csgNotes": "CSG notes",
	"nextStep": "Next step", "currentStatus": "Current status",
	"status": "Task status", "comments": "Task comments",
}

const pushedMTM = "MTM comments"

// pushedWhat names the changed fields, in a fixed order.
func pushedWhat(changes []fieldVal) string {
	var names []string
	for _, c := range changes {
		if l := pushLabels[c.key]; l != "" {
			names = append(names, l)
		}
	}
	sort.Strings(names)
	return strings.Join(names, ", ")
}

// pushed says whether Salesforce took the change (and not: the sync is turned off).
func pushed(res *mtmSyncResult) bool { return res != nil && res.Status == "synced" }

// markPushed records that a person's change was written to Salesforce: on the account it
// belongs to, when there is one, and as the last such change of all.
func markPushed(q querier, accountID int64, account, what string) error {
	ts := nowISO()
	if accountID != 0 {
		if _, err := q.Exec("UPDATE accounts SET sf_pushed_at = ?, sf_pushed_what = ? WHERE id = ?", ts, what, accountID); err != nil {
			return err
		}
	}
	return setMark(q, markPush, updateMark{At: ts, AccountID: accountID, Account: account, What: what})
}

// newestAccount is the account with the latest date in col, unless the whole book was
// updated after it: then that account was part of the book's update.
func newestAccount(q querier, col string, book *updateMark) (*updateMark, error) {
	var m updateMark
	err := q.QueryRow("SELECT id, name, "+col+" FROM accounts WHERE "+col+" IS NOT NULL ORDER BY "+col+" DESC, id DESC LIMIT 1").
		Scan(&m.AccountID, &m.Account, &m.At)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if book != nil && m.At <= book.At {
		return nil, nil
	}
	return &m, nil
}

// sameSave says whether the renewal value a person changed (manual_updated_at) is the very
// change that was written to Salesforce (sf_pushed_at): one save sets both dates, a moment
// apart. Same rule as keptHereAt in public/app.js.
func sameSave(manual, pushed string) bool {
	m, err := time.Parse(time.RFC3339Nano, manual)
	if err != nil {
		return false
	}
	p, err := time.Parse(time.RFC3339Nano, pushed)
	if err != nil {
		return false
	}
	return p.Sub(m).Abs() < 2*time.Second
}

// newestKept is the account where a person last changed a renewal value that was not written
// to Salesforce.
func newestKept(q querier) (*updateMark, error) {
	rows, err := q.Query("SELECT id, name, manual_updated_at, sf_pushed_at FROM accounts WHERE manual_updated_at IS NOT NULL ORDER BY manual_updated_at DESC, id DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var m updateMark
		var pushed *string
		if err := rows.Scan(&m.AccountID, &m.Account, &m.At, &pushed); err != nil {
			return nil, err
		}
		if pushed == nil || !sameSave(m.At, *pushed) {
			return &m, nil
		}
	}
	return nil, rows.Err()
}

// lastUpdates is the last update of each kind, for the whole book.
func (a *App) lastUpdates() (lastUpdates, error) {
	var out lastUpdates
	var err error
	if out.FromSalesforce.Book, err = getMark(a.db, markSFBook); err != nil {
		return out, err
	}
	if out.FromSalesforce.One, err = newestAccount(a.db, "sf_updated_at", out.FromSalesforce.Book); err != nil {
		return out, err
	}
	if out.FromAI.Book, err = getMark(a.db, markAIBook); err != nil {
		return out, err
	}
	if out.FromAI.One, err = newestAccount(a.db, "ai_updated_at", out.FromAI.Book); err != nil {
		return out, err
	}
	if out.ToSalesforce, err = getMark(a.db, markPush); err != nil {
		return out, err
	}
	out.InMiniCRM, err = newestKept(a.db)
	return out, err
}
