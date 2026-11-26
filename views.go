package main

// Saved views (made in the view builder), the settings the views share, and the Salesforce
// picklists the edit boxes offer.

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// ---------------------------------------------------------------- saved views

// savedView is a view made in the builder. The server stores its config as is; the page
// decides what columns, filters, sorting and cards mean.
type savedView struct {
	ID        int64           `json:"id"`
	Name      string          `json:"name"`
	Config    json.RawMessage `json:"config"`
	CreatedAt string          `json:"createdAt"`
	UpdatedAt string          `json:"updatedAt"`
}

const maxViewConfig = 50000

// builtInViews are the views that ship with the app; a saved view cannot take their names.
var builtInViews = []string{"Main", "Felipe", "Hernan", "Haroldo"}

func listViews(q querier) ([]savedView, error) {
	rows, err := q.Query("SELECT id, name, config, created_at, updated_at FROM views ORDER BY name COLLATE NOCASE, id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []savedView{}
	for rows.Next() {
		var v savedView
		var config string
		if err := rows.Scan(&v.ID, &v.Name, &config, &v.CreatedAt, &v.UpdatedAt); err != nil {
			return nil, err
		}
		v.Config = json.RawMessage(config)
		out = append(out, v)
	}
	return out, rows.Err()
}

func getView(q querier, id int64) (savedView, error) {
	var v savedView
	var config string
	err := q.QueryRow("SELECT id, name, config, created_at, updated_at FROM views WHERE id = ?", id).Scan(&v.ID, &v.Name, &config, &v.CreatedAt, &v.UpdatedAt)
	if err == sql.ErrNoRows {
		return v, &httpError{404, fmt.Sprintf("View %d not found", id)}
	}
	v.Config = json.RawMessage(config)
	return v, err
}

// saveView creates a view (id 0) or changes one. With byName, a view that already has the
// name is replaced instead of refused, which is what restoring an export file needs.
func (a *App) saveView(id int64, body any, byName bool) (savedView, error) {
	obj, ok := body.(map[string]any)
	if !ok {
		return savedView{}, bad("A view must be a JSON object")
	}
	for k := range obj {
		if !contains([]string{"id", "name", "config", "createdAt", "updatedAt"}, k) {
			return savedView{}, bad("Unknown field: %s", k)
		}
	}
	var name, config *string
	if raw, ok := obj["name"]; ok {
		s, _ := raw.(string)
		s = strings.TrimSpace(s)
		if s == "" || len([]rune(s)) > 60 {
			return savedView{}, bad("name must be 1 to 60 characters")
		}
		for _, b := range builtInViews {
			if strings.EqualFold(b, s) {
				return savedView{}, bad("%q is the name of a built-in view", s)
			}
		}
		name = &s
	}
	if raw, ok := obj["config"]; ok {
		if _, isObj := raw.(map[string]any); !isObj {
			return savedView{}, bad("config must be an object")
		}
		b, err := json.Marshal(raw)
		if err != nil || len(b) > maxViewConfig {
			return savedView{}, bad("config is too large (limit %d characters)", maxViewConfig)
		}
		s := string(b)
		config = &s
	}
	if id == 0 && (name == nil || config == nil) {
		return savedView{}, bad("name and config are required")
	}
	var out savedView
	err := inTx(a.db, func(tx *sql.Tx) error {
		ts := nowISO()
		if name != nil {
			var other int64
			err := tx.QueryRow("SELECT id FROM views WHERE name = ? COLLATE NOCASE AND id != ?", *name, id).Scan(&other)
			switch {
			case err == nil && byName && id == 0:
				id = other
			case err == nil:
				return &httpError{409, fmt.Sprintf("A view named %q already exists", *name)}
			case err != sql.ErrNoRows:
				return err
			}
		}
		if id == 0 {
			res, err := tx.Exec("INSERT INTO views(name, config, created_at, updated_at) VALUES(?,?,?,?)", *name, *config, ts, ts)
			if err != nil {
				return err
			}
			id, _ = res.LastInsertId()
		} else {
			cur, err := getView(tx, id)
			if err != nil {
				return err
			}
			n, c := cur.Name, string(cur.Config)
			if name != nil {
				n = *name
			}
			if config != nil {
				c = *config
			}
			if n != cur.Name || c != string(cur.Config) {
				if _, err := tx.Exec("UPDATE views SET name = ?, config = ?, updated_at = ? WHERE id = ?", n, c, ts, id); err != nil {
					return err
				}
			}
		}
		var err error
		out, err = getView(tx, id)
		return err
	})
	return out, err
}

func (a *App) deleteView(id int64) error {
	res, err := a.db.Exec("DELETE FROM views WHERE id = ?", id)
	if err != nil {
		return err
	}
	if gone, _ := res.RowsAffected(); gone == 0 {
		return &httpError{404, fmt.Sprintf("View %d not found", id)}
	}
	return nil
}

// exportViews is every saved view as POST /api/import takes it back.
func (a *App) exportViews() ([]map[string]any, error) {
	list, err := listViews(a.db)
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(list))
	for _, v := range list {
		out = append(out, map[string]any{"name": v.Name, "config": v.Config})
	}
	return out, nil
}

// ---------------------------------------------------------------- settings

// settingKeys are the settings the views share: who the CSM is (used in links and drafts),
// the ARR line between large and small accounts, the radar criteria of the Hernan view, and
// what the health check of the Haroldo view tells the AI to read. That last one names a
// company's own data sources, so it is kept here with the data and not in the code.
var settingKeys = []string{"csmName", "csmEmail", "csmInitials", "arrThreshold", "radar", "healthSources"}

// personalSettings say who the CSM is. POST /api/import never takes them from a file.
var personalSettings = []string{"csmName", "csmEmail", "csmInitials"}

// settings returns every setting; one that was never set is null.
func (a *App) settings() (map[string]any, error) {
	out := map[string]any{}
	for _, k := range settingKeys {
		raw, err := getSetting(a.db, "ui."+k)
		if err != nil {
			return nil, err
		}
		var v any
		if raw != nil {
			if err := json.Unmarshal([]byte(*raw), &v); err != nil {
				v = nil
			}
		}
		out[k] = v
	}
	return out, nil
}

// updateSettings sets the settings that were sent; null clears one.
func (a *App) updateSettings(obj map[string]any) (map[string]any, error) {
	if obj == nil {
		return nil, bad("Request body must be a JSON object")
	}
	clean := map[string]any{}
	for k, v := range obj {
		var err error
		switch k {
		case "csmName", "csmEmail":
			v, err = vText(200)(v, k)
		case "csmInitials":
			v, err = vText(4)(v, k)
		case "healthSources":
			v, err = vText(4000)(v, k)
		case "arrThreshold":
			v, err = vMoney(true)(v, k)
		case "radar":
			if _, isObj := v.(map[string]any); v != nil && !isObj {
				err = bad("radar must be an object or null")
			} else if b, _ := json.Marshal(v); len(b) > 5000 {
				err = bad("radar is too large")
			}
		default:
			err = bad("Unknown setting: %s", k)
		}
		if err != nil {
			return nil, err
		}
		clean[k] = v
	}
	err := inTx(a.db, func(tx *sql.Tx) error {
		for k, v := range clean {
			var stored *string
			if v != nil && v != "" {
				b, err := json.Marshal(v)
				if err != nil {
					return err
				}
				s := string(b)
				stored = &s
			}
			if err := setSetting(tx, "ui."+k, stored); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return a.settings()
}

// ---------------------------------------------------------------- Salesforce picklists

type taskStatus struct {
	Label  string `json:"label"`
	Closed bool   `json:"closed"` // choosing it closes the task
}

// picklists are the values the edit boxes offer for an opportunity's renewal status and a
// Salesforce task's status. Source says where they come from: "salesforce" (read with the sf
// CLI and kept until refreshed) or "data" (only the values already seen in the stored
// records, because Salesforce was never read or could not be).
type picklists struct {
	RenewalStatuses []string     `json:"renewalStatuses"`
	TaskStatuses    []taskStatus `json:"taskStatuses"`
	FetchedAt       *string      `json:"fetchedAt"`
	Source          string       `json:"source"`
	Error           string       `json:"error,omitempty"`
}

const picklistSetting = "sf.picklists"

func (a *App) picklists(refresh bool) (picklists, error) {
	if !refresh {
		raw, err := getSetting(a.db, picklistSetting)
		if err != nil {
			return picklists{}, err
		}
		var p picklists
		if raw != nil && json.Unmarshal([]byte(*raw), &p) == nil && p.FetchedAt != nil {
			p.Source = "salesforce"
			return p, nil
		}
		return a.picklistsFromData("")
	}
	if sfSyncOff() {
		return a.picklistsFromData("The Salesforce sync is turned off (MINICRM_SF_SYNC=off)")
	}
	sfMu.Lock()
	renewal, err := sfPicklist("Opportunity", "Renewal_Status__c")
	var labels []string
	var closed map[string]bool
	if err == nil {
		labels, err = sfPicklist("Task", "Status")
	}
	if err == nil {
		closed, err = sfClosedTaskStatuses()
	}
	sfMu.Unlock()
	if err != nil {
		return a.picklistsFromData("Could not read Salesforce: " + err.Error())
	}
	ts := nowISO()
	p := picklists{RenewalStatuses: renewal, TaskStatuses: []taskStatus{}, FetchedAt: &ts, Source: "salesforce"}
	for _, l := range labels {
		p.TaskStatuses = append(p.TaskStatuses, taskStatus{l, closed[l]})
	}
	b, _ := json.Marshal(p)
	s := string(b)
	if err := setSetting(a.db, picklistSetting, &s); err != nil {
		return p, err
	}
	return p, nil
}

// picklistsFromData offers the values already present in the stored records.
func (a *App) picklistsFromData(why string) (picklists, error) {
	p := picklists{RenewalStatuses: []string{}, TaskStatuses: []taskStatus{}, Source: "data", Error: why}
	for _, q := range []string{
		"SELECT DISTINCT renewal_status FROM opportunities WHERE renewal_status != ''",
		"SELECT DISTINCT status FROM tasks WHERE ext_id LIKE 'sfdc:%' AND status != ''",
	} {
		rows, err := a.db.Query(q)
		if err != nil {
			return p, err
		}
		var vals []string
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				rows.Close()
				return p, err
			}
			vals = append(vals, s)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return p, err
		}
		sort.Strings(vals)
		if strings.Contains(q, "opportunities") {
			p.RenewalStatuses = append(p.RenewalStatuses, vals...)
		} else {
			for _, s := range vals {
				p.TaskStatuses = append(p.TaskStatuses, taskStatus{Label: s})
			}
		}
	}
	return p, nil
}

// closesTask reports whether a Salesforce task status closes the task. The answer comes from
// the picklists read from Salesforce; they are read now if they never were. When Salesforce
// cannot say, the task stays listed until the next update from Salesforce drops it.
func (a *App) closesTask(status string) bool {
	p, err := a.picklists(false)
	if err == nil && p.Source != "salesforce" {
		p, err = a.picklists(true)
	}
	if err != nil {
		return false
	}
	for _, s := range p.TaskStatuses {
		if s.Label == status {
			return s.Closed
		}
	}
	return false
}

func parseID(s, what string) (int64, error) {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 0, &httpError{404, fmt.Sprintf("%s %s not found", what, s)}
	}
	return n, nil
}
