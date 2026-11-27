package main

// Tests for what the Hernan and Haroldo views added: the extra account fields, open
// renewals and their write-back to Salesforce, tasks, the feed, the contact log, saved views
// and settings.

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const (
	acmeSfID  = "0014W00002OM7TCQA1"
	acmeLink  = "https://pagerduty.lightning.force.com/lightning/r/Account/" + acmeSfID + "/view"
	oppRenew  = "0064W00001AAAAAQA1"
	oppUpsell = "0064W00001BBBBBQA1"
	oppNew    = "0064W00001CCCCCQA1"
)

// recordSF stands in for the sf CLI where one record is read and patched: it holds the
// record's fields, answers the picklist lookups, and keeps every patch it was sent.
type recordSF struct {
	fields    map[string]any
	patches   []map[string]any
	calls     int
	failPatch error
	failAll   error
}

func (f *recordSF) run(args ...string) ([]byte, error) {
	f.calls++
	if f.failAll != nil {
		return nil, f.failAll
	}
	result := func(records ...any) ([]byte, error) {
		return json.Marshal(map[string]any{"status": 0, "result": map[string]any{"records": records}})
	}
	switch {
	case args[0] == "data" && args[1] == "query" && strings.Contains(args[4], "FROM TaskStatus"):
		return result(map[string]any{"MasterLabel": "Not Started", "IsClosed": false},
			map[string]any{"MasterLabel": "In Progress", "IsClosed": false}, map[string]any{"MasterLabel": "Completed", "IsClosed": true})
	case args[0] == "data" && args[1] == "query":
		rec := map[string]any{"Id": "x"}
		for k, v := range f.fields {
			rec[k] = v
		}
		return result(rec)
	case args[0] == "sobject" && args[1] == "describe":
		pick := func(name string, values ...string) ([]byte, error) {
			vals := []any{map[string]any{"active": false, "value": "Retired"}}
			for _, v := range values {
				vals = append(vals, map[string]any{"active": true, "value": v})
			}
			return json.Marshal(map[string]any{"status": 0, "result": map[string]any{"fields": []any{
				map[string]any{"name": "Name", "picklistValues": []any{}}, map[string]any{"name": name, "picklistValues": vals}}}})
		}
		if args[3] == "Task" {
			return pick("Status", "Not Started", "In Progress", "Completed")
		}
		return pick("Renewal_Status__c", "Red", "Yellow", "Green")
	case args[0] == "api" && args[1] == "request":
		if f.failPatch != nil {
			return nil, f.failPatch
		}
		for i, a := range args {
			if a == "-b" {
				raw, err := os.ReadFile(strings.TrimPrefix(args[i+1], "@"))
				if err != nil {
					return nil, err
				}
				var body map[string]any
				json.Unmarshal(raw, &body)
				f.patches = append(f.patches, body)
				for k, v := range body {
					f.fields[k] = v
				}
			}
		}
		return []byte("HTTP/1.1 204\r\n"), nil
	}
	return nil, errors.New("unexpected sf call: " + strings.Join(args, " "))
}

func newMergeApp(t *testing.T, sf *recordSF) *App {
	t.Helper()
	useDefaultBuckets()
	db, err := openDB(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if sf == nil {
		sf = &recordSF{failAll: errors.New("sf must not be called in this test")}
	}
	old := sfRun
	sfRun = sf.run
	t.Cleanup(func() { sfRun = old })
	t.Setenv("MINICRM_SF_SYNC", "")
	return &App{db: db}
}

func mustAccount(t *testing.T, a *App, id string) Account {
	t.Helper()
	r, err := getRow(a.db, id)
	if err != nil {
		t.Fatal(err)
	}
	return present(r, "2026-11-25")
}

func str(p *string) string {
	if p == nil {
		return "<nil>"
	}
	return *p
}

func wantErr(t *testing.T, err error, status int, part string) {
	t.Helper()
	var he *httpError
	if !errors.As(err, &he) || he.status != status || !strings.Contains(he.msg, part) {
		t.Errorf("error = %v, want %d containing %q", err, status, part)
	}
}

func TestRecommendations(t *testing.T) {
	a := newMergeApp(t, nil)
	r, err := a.createAccount(mustJSON(t, `{"name": "Acme", "recommendations": {"plan": "Business", "asOf": "2026-11-26", "why": "Renews in 3 days",
		"adopt": [{"title": "Unused services", "evidence": "14 of 42", "ask": "Clean up?"}], "expand": []}}`), "ai")
	if err != nil {
		t.Fatal(err)
	}
	want := `{"adopt":[{"ask":"Clean up?","evidence":"14 of 42","title":"Unused services"}],"asOf":"2026-11-26","expand":[],"plan":"Business","why":"Renews in 3 days"}`
	if got := string(present(r, "2026-11-26").Recommendations); got != want {
		t.Errorf("recommendations = %s\n            want %s", got, want)
	}
	for body, part := range map[string]string{
		`{"recommendations": {"bogus": 1}}`: "Unknown field: recommendations.bogus",
		`{"recommendations": {"adopt": [{"title": "a"}, {"title": "b"}, {"title": "c"}, {"title": "d"}]}}`: "up to 3",
		`{"recommendations": {"verify": [{"evidence": "x"}]}}`:                                             "title is required",
		`{"recommendations": {"expand": [{"title": "a", "price": 1}]}}`:                                    "Unknown field: recommendations.expand[0].price",
		`{"recommendations": {"asOf": "yesterday"}}`:                                                       "asOf must be a day",
	} {
		_, err := a.updateAccount("1", mustJSON(t, body), "ai")
		wantErr(t, err, 400, part)
	}
	// Only the AI fills them in: a person's change is refused.
	_, err = a.updateAccount("1", mustJSON(t, `{"recommendations": null}`), "")
	wantErr(t, err, 400, "filled in by an update")
	if r, err = a.updateAccount("1", mustJSON(t, `{"recommendations": null}`), "ai"); err != nil || string(present(r, "2026-11-26").Recommendations) != "null" {
		t.Errorf("null did not clear the recommendations (err %v)", err)
	}
}

func TestNewAccountFields(t *testing.T) {
	a := newMergeApp(t, nil)
	r, err := a.createAccount(mustJSON(t, `{"name": "Acme", "accountLink": "`+acmeLink+`", "pdArr": 42000, "country": "Chile",
		"activeSubdomains": 2, "ewsM3": 61, "ewsAsOf": "2026-11-20T08:00:00.000+0000", "contactStatus": "Following up",
		"lastChannel": "Slack", "nextFollowup": "2026-12-01", "followupNote": "send deck",
		"adoption": {"plan": "Business", "users": 40, "integ": ["Slack", "Jira"], "sso": true},
		"engagement": {"emailInLast": "2026-11-18", "callCount": 3}}`), "ai")
	if err != nil {
		t.Fatal(err)
	}
	p := present(r, "2026-11-25")
	if p.SfID != acmeSfID {
		t.Errorf("sfId = %q, want the id in the Salesforce link", p.SfID)
	}
	// "pdArr" is still read in a request, and ignored
	if p.Country != "Chile" || p.ActiveSubdomains == nil || *p.ActiveSubdomains != 2 {
		t.Errorf("fields not stored: %+v", p)
	}
	if str(p.EwsAsOf) != "2026-11-20" {
		t.Errorf("ewsAsOf = %s, want the day of the Salesforce time", str(p.EwsAsOf))
	}
	if str(p.ContactStatus) != "Following up" || str(p.LastChannel) != "Slack" || p.FollowupNote != "send deck" {
		t.Errorf("tracking not stored: %+v", p)
	}
	if got := string(p.Adoption); got != `{"integ":["Slack","Jira"],"plan":"Business","sso":true,"users":40}` {
		t.Errorf("adoption = %s", got)
	}
	if got := string(p.Engagement); got != `{"callCount":3,"emailInLast":"2026-11-18"}` {
		t.Errorf("engagement = %s", got)
	}
	// Sending the same object again is not a change.
	before := r.UpdatedAt
	r, err = a.updateAccount("1", mustJSON(t, `{"adoption": {"users": 40, "sso": true, "plan": "Business", "integ": ["Slack", "Jira"]}}`), "ai")
	if err != nil || r.UpdatedAt != before {
		t.Errorf("same adoption counted as a change (err %v)", err)
	}
	for body, part := range map[string]string{
		`{"adoption": {"bogus": 1}}`:                           "Unknown field: adoption.bogus",
		`{"adoption": {"plan": {"a": 1}}}`:                     "adoption.plan must be",
		`{"contactStatus": "Ghosted"}`:                         "contactStatus must be one of",
		`{"sfId": "not-an-id"}`:                                "sfId must be",
		`{"activeSubdomains": 1.5}`:                            "whole number",
		`{"followupNote": "` + strings.Repeat("x", 121) + `"}`: "at most 120",
	} {
		_, err := a.updateAccount("1", mustJSON(t, body), "")
		wantErr(t, err, 400, part)
	}
	// An account without the new fields reports them empty, not missing.
	if _, err := a.createAccount(mustJSON(t, `{"name": "Plain"}`), ""); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(mustAccount(t, a, "2"))
	for _, want := range []string{`"adoption":null`, `"opportunities":[]`, `"contacts":[]`, `"sfId":""`} {
		if strings.Contains(string(raw), `"pdArr"`) {
			t.Error("account JSON still has pdArr")
		}
		if !strings.Contains(string(raw), want) {
			t.Errorf("account JSON lacks %s", want)
		}
	}
}

func TestOpportunitiesSetTheRenewal(t *testing.T) {
	a := newMergeApp(t, nil)
	if _, err := a.createAccount(mustJSON(t, `{"name": "Acme", "termEnd": "2030-01-31", "autorenew": false, "renewalStatus": "Yellow"}`), ""); err != nil {
		t.Fatal(err)
	}
	patch := func(body string) Account {
		t.Helper()
		r, err := a.updateAccount("1", mustJSON(t, body), "ai")
		if err != nil {
			t.Fatal(err)
		}
		return present(r, "2026-11-25")
	}
	// No renewals, and there never were any: the typed term end stays.
	if p := patch(`{"opportunities": []}`); str(p.TermEnd) != "2030-01-31" {
		t.Errorf("term end = %s, want it kept", str(p.TermEnd))
	}
	// The earliest term end among the renewal types wins; other types do not count.
	p := patch(`{"termEnd": "2031-01-01", "opportunities": [
		{"sfId": "` + oppRenew + `", "name": "Acme renewal", "type": "Renewal", "termEnd": "2027-03-31", "closeDate": "2027-03-31", "autorenew": false, "renewalStatus": "Red"},
		{"sfId": "` + oppUpsell + `", "type": "Renewal w/ Upsell", "termEnd": "2027-01-31", "closeDate": "2027-02-15", "autorenew": true, "renewalStatus": "Green"},
		{"sfId": "` + oppNew + `", "type": "New Business", "termEnd": "2026-12-01", "closeDate": "2026-12-01"}]}`)
	if str(p.TermEnd) != "2027-01-31" || p.Autorenew == nil || !*p.Autorenew || p.RenewalStatus != "Green" {
		t.Errorf("account = %s / %v / %s, want the Renewal w/ Upsell values", str(p.TermEnd), p.Autorenew, p.RenewalStatus)
	}
	if len(p.Opportunities) != 3 || p.Opportunities[0].SfID != oppNew {
		t.Errorf("opportunities = %+v, want 3 with the earliest close date first", p.Opportunities)
	}
	// Sending a known opportunity again updates it, keeping the fields that were not sent.
	p = patch(`{"opportunities": [{"sfId": "` + oppRenew + `", "riskWorst": 5000}]}`)
	if len(p.Opportunities) != 1 || p.Opportunities[0].Name != "Acme renewal" || *p.Opportunities[0].RiskWorst != 5000 {
		t.Errorf("opportunities = %+v", p.Opportunities)
	}
	if str(p.TermEnd) != "2027-03-31" || p.RenewalStatus != "Red" || *p.Autorenew {
		t.Errorf("account = %s / %s, want the remaining renewal's values", str(p.TermEnd), p.RenewalStatus)
	}
	// The last renewal is gone: month-to-month.
	if p = patch(`{"opportunities": []}`); p.TermEnd != nil || p.TermType != "Evergreen" {
		t.Errorf("term end = %s, want none", str(p.TermEnd))
	}
	// The renewal closed and the next one is not open yet, but the request knows the term end.
	patch(`{"opportunities": [{"sfId": "` + oppRenew + `", "type": "Renewal", "termEnd": "2027-03-31"}]}`)
	if p = patch(`{"termEnd": "2028-03-31", "opportunities": []}`); str(p.TermEnd) != "2028-03-31" || p.TermType != "Termed" {
		t.Errorf("term end = %s, want the one that was sent", str(p.TermEnd))
	}
	for body, part := range map[string]string{
		`{"opportunities": [{"name": "x"}]}`:                                                   "sfId (the Salesforce Opportunity Id) is required",
		`{"opportunities": [{"sfId": "` + oppRenew + `"}, {"sfId": "` + oppRenew[:15] + `"}]}`: "appears twice",
		`{"opportunities": [{"sfId": "` + oppRenew + `", "bogus": 1}]}`:                        "Unknown field: bogus",
		`{"opportunities": {}}`: "must be a list",
	} {
		_, err := a.updateAccount("1", mustJSON(t, body), "ai")
		wantErr(t, err, 400, part)
	}
}

// newOppApp has one account with one renewal, and Salesforce holding the same values.
func newOppApp(t *testing.T) (*App, *recordSF) {
	t.Helper()
	sf := &recordSF{fields: map[string]any{"Renewal_Risk__c": nil, "RenewalRiskBestCase__c": nil,
		"RenewalRiskWorstCase__c": 1000.0, "Renewal_Status__c": "Yellow", "CSM_Notes__c": "old note"}}
	a := newMergeApp(t, sf)
	if _, err := a.createAccount(mustJSON(t, `{"name": "Acme", "opportunities": [{"sfId": "`+oppRenew+`", "type": "Renewal",
		"termEnd": "2027-03-31", "stage": "Open", "riskWorst": 1000, "renewalStatus": "Yellow", "csgNotes": "old note"}]}`), "ai"); err != nil {
		t.Fatal(err)
	}
	return a, sf
}

func TestOppEditGoesToSalesforceFirst(t *testing.T) {
	a, sf := newOppApp(t)
	o, err := a.updateOpp("1", mustJSON(t, `{"riskWorst": 2500, "renewalStatus": "Red"}`), "", false)
	if err != nil {
		t.Fatal(err)
	}
	if o.SfSync == nil || o.SfSync.Status != "synced" || *o.RiskWorst != 2500 || o.RenewalStatus != "Red" {
		t.Errorf("result %+v", o)
	}
	if len(sf.patches) != 1 || sf.patches[0]["RenewalRiskWorstCase__c"] != 2500.0 || sf.patches[0]["Renewal_Status__c"] != "Red" || len(sf.patches[0]) != 2 {
		t.Errorf("sent %v, want only the two changed fields", sf.patches)
	}
	// The account's renewal status follows its primary renewal.
	if p := mustAccount(t, a, "1"); p.RenewalStatus != "Red" {
		t.Errorf("account renewal status = %q", p.RenewalStatus)
	}
	// An empty box clears the Salesforce field.
	if _, err = a.updateOpp("1", mustJSON(t, `{"renewalStatus": "", "riskWorst": null}`), "", false); err != nil {
		t.Fatal(err)
	}
	if last := sf.patches[len(sf.patches)-1]; last["Renewal_Status__c"] != nil || last["RenewalRiskWorstCase__c"] != nil {
		t.Errorf("sent %v, want nulls", last)
	}
	// Nothing changed: nothing is sent.
	n := sf.calls
	if _, err = a.updateOpp("1", mustJSON(t, `{"csgNotes": "old note"}`), "", false); err != nil || sf.calls != n {
		t.Errorf("an unchanged save called sf (err %v)", err)
	}
	// A field a person may not edit here.
	_, err = a.updateOpp("1", mustJSON(t, `{"stage": "Closed Won"}`), "", false)
	wantErr(t, err, 400, "stage comes from Salesforce")
	_, err = a.updateOpp("99", mustJSON(t, `{"csgNotes": "x"}`), "", false)
	wantErr(t, err, 404, "Opportunity 99 not found")
}

// A person edits the next step and the current status too. Salesforce keeps the day each
// last changed; a person cannot set those days, and after the edit they are read back.
func TestOppNextStepAndCurrentStatus(t *testing.T) {
	a, sf := newOppApp(t)
	sf.fields["NextStep"], sf.fields["Current_Status__c"] = nil, nil
	// What Salesforce will answer once it has taken the edit.
	sf.fields["Next_Steps_Last_Modified_Date__c"] = "2026-11-26T21:30:00.000+0000"
	sf.fields["Current_Status_Last_Modified__c"] = "2026-11-20T10:00:00.000+0000"
	o, err := a.updateOpp("1", mustJSON(t, `{"nextStep": "Send the proposal"}`), "", false)
	if err != nil {
		t.Fatal(err)
	}
	if o.SfSync == nil || o.SfSync.Status != "synced" || o.NextStep != "Send the proposal" || str(o.NextStepDate) != "2026-11-26" {
		t.Errorf("after the next step: %+v", o)
	}
	if o.CurrentStatusDate != nil {
		t.Errorf("current status date = %s, want it untouched: its text was not edited", str(o.CurrentStatusDate))
	}
	if len(sf.patches) != 1 || len(sf.patches[0]) != 1 || sf.patches[0]["NextStep"] != "Send the proposal" {
		t.Errorf("sent %v, want only the next step", sf.patches)
	}
	if p := mustAccount(t, a, "1"); p.SfPushedWhat != "Next step" {
		t.Errorf("the account says %q was written to Salesforce", p.SfPushedWhat)
	}
	o, err = a.updateOpp("1", mustJSON(t, `{"currentStatus": "Waiting for legal"}`), "", false)
	if err != nil || o.CurrentStatus != "Waiting for legal" || str(o.CurrentStatusDate) != "2026-11-20" || sf.fields["Current_Status__c"] != "Waiting for legal" {
		t.Errorf("after the current status: %v %+v", err, o)
	}
	// The days belong to Salesforce.
	for _, k := range []string{"nextStepDate", "currentStatusDate"} {
		_, err = a.updateOpp("1", mustJSON(t, `{"`+k+`": "2026-12-01"}`), "", false)
		wantErr(t, err, 400, k+" comes from Salesforce")
	}
	// With the sync off the text is kept here only and no day is read.
	t.Setenv("MINICRM_SF_SYNC", "off")
	n := sf.calls
	o, err = a.updateOpp("1", mustJSON(t, `{"nextStep": "Typed while off"}`), "", false)
	if err != nil || o.NextStep != "Typed while off" || str(o.NextStepDate) != "2026-11-26" || sf.calls != n {
		t.Errorf("sync off: %v %+v (sf calls %d -> %d)", err, o, n, sf.calls)
	}
}

// What an update fills in cannot be changed by a person: only their own tracking and the MTM
// comments can. The AI may write every field.
func TestAccountFieldsAPersonMayChange(t *testing.T) {
	a := newMergeApp(t, nil)
	t.Setenv("MINICRM_SF_SYNC", "off")
	if _, err := a.createAccount(mustJSON(t, `{"name": "Acme", "arr": 100, "details": "from the AI", "accountOwner": "Jane Doe"}`), "ai"); err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{
		`{"name": "Acme Inc"}`, `{"sfId": "` + acmeSfID + `"}`, `{"accountLink": "` + acmeLink + `"}`, `{"accountOwner": "X"}`,
		`{"accountOwnerLink": "https://example.slack.com/team/U1"}`, `{"renewalManager": "X"}`,
		`{"renewalManagerLink": "https://example.slack.com/team/U2"}`, `{"slackChannel": "#x"}`, `{"arr": 5}`,
		`{"country": "Chile"}`, `{"team": "West"}`, `{"activeSubdomains": 2}`, `{"details": "mine"}`, `{"termEnd": "2030-01-31"}`,
		`{"autorenew": true}`, `{"renewalStatus": "Red"}`, `{"ews": 50}`, `{"subdomain": "acme"}`, `{"ewsM1": 1}`, `{"ewsM3": 1}`,
		`{"ewsM6": 1}`, `{"ewsAsOf": "2026-11-20"}`, `{"lastEmail": "2026-11-20"}`, `{"lastGong": "2026-11-20"}`,
		`{"lastGongMine": "2026-11-20"}`, `{"lastEngDate": "2026-11-20"}`, `{"lastEngType": "Call"}`, `{"lastEngSubject": "QBR"}`,
		`{"adoption": {"users": 4}}`, `{"engagement": {"callCount": 1}}`, `{"opportunities": []}`,
		`{"extra_notes": "must not be kept", "arr": 5}`, `{"notes": "must not be kept", "arr": 5}`,
	} {
		_, err := a.updateAccount("1", mustJSON(t, body), "")
		wantErr(t, err, 400, "is filled in by an update and cannot be changed here")
	}
	p := mustAccount(t, a, "1")
	if p.Name != "Acme" || p.Details != "from the AI" || p.NoteCount != 0 || p.ManualUpdatedAt != nil {
		t.Errorf("a refused change left something behind: %+v", p)
	}
	// A value that is already there is not a change, so a form that sends it back is fine.
	if _, err := a.updateAccount("1", mustJSON(t, `{"details": "from the AI", "risk": "Yes"}`), ""); err != nil {
		t.Errorf("an unchanged value was refused: %v", err)
	}
	r, err := a.updateAccount("1", mustJSON(t, `{"cadence": "Weekly", "extra_notes": "called them", "mtmComments": "11/26/26 note",
		"contactStatus": "Following up", "lastContact": "2026-11-25", "lastChannel": "Slack", "nextFollowup": "2026-12-01",
		"followupNote": "send deck", "replyDismissed": "2026-11-25"}`), "")
	if err != nil {
		t.Fatal(err)
	}
	p = present(r, "2026-11-26")
	if str(p.Risk) != "Yes" || str(p.Cadence) != "Weekly" || p.NoteCount != 1 || p.MtmComments != "11/26/26 note" || p.FollowupNote != "send deck" {
		t.Errorf("a person's own fields were not saved: %+v", p)
	}
	// The field is extra_notes in an answer. Its earlier name, notes, still adds a note, and
	// extra_notes is the one that counts when a request carries both.
	if _, err := a.updateAccount("1", mustJSON(t, `{"notes": "under the old name"}`), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.updateAccount("1", mustJSON(t, `{"notes": "dropped", "extra_notes": "under the new name"}`), ""); err != nil {
		t.Fatal(err)
	}
	p = mustAccount(t, a, "1")
	raw, _ := json.Marshal(p)
	var got struct {
		ExtraNotes []struct{ Text string } `json:"extra_notes"`
		Notes      any                     `json:"notes"`
	}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if got.Notes != nil || len(got.ExtraNotes) != 3 || got.ExtraNotes[0].Text != "under the new name" || got.ExtraNotes[1].Text != "under the old name" {
		t.Errorf("the account's notes: %s", raw)
	}
	// The AI writes every field.
	r, err = a.updateAccount("1", mustJSON(t, `{"details": "new summary", "arr": 200, "accountOwner": "Sam Roe", "slackChannel": "#team-acme"}`), "ai")
	if err != nil || r.Details != "new summary" || r.Arr != 200 || r.AccountOwner != "Sam Roe" {
		t.Errorf("the AI's write: %v %+v", err, r)
	}
}

func TestOppEditStopsOnANewerSalesforceValue(t *testing.T) {
	a, sf := newOppApp(t)
	sf.fields["CSM_Notes__c"] = "written in Salesforce meanwhile"
	_, err := a.updateOpp("1", mustJSON(t, `{"csgNotes": "mine"}`), "", false)
	var ce *conflictError
	if !errors.As(err, &ce) || ce.current["csgNotes"] != "written in Salesforce meanwhile" {
		t.Fatalf("error = %v, want a conflict carrying the Salesforce text", err)
	}
	if o, _ := getOpp(a.db, "1"); o.CsgNotes != "old note" || len(sf.patches) != 0 {
		t.Errorf("a conflicting edit was saved (%q) or sent (%v)", o.CsgNotes, sf.patches)
	}
	// The page answers 409 with what Salesforce holds.
	srv := httptest.NewServer(a)
	defer srv.Close()
	req, _ := http.NewRequest("PATCH", srv.URL+"/api/opportunities/1", strings.NewReader(`{"csgNotes": "mine"}`))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 409 || !strings.Contains(string(raw), `"conflict":true`) || !strings.Contains(string(raw), "written in Salesforce meanwhile") {
		t.Errorf("status %d body %s", res.StatusCode, raw)
	}
	// With force the edit goes through.
	o, err := a.updateOpp("1", mustJSON(t, `{"csgNotes": "mine"}`), "", true)
	if err != nil || o.CsgNotes != "mine" || sf.fields["CSM_Notes__c"] != "mine" {
		t.Errorf("forced edit: %v, stored %q, Salesforce %v", err, o.CsgNotes, sf.fields["CSM_Notes__c"])
	}
	// Line ends and outer spaces are not a difference.
	sf.fields["CSM_Notes__c"] = "mine\r\n"
	if _, err = a.updateOpp("1", mustJSON(t, `{"csgNotes": "mine\nand more"}`), "", false); err != nil {
		t.Errorf("a line-end difference counted as a conflict: %v", err)
	}
}

func TestOppEditProblems(t *testing.T) {
	a, sf := newOppApp(t)
	sf.failPatch = errors.New("INVALID_FIELD: bad value")
	_, err := a.updateOpp("1", mustJSON(t, `{"riskBest": 10}`), "", false)
	wantErr(t, err, 502, "Salesforce was not updated: INVALID_FIELD")
	if o, _ := getOpp(a.db, "1"); o.RiskBest != nil {
		t.Errorf("an edit Salesforce refused was saved")
	}
	// From the AI it is a plain save of what Salesforce holds: any field, and sf is not called.
	n := sf.calls
	o, err := a.updateOpp("1", mustJSON(t, `{"stage": "Negotiation", "csgNotes": "from Salesforce"}`), "ai", false)
	if err != nil || o.Stage != "Negotiation" || o.CsgNotes != "from Salesforce" || o.SfSync != nil || sf.calls != n {
		t.Errorf("AI save: %v %+v (sf calls %d -> %d)", err, o, n, sf.calls)
	}
	// With the sync off the edit is kept here only, and says so.
	t.Setenv("MINICRM_SF_SYNC", "off")
	o, err = a.updateOpp("1", mustJSON(t, `{"riskBest": 10}`), "", false)
	if err != nil || o.SfSync == nil || o.SfSync.Status != "off" || *o.RiskBest != 10 || sf.calls != n {
		t.Errorf("sync off: %v %+v", err, o)
	}
}

func TestTasks(t *testing.T) {
	sf := &recordSF{fields: map[string]any{"Status": "Not Started", "Description": nil}}
	a := newMergeApp(t, sf)
	if _, err := a.createAccount(mustJSON(t, `{"name": "Acme", "accountLink": "`+acmeLink+`"}`), ""); err != nil {
		t.Fatal(err)
	}
	res, err := a.importTasks(mustJSON(t, `{"tasks": [
		{"extId": "sfdc:00T000000000001", "title": "QBR prep", "status": "Not Started", "priority": "High", "due": "2026-12-01", "accountSfId": "`+acmeSfID[:15]+`"},
		{"extId": "sfdc:00T000000000002", "title": "Send recap", "status": "In Progress", "accountName": "Other Co"},
		{"extId": "gmail:abc", "title": "Reply about SSO", "kind": "customer", "source": "Email", "accountName": "acme"},
		{"extId": "zoom:1:0", "title": "Share the runbook", "kind": "internal", "source": "Zoom"}]}`))
	if err != nil || res.Created != 4 {
		t.Fatalf("import: %v %+v", err, res)
	}
	byExt := func() map[string]Task {
		t.Helper()
		list, err := listTasks(a.db, "")
		if err != nil {
			t.Fatal(err)
		}
		m := map[string]Task{}
		for _, x := range list {
			m[x.ExtID] = x
		}
		return m
	}
	m := byExt()
	if x := m["sfdc:00T000000000001"]; !x.Salesforce || x.State != "task" || x.Source != "Salesforce" || x.AccountID == nil || x.AccountName != "Acme" {
		t.Errorf("Salesforce task %+v", x)
	}
	if x := m["sfdc:00T000000000002"]; x.AccountID != nil || x.AccountName != "Other Co" {
		t.Errorf("task outside the book %+v", x)
	}
	if x := m["gmail:abc"]; x.State != "candidate" || x.Status != "" || x.AccountID == nil {
		t.Errorf("candidate %+v", x)
	}
	id := func(ext string) string { return itoa(byExt()[ext].ID) }

	// Another Salesforce account with the same name is not this one: the task stays outside
	// the book, with the id and name it came with.
	const twinSfID = "001000000000999AAA"
	if _, err := a.importTasks(mustJSON(t, `{"tasks": [{"extId": "sfdc:00T000000000003", "title": "Twin", "status": "Not Started", "accountSfId": "`+twinSfID+`", "accountName": "Acme"}]}`)); err != nil {
		t.Fatal(err)
	}
	if x := byExt()["sfdc:00T000000000003"]; x.AccountID != nil || x.AccountSfID != twinSfID || x.AccountName != "Acme" {
		t.Errorf("task on a same-name account outside the book %+v", x)
	}
	if _, err := a.importTasks(mustJSON(t, `{"tasks": [{"extId": "sfdc:00T000000000003", "closed": true}]}`)); err != nil {
		t.Fatal(err)
	}

	// Accepting a candidate makes it a pending task; discarding the other one stamps it.
	if x, _, err := a.updateTask(id("gmail:abc"), mustJSON(t, `{"state": "task"}`), "", false); err != nil || x.Status != "Pending" || x.Closed {
		t.Errorf("accept: %v %+v", err, x)
	}
	if x, _, err := a.updateTask(id("zoom:1:0"), mustJSON(t, `{"state": "discarded"}`), "", false); err != nil || x.DiscardedAt == nil {
		t.Errorf("discard: %v %+v", err, x)
	}
	// A later update from the AI brings neither back, and refreshes the Salesforce task.
	res, err = a.importTasks(mustJSON(t, `{"tasks": [
		{"extId": "gmail:abc", "title": "changed"}, {"extId": "zoom:1:0", "title": "changed"},
		{"extId": "sfdc:00T000000000001", "title": "QBR prep", "status": "In Progress"}]}`))
	if err != nil || res.Skipped != 2 || res.Updated != 1 || res.Created != 0 {
		t.Errorf("second import: %v %+v", err, res)
	}
	m = byExt()
	if m["gmail:abc"].Title != "Reply about SSO" || m["zoom:1:0"].State != "discarded" || m["sfdc:00T000000000001"].Status != "In Progress" || m["sfdc:00T000000000001"].Priority != "High" {
		t.Errorf("after the second import: %+v", m)
	}
	if x, _, err := a.updateTask(id("zoom:1:0"), mustJSON(t, `{"state": "candidate"}`), "", false); err != nil || x.DiscardedAt != nil || x.State != "candidate" {
		t.Errorf("restore: %v %+v", err, x)
	}
	// The CSM's own task: Done closes it, and only the three statuses exist.
	if x, _, err := a.updateTask(id("gmail:abc"), mustJSON(t, `{"status": "Done", "due": "2026-12-05"}`), "", false); err != nil || !x.Closed || str(x.Due) != "2026-12-05" {
		t.Errorf("done: %v %+v", err, x)
	}
	_, _, err = a.updateTask(id("gmail:abc"), mustJSON(t, `{"status": "Completed"}`), "", false)
	wantErr(t, err, 400, "status must be one of")
	if sf.calls != 0 {
		t.Errorf("sf was called %d times for the CSM's own tasks", sf.calls)
	}

	// A person's edit of a Salesforce task goes to Salesforce first.
	sf.fields["Status"] = "In Progress"
	x, gone, err := a.updateTask(id("sfdc:00T000000000001"), mustJSON(t, `{"comments": "11/25/26 - called"}`), "", false)
	if err != nil || gone || x.Comments != "11/25/26 - called" || x.SfSync == nil || x.SfSync.Status != "synced" {
		t.Errorf("comments: %v %+v", err, x)
	}
	if len(sf.patches) != 1 || sf.patches[0]["Description"] != "11/25/26 - called" {
		t.Errorf("sent %v", sf.patches)
	}
	_, _, err = a.updateTask(id("sfdc:00T000000000001"), mustJSON(t, `{"title": "renamed"}`), "", false)
	wantErr(t, err, 400, "title comes from Salesforce")
	// A status that closes the task takes it off the list.
	_, gone, err = a.updateTask(id("sfdc:00T000000000001"), mustJSON(t, `{"status": "Completed"}`), "", false)
	if err != nil || !gone {
		t.Errorf("close: gone %v, err %v", gone, err)
	}
	if _, still := byExt()["sfdc:00T000000000001"]; still {
		t.Errorf("a closed Salesforce task is still listed")
	}
	// "replaceSalesforce" drops the Salesforce tasks that are no longer in the list.
	res, err = a.importTasks(mustJSON(t, `{"replaceSalesforce": true, "tasks": [{"extId": "sfdc:00T000000000003", "title": "New one", "status": "Not Started"}]}`))
	if err != nil || res.Removed != 1 || res.Created != 1 {
		t.Errorf("replace: %v %+v", err, res)
	}
	if _, still := byExt()["sfdc:00T000000000002"]; still {
		t.Errorf("replaceSalesforce kept a task that was not sent")
	}

	// A task typed in gets its own id and can be deleted; a Salesforce one cannot.
	mine, err := a.createTask(mustJSON(t, `{"title": "Draft the plan", "kind": "internal", "accountId": 1}`))
	if err != nil || !strings.HasPrefix(mine.ExtID, "manual:") || mine.Status != "Pending" || mine.Source != "Other" || mine.AccountName != "Acme" {
		t.Fatalf("create: %v %+v", err, mine)
	}
	if err := a.deleteTask(itoa(mine.ID)); err != nil {
		t.Error(err)
	}
	wantErr(t, a.deleteTask(id("sfdc:00T000000000003")), 400, "cannot be deleted here")
	_, err = a.createTask(mustJSON(t, `{"kind": "internal"}`))
	wantErr(t, err, 400, "title is required")
	_, err = a.createTask(mustJSON(t, `{"title": "x", "extId": "gmail:abc"}`))
	wantErr(t, err, 409, "already exists")

	// Without "replaceSalesforce" (an update of one account), a task sent as closed is removed.
	res, err = a.importTasks(mustJSON(t, `{"tasks": [{"extId": "sfdc:00T000000000003", "closed": true}]}`))
	if err != nil || res.Removed != 1 || res.Updated != 1 {
		t.Errorf("closed: %v %+v", err, res)
	}
	if _, still := byExt()["sfdc:00T000000000003"]; still {
		t.Errorf("a Salesforce task sent as closed is still listed")
	}
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }

func TestFeed(t *testing.T) {
	a := newMergeApp(t, nil)
	if _, err := a.createAccount(mustJSON(t, `{"name": "Acme", "accountLink": "`+acmeLink+`"}`), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.replaceFeed("meeting", mustJSON(t, `{"items": [
		{"extId": "e1", "title": "Acme QBR", "startsAt": "2026-11-26T15:00:00.000+0000", "endsAt": "2026-11-26T16:00:00.000+0000", "accountSfId": "`+acmeSfID+`"},
		{"extId": "e2", "title": "Other sync", "startsAt": "2026-11-27", "accountName": "Other Co"}]}`)); err != nil {
		t.Fatal(err)
	}
	items := func() map[string]FeedItem {
		t.Helper()
		f, err := a.feed()
		if err != nil {
			t.Fatal(err)
		}
		m := map[string]FeedItem{}
		for _, it := range f["items"].([]FeedItem) {
			m[it.Kind+"/"+it.ExtID] = it
		}
		return m
	}
	m := items()
	if e := m["meeting/e1"]; str(e.StartsAt) != "2026-11-26T15:00:00Z" || e.AccountID == nil || e.AccountName != "Acme" {
		t.Errorf("e1 = %+v", e)
	}
	if e := m["meeting/e2"]; str(e.StartsAt) != "2026-11-27" || e.AccountID != nil {
		t.Errorf("e2 = %+v", e)
	}
	if _, err := a.markFeed(itoa(m["meeting/e1"].ID), mustJSON(t, `{"done": true}`)); err != nil {
		t.Fatal(err)
	}
	// A new list replaces the kind; an item that stays keeps its "done" mark.
	if _, err := a.replaceFeed("meeting", mustJSON(t, `{"items": [{"extId": "e1", "title": "Acme QBR (moved)"}, {"extId": "e3", "title": "New"}]}`)); err != nil {
		t.Fatal(err)
	}
	m = items()
	if e := m["meeting/e1"]; e.DoneAt == nil || e.Title != "Acme QBR (moved)" || e.StartsAt != nil || e.AccountID != nil {
		t.Errorf("e1 after the second load = %+v", e)
	}
	if _, kept := m["meeting/e2"]; kept || len(m) != 2 {
		t.Errorf("items after the second load: %v", m)
	}
	// Slack gives seconds since 1970; extra carries what only some kinds have.
	if _, err := a.replaceFeed("slack", mustJSON(t, `{"items": [{"extId": "C1:1795700000.000100", "startsAt": 1795700000.0001,
		"channel": "team-csm", "who": "Ana", "url": "https://slack.example/p1", "body": "can you check?", "extra": {"kind": "mention"}}]}`)); err != nil {
		t.Fatal(err)
	}
	// 1795700000 = 20783 days and 48800 seconds after 1970-01-01, which is 2026-11-26 13:33:20 UTC.
	if e := items()["slack/C1:1795700000.000100"]; str(e.StartsAt) != "2026-11-26T13:33:20Z" || string(e.Extra) != `{"kind":"mention"}` {
		t.Errorf("slack item starts %s, extra %s", str(e.StartsAt), e.Extra)
	}
	f, _ := a.feed()
	synced := f["synced"].(map[string]*string)
	if synced["meeting"] == nil || synced["slack"] == nil || synced["call"] != nil || synced["waiting"] != nil {
		t.Errorf("synced = %v", synced)
	}
	_, err := a.replaceFeed("email", mustJSON(t, `{"items": []}`))
	wantErr(t, err, 404, "Unknown feed kind")
	_, err = a.replaceFeed("call", mustJSON(t, `{"items": [{"title": "no id"}]}`))
	wantErr(t, err, 400, "extId is required")
	_, err = a.replaceFeed("call", mustJSON(t, `{"items": [{"extId": "c1", "url": "javascript:alert(1)"}]}`))
	wantErr(t, err, 400, "url must be a web link")
	_, err = a.markFeed("999", mustJSON(t, `{"done": true}`))
	wantErr(t, err, 404, "Feed item 999 not found")
}

func TestContactLog(t *testing.T) {
	a := newMergeApp(t, nil)
	if _, err := a.createAccount(mustJSON(t, `{"name": "Acme"}`), ""); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < maxContacts+2; i++ {
		if _, err := a.addContact("1", mustJSON(t, `{"date": "2026-11-24", "channel": "Email", "status": "Contacted", "note": "n`+itoa(int64(i))+`"}`)); err != nil {
			t.Fatal(err)
		}
	}
	r, err := a.addContact("1", mustJSON(t, `{"date": "2026-11-25", "channel": "Call"}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Contacts) != maxContacts || r.Contacts[0].Channel != "Call" || r.Contacts[1].Note != "n51" || r.Contacts[maxContacts-1].Note != "n3" {
		t.Errorf("log has %d entries, first %+v, last %+v", len(r.Contacts), r.Contacts[0], r.Contacts[len(r.Contacts)-1])
	}
	if r, err = a.deleteContact("1", itoa(r.Contacts[0].ID)); err != nil || len(r.Contacts) != maxContacts-1 || r.Contacts[0].Note != "n51" {
		t.Errorf("delete: %v, %d left", err, len(r.Contacts))
	}
	_, err = a.addContact("1", mustJSON(t, `{"channel": "Fax"}`))
	wantErr(t, err, 400, "channel must be one of")
	_, err = a.deleteContact("1", "99999")
	wantErr(t, err, 404, "Contact log entry 99999 not found")
	_, err = a.addContact("9", mustJSON(t, `{}`))
	wantErr(t, err, 404, "Account 9 not found")
	// The list of accounts carries the log too.
	all, err := allAccounts(a.db, "2026-11-25")
	if err != nil || len(all[0].Contacts) != maxContacts-1 {
		t.Errorf("list: %v, %d entries", err, len(all[0].Contacts))
	}
}

func TestViewsAndSettings(t *testing.T) {
	a := newMergeApp(t, nil)
	v, err := a.saveView(0, mustJSON(t, `{"name": " Renewals Q1 ", "config": {"columns": ["name", "arr"], "sort": {"key": "arr", "dir": "desc"}}}`), false)
	if err != nil || v.Name != "Renewals Q1" || string(v.Config) != `{"columns":["name","arr"],"sort":{"dir":"desc","key":"arr"}}` {
		t.Fatalf("create: %v %+v", err, v)
	}
	_, err = a.saveView(0, mustJSON(t, `{"name": "renewals q1", "config": {}}`), false)
	wantErr(t, err, 409, "already exists")
	_, err = a.saveView(0, mustJSON(t, `{"name": "hernan", "config": {}}`), false)
	wantErr(t, err, 400, "built-in view")
	_, err = a.saveView(0, mustJSON(t, `{"name": "No config"}`), false)
	wantErr(t, err, 400, "name and config are required")
	_, err = a.saveView(0, mustJSON(t, `{"name": "Bad", "config": []}`), false)
	wantErr(t, err, 400, "config must be an object")
	if v, err = a.saveView(v.ID, mustJSON(t, `{"name": "Renewals"}`), false); err != nil || v.Name != "Renewals" || !strings.Contains(string(v.Config), "columns") {
		t.Errorf("rename: %v %+v", err, v)
	}
	// Restoring an export file replaces the view of the same name.
	if _, err = a.saveView(0, mustJSON(t, `{"name": "Renewals", "config": {"columns": ["name"]}}`), true); err != nil {
		t.Error(err)
	}
	if list, _ := listViews(a.db); len(list) != 1 || string(list[0].Config) != `{"columns":["name"]}` {
		t.Errorf("views = %+v", list)
	}
	if err = a.deleteView(v.ID); err != nil {
		t.Error(err)
	}
	wantErr(t, a.deleteView(v.ID), 404, "not found")

	s, err := a.updateSettings(mustJSON(t, `{"csmName": "Pat Lee", "csmInitials": "PL", "arrThreshold": "30,000", "radar": {"s1": {"on": false}}}`).(map[string]any))
	if err != nil || s["csmName"] != "Pat Lee" || s["arrThreshold"] != 30000.0 || s["csmEmail"] != nil {
		t.Fatalf("settings: %v %v", err, s)
	}
	if s, err = a.updateSettings(mustJSON(t, `{"csmName": null, "arrThreshold": ""}`).(map[string]any)); err != nil || s["csmName"] != nil || s["arrThreshold"] != nil || s["csmInitials"] != "PL" {
		t.Errorf("clearing: %v %v", err, s)
	}
	_, err = a.updateSettings(mustJSON(t, `{"theme": "dark"}`).(map[string]any))
	wantErr(t, err, 400, "Unknown setting: theme")
	_, err = a.updateSettings(mustJSON(t, `{"csmInitials": "TOOLONG"}`).(map[string]any))
	wantErr(t, err, 400, "at most 4")
	// What the health check tells the AI to read is several lines of text, kept as typed.
	if s, err = a.updateSettings(mustJSON(t, `{"healthSources": "1. The health view\n2. Open cases\n"}`).(map[string]any)); err != nil || s["healthSources"] != "1. The health view\n2. Open cases" {
		t.Errorf("healthSources: %v %q", err, s["healthSources"])
	}
}

func TestPicklists(t *testing.T) {
	sf := &recordSF{fields: map[string]any{}}
	a := newMergeApp(t, sf)
	if _, err := a.createAccount(mustJSON(t, `{"name": "Acme", "opportunities": [{"sfId": "`+oppRenew+`", "renewalStatus": "Confirmed Churn"}]}`), "ai"); err != nil {
		t.Fatal(err)
	}
	// Before Salesforce is read, only the values already stored are offered, and sf is not called.
	p, err := a.picklists(false)
	if err != nil || p.Source != "data" || len(p.RenewalStatuses) != 1 || p.RenewalStatuses[0] != "Confirmed Churn" || sf.calls != 0 {
		t.Errorf("before: %v %+v (sf calls %d)", err, p, sf.calls)
	}
	p, err = a.picklists(true)
	if err != nil || p.Source != "salesforce" || strings.Join(p.RenewalStatuses, ",") != "Red,Yellow,Green" || p.FetchedAt == nil {
		t.Fatalf("refresh: %v %+v", err, p)
	}
	if len(p.TaskStatuses) != 3 || p.TaskStatuses[2] != (taskStatus{"Completed", true}) || p.TaskStatuses[0].Closed {
		t.Errorf("task statuses = %+v", p.TaskStatuses)
	}
	// They are kept: asking again does not call sf.
	n := sf.calls
	if p, err = a.picklists(false); err != nil || p.Source != "salesforce" || sf.calls != n {
		t.Errorf("cached: %v %+v (sf calls %d -> %d)", err, p, n, sf.calls)
	}
	if !a.closesTask("Completed") || a.closesTask("In Progress") || a.closesTask("Unknown") {
		t.Errorf("closesTask is wrong")
	}
	// When Salesforce cannot be read, the kept values stay and a refresh says why it failed.
	sf.failAll = errors.New("not logged in")
	if p, err = a.picklists(true); err != nil || p.Source != "data" || !strings.Contains(p.Error, "not logged in") {
		t.Errorf("failed refresh: %v %+v", err, p)
	}
	if p, _ = a.picklists(false); p.Source != "salesforce" {
		t.Errorf("a failed refresh lost the kept values")
	}
}

func TestImportMatchesBySalesforceID(t *testing.T) {
	a := newMergeApp(t, nil)
	if _, err := a.createAccount(mustJSON(t, `{"name": "Acme", "accountLink": "`+acmeLink+`", "risk": "Yes"}`), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.createAccount(mustJSON(t, `{"name": "Luma"}`), ""); err != nil {
		t.Fatal(err)
	}
	// Same Salesforce id (15 characters here, 18 stored), new name: the account is renamed.
	res, err := a.importAccounts(mustJSON(t, `{"markMissingInactive": false, "accounts": [{"name": "Acme Corp", "sfId": "`+acmeSfID[:15]+`", "arr": 9000,
		"opportunities": [{"sfId": "`+oppRenew+`", "type": "Renewal", "termEnd": "2027-03-31"}]}]}`), "ai")
	if err != nil || res.Updated != 1 || res.Created != 0 {
		t.Fatalf("import: %v %+v", err, res)
	}
	if p := mustAccount(t, a, "1"); p.Name != "Acme Corp" || p.Arr != 9000 || str(p.Risk) != "Yes" || str(p.TermEnd) != "2027-03-31" || len(p.Opportunities) != 1 {
		t.Errorf("account = %+v", p)
	}
	// An account known only by name gets its Salesforce id from the import.
	if _, err = a.importAccounts(mustJSON(t, `{"markMissingInactive": false, "accounts": [{"name": "Luma", "sfId": "0014W00002LLLLLQA1"}]}`), "ai"); err != nil {
		t.Fatal(err)
	}
	if p := mustAccount(t, a, "2"); p.SfID != "0014W00002LLLLLQA1" {
		t.Errorf("sfId = %q", p.SfID)
	}
	// Leaving an account out of a whole-book import marks it inactive, matched by id not name.
	res, err = a.importAccounts(mustJSON(t, `{"accounts": [{"name": "Acme Corporation", "sfId": "`+acmeSfID+`"}]}`), "ai")
	if err != nil || res.MarkedInactive != 1 || res.Updated != 1 {
		t.Errorf("whole book: %v %+v", err, res)
	}
	if p := mustAccount(t, a, "2"); p.Status != "Inactive" {
		t.Errorf("Luma is %s, want Inactive", p.Status)
	}
	for body, part := range map[string]string{
		`{"accounts": [{"name": "Luma", "sfId": "0014W00002ZZZZZQA1"}]}`:      "two different Salesforce accounts are named",
		`{"accounts": [{"name": "Luma", "sfId": "` + acmeSfID + `"}]}`:        "another account is already named",
		`{"accounts": [{"name": "X", "opportunities": [{"name": "no id"}]}]}`: "accounts[0]: opportunities[0]: sfId",
		`{"accounts": [{"name": "X", "contacts": [{"channel": "Fax"}]}]}`:     "accounts[0]: contacts[0]: channel must be",
	} {
		_, err := a.importAccounts(mustJSON(t, body), "ai")
		wantErr(t, err, 400, part)
	}
}

func TestExportCarriesEverything(t *testing.T) {
	dump := func(a *App) (string, map[string]any) {
		t.Helper()
		d, err := a.exportData()
		if err != nil {
			t.Fatal(err)
		}
		delete(d, "exportedAt")
		raw, _ := json.Marshal(d)
		var back map[string]any
		json.Unmarshal(raw, &back)
		for _, b := range back["buckets"].([]any) { // ids differ between databases
			delete(b.(map[string]any), "id")
		}
		raw, _ = json.Marshal(back)
		return string(raw), back
	}
	src := newMergeApp(t, nil)
	if _, err := src.createAccount(mustJSON(t, `{"name": "Acme", "accountLink": "`+acmeLink+`", "arr": 50000, "pdArr": 42000, "team": "West",
		"ewsM1": 55, "lastEngDate": "2026-11-10", "lastEngType": "Call", "contactStatus": "Active risk", "nextFollowup": "2026-12-01",
		"adoption": {"plan": "Business", "users": 40}, "engagement": {"callCount": 3},
		"opportunities": [{"sfId": "`+oppRenew+`", "name": "Acme renewal", "type": "Renewal", "termEnd": "2027-03-31", "closeDate": "2027-03-31",
			"autorenew": false, "renewalStatus": "Red", "riskWorst": 12000, "csgNotes": "11/20/26 - at risk", "renewalRep": "Sam", "renewalRepManager": "Kim"}]}`), "ai"); err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{`{"date": "2026-11-20", "channel": "Call", "status": "Active risk", "note": "exec call"}`, `{"date": "2026-11-24", "channel": "Email"}`} {
		if _, err := src.addContact("1", mustJSON(t, body)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := src.importTasks(mustJSON(t, `{"tasks": [{"extId": "sfdc:00T000000000001", "title": "QBR prep", "status": "Not Started", "accountSfId": "`+acmeSfID+`"},
		{"extId": "gmail:abc", "title": "Reply about SSO", "source": "Email"}, {"extId": "zoom:1:0", "title": "Share the runbook", "source": "Zoom"}]}`)); err != nil {
		t.Fatal(err)
	}
	list, _ := listTasks(src.db, "WHERE ext_id != 'sfdc:00T000000000001'")
	for i, state := range []string{"task", "discarded"} {
		if _, _, err := src.updateTask(itoa(list[i].ID), mustJSON(t, `{"state": "`+state+`"}`), "", false); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := src.saveView(0, mustJSON(t, `{"name": "Renewals", "config": {"columns": ["name"]}}`), false); err != nil {
		t.Fatal(err)
	}
	if _, err := src.updateSettings(mustJSON(t, `{"csmName": "Pat Lee", "arrThreshold": 30000}`).(map[string]any)); err != nil {
		t.Fatal(err)
	}
	want, data := dump(src)
	for _, part := range []string{`"renewalRepManager":"Kim"`, `"note":"exec call"`, `"extId":"gmail:abc"`, `"name":"Renewals"`, `"csmName":"Pat Lee"`} {
		if !strings.Contains(want, part) {
			t.Errorf("export lacks %s", part)
		}
	}

	dst := newMergeApp(t, nil)
	for i := 0; i < 2; i++ { // importing twice must not duplicate anything
		if _, err := dst.importAccounts(data, ""); err != nil {
			t.Fatal(err)
		}
	}
	// Everything comes back except who the CSM is: the file may be a teammate's.
	if s, err := dst.settings(); err != nil || s["csmName"] != nil || s["arrThreshold"] != 30000.0 {
		t.Errorf("settings after an import: %v %v", err, s)
	}
	if _, err := dst.updateSettings(mustJSON(t, `{"csmName": "Pat Lee"}`).(map[string]any)); err != nil {
		t.Fatal(err)
	}
	if got, _ := dump(dst); got != want {
		t.Errorf("round trip differs:\n got %s\nwant %s", got, want)
	}

	// A file only fills in the settings that are not set here.
	mate := newMergeApp(t, nil)
	if _, err := mate.updateSettings(mustJSON(t, `{"csmName": "Ana Ruiz", "arrThreshold": 10000}`).(map[string]any)); err != nil {
		t.Fatal(err)
	}
	data["settings"].(map[string]any)["healthSources"] = "1. The health view"
	data["settings"].(map[string]any)["later"] = true // a setting from a newer version is skipped
	if _, err := mate.importAccounts(data, ""); err != nil {
		t.Fatal(err)
	}
	if s, err := mate.settings(); err != nil || s["csmName"] != "Ana Ruiz" || s["arrThreshold"] != 10000.0 || s["healthSources"] != "1. The health view" {
		t.Errorf("settings after a teammate's file: %v %v", err, s)
	}
}

func TestNewRoutes(t *testing.T) {
	a := newMergeApp(t, nil)
	srv := httptest.NewServer(a)
	defer srv.Close()
	call := func(method, path, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		req.Header.Set(sourceHeader, sourceAI)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(raw)
	}
	for _, c := range []struct {
		method, path, body string
		status             int
		part               string
	}{
		{"POST", "/api/accounts", `{"name": "Acme", "opportunities": [{"sfId": "` + oppRenew + `", "type": "Renewal", "termEnd": "2027-03-31"}]}`, 201, `"termEnd":"2027-03-31"`},
		{"PATCH", "/api/opportunities/1", `{"stage": "Negotiation"}`, 200, `"stage":"Negotiation"`},
		{"POST", "/api/accounts/1/contacts", `{"channel": "Call"}`, 201, `"channel":"Call"`},
		{"DELETE", "/api/accounts/1/contacts/1", ``, 200, `"contacts":[]`},
		{"POST", "/api/tasks", `{"title": "Call Acme", "accountName": "Acme"}`, 201, `"status":"Pending"`},
		{"POST", "/api/tasks/import", `{"tasks": [{"extId": "sfdc:00T000000000001", "title": "QBR", "status": "Not Started"}]}`, 200, `"created":1`},
		{"PATCH", "/api/tasks/2", `{"status": "In Progress"}`, 200, `"removed":false`},
		{"GET", "/api/tasks", ``, 200, `"total":2`},
		{"DELETE", "/api/tasks/1", ``, 204, ``},
		{"PUT", "/api/feed/waiting", `{"items": [{"extId": "m1", "title": "Re: SSO", "who": "ana@acme.example", "startsAt": "2026-11-24"}]}`, 200, `"total":1`},
		{"PATCH", "/api/feed/1", `{"done": true}`, 200, `"doneAt":"20`},
		{"GET", "/api/feed", ``, 200, `"waiting":"20`},
		{"POST", "/api/views", `{"name": "Mine", "config": {"columns": ["name"]}}`, 201, `"name":"Mine"`},
		{"PATCH", "/api/views/1", `{"name": "Mine 2"}`, 200, `"name":"Mine 2"`},
		{"GET", "/api/views", ``, 200, `"items":[{`},
		{"DELETE", "/api/views/1", ``, 204, ``},
		{"PATCH", "/api/settings", `{"arrThreshold": 30000}`, 200, `"arrThreshold":30000`},
		{"GET", "/api/settings", ``, 200, `"csmName":null`},
		{"GET", "/api/sf/picklists", ``, 200, `"source":"data"`},
		{"GET", "/api/meta", ``, 200, `"contactChannels":["Call","Email","Meeting","Slack","LinkedIn"]`},
		{"DELETE", "/api/opportunities/1", ``, 405, `No route`},
		{"GET", "/api/views/abc", ``, 405, `No route`},
		{"DELETE", "/api/accounts/1", ``, 204, ``},
	} {
		status, body := call(c.method, c.path, c.body)
		if status != c.status || !strings.Contains(body, c.part) {
			t.Errorf("%s %s = %d %s, want %d containing %s", c.method, c.path, status, body, c.status, c.part)
		}
	}
	// Deleting the account took its renewals with it.
	if opps, _ := listOpps(a.db, ""); len(opps) != 0 {
		t.Errorf("%d opportunities left after the account was deleted", len(opps))
	}
}
