package main

// Writes a person's edits of an opportunity or a task to Salesforce with the installed sf
// CLI (see sfsync.go for how sf is found and run), and reads the picklists those edits need.
//
// Salesforce is the owner of these fields, so the order is: read what Salesforce holds now,
// stop if someone changed it since MiniCRM last read it, write, and only then save here.

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
)

// sfChange is one field to write: what MiniCRM held before the edit and the new value, each
// a string, a float64 or nil.
type sfChange struct {
	key   string // the API field name here, for messages
	field string // the Salesforce field name
	old   any
	new   any
}

// conflictError says Salesforce holds something newer than what MiniCRM showed. current has
// Salesforce's value of each such field, by API field name.
type conflictError struct {
	msg     string
	current map[string]any
}

func (e *conflictError) Error() string { return e.msg }

func sfSyncOff() bool { return strings.EqualFold(os.Getenv("MINICRM_SF_SYNC"), "off") }

// sfNorm makes values from Salesforce and from MiniCRM comparable: no value and empty text
// are the same, and line ends and outer spaces do not count.
func sfNorm(v any) any {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return strings.TrimSpace(strings.ReplaceAll(x, "\r\n", "\n"))
	case int64:
		return float64(x)
	}
	return v
}

func sfSame(a, b any) bool { return sfNorm(a) == sfNorm(b) }

// sfRecord reads the given fields of one record. id must already be a checked Salesforce id.
func sfRecord(object, id string, names []string) (map[string]any, error) {
	q := "SELECT Id, " + strings.Join(names, ", ") + " FROM " + object + " WHERE Id = '" + id + "'"
	out, err := sfRun("data", "query", "--json", "--query", q)
	if err != nil {
		return nil, err
	}
	var res struct {
		Result struct {
			Records []map[string]any `json:"records"`
		} `json:"result"`
	}
	if err := decodeSFJSON(out, &res); err != nil {
		return nil, errors.New("could not read the answer from sf")
	}
	if len(res.Result.Records) != 1 {
		return nil, errors.New("Salesforce does not have this record (any more)")
	}
	return res.Result.Records[0], nil
}

// sfPatch sets fields of one record and returns the HTTP status line sf printed. The body
// goes through a file so quotes and line breaks reach Salesforce exactly as typed.
func sfPatch(object, id string, values map[string]any) (string, error) {
	body, err := json.Marshal(values)
	if err != nil {
		return "", err
	}
	f, err := os.CreateTemp("", "minicrm-sf-*.json")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	if _, err := f.Write(body); err != nil {
		f.Close()
		return "", err
	}
	f.Close()
	// sf exits non-zero on an HTTP error, so a clean exit means Salesforce accepted it.
	out, err := sfRun("api", "request", "rest", "/services/data/"+sfAPIVersion+"/sobjects/"+object+"/"+id,
		"-X", "PATCH", "-b", "@"+f.Name(), "-i")
	if err != nil {
		return "", err
	}
	status, _, _ := strings.Cut(strings.TrimSpace(string(out)), "\n")
	return strings.TrimSpace(status), nil
}

// pushSF writes the changes to one Salesforce record. A nil error means the caller may save
// them here: either Salesforce took them, or the sync is turned off (status "off").
func pushSF(object, id string, changes []sfChange, force bool) (*mtmSyncResult, error) {
	if sfSyncOff() {
		return syncResult("off", "Saved here only. The Salesforce sync is turned off.",
			"Salesforce sync is turned off (MINICRM_SF_SYNC=off); nothing was sent."), nil
	}
	if !reSFIDStr.MatchString(id) {
		return nil, bad("This record has no Salesforce id, so it cannot be written to Salesforce")
	}
	names := make([]string, len(changes))
	for i, c := range changes {
		names[i] = c.field
	}
	sfMu.Lock()
	defer sfMu.Unlock()
	cur, err := sfRecord(object, id, names)
	if err != nil {
		return nil, &httpError{502, "Nothing was saved. Could not read Salesforce: " + err.Error()}
	}
	if !force {
		current := map[string]any{}
		var keys []string
		for _, c := range changes {
			if v := cur[c.field]; !sfSame(v, c.old) && !sfSame(v, c.new) {
				current[c.key] = v
				keys = append(keys, c.key)
			}
		}
		if len(keys) > 0 {
			sort.Strings(keys)
			return nil, &conflictError{"Nothing was saved. Salesforce has a newer value for: " + strings.Join(keys, ", "), current}
		}
	}
	values := map[string]any{}
	for _, c := range changes {
		values[c.field] = c.new
		if c.new == "" {
			values[c.field] = nil // an empty box clears the field
		}
	}
	status, err := sfPatch(object, id, values)
	if err != nil {
		return nil, &httpError{502, "Nothing was saved. Salesforce was not updated: " + err.Error()}
	}
	sort.Strings(names)
	lines := []string{fmt.Sprintf("Successfully updated %s %s (%s).", object, id, strings.Join(names, ", "))}
	if status != "" {
		lines = append(lines, "Salesforce replied: "+status)
	}
	return syncResult("synced", "Saved, and Salesforce was updated.", lines...), nil
}

// sfPicklist returns the active values of a picklist field.
func sfPicklist(object, field string) ([]string, error) {
	out, err := sfRun("sobject", "describe", "--sobject", object, "--json")
	if err != nil {
		return nil, err
	}
	var res struct {
		Result struct {
			Fields []struct {
				Name   string `json:"name"`
				Values []struct {
					Active bool   `json:"active"`
					Value  string `json:"value"`
				} `json:"picklistValues"`
			} `json:"fields"`
		} `json:"result"`
	}
	if err := decodeSFJSON(out, &res); err != nil {
		return nil, errors.New("could not read the answer from sf")
	}
	for _, f := range res.Result.Fields {
		if f.Name == field {
			vals := []string{}
			for _, v := range f.Values {
				if v.Active {
					vals = append(vals, v.Value)
				}
			}
			return vals, nil
		}
	}
	return nil, fmt.Errorf("%s has no field %s", object, field)
}

// sfClosedTaskStatuses returns the task statuses that close a task.
func sfClosedTaskStatuses() (map[string]bool, error) {
	out, err := sfRun("data", "query", "--json", "--query", "SELECT MasterLabel, IsClosed FROM TaskStatus")
	if err != nil {
		return nil, err
	}
	var res struct {
		Result struct {
			Records []struct {
				Label  string `json:"MasterLabel"`
				Closed bool   `json:"IsClosed"`
			} `json:"records"`
		} `json:"result"`
	}
	if err := decodeSFJSON(out, &res); err != nil {
		return nil, errors.New("could not read the answer from sf")
	}
	closed := map[string]bool{}
	for _, r := range res.Result.Records {
		closed[r.Label] = r.Closed
	}
	return closed, nil
}
