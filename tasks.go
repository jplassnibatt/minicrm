package main

// Tasks, the feed and the contact log.
//
// Tasks are of two kinds. A Salesforce task (extId "sfdc:<Task Id>") mirrors an open Task of
// the CSM: the AI loads them, and a person can change its status and comments, which are
// written to Salesforce first. Every other task is the CSM's own: typed in, or proposed by the
// AI as a candidate that the CSM accepts or discards.
//
// The feed is what the AI found on its last update that is not an account field: upcoming
// meetings, recent calls, customer mail and Slack messages waiting for a reply. Each kind is
// replaced as a whole.
//
// The contact log is the CSM's own record of touches on an account.

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ---------------------------------------------------------------- shared helpers

// vBool accepts true, false or null.
func vBool(v any, k string) (any, error) {
	switch v {
	case nil:
		return nil, nil
	case true:
		return int64(1), nil
	case false:
		return int64(0), nil
	}
	return nil, bad("%s must be true or false", k)
}

// vStampOpt accepts a time such as 2026-11-25T14:00:00Z, or null.
func vStampOpt(v any, k string) (any, error) {
	if v == nil || v == "" {
		return nil, nil
	}
	if s, ok := v.(string); ok && validStamp(s) {
		return s, nil
	}
	return nil, bad("%s must be a time such as 2026-11-25T14:00:00Z, or null", k)
}

var whenLayouts = []string{time.RFC3339, "2006-01-02T15:04:05Z0700", "2006-01-02T15:04:05", "2006-01-02T15:04", "2006-01-02 15:04:05"}

// vWhen accepts a day (kept as YYYY-MM-DD) or a moment, which is kept in UTC. A moment may be
// written the way Salesforce does (2026-11-25T14:00:00.000+0000), without a zone (taken as
// UTC), or as seconds since 1970, the way Slack does.
func vWhen(v any, k string) (any, error) {
	unix := func(n float64) (any, error) {
		if n > 1e9 && n < 1e11 {
			return time.Unix(int64(n), 0).UTC().Format(time.RFC3339), nil
		}
		return nil, bad("%s is not a plausible time", k)
	}
	switch x := v.(type) {
	case nil:
		return nil, nil
	case float64:
		return unix(x)
	case string:
		s := strings.TrimSpace(x)
		if s == "" {
			return nil, nil
		}
		if d, ok := parseDate(s); ok && d != nil {
			return *d, nil
		}
		for _, layout := range whenLayouts {
			if t, err := time.Parse(layout, s); err == nil {
				return t.UTC().Format(time.RFC3339), nil
			}
		}
		if n, err := strconv.ParseFloat(s, 64); err == nil {
			return unix(n)
		}
	}
	return nil, bad("%s must be a day (YYYY-MM-DD) or a time (2026-11-25T14:00:00Z)", k)
}

// validateObject checks a JSON object against a set of fields; the result is sorted by key.
// Read-only names are ignored, unknown ones rejected.
func validateObject(body any, defs map[string]fieldDef, readOnly []string, what string) ([]fieldVal, error) {
	obj, ok := body.(map[string]any)
	if !ok {
		return nil, bad("%s must be a JSON object", what)
	}
	keys := make([]string, 0, len(obj))
	for k := range obj {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]fieldVal, 0, len(keys))
	for _, k := range keys {
		if contains(readOnly, k) {
			continue
		}
		def, ok := defs[k]
		if !ok {
			return nil, bad("Unknown field: %s", k)
		}
		v, err := def.validate(obj[k], k)
		if err != nil {
			return nil, err
		}
		out = append(out, fieldVal{k, def.col, v})
	}
	return out, nil
}

// colVals is a set of column values on its way into an INSERT or UPDATE.
type colVals struct {
	cols []string
	vals []any
}

func newColVals(f []fieldVal) *colVals {
	c := &colVals{}
	for _, fv := range f {
		c.set(fv.col, fv.value)
	}
	return c
}

func (c *colVals) set(col string, v any) {
	for i := range c.cols {
		if c.cols[i] == col {
			c.vals[i] = v
			return
		}
	}
	c.cols, c.vals = append(c.cols, col), append(c.vals, v)
}

func (c *colVals) get(col string) (any, bool) {
	for i := range c.cols {
		if c.cols[i] == col {
			return c.vals[i], true
		}
	}
	return nil, false
}

func (c *colVals) del(col string) {
	for i := range c.cols {
		if c.cols[i] == col {
			c.cols, c.vals = append(c.cols[:i], c.cols[i+1:]...), append(c.vals[:i], c.vals[i+1:]...)
			return
		}
	}
}

func (c *colVals) text(col string) string {
	v, _ := c.get(col)
	s, _ := v.(string)
	return s
}

func (c *colVals) insert(q querier, table string) (int64, error) {
	res, err := q.Exec("INSERT INTO "+table+"("+strings.Join(c.cols, ",")+") VALUES("+placeholders(len(c.cols))+")", c.vals...)
	if err != nil {
		return 0, err
	}
	return res.LastInsertId()
}

func (c *colVals) update(q querier, table string, id int64) error {
	if len(c.cols) == 0 {
		return nil
	}
	_, err := q.Exec("UPDATE "+table+" SET "+strings.Join(c.cols, " = ?, ")+" = ? WHERE id = ?", append(append([]any{}, c.vals...), id)...)
	return err
}

// linkAccount works out which account a task or feed item belongs to, from the accountId,
// accountSfId or accountName that was sent (in that order), and stores all three. An item
// about an account that is not here keeps the id and name it came with, also when an account
// here has the same name under another Salesforce id.
func linkAccount(q querier, c *colVals) error {
	idV, hasID := c.get("account_id")
	_, hasSf := c.get("account_sf_id")
	_, hasName := c.get("account_name")
	if !hasID && !hasSf && !hasName {
		return nil
	}
	sfID, name := c.text("account_sf_id"), c.text("account_name")
	var id int64
	var foundName, foundSf string
	err := sql.ErrNoRows
	if n, ok := idV.(int64); ok {
		if err = q.QueryRow("SELECT id, name, sf_id FROM accounts WHERE id = ?", n).Scan(&id, &foundName, &foundSf); err == sql.ErrNoRows {
			return bad("Account %d not found", n)
		}
	}
	if err == sql.ErrNoRows && sfID != "" {
		err = q.QueryRow("SELECT id, name, sf_id FROM accounts WHERE sf_id != '' AND substr(sf_id, 1, 15) = ?", sfKey(sfID)).Scan(&id, &foundName, &foundSf)
	}
	if err == sql.ErrNoRows && name != "" {
		// The name is the last resort, and it never joins two Salesforce accounts that share
		// a name: when a Salesforce id was sent, only an account that has none can match.
		byName := "SELECT id, name, sf_id FROM accounts WHERE name = ? COLLATE NOCASE"
		if sfID != "" {
			byName += " AND sf_id = ''"
		}
		err = q.QueryRow(byName, name).Scan(&id, &foundName, &foundSf)
	}
	switch {
	case err == sql.ErrNoRows:
		c.set("account_id", nil)
		c.set("account_sf_id", sfID)
		c.set("account_name", name)
	case err != nil:
		return err
	default:
		c.set("account_id", id)
		c.set("account_sf_id", firstNonEmpty(foundSf, sfID))
		c.set("account_name", foundName)
	}
	return nil
}

// ---------------------------------------------------------------- tasks

type Task struct {
	ID          int64          `json:"id"`
	ExtID       string         `json:"extId"`
	AccountID   *int64         `json:"accountId"`
	AccountSfID string         `json:"accountSfId"`
	AccountName string         `json:"accountName"`
	Title       string         `json:"title"`
	Kind        string         `json:"kind"`
	Source      string         `json:"source"`
	State       string         `json:"state"`
	Status      string         `json:"status"`
	Priority    string         `json:"priority"`
	Due         *string        `json:"due"`
	Comments    string         `json:"comments"`
	Type        string         `json:"type"`
	Related     string         `json:"related"`
	Closed      bool           `json:"closed"`
	DiscardedAt *string        `json:"discardedAt"`
	CreatedAt   string         `json:"createdAt"`
	UpdatedAt   string         `json:"updatedAt"`
	Salesforce  bool           `json:"salesforce"`       // a Salesforce Task (extId "sfdc:<Id>")
	SfSync      *mtmSyncResult `json:"sfSync,omitempty"` // only on a PATCH by a person
}

var (
	taskKinds   = []string{"customer", "internal"}
	taskSources = []string{"Zoom", "Slack", "Email", "Salesforce", "Gong", "Other"}
	taskStates  = []string{"candidate", "task", "discarded"}
	// ownStatuses are the statuses of the CSM's own tasks; a Salesforce task has Salesforce's.
	ownStatuses = []string{"Pending", "In progress", "Done"}
)

const (
	sfTaskPrefix = "sfdc:"
	taskCols     = `id, ext_id, account_id, account_sf_id, account_name, title, kind, source, state, status, priority,
  due, comments, type, related, closed, discarded_at, created_at, updated_at`
)

var taskFields = map[string]fieldDef{
	"extId":       {"ext_id", vText(300)},
	"title":       {"title", vText(500)},
	"kind":        {"kind", vOneOf(taskKinds)},
	"source":      {"source", vOneOf(taskSources)},
	"state":       {"state", vOneOf(taskStates)},
	"status":      {"status", vText(100)},
	"priority":    {"priority", vText(50)},
	"due":         {"due", vDay},
	"comments":    {"comments", vText(32000)},
	"type":        {"type", vText(100)},
	"related":     {"related", vText(300)},
	"closed":      {"closed", vBool},
	"accountId":   {"account_id", vCount},
	"accountSfId": {"account_sf_id", vSfID},
	"accountName": {"account_name", vText(300)},
	"createdAt":   {"created_at", vStampOpt},
	"discardedAt": {"discarded_at", vStampOpt},
}

var taskReadOnly = []string{"id", "updatedAt", "salesforce", "sfSync"}

// sfTaskFields are the fields of a Salesforce task a person may edit here, with their
// Salesforce names.
var sfTaskFields = map[string]string{"status": "Status", "comments": "Description"}

func isSFTask(extID string) bool { return strings.HasPrefix(extID, sfTaskPrefix) }

func scanTask(s scanner) (Task, error) {
	var t Task
	err := s.Scan(&t.ID, &t.ExtID, &t.AccountID, &t.AccountSfID, &t.AccountName, &t.Title, &t.Kind, &t.Source, &t.State,
		&t.Status, &t.Priority, &t.Due, &t.Comments, &t.Type, &t.Related, &t.Closed, &t.DiscardedAt, &t.CreatedAt, &t.UpdatedAt)
	t.Salesforce = isSFTask(t.ExtID)
	return t, err
}

// listTasks returns tasks with a due date first, soonest first.
func listTasks(q querier, clause string, args ...any) ([]Task, error) {
	rows, err := q.Query("SELECT "+taskCols+" FROM tasks "+clause+" ORDER BY due IS NULL, due, id", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Task{}
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func getTask(q querier, id string) (Task, error) {
	n, err := strconv.ParseInt(id, 10, 64)
	if err == nil {
		t, err := scanTask(q.QueryRow("SELECT "+taskCols+" FROM tasks WHERE id = ?", n))
		if err == nil || err != sql.ErrNoRows {
			return t, err
		}
	}
	return Task{}, &httpError{404, fmt.Sprintf("Task %s not found", id)}
}

func (t Task) col(c string) any {
	switch c {
	case "ext_id":
		return t.ExtID
	case "title":
		return t.Title
	case "kind":
		return t.Kind
	case "source":
		return t.Source
	case "state":
		return t.State
	case "status":
		return t.Status
	case "priority":
		return t.Priority
	case "due":
		return ptrStr(t.Due)
	case "comments":
		return t.Comments
	case "type":
		return t.Type
	case "related":
		return t.Related
	case "closed":
		if t.Closed {
			return int64(1)
		}
		return int64(0)
	case "account_id":
		if t.AccountID == nil {
			return nil
		}
		return *t.AccountID
	case "account_sf_id":
		return t.AccountSfID
	case "account_name":
		return t.AccountName
	case "created_at":
		return t.CreatedAt
	case "discarded_at":
		return ptrStr(t.DiscardedAt)
	}
	return nil
}

// settleTask applies the rules that tie task fields together, on the values about to be
// saved. state, status and salesforce describe the task as it will be.
func settleTask(c *colVals, state, status string, salesforce bool, ts string) error {
	for _, col := range []string{"kind", "source", "state", "closed", "created_at"} {
		if v, ok := c.get(col); ok && v == nil { // null means "leave as it is"
			c.del(col)
		}
	}
	if !salesforce {
		if status != "" && !contains(ownStatuses, status) {
			return bad("status must be one of: %s", strings.Join(ownStatuses, ", "))
		}
		closed := int64(0)
		if status == "Done" {
			closed = 1
		}
		c.set("closed", closed)
	}
	if state == "discarded" {
		if v, ok := c.get("discarded_at"); !ok || v == nil {
			c.set("discarded_at", ts)
		}
	} else {
		c.set("discarded_at", nil)
	}
	return nil
}

func newManualID() string {
	b := make([]byte, 4)
	rand.Read(b)
	return fmt.Sprintf("manual:%d_%s", time.Now().UnixMilli(), hex.EncodeToString(b))
}

// insertTask adds a task from validated values. Defaults: a Salesforce task is a task with
// Salesforce's status; anything else the AI sends is a candidate; a task typed in is Pending.
func insertTask(q querier, c *colVals, candidateByDefault bool, ts string) (int64, error) {
	if c.text("title") == "" {
		return 0, bad("title is required")
	}
	if c.text("ext_id") == "" {
		c.set("ext_id", newManualID())
	}
	sf := isSFTask(c.text("ext_id"))
	state := c.text("state")
	if state == "" {
		state = "task"
		if candidateByDefault && !sf {
			state = "candidate"
		}
		c.set("state", state)
	}
	if sf {
		c.set("source", "Salesforce")
	} else if c.text("status") == "" && state == "task" {
		c.set("status", "Pending")
	}
	if err := settleTask(c, state, c.text("status"), sf, ts); err != nil {
		return 0, err
	}
	if err := linkAccount(q, c); err != nil {
		return 0, err
	}
	if c.text("created_at") == "" {
		c.set("created_at", ts)
	}
	c.set("updated_at", ts)
	return c.insert(q, "tasks")
}

// createTask adds one task (POST /api/tasks).
func (a *App) createTask(body any) (Task, error) {
	f, err := validateObject(body, taskFields, taskReadOnly, "A task")
	if err != nil {
		return Task{}, err
	}
	var out Task
	err = inTx(a.db, func(tx *sql.Tx) error {
		c := newColVals(f)
		if ext := c.text("ext_id"); ext != "" {
			var one int
			if err := tx.QueryRow("SELECT 1 FROM tasks WHERE ext_id = ?", ext).Scan(&one); err == nil {
				return &httpError{409, fmt.Sprintf("A task with extId %q already exists", ext)}
			} else if err != sql.ErrNoRows {
				return err
			}
		}
		id, err := insertTask(tx, c, false, nowISO())
		if err != nil {
			return err
		}
		out, err = getTask(tx, strconv.FormatInt(id, 10))
		return err
	})
	return out, err
}

// updateTask changes one task. The second result is true when the task is gone from here: a
// Salesforce task that was closed.
//
// A person may change only the status and comments of a Salesforce task, and those go to
// Salesforce first (see pushSF). The AI's changes to one are a plain save.
func (a *App) updateTask(id string, body any, source string, force bool) (Task, bool, error) {
	f, err := validateObject(body, taskFields, taskReadOnly, "A task")
	if err != nil {
		return Task{}, false, err
	}
	cur, err := getTask(a.db, id)
	if err != nil {
		return cur, false, err
	}
	var changes []fieldVal
	for _, fv := range f {
		if fv.value == nil && contains([]string{"kind", "source", "state", "closed", "created_at"}, fv.col) {
			continue
		}
		if !sameValue(cur.col(fv.col), fv.value) {
			if fv.key == "extId" {
				return cur, false, bad("extId cannot be changed")
			}
			changes = append(changes, fv)
		}
	}
	if len(changes) == 0 {
		return cur, false, nil
	}
	var res *mtmSyncResult
	closes := false
	if cur.Salesforce && !isAISource(source) {
		var push []sfChange
		for _, c := range changes {
			name, ok := sfTaskFields[c.key]
			if !ok {
				return cur, false, bad("%s comes from Salesforce and cannot be changed here", c.key)
			}
			push = append(push, sfChange{c.key, name, cur.col(c.col), c.value})
		}
		if st := findField(changes, "status"); st != nil {
			if st.value == "" {
				return cur, false, bad("status cannot be empty")
			}
			closes = a.closesTask(st.value.(string))
		}
		if res, err = pushSF("Task", strings.TrimPrefix(cur.ExtID, sfTaskPrefix), push, force); err != nil {
			return cur, false, err
		}
	}
	var out Task
	gone := false
	err = inTx(a.db, func(tx *sql.Tx) error {
		ts := nowISO()
		c := newColVals(changes)
		state, status := cur.State, cur.Status
		if v := c.text("state"); v != "" {
			state = v
		}
		if v, ok := c.get("status"); ok {
			status, _ = v.(string)
		}
		// Accepting a candidate makes it a pending task.
		if !cur.Salesforce && state == "task" && status == "" {
			status = "Pending"
			c.set("status", status)
		}
		if err := settleTask(c, state, status, cur.Salesforce, ts); err != nil {
			return err
		}
		if err := linkAccount(tx, c); err != nil {
			return err
		}
		c.set("updated_at", ts)
		if err := c.update(tx, "tasks", cur.ID); err != nil {
			return err
		}
		if pushed(res) { // a person's change that Salesforce took: the task's account shows when and what
			var acct int64
			if cur.AccountID != nil {
				acct = *cur.AccountID
			}
			if err := markPushed(tx, acct, cur.AccountName, pushedWhat(changes)); err != nil {
				return err
			}
		}
		var err error
		if out, err = getTask(tx, id); err != nil {
			return err
		}
		// Only open Salesforce tasks are kept: a closed one leaves the list.
		if out.Salesforce && (out.Closed || closes) {
			gone = true
			_, err = tx.Exec("DELETE FROM tasks WHERE id = ?", cur.ID)
		}
		return err
	})
	out.SfSync = res
	return out, gone, err
}

func (a *App) deleteTask(id string) error {
	t, err := getTask(a.db, id)
	if err != nil {
		return err
	}
	if t.Salesforce {
		return bad("A Salesforce task cannot be deleted here; close it instead")
	}
	_, err = a.db.Exec("DELETE FROM tasks WHERE id = ?", t.ID)
	return err
}

type taskImportResult struct {
	Created int `json:"created"`
	Updated int `json:"updated"`
	Skipped int `json:"skipped"` // already accepted or discarded here, so left alone
	Removed int `json:"removed"` // Salesforce tasks no longer open
	Total   int `json:"total"`
}

// importTasks upserts tasks by extId (POST /api/tasks/import).
//
// A Salesforce task takes the fields that were sent. A candidate the CSM already accepted or
// discarded is never touched again, so a later update cannot bring it back. With
// "replaceSalesforce": true the list is every open Salesforce task of the CSM: the ones
// stored here that are not in it are removed.
func (a *App) importTasks(body any) (taskImportResult, error) {
	var res taskImportResult
	obj, _ := body.(map[string]any)
	list, ok := obj["tasks"].([]any)
	if !ok {
		return res, bad(`Body must be { "tasks": [...] }`)
	}
	replace, _ := obj["replaceSalesforce"].(bool)
	parsed := make([][]fieldVal, len(list))
	seen := map[string]bool{}
	for i, item := range list {
		f, err := validateObject(item, taskFields, taskReadOnly, "A task")
		if err == nil {
			if ext := findField(f, "extId"); ext == nil || ext.value == "" {
				err = bad("extId is required")
			} else if seen[ext.value.(string)] {
				err = bad("the same extId appears twice")
			} else {
				seen[ext.value.(string)] = true
			}
		}
		if err != nil {
			return res, bad("tasks[%d]: %s", i, err.Error())
		}
		parsed[i] = f
	}
	res.Total = len(parsed)
	err := inTx(a.db, func(tx *sql.Tx) error {
		ts := nowISO()
		for i, f := range parsed {
			c := newColVals(f)
			ext := c.text("ext_id")
			cur, err := scanTask(tx.QueryRow("SELECT "+taskCols+" FROM tasks WHERE ext_id = ?", ext))
			switch {
			case err == sql.ErrNoRows:
				if _, err := insertTask(tx, c, true, ts); err != nil {
					return bad("tasks[%d]: %s", i, err.Error())
				}
				res.Created++
				continue
			case err != nil:
				return err
			case cur.State == "discarded", !cur.Salesforce && cur.State == "task":
				res.Skipped++
				continue
			}
			c.del("ext_id")
			c.del("created_at")
			if !cur.Salesforce { // still a candidate: refresh what it says, nothing else
				for _, col := range []string{"state", "status", "closed", "discarded_at"} {
					c.del(col)
				}
			}
			status := cur.Status
			if v, ok := c.get("status"); ok {
				status, _ = v.(string)
			}
			if err := settleTask(c, cur.State, status, cur.Salesforce, ts); err != nil {
				return bad("tasks[%d]: %s", i, err.Error())
			}
			if err := linkAccount(tx, c); err != nil {
				return bad("tasks[%d]: %s", i, err.Error())
			}
			c.set("updated_at", ts)
			if err := c.update(tx, "tasks", cur.ID); err != nil {
				return err
			}
			res.Updated++
		}
		// Only open Salesforce tasks are kept.
		gone, err := listTasks(tx, "WHERE ext_id LIKE 'sfdc:%'")
		if err != nil {
			return err
		}
		for _, t := range gone {
			if t.Closed || replace && !seen[t.ExtID] {
				if _, err := tx.Exec("DELETE FROM tasks WHERE id = ?", t.ID); err != nil {
					return err
				}
				res.Removed++
			}
		}
		return setSetting(tx, "synced.tasks", &ts)
	})
	return res, err
}

// exportTasks is every task as POST /api/import and POST /api/tasks/import take it back.
func (a *App) exportTasks() ([]map[string]any, error) {
	list, err := listTasks(a.db, "")
	if err != nil {
		return nil, err
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].ExtID < list[j].ExtID })
	out := make([]map[string]any, 0, len(list))
	for _, t := range list {
		out = append(out, map[string]any{
			"extId": t.ExtID, "title": t.Title, "kind": t.Kind, "source": t.Source, "state": t.State, "status": t.Status,
			"priority": t.Priority, "due": t.Due, "comments": t.Comments, "type": t.Type, "related": t.Related,
			"closed": t.Closed, "accountSfId": t.AccountSfID, "accountName": t.AccountName,
			"createdAt": t.CreatedAt, "discardedAt": t.DiscardedAt,
		})
	}
	return out, nil
}

// ---------------------------------------------------------------- feed

type FeedItem struct {
	ID          int64           `json:"id"`
	Kind        string          `json:"kind"`
	ExtID       string          `json:"extId"`
	AccountID   *int64          `json:"accountId"`
	AccountSfID string          `json:"accountSfId"`
	AccountName string          `json:"accountName"`
	Title       string          `json:"title"`
	StartsAt    *string         `json:"startsAt"`
	EndsAt      *string         `json:"endsAt"`
	URL         string          `json:"url"`
	Who         string          `json:"who"`
	Channel     string          `json:"channel"`
	Body        string          `json:"body"`
	Extra       json.RawMessage `json:"extra"`
	DoneAt      *string         `json:"doneAt"`
	UpdatedAt   string          `json:"updatedAt"`
}

// feedKinds: upcoming meetings, recent calls, customer mail waiting for a reply, and Slack
// messages waiting for a reply.
var feedKinds = []string{"meeting", "call", "waiting", "slack"}

// feedExtraKeys: minutes, steps and logged describe a call; kind is the kind of Slack
// message (mention, thread or dm).
var feedExtraKeys = []string{"minutes", "steps", "logged", "kind"}

var feedFields = map[string]fieldDef{
	"extId":       {"ext_id", vText(300)},
	"accountId":   {"account_id", vCount},
	"accountSfId": {"account_sf_id", vSfID},
	"accountName": {"account_name", vText(300)},
	"title":       {"title", vText(500)},
	"startsAt":    {"starts_at", vWhen},
	"endsAt":      {"ends_at", vWhen},
	"url":         {"url", vLink},
	"who":         {"who", vText(200)},
	"channel":     {"channel", vText(200)},
	"body":        {"body", vText(2000)},
	"extra":       {"extra", vGroup(feedExtraKeys)},
}

var feedReadOnly = []string{"id", "kind", "doneAt", "updatedAt"}

const feedCols = `id, kind, ext_id, account_id, account_sf_id, account_name, title, starts_at, ends_at, url, who,
  channel, body, extra, done_at, updated_at`

func scanFeed(s scanner) (FeedItem, error) {
	var f FeedItem
	var extra string
	err := s.Scan(&f.ID, &f.Kind, &f.ExtID, &f.AccountID, &f.AccountSfID, &f.AccountName, &f.Title, &f.StartsAt, &f.EndsAt,
		&f.URL, &f.Who, &f.Channel, &f.Body, &extra, &f.DoneAt, &f.UpdatedAt)
	f.Extra = rawOrNull(extra)
	return f, err
}

// feed returns every feed item, and when each kind was last loaded (null: never).
func (a *App) feed() (map[string]any, error) {
	rows, err := a.db.Query("SELECT " + feedCols + " FROM feed ORDER BY kind, starts_at IS NULL, starts_at, id")
	if err != nil {
		return nil, err
	}
	items := []FeedItem{}
	for rows.Next() {
		f, err := scanFeed(rows)
		if err != nil {
			rows.Close()
			return nil, err
		}
		items = append(items, f)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	synced := map[string]*string{}
	for _, k := range append([]string{"tasks"}, feedKinds...) {
		if synced[k], err = getSetting(a.db, "synced."+k); err != nil {
			return nil, err
		}
	}
	return map[string]any{"items": items, "synced": synced}, nil
}

// replaceFeed makes the items of one kind exactly the given list (PUT /api/feed/:kind). An
// item that was already here, by extId, keeps its "done" mark.
func (a *App) replaceFeed(kind string, body any) (map[string]any, error) {
	if !contains(feedKinds, kind) {
		return nil, &httpError{404, fmt.Sprintf("Unknown feed kind %q (use %s)", kind, strings.Join(feedKinds, ", "))}
	}
	obj, _ := body.(map[string]any)
	list, ok := obj["items"].([]any)
	if !ok {
		return nil, bad(`Body must be { "items": [...] }`)
	}
	parsed := make([][]fieldVal, len(list))
	seen := map[string]bool{}
	for i, item := range list {
		f, err := validateObject(item, feedFields, feedReadOnly, "A feed item")
		if err == nil {
			if ext := findField(f, "extId"); ext == nil || ext.value == "" {
				err = bad("extId is required")
			} else if seen[ext.value.(string)] {
				err = bad("the same extId appears twice")
			} else {
				seen[ext.value.(string)] = true
			}
		}
		if err != nil {
			return nil, bad("items[%d]: %s", i, err.Error())
		}
		parsed[i] = f
	}
	err := inTx(a.db, func(tx *sql.Tx) error {
		ts := nowISO()
		keep := map[int64]bool{}
		for i, f := range parsed {
			// Start from an empty item, so a field that is no longer sent is cleared.
			c := &colVals{}
			for _, col := range []string{"account_sf_id", "account_name", "title", "url", "who", "channel", "body", "extra"} {
				c.set(col, "")
			}
			for _, col := range []string{"account_id", "starts_at", "ends_at"} {
				c.set(col, nil)
			}
			for _, fv := range f {
				c.set(fv.col, fv.value)
			}
			if err := linkAccount(tx, c); err != nil {
				return bad("items[%d]: %s", i, err.Error())
			}
			c.set("updated_at", ts)
			var id int64
			err := tx.QueryRow("SELECT id FROM feed WHERE kind = ? AND ext_id = ?", kind, c.text("ext_id")).Scan(&id)
			switch {
			case err == sql.ErrNoRows:
				c.set("kind", kind)
				c.set("created_at", ts)
				id, err = c.insert(tx, "feed")
			case err == nil:
				err = c.update(tx, "feed", id)
			}
			if err != nil {
				return err
			}
			keep[id] = true
		}
		// Whatever was not in the new list goes. By id, not by time: two loads can share a millisecond.
		rows, err := tx.Query("SELECT id FROM feed WHERE kind = ?", kind)
		if err != nil {
			return err
		}
		var stale []int64
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			if !keep[id] {
				stale = append(stale, id)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		for _, id := range stale {
			if _, err := tx.Exec("DELETE FROM feed WHERE id = ?", id); err != nil {
				return err
			}
		}
		return setSetting(tx, "synced."+kind, &ts)
	})
	return map[string]any{"kind": kind, "total": len(parsed)}, err
}

// markFeed sets or clears the "done" mark of one feed item (PATCH /api/feed/:id).
func (a *App) markFeed(id string, body any) (FeedItem, error) {
	obj, _ := body.(map[string]any)
	done, ok := obj["done"].(bool)
	if !ok {
		return FeedItem{}, bad(`Body must be { "done": true } or { "done": false }`)
	}
	n, err := strconv.ParseInt(id, 10, 64)
	if err != nil {
		return FeedItem{}, &httpError{404, fmt.Sprintf("Feed item %s not found", id)}
	}
	var at any
	if done {
		at = nowISO()
	}
	res, err := a.db.Exec("UPDATE feed SET done_at = ? WHERE id = ?", at, n)
	if err != nil {
		return FeedItem{}, err
	}
	if changed, _ := res.RowsAffected(); changed == 0 {
		return FeedItem{}, &httpError{404, fmt.Sprintf("Feed item %s not found", id)}
	}
	return scanFeed(a.db.QueryRow("SELECT "+feedCols+" FROM feed WHERE id = ?", n))
}

// ---------------------------------------------------------------- contact log

// contactItem is one touch the CSM logged on an account.
type contactItem struct {
	ID        int64  `json:"id"`
	AccountID int64  `json:"accountId"`
	Date      string `json:"date"`
	Channel   string `json:"channel"`
	Status    string `json:"status"`
	Note      string `json:"note"`
	CreatedAt string `json:"createdAt"`
}

// maxContacts is how many log entries an account keeps (the newest).
const maxContacts = 50

// listContacts returns contact log entries, newest first. accountID 0 means every account.
func listContacts(q querier, accountID int64) ([]contactItem, error) {
	rows, err := q.Query(`SELECT id, account_id, date, channel, status, note, created_at FROM contacts
		WHERE ? = 0 OR account_id = ? ORDER BY date DESC, id DESC`, accountID, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []contactItem{}
	for rows.Next() {
		var c contactItem
		if err := rows.Scan(&c.ID, &c.AccountID, &c.Date, &c.Channel, &c.Status, &c.Note, &c.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func parseContact(body any) (contactItem, error) {
	var c contactItem
	obj, ok := body.(map[string]any)
	if !ok {
		return c, bad("A contact log entry must be a JSON object")
	}
	for k := range obj {
		if !contains([]string{"id", "accountId", "date", "channel", "status", "note", "createdAt"}, k) {
			return c, bad("Unknown field: %s", k)
		}
	}
	date, err := vDate(obj["date"], "date")
	if err != nil {
		return c, err
	}
	c.Date = todayISO()
	if date != nil {
		c.Date = date.(string)
	}
	for key, dst := range map[string]*string{"channel": &c.Channel, "status": &c.Status} {
		list := contactChannels
		if key == "status" {
			list = contactStatuses
		}
		v, err := vOneOf(list)(obj[key], key)
		if err != nil {
			return c, err
		}
		*dst, _ = v.(string)
	}
	note, err := vText(2000)(obj["note"], "note")
	if err != nil {
		return c, err
	}
	c.Note = note.(string)
	if s, ok := obj["createdAt"].(string); ok && validStamp(s) {
		c.CreatedAt = s
	}
	return c, nil
}

// parseContacts reads the contact log of an account in an export file (newest first).
func parseContacts(raw any) ([]contactItem, error) {
	if raw == nil {
		return nil, nil
	}
	list, ok := raw.([]any)
	if !ok {
		return nil, bad("contacts must be a list")
	}
	out := make([]contactItem, 0, len(list))
	for i, item := range list {
		c, err := parseContact(item)
		if err != nil {
			return nil, bad("contacts[%d]: %s", i, err.Error())
		}
		out = append(out, c)
	}
	return out, nil
}

// addContact adds an entry to an account's contact log and drops the oldest beyond the limit.
func (a *App) addContact(id string, body any) (row, error) {
	c, err := parseContact(body)
	if err != nil {
		return row{}, err
	}
	var out row
	err = inTx(a.db, func(tx *sql.Tx) error {
		acct, err := getRow(tx, id)
		if err != nil {
			return err
		}
		ts := nowISO()
		if _, err := tx.Exec("INSERT INTO contacts(account_id, date, channel, status, note, created_at) VALUES(?,?,?,?,?,?)",
			acct.ID, c.Date, c.Channel, c.Status, c.Note, ts); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM contacts WHERE account_id = ? AND id NOT IN
			(SELECT id FROM contacts WHERE account_id = ? ORDER BY date DESC, id DESC LIMIT ?)`, acct.ID, acct.ID, maxContacts); err != nil {
			return err
		}
		if _, err := tx.Exec("UPDATE accounts SET updated_at = ? WHERE id = ?", ts, acct.ID); err != nil {
			return err
		}
		what := strings.TrimSpace(strings.Join([]string{c.Date, c.Channel, c.Status, c.Note}, " · "))
		if err := logActivity(tx, acct.ID, acct.Name, "contact", nil, strings.ReplaceAll(what, " ·  · ", " · ")); err != nil {
			return err
		}
		out, err = getRow(tx, id)
		return err
	})
	return out, err
}

func (a *App) deleteContact(id, contactID string) (row, error) {
	var out row
	err := inTx(a.db, func(tx *sql.Tx) error {
		acct, err := getRow(tx, id)
		if err != nil {
			return err
		}
		n, _ := strconv.ParseInt(contactID, 10, 64)
		res, err := tx.Exec("DELETE FROM contacts WHERE id = ? AND account_id = ?", n, acct.ID)
		if err != nil {
			return err
		}
		if gone, _ := res.RowsAffected(); gone == 0 {
			return &httpError{404, fmt.Sprintf("Contact log entry %s not found on account %s", contactID, id)}
		}
		out, err = getRow(tx, id)
		return err
	})
	return out, err
}

// exportContacts is the contact log of an account as POST /api/import takes it back.
func exportContacts(list []contactItem) []map[string]any {
	out := make([]map[string]any, 0, len(list))
	for _, c := range list {
		out = append(out, map[string]any{"date": c.Date, "channel": c.Channel, "status": c.Status, "note": c.Note, "createdAt": c.CreatedAt})
	}
	return out
}
