package main

// Open renewal opportunities of an account (Salesforce Opportunity).
//
// An account's list is replaced as a whole by the "opportunities" field of POST/PATCH
// /api/accounts and of POST /api/import. The account's term end, AutoRenew and renewal status
// then follow its primary renewal: the opportunity of type Renewal or Renewal w/ Upsell with
// the earliest term end.
//
// Seven fields can be edited here by a person (PATCH /api/opportunities/:id): the three risk
// amounts, the renewal status, the CSG notes, the next step and the current status. Those
// edits are written to Salesforce first, with the sf CLI, and saved here only when Salesforce
// took them. Every other field is filled in by an update and cannot be changed by a person.

import (
	"database/sql"
	"fmt"
	"sort"
	"strconv"
	"strings"
)

type Opportunity struct {
	ID                int64          `json:"id"`
	AccountID         int64          `json:"accountId"`
	SfID              string         `json:"sfId"`
	Name              string         `json:"name"`
	Type              string         `json:"type"`
	Stage             string         `json:"stage"`
	CloseDate         *string        `json:"closeDate"`
	TermEnd           *string        `json:"termEnd"`
	TermType          string         `json:"termType"`
	Autorenew         *bool          `json:"autorenew"`
	Subdomain         string         `json:"subdomain"`
	RenewalRep        string         `json:"renewalRep"`
	RenewalRepManager string         `json:"renewalRepManager"`
	RenewalAmount     *float64       `json:"renewalAmount"`
	RiskMostLikely    *float64       `json:"riskMostLikely"`
	RiskBest          *float64       `json:"riskBest"`
	RiskWorst         *float64       `json:"riskWorst"`
	RenewalStatus     string         `json:"renewalStatus"`
	CsgNotes          string         `json:"csgNotes"`
	NextStep          string         `json:"nextStep"`
	NextStepDate      *string        `json:"nextStepDate"`
	CurrentStatus     string         `json:"currentStatus"`
	CurrentStatusDate *string        `json:"currentStatusDate"`
	UpdatedAt         string         `json:"updatedAt"`
	SfSync            *mtmSyncResult `json:"sfSync,omitempty"` // only on a PATCH by a person
}

// renewalTypes are the opportunity types that count as a renewal.
var renewalTypes = []string{"Renewal", "Renewal w/ Upsell"}

const oppCols = `id, account_id, sf_id, name, type, stage, close_date, term_end, term_type, autorenew, subdomain,
  renewal_rep, renewal_rep_manager, renewal_amount, risk_most_likely, risk_best, risk_worst, renewal_status,
  csg_notes, next_step, next_step_date, current_status, current_status_date, updated_at`

// API field -> column and validator. sfId identifies the opportunity and is required in a list.
var oppFields = map[string]fieldDef{
	"sfId":              {"sf_id", vSfID},
	"name":              {"name", vText(300)},
	"type":              {"type", vText(100)},
	"stage":             {"stage", vText(100)},
	"closeDate":         {"close_date", vDay},
	"termEnd":           {"term_end", vDay},
	"termType":          {"term_type", vText(100)},
	"autorenew":         {"autorenew", vTriBool},
	"subdomain":         {"subdomain", vText(200)},
	"renewalRep":        {"renewal_rep", vText(200)},
	"renewalRepManager": {"renewal_rep_manager", vText(200)},
	"renewalAmount":     {"renewal_amount", vNum},
	"riskMostLikely":    {"risk_most_likely", vNum},
	"riskBest":          {"risk_best", vNum},
	"riskWorst":         {"risk_worst", vNum},
	"renewalStatus":     {"renewal_status", vText(100)},
	"csgNotes":          {"csg_notes", vText(32000)},
	"nextStep":          {"next_step", vText(2000)},
	"nextStepDate":      {"next_step_date", vDay},
	"currentStatus":     {"current_status", vText(5000)},
	"currentStatusDate": {"current_status_date", vDay},
}

var oppReadOnly = []string{"id", "accountId", "updatedAt", "sfSync"}

// sfOppFields are the fields a person may edit here, with their Salesforce names.
var sfOppFields = map[string]string{
	"riskMostLikely": "Renewal_Risk__c",
	"riskBest":       "RenewalRiskBestCase__c",
	"riskWorst":      "RenewalRiskWorstCase__c",
	"renewalStatus":  "Renewal_Status__c",
	"csgNotes":       "CSM_Notes__c",
	"nextStep":       "NextStep",
	"currentStatus":  "Current_Status__c",
}

// sfOppStamps are the days Salesforce keeps for a text a person may edit: the day the text
// last changed. A person cannot set them. After an edit of the text went to Salesforce they
// are read back, so the copy here stays equal to Salesforce.
var sfOppStamps = map[string]struct{ key, col, field string }{
	"nextStep":      {"nextStepDate", "next_step_date", "Next_Steps_Last_Modified_Date__c"},
	"currentStatus": {"currentStatusDate", "current_status_date", "Current_Status_Last_Modified__c"},
}

// readOppStamps reads from Salesforce the days that belong to the texts just written there,
// and returns the ones that differ from the copy here. An answer that cannot be read leaves
// them as they are: the next update brings them.
func readOppStamps(cur Opportunity, changes []fieldVal) []fieldVal {
	var names []string
	for _, c := range changes {
		if st, ok := sfOppStamps[c.key]; ok {
			names = append(names, st.field)
		}
	}
	if len(names) == 0 {
		return nil
	}
	sfMu.Lock()
	rec, err := sfRecord("Opportunity", cur.SfID, names)
	sfMu.Unlock()
	if err != nil {
		return nil
	}
	var out []fieldVal
	for _, c := range changes {
		st, ok := sfOppStamps[c.key]
		if !ok {
			continue
		}
		day, err := vDay(rec[st.field], st.key)
		if err != nil || sameValue(cur.col(st.col), day) {
			continue
		}
		out = append(out, fieldVal{st.key, st.col, day})
	}
	return out
}

// oppInput is one validated opportunity from a request, sorted by field name.
type oppInput []fieldVal

// sfKey is the part of a Salesforce id that identifies the record: the 18-character form is
// the 15-character one plus a checksum.
func sfKey(id string) string {
	if len(id) > 15 {
		return id[:15]
	}
	return id
}

func scanOpp(s scanner) (Opportunity, error) {
	var o Opportunity
	err := s.Scan(&o.ID, &o.AccountID, &o.SfID, &o.Name, &o.Type, &o.Stage, &o.CloseDate, &o.TermEnd, &o.TermType,
		&o.Autorenew, &o.Subdomain, &o.RenewalRep, &o.RenewalRepManager, &o.RenewalAmount, &o.RiskMostLikely,
		&o.RiskBest, &o.RiskWorst, &o.RenewalStatus, &o.CsgNotes, &o.NextStep, &o.NextStepDate, &o.CurrentStatus,
		&o.CurrentStatusDate, &o.UpdatedAt)
	return o, err
}

// listOpps returns opportunities, per account with the earliest close date first.
func listOpps(q querier, clause string, args ...any) ([]Opportunity, error) {
	rows, err := q.Query("SELECT "+oppCols+" FROM opportunities "+clause+" ORDER BY account_id, close_date IS NULL, close_date, id", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Opportunity{}
	for rows.Next() {
		o, err := scanOpp(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

func validateOpp(body any, needID bool) (oppInput, error) {
	obj, ok := body.(map[string]any)
	if !ok {
		return nil, bad("an opportunity must be a JSON object")
	}
	keys := make([]string, 0, len(obj))
	for k := range obj {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := oppInput{}
	for _, k := range keys {
		if contains(oppReadOnly, k) {
			continue
		}
		def, ok := oppFields[k]
		if !ok {
			return nil, bad("Unknown field: %s", k)
		}
		v, err := def.validate(obj[k], k)
		if err != nil {
			return nil, err
		}
		out = append(out, fieldVal{k, def.col, v})
	}
	if id := findField(out, "sfId"); needID && (id == nil || id.value == "") {
		return nil, bad("sfId (the Salesforce Opportunity Id) is required")
	}
	return out, nil
}

// vOpps validates the "opportunities" field of an account: a list of opportunities, each
// with its sfId. null means an empty list.
func vOpps(v any, k string) (any, error) {
	if v == nil {
		return []oppInput{}, nil
	}
	list, ok := v.([]any)
	if !ok {
		return nil, bad("%s must be a list", k)
	}
	seen := map[string]bool{}
	out := make([]oppInput, 0, len(list))
	for i, item := range list {
		o, err := validateOpp(item, true)
		if err != nil {
			return nil, bad("%s[%d]: %s", k, i, err.Error())
		}
		key := sfKey(findField(o, "sfId").value.(string))
		if seen[key] {
			return nil, bad("%s[%d]: the same sfId appears twice", k, i)
		}
		seen[key] = true
		out = append(out, o)
	}
	return out, nil
}

// primaryOpp is the renewal the account's term end comes from: among the opportunities of a
// renewal type that have a term end, the earliest one (the larger renewal amount on a tie).
func primaryOpp(opps []Opportunity) *Opportunity {
	var best *Opportunity
	amount := func(o *Opportunity) float64 {
		if o.RenewalAmount == nil {
			return 0
		}
		return *o.RenewalAmount
	}
	for i := range opps {
		o := &opps[i]
		if o.TermEnd == nil || !contains(renewalTypes, o.Type) {
			continue
		}
		if best == nil || *o.TermEnd < *best.TermEnd || *o.TermEnd == *best.TermEnd && amount(o) > amount(best) {
			best = o
		}
	}
	return best
}

// sentTermEnd reports whether a request gives the account a term end of its own.
func sentTermEnd(f []fieldVal) bool {
	t := findField(f, "termEnd")
	return t != nil && t.value != nil
}

// replaceOpps makes the account's opportunities exactly the given list: new ones are added,
// known ones (same sfId) get the fields that were sent, the rest are removed. Then the
// account's renewal fields are brought in line with the primary renewal. keepTermEnd says the
// same request gave a term end, which stands when the list has no primary renewal (a renewal
// that just closed, with the next one not opened yet).
func replaceOpps(tx querier, acct row, list []oppInput, source string, keepTermEnd bool) error {
	ts := nowISO()
	hadPrimary := primaryOpp(acct.Opps) != nil && !keepTermEnd
	keep := map[string]bool{}
	added := 0
	for _, o := range list {
		sfID := findField(o, "sfId").value.(string)
		keep[sfKey(sfID)] = true
		var id int64
		err := tx.QueryRow("SELECT id FROM opportunities WHERE substr(sf_id, 1, 15) = ?", sfKey(sfID)).Scan(&id)
		switch {
		case err == sql.ErrNoRows:
			cols, vals := []string{"account_id", "updated_at"}, []any{acct.ID, ts}
			for _, fv := range o {
				cols, vals = append(cols, fv.col), append(vals, fv.value)
			}
			if _, err := tx.Exec("INSERT INTO opportunities("+strings.Join(cols, ",")+") VALUES("+placeholders(len(cols))+")", vals...); err != nil {
				return err
			}
			added++
		case err != nil:
			return err
		default: // known: it may also have moved here from another account
			sets, vals := []string{"account_id = ?", "updated_at = ?"}, []any{acct.ID, ts}
			for _, fv := range o {
				if fv.key != "sfId" {
					sets, vals = append(sets, fv.col+" = ?"), append(vals, fv.value)
				}
			}
			if _, err := tx.Exec("UPDATE opportunities SET "+strings.Join(sets, ", ")+" WHERE id = ?", append(vals, id)...); err != nil {
				return err
			}
		}
	}
	removed := 0
	for _, o := range acct.Opps {
		if !keep[sfKey(o.SfID)] {
			if _, err := tx.Exec("DELETE FROM opportunities WHERE id = ?", o.ID); err != nil {
				return err
			}
			removed++
		}
	}
	if added > 0 || removed > 0 {
		if err := logActivity(tx, acct.ID, acct.Name, "opportunities",
			fmt.Sprintf("%d open", len(acct.Opps)), fmt.Sprintf("%d open", len(list))); err != nil {
			return err
		}
	}
	return syncPrimaryOpp(tx, acct.ID, hadPrimary, source)
}

// syncPrimaryOpp copies the term end, AutoRenew and renewal status of the primary renewal to
// the account. With no primary renewal the term end is cleared, but only when there was one
// before: a term end typed in for an account that never had opportunities stays.
func syncPrimaryOpp(tx querier, accountID int64, hadPrimary bool, source string) error {
	acct, err := getRow(tx, strconv.FormatInt(accountID, 10))
	if err != nil {
		return err
	}
	var want []fieldVal
	if p := primaryOpp(acct.Opps); p != nil {
		want = append(want, fieldVal{"termEnd", "term_end", *p.TermEnd}, fieldVal{"renewalStatus", "renewal_status", p.RenewalStatus})
		if p.Autorenew != nil {
			want = append(want, fieldVal{"autorenew", "autorenew", ptrBool(p.Autorenew)})
		}
	} else if hadPrimary {
		want = append(want, fieldVal{"termEnd", "term_end", nil})
	}
	var sets []string
	var vals []any
	var changes []fieldVal
	for _, c := range want {
		if !sameValue(acct.col(c.col), c.value) {
			changes = append(changes, c)
			sets, vals = append(sets, c.col+" = ?"), append(vals, c.value)
		}
	}
	if len(changes) == 0 {
		return nil
	}
	ts := nowISO()
	stamp := "manual_updated_at"
	switch {
	case isAISource(source):
		stamp = "ai_updated_at"
	case source == sourceSF:
		stamp = "sf_updated_at"
	}
	vals = append(vals, ts, ts, acct.ID)
	if _, err := tx.Exec("UPDATE accounts SET "+strings.Join(sets, ", ")+", "+stamp+" = ?, updated_at = ? WHERE id = ?", vals...); err != nil {
		return err
	}
	for _, c := range changes {
		if err := logActivity(tx, acct.ID, acct.Name, c.key, acct.col(c.col), c.value); err != nil {
			return err
		}
	}
	return nil
}

// col returns the stored value of a column, normalised like validator output.
func (o Opportunity) col(c string) any {
	switch c {
	case "sf_id":
		return o.SfID
	case "name":
		return o.Name
	case "type":
		return o.Type
	case "stage":
		return o.Stage
	case "close_date":
		return ptrStr(o.CloseDate)
	case "term_end":
		return ptrStr(o.TermEnd)
	case "term_type":
		return o.TermType
	case "autorenew":
		return ptrBool(o.Autorenew)
	case "subdomain":
		return o.Subdomain
	case "renewal_rep":
		return o.RenewalRep
	case "renewal_rep_manager":
		return o.RenewalRepManager
	case "renewal_amount":
		return ptrNum(o.RenewalAmount)
	case "risk_most_likely":
		return ptrNum(o.RiskMostLikely)
	case "risk_best":
		return ptrNum(o.RiskBest)
	case "risk_worst":
		return ptrNum(o.RiskWorst)
	case "renewal_status":
		return o.RenewalStatus
	case "csg_notes":
		return o.CsgNotes
	case "next_step":
		return o.NextStep
	case "next_step_date":
		return ptrStr(o.NextStepDate)
	case "current_status":
		return o.CurrentStatus
	case "current_status_date":
		return ptrStr(o.CurrentStatusDate)
	}
	return nil
}

func getOpp(q querier, id string) (Opportunity, error) {
	n, err := strconv.ParseInt(id, 10, 64)
	if err == nil {
		o, err := scanOpp(q.QueryRow("SELECT "+oppCols+" FROM opportunities WHERE id = ?", n))
		if err == nil || err != sql.ErrNoRows {
			return o, err
		}
	}
	return Opportunity{}, &httpError{404, fmt.Sprintf("Opportunity %s not found", id)}
}

// updateOpp changes fields of one opportunity. From the AI it is a plain save of what
// Salesforce holds. From a person only the editable fields (sfOppFields) are accepted, and
// they go to Salesforce first: if Salesforce refuses, or holds a value newer than the one
// shown here (and force is not set), nothing is saved.
func (a *App) updateOpp(id string, body any, source string, force bool) (Opportunity, error) {
	in, err := validateOpp(body, false)
	if err != nil {
		return Opportunity{}, err
	}
	cur, err := getOpp(a.db, id)
	if err != nil {
		return cur, err
	}
	var changes []fieldVal
	for _, fv := range in {
		if !sameValue(cur.col(fv.col), fv.value) {
			if fv.key == "sfId" {
				return cur, bad("sfId cannot be changed")
			}
			changes = append(changes, fv)
		}
	}
	if len(changes) == 0 {
		return cur, nil
	}
	var res *mtmSyncResult
	if !isAISource(source) {
		var push []sfChange
		for _, c := range changes {
			name, ok := sfOppFields[c.key]
			if !ok {
				return cur, bad("%s comes from Salesforce and cannot be changed here", c.key)
			}
			push = append(push, sfChange{c.key, name, cur.col(c.col), c.value})
		}
		if res, err = pushSF("Opportunity", cur.SfID, push, force); err != nil {
			return cur, err
		}
		if pushed(res) {
			changes = append(changes, readOppStamps(cur, changes)...)
		}
	}
	var out Opportunity
	err = inTx(a.db, func(tx *sql.Tx) error {
		acct, err := getRow(tx, strconv.FormatInt(cur.AccountID, 10))
		if err != nil {
			return err
		}
		sets, vals := []string{"updated_at = ?"}, []any{nowISO()}
		for _, c := range changes {
			sets, vals = append(sets, c.col+" = ?"), append(vals, c.value)
		}
		if _, err := tx.Exec("UPDATE opportunities SET "+strings.Join(sets, ", ")+" WHERE id = ?", append(vals, cur.ID)...); err != nil {
			return err
		}
		for _, c := range changes {
			if err := logActivity(tx, acct.ID, acct.Name, "opportunity."+c.key, cur.col(c.col), c.value); err != nil {
				return err
			}
		}
		if err := syncPrimaryOpp(tx, acct.ID, primaryOpp(acct.Opps) != nil, source); err != nil {
			return err
		}
		if pushed(res) { // a person's change that Salesforce took: the account shows when and what
			if err := markPushed(tx, acct.ID, acct.Name, pushedWhat(changes)); err != nil {
				return err
			}
		}
		out, err = getOpp(tx, id)
		return err
	})
	out.SfSync = res
	return out, err
}

// exportOpps is the opportunities of an account as POST /api/import takes them back.
func exportOpps(opps []Opportunity) []map[string]any {
	out := make([]map[string]any, 0, len(opps))
	for _, o := range opps {
		out = append(out, map[string]any{
			"sfId": o.SfID, "name": o.Name, "type": o.Type, "stage": o.Stage, "closeDate": o.CloseDate, "termEnd": o.TermEnd,
			"termType": o.TermType, "autorenew": o.Autorenew, "subdomain": o.Subdomain, "renewalRep": o.RenewalRep,
			"renewalRepManager": o.RenewalRepManager, "renewalAmount": o.RenewalAmount, "riskMostLikely": o.RiskMostLikely,
			"riskBest": o.RiskBest, "riskWorst": o.RiskWorst, "renewalStatus": o.RenewalStatus, "csgNotes": o.CsgNotes,
			"nextStep": o.NextStep, "nextStepDate": o.NextStepDate, "currentStatus": o.CurrentStatus,
			"currentStatusDate": o.CurrentStatusDate,
		})
	}
	return out
}
