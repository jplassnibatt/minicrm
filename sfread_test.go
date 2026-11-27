package main

// Tests for "Update from Salesforce" (sfread.go). The sf CLI is replaced by canned answers
// about made-up companies; nothing here talks to Salesforce.

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
)

const (
	globexSfID = "0014W00002OM7TDQA1"
	goneSfID   = "0014W00002OM7TEQA1"
	meSfID     = "0054W00000ZZZZZQA1"
)

// bookSF stands in for the sf CLI when a book is read. Each query is recognised by what it
// asks for; the test sets the records of each kind, or an error.
type bookSF struct {
	mu      sync.Mutex
	recs    map[string][]any
	fail    map[string]error
	queries []string
	noLogin bool
}

func queryKind(q string) string {
	has := func(s string) bool { return strings.Contains(q, s) }
	switch {
	case has("FROM Account "):
		return "accounts"
	case has("FROM Opportunity "):
		return "renewals"
	case has("FROM PD_Data__c "):
		return "usage"
	case has("FROM User "):
		return "user"
	case has("MAX(Gong__Call_Start__c)"):
		return "lastGong"
	case has("LAST_N_DAYS:14"):
		return "calls"
	case has("FROM Gong__Gong_Call__c "):
		return "myCalls"
	case has("CreatedDate = LAST_N_DAYS:10"):
		return "callLogs"
	case has("TaskSubtype = 'Call' OR Type = 'Meeting'"):
		return "callActs"
	case has("TaskSubtype = 'Email'"):
		return "lastEmail"
	case has("Subject LIKE '[Gong Out]%'"):
		return "myEmails"
	case has("Status = 'Completed'"):
		return "engTasks"
	case has("IsClosed = false"):
		return "openTasks"
	case has("StartDateTime"):
		return "meetings"
	case has("FROM Event "):
		return "engEvents"
	}
	return "?"
}

func (f *bookSF) run(args ...string) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if args[0] == "api" {
		if f.noLogin {
			return nil, errors.New("No authorization information found")
		}
		return json.Marshal(map[string]any{"user_id": meSfID, "name": "Casey Example", "email": "casey@example.com"})
	}
	if args[0] != "data" || args[1] != "query" {
		return nil, errors.New("unexpected sf call: " + strings.Join(args, " "))
	}
	q := args[4]
	f.queries = append(f.queries, q)
	kind := queryKind(q)
	if err := f.fail[kind]; err != nil {
		return nil, err
	}
	recs := f.recs[kind]
	if recs == nil {
		recs = []any{}
	}
	return json.Marshal(map[string]any{"status": 0, "result": map[string]any{"records": recs, "totalSize": len(recs), "done": true}})
}

func (f *bookSF) count(kind string) int {
	n := 0
	for _, q := range f.queries {
		if queryKind(q) == kind {
			n++
		}
	}
	return n
}

// sampleBook is what Salesforce holds in most tests: Acme with a renewal and two subdomains,
// Globex with nothing but its own fields.
func sampleBook() *bookSF {
	rec := func(s string) []any {
		var v []any
		if err := json.Unmarshal([]byte(s), &v); err != nil {
			panic(err)
		}
		return v
	}
	return &bookSF{fail: map[string]error{}, recs: map[string][]any{
		"accounts": rec(`[
			{"Id": "` + acmeSfID + `", "Name": "Acme Inc", "Owner": {"Name": "Olive Owner"}, "Total_ARR__c": 120000, "PD_ARR_del__c": 90000,
			 "BillingCountry": "Chile", "OwnerUserTeam__c": "LATAM", "of_Active_PD_Datas__c": 2, "Renewal_Rep_Lookup__r": {"Name": "Rae Rep"}},
			{"Id": "` + globexSfID + `", "Name": "Globex", "Owner": {"Name": "Otto Owner"}, "Total_ARR__c": 30000, "PD_ARR_del__c": null,
			 "BillingCountry": null, "OwnerUserTeam__c": null, "of_Active_PD_Datas__c": null, "Renewal_Rep_Lookup__r": null}]`),
		"renewals": rec(`[
			{"Id": "` + oppRenew + `", "Name": "Acme renewal", "AccountId": "` + acmeSfID + `", "Type": "Renewal", "StageName": "03 - Proposal",
			 "CloseDate": "2027-03-31", "Subscription_Term_End_Date__c": "2027-03-31", "Subscription_Term_Type__c": "Annual",
			 "Subscription_Autorenew__c": true, "Subdomain__c": "acme", "Renewal_Rep__r": {"Name": "Rae Rep", "Manager": null},
			 "RenewalRepManager__r": {"Name": "Mo Manager"}, "Renewal_Amount__c": 120000, "Renewal_Risk__c": -5000,
			 "RenewalRiskBestCase__c": null, "RenewalRiskWorstCase__c": -20000, "Renewal_Status__c": "Yellow", "CSM_Notes__c": "Champion left",
			 "NextStep": "Send proposal", "Next_Steps_Last_Modified_Date__c": "2026-11-20T10:00:00.000+0000",
			 "Current_Status__c": null, "Current_Status_Last_Modified__c": null,
			 "PD_Data__r": {"pd_subdomain__c": "acme", "subdomain_EWS__c": "52"}}]`),
		"usage": rec(`[
			{"SFDC_Account__c": "` + acmeSfID + `", "pd_subdomain__c": "acme", "PD_ARR__c": 80000, "pd_plan_type__c": "Business", "subdomain_EWS__c": "52",
			 "pd_number_of_users__c": 40, "pd_number_of_contracted_users__c": 50, "Prepay_Percent_Deployed__c": null,
			 "pd_integration_list__c": "[\"Slack\", \"Jira\", \"Slack\"]", "sso__c": true, "pd_average_seconds_to_ack_past_30d__c": 95.5,
			 "CustomerSupportLevel__c": "Premium"},
			{"SFDC_Account__c": "` + acmeSfID + `", "pd_subdomain__c": "acme-eu", "PD_ARR__c": 10000, "pd_plan_type__c": "Professional", "subdomain_EWS__c": "71",
			 "pd_number_of_users__c": 10, "pd_number_of_contracted_users__c": 10}]`),
		"lastEmail": rec(`[{"AccountId": "` + acmeSfID + `", "ActivityDate": "2026-11-18"}, {"AccountId": "` + acmeSfID + `", "ActivityDate": "2026-11-02"}]`),
		"lastGong":  rec(`[{"a": "` + acmeSfID + `", "d": "2026-11-10T15:00:00.000+0000"}]`),
		"myCalls":   rec(`[{"Gong__Primary_Account__c": "` + acmeSfID + `", "Gong__Call_Start__c": "2026-11-05T15:00:00.000+0000"}]`),
		"myEmails": rec(`[
			{"AccountId": "` + acmeSfID + `", "ActivityDate": "2026-11-18", "Subject": "[Gong Out] Renewal proposal"},
			{"AccountId": "` + acmeSfID + `", "ActivityDate": "2026-10-01", "Subject": "[Gong Out] Intro"},
			{"AccountId": "` + acmeSfID + `", "ActivityDate": "2026-11-19", "Subject": "[Gong In] Re: Renewal proposal"},
			{"AccountId": "` + acmeSfID + `", "ActivityDate": "2026-11-20", "Subject": "[Gong In] Automatic reply: Renewal proposal"}]`),
		"callActs": rec(`[{"AccountId": "` + acmeSfID + `", "ActivityDate": "2026-11-06"}, {"AccountId": "` + acmeSfID + `", "ActivityDate": "2026-09-01"}]`),
		"engTasks": rec(`[{"AccountId": "` + acmeSfID + `", "Subject": "Sent proposal", "Type": "Email", "ActivityDate": "2026-11-18"}]`),
		"engEvents": rec(`[{"AccountId": "` + acmeSfID + `", "Subject": "QBR", "Type": null, "ActivityDate": "2026-11-21"},
			{"AccountId": "` + globexSfID + `", "Subject": "Intro call", "Type": "Meeting", "ActivityDate": "2026-08-01"}]`),
		"openTasks": rec(`[
			{"Id": "00T4W00000AAAAAUA1", "AccountId": "` + acmeSfID + `", "Account": {"Name": "Acme Inc"}, "What": {"Name": "Acme renewal"},
			 "Subject": "QBR prep", "Status": "Not Started", "Priority": "High", "ActivityDate": "2026-12-01", "Description": null, "Type": "Task"},
			{"Id": "00T4W00000BBBBBUA1", "AccountId": null, "Account": null, "What": null,
			 "Subject": null, "Status": "In Progress", "Priority": "Normal", "ActivityDate": null, "Description": "Ask finance", "Type": null}]`),
		"meetings": rec(`[
			{"Id": "00U4W00000AAAAAUA1", "StartDateTime": "2026-11-27T15:00:00.000+0000", "EndDateTime": "2026-11-27T15:30:00.000+0000",
			 "AccountId": "` + acmeSfID + `", "Account": {"Name": "Acme Inc"}, "Subject": "Acme sync"},
			{"Id": "00U4W00000BBBBBUA1", "StartDateTime": "2026-11-27T15:00:00.000+0000", "EndDateTime": "2026-11-27T15:30:00.000+0000",
			 "AccountId": "` + acmeSfID + `", "Account": {"Name": "Acme Inc"}, "Subject": "[Gong] Acme sync"},
			{"Id": "00U4W00000CCCCCUA1", "StartDateTime": "2026-11-28T15:00:00.000+0000", "EndDateTime": "2026-11-28T15:30:00.000+0000",
			 "AccountId": "` + globexSfID + `", "Account": {"Name": "Globex"}, "Subject": "Canceled: Globex review"}]`),
		"calls": rec(`[
			{"Id": "a0G4W00000AAAAAUA1", "Gong__Primary_Account__c": "` + acmeSfID + `", "Gong__Primary_Account__r": {"Name": "Acme Inc"},
			 "Gong__Title__c": "Acme &amp; renewal", "Gong__Call_Start__c": "2026-11-20T15:00:00.000+0000", "Gong__Call_Duration_sec__c": 1790,
			 "Gong__View_call__c": "<a href=\"https://app.gong.io/call?id=1&amp;x=2\" target=\"_blank\">View</a>",
			 "Gong__Call_Brief__c": "They want <b>SSO</b>.<br>Budget is set.", "Gong__Call_Highlights_Next_Steps__c": "* Send the SSO guide<br>- Book a follow-up<br>"}]`),
		"callLogs": rec(`[{"AccountId": "` + acmeSfID + `", "ActivityDate": "2026-11-20", "CreatedDate": "2026-11-20T16:00:00.000+0000"}]`),
	}}
}

// newBookApp is an app holding Acme and Globex (both with a Salesforce id), an account with
// no Salesforce id and a churned one, with sf replaced by the given answers.
func newBookApp(t *testing.T, f *bookSF) (*App, *recordSF) {
	t.Helper()
	writes := &recordSF{failAll: errors.New("nothing may be written to Salesforce here")}
	a := newMergeApp(t, writes)
	old := sfRunRead
	sfRunRead = f.run
	t.Cleanup(func() { sfRunRead = old })
	for _, body := range []string{
		`{"name": "Acme", "arr": 100000, "accountLink": "` + acmeLink + `", "renewalManager": "Typed Name"}`,
		`{"name": "Globex", "arr": 30000, "sfId": "` + globexSfID + `", "lastEmail": "2026-01-15", "ews": 44, "subdomain": "globex"}`,
		`{"name": "No Link Co", "arr": 5000}`,
		`{"name": "Left Us", "arr": 7000, "sfId": "` + goneSfID + `"}`,
	} {
		if _, err := a.createAccount(mustJSON(t, body), ""); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := a.setContract("4", mustJSON(t, `{"outcome": "Churned"}`), ""); err != nil {
		t.Fatal(err)
	}
	return a, writes
}

// score is an EWS score, -1 when the account has none.
func score(p *float64) float64 {
	if p == nil {
		return -1
	}
	return *p
}

func partsOf(res *sfUpdateResult) map[string]string {
	out := map[string]string{}
	for _, p := range res.Parts {
		out[p.Key] = p.Status
	}
	return out
}

func TestSFUpdateAll(t *testing.T) {
	f := sampleBook()
	a, writes := newBookApp(t, f)
	typedAt := str(mustAccount(t, a, "1").ManualUpdatedAt) // when the ARR was typed in
	res, err := a.sfUpdate(nil)
	if err != nil {
		t.Fatal(err)
	}
	for key, status := range partsOf(res) {
		if status != "ok" {
			t.Errorf("part %s: %s (%+v)", key, status, res.Parts)
		}
	}
	if len(res.Parts) != 11 || res.Scope != "all" || res.Accounts != 2 || !strings.HasPrefix(res.ReadAs, "Casey Example") {
		t.Errorf("result = %d parts, scope %q, %d accounts, read as %q", len(res.Parts), res.Scope, res.Accounts, res.ReadAs)
	}
	if writes.calls != 0 {
		t.Errorf("%d writes went to Salesforce, want none", writes.calls)
	}

	acme := mustAccount(t, a, "1")
	if acme.Name != "Acme" || acme.Arr != 120000 || acme.AccountOwner != "Olive Owner" ||
		acme.Country != "Chile" || acme.Team != "LATAM" || acme.ActiveSubdomains == nil || *acme.ActiveSubdomains != 2 {
		t.Errorf("Acme's own fields: %+v", acme)
	}
	// The name typed here stays in front; Salesforce's is the source value under it.
	if acme.RenewalManager != "Typed Name" || acme.Source.RenewalManager != "Rae Rep" {
		t.Errorf("renewal manager = %q over %q", acme.RenewalManager, acme.Source.RenewalManager)
	}
	if len(acme.Opportunities) != 1 {
		t.Fatalf("Acme has %d renewals, want 1", len(acme.Opportunities))
	}
	o := acme.Opportunities[0]
	if o.SfID != oppRenew || o.Stage != "03 - Proposal" || o.RenewalRepManager != "Mo Manager" || o.CsgNotes != "Champion left" ||
		o.RiskMostLikely == nil || *o.RiskMostLikely != -5000 || o.RiskBest != nil || str(o.NextStepDate) != "2026-11-20" {
		t.Errorf("renewal = %+v", o)
	}
	if str(acme.TermEnd) != "2027-03-31" || acme.Autorenew == nil || !*acme.Autorenew || acme.RenewalStatus != "Yellow" {
		t.Errorf("Acme's term = %s / %v / %s, want the renewal's", str(acme.TermEnd), acme.Autorenew, acme.RenewalStatus)
	}
	if score(acme.Ews) != 52 || acme.Subdomain != "acme" {
		t.Errorf("EWS = %v on %q, want the renewal's subdomain", score(acme.Ews), acme.Subdomain)
	}
	var adoption, engagement map[string]any
	json.Unmarshal(acme.Adoption, &adoption)
	json.Unmarshal(acme.Engagement, &engagement)
	wantAdoption := map[string]any{"plan": "Business", "plans": []any{"Business", "Professional"}, "sub": "acme", "subs": 2.0,
		"users": 50.0, "contracted": 60.0, "deployedPct": 83.0, "integ": []any{"Slack", "Jira"}, "integN": 2.0, "sso": true,
		"atta": 95.5, "support": "Premium"}
	// Two active subdomains: each one's own figures are kept too, highest ARR first.
	bySub, _ := adoption["bySub"].([]any)
	delete(adoption, "bySub")
	if first, _ := bySub[0].(map[string]any); len(bySub) != 2 || first["sub"] != "acme" || first["plans"] != nil {
		t.Errorf("adoption.bySub = %v, want acme and one more", bySub)
	}
	if !reflect.DeepEqual(adoption, wantAdoption) {
		t.Errorf("adoption = %v\n          want %v", adoption, wantAdoption)
	}
	// The automatic reply is not counted. The call activity a day after the Gong call is that
	// same call; the one in September is another.
	wantEngagement := map[string]any{"emailOutLast": "2026-11-18", "emailOutFirst": "2026-10-01", "emailOutCount": 2.0,
		"emailInLast": "2026-11-19", "emailInFirst": "2026-11-19", "emailInCount": 1.0,
		"callLast": "2026-11-05", "callFirst": "2026-09-01", "callCount": 2.0, "callGong": 1.0, "callSf": 1.0}
	if !reflect.DeepEqual(engagement, wantEngagement) {
		t.Errorf("engagement = %v\n            want %v", engagement, wantEngagement)
	}
	if str(acme.LastEmail) != "2026-11-18" || str(acme.LastGong) != "2026-11-10" || str(acme.LastGongMine) != "2026-11-05" {
		t.Errorf("last touch = %s / %s / %s", str(acme.LastEmail), str(acme.LastGong), str(acme.LastGongMine))
	}
	// The event is newer than the task; it has no type, so it is called an Event.
	if str(acme.LastEngDate) != "2026-11-21" || acme.LastEngType != "Event" || acme.LastEngSubject != "QBR" {
		t.Errorf("last engagement = %s / %s / %s", str(acme.LastEngDate), acme.LastEngType, acme.LastEngSubject)
	}
	// A read from Salesforce is neither the AI's change nor a person's: only its own date moves.
	if acme.SfUpdatedAt == nil || acme.AiUpdatedAt != nil || str(acme.ManualUpdatedAt) != typedAt {
		t.Errorf("stamps: sf %s, ai %s, manual %s (was %s); want only the Salesforce one to move",
			str(acme.SfUpdatedAt), str(acme.AiUpdatedAt), str(acme.ManualUpdatedAt), typedAt)
	}

	// Globex has nothing new in Salesforce: what it had stays, what Salesforce clears is cleared.
	globex := mustAccount(t, a, "2")
	if str(globex.LastEmail) != "2026-01-15" || score(globex.Ews) != 44 || globex.Subdomain != "globex" || len(globex.Opportunities) != 0 ||
		string(globex.Adoption) != "null" || globex.SfUpdatedAt == nil {
		t.Errorf("Globex = %+v", globex)
	}
	if str(globex.LastEngDate) != "2026-08-01" || globex.LastEngType != "Meeting" {
		t.Errorf("Globex last engagement = %s / %s", str(globex.LastEngDate), globex.LastEngType)
	}
	// The accounts that were not read are untouched.
	for _, id := range []string{"3", "4"} {
		if p := mustAccount(t, a, id); p.SfUpdatedAt != nil {
			t.Errorf("account %s was updated", id)
		}
	}
	notes := strings.Join(res.Notes, "\n")
	for _, want := range []string{"no Salesforce id: No Link Co", "1 inactive account was left out", "set through the API is shown instead of the one in Salesforce: Acme"} {
		if !strings.Contains(notes, want) {
			t.Errorf("notes lack %q:\n%s", want, notes)
		}
	}
	if len(res.Changes) != 2 || res.Changes[0].Name != "Acme" || !contains(res.Changes[0].Fields, "opportunities") ||
		!contains(res.Changes[0].Fields, "arr") || contains(res.Changes[0].Fields, "updatedAt") {
		t.Errorf("changes = %+v", res.Changes)
	}

	tasks, err := listTasks(a.db, "") // by due date, the ones without a date last
	if err != nil || len(tasks) != 2 {
		t.Fatalf("tasks: %v, %d", err, len(tasks))
	}
	if tasks[0].Title != "QBR prep" || tasks[0].AccountID == nil || *tasks[0].AccountID != 1 || tasks[0].Related != "Acme renewal" ||
		tasks[1].Title != "(no subject)" || tasks[1].Comments != "Ask finance" || !tasks[1].Salesforce {
		t.Errorf("tasks = %+v", tasks)
	}
	feed, err := a.feed()
	if err != nil {
		t.Fatal(err)
	}
	byKind := map[string][]FeedItem{}
	for _, it := range feed["items"].([]FeedItem) {
		byKind[it.Kind] = append(byKind[it.Kind], it)
	}
	// Gong's copy of the meeting and the cancelled one are left out.
	if m := byKind["meeting"]; len(m) != 1 || m[0].Title != "Acme sync" || m[0].ExtID != "00U4W00000AAAAAUA1" {
		t.Errorf("meetings = %+v", m)
	}
	c := byKind["call"]
	if len(c) != 1 {
		t.Fatalf("calls = %+v", c)
	}
	var extra map[string]any
	json.Unmarshal(c[0].Extra, &extra)
	if c[0].Title != "Acme & renewal" || c[0].URL != "https://app.gong.io/call?id=1&x=2" || c[0].Body != "They want SSO.\nBudget is set." ||
		!reflect.DeepEqual(extra, map[string]any{"minutes": 30.0, "steps": []any{"Send the SSO guide", "Book a follow-up"}, "logged": true}) {
		t.Errorf("call = %+v, extra %v", c[0], extra)
	}

	// A second update finds nothing new and still says when the accounts were read.
	res, err = a.sfUpdate(mustJSON(t, `{}`))
	if err != nil || len(res.Changes) != 0 {
		t.Errorf("second update: %v, changes %+v", err, res.Changes)
	}
}

func TestSFUpdateOneAccount(t *testing.T) {
	f := sampleBook()
	a, _ := newBookApp(t, f)
	// A Salesforce task of Acme that is no longer open, and one of another account.
	if _, err := a.importTasks(mustJSON(t, `{"tasks": [
		{"extId": "sfdc:00T4W00000OLDOLUA1", "title": "Old Acme task", "status": "Not Started", "accountSfId": "`+acmeSfID+`"},
		{"extId": "sfdc:00T4W00000GLOBXUA1", "title": "Globex task", "status": "Not Started", "accountSfId": "`+globexSfID+`"}]}`)); err != nil {
		t.Fatal(err)
	}
	f.recs["accounts"] = f.recs["accounts"][:1]
	f.recs["openTasks"] = f.recs["openTasks"][:1]
	res, err := a.sfUpdate(mustJSON(t, `{"accountId": 1}`))
	if err != nil {
		t.Fatal(err)
	}
	parts := partsOf(res)
	if res.Scope != "account" || res.Accounts != 1 || parts["meetings"] != "skipped" || parts["calls"] != "skipped" || parts["tasks"] != "ok" {
		t.Errorf("result = %+v", res)
	}
	for _, q := range f.queries {
		if strings.Contains(q, globexSfID) {
			t.Errorf("Globex was asked for: %s", q)
		}
	}
	if p := mustAccount(t, a, "2"); p.SfUpdatedAt != nil {
		t.Error("Globex was updated")
	}
	if p := mustAccount(t, a, "1"); p.SfUpdatedAt == nil || p.Arr != 120000 {
		t.Errorf("Acme was not updated: %+v", p)
	}
	tasks, _ := listTasks(a.db, "")
	var titles []string
	for _, task := range tasks {
		titles = append(titles, task.Title)
	}
	sort.Strings(titles)
	if !reflect.DeepEqual(titles, []string{"Globex task", "QBR prep"}) {
		t.Errorf("tasks = %v, want Acme's old one closed and Globex's kept", titles)
	}
	if feed, _ := a.feed(); len(feed["items"].([]FeedItem)) != 0 {
		t.Error("the feed was loaded for a single account")
	}
}

func TestSFUpdateFailedPartLeavesItsFields(t *testing.T) {
	f := sampleBook()
	a, _ := newBookApp(t, f)
	if _, err := a.updateAccount("1", mustJSON(t, `{"opportunities": [{"sfId": "`+oppUpsell+`", "type": "Renewal", "termEnd": "2027-01-31"}]}`), "ai"); err != nil {
		t.Fatal(err)
	}
	f.fail["renewals"] = errors.New("\nSELECT Id, Nope__c FROM Opportunity\n           ^\nERROR at Row:1:Column:12\nNo such column 'Nope__c' on entity 'Opportunity'.")
	f.fail["lastGong"] = errors.New("sf took too long to answer")
	f.noLogin = true
	res, err := a.sfUpdate(nil)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"account": "ok", "renewals": "failed", "ews": "skipped", "adoption": "ok", "lastEmail": "ok", "lastGong": "failed",
		"engagement": "skipped", "lastEng": "skipped", "tasks": "skipped", "meetings": "skipped", "calls": "skipped"}
	if got := partsOf(res); !reflect.DeepEqual(got, want) {
		t.Errorf("parts = %v\n     want %v", got, want)
	}
	for _, p := range res.Parts {
		if p.Key == "renewals" && p.Detail != "ERROR at Row:1:Column:12 No such column 'Nope__c' on entity 'Opportunity'." {
			t.Errorf("renewals detail = %q", p.Detail)
		}
	}
	p := mustAccount(t, a, "1")
	if len(p.Opportunities) != 1 || p.Opportunities[0].SfID != oppUpsell || str(p.TermEnd) != "2027-01-31" || p.Ews != nil {
		t.Errorf("a failed read changed the renewals: %+v", p)
	}
	if p.Arr != 120000 || str(p.LastEmail) != "2026-11-18" || p.LastGong != nil || p.SfUpdatedAt == nil {
		t.Errorf("the parts that worked were not applied: %+v", p)
	}
}

func TestSFUpdateKeepsTheTermEndWhenTheRenewalCloses(t *testing.T) {
	f := sampleBook()
	a, _ := newBookApp(t, f)
	if _, err := a.updateAccount("1", mustJSON(t, `{"opportunities": [{"sfId": "`+oppRenew+`", "type": "Renewal", "termEnd": "2026-12-31"}]}`), "ai"); err != nil {
		t.Fatal(err)
	}
	f.recs["renewals"] = nil
	res, err := a.sfUpdate(mustJSON(t, `{"accountId": "1"}`))
	if err != nil {
		t.Fatal(err)
	}
	p := mustAccount(t, a, "1")
	if len(p.Opportunities) != 0 || str(p.TermEnd) != "2026-12-31" {
		t.Errorf("renewals %d, term end %s; want none and the term end kept", len(p.Opportunities), str(p.TermEnd))
	}
	if notes := strings.Join(res.Notes, "\n"); !strings.Contains(notes, "the term end was kept: Acme") {
		t.Errorf("notes = %s", notes)
	}
}

func TestSFUpdateRefusals(t *testing.T) {
	f := sampleBook()
	a, _ := newBookApp(t, f)
	_, err := a.sfUpdate(mustJSON(t, `{"accounts": [1]}`))
	wantErr(t, err, 400, "Unknown field")
	_, err = a.sfUpdate(mustJSON(t, `{"accountId": 99}`))
	wantErr(t, err, 404, "not found")
	_, err = a.sfUpdate(mustJSON(t, `{"accountId": 3}`))
	wantErr(t, err, 409, "No Link Co has no Salesforce id")

	// Salesforce cannot be read at all: nothing changes.
	f.fail["accounts"] = errors.New("No authorization information found for this org")
	_, err = a.sfUpdate(nil)
	wantErr(t, err, 502, "Salesforce could not be read")
	if p := mustAccount(t, a, "1"); p.SfUpdatedAt != nil || p.Arr != 100000 {
		t.Errorf("a failed update changed Acme: %+v", p)
	}
	delete(f.fail, "accounts")

	// Salesforce does not have the account (any more).
	f.recs["accounts"] = nil
	_, err = a.sfUpdate(mustJSON(t, `{"accountId": 1}`))
	wantErr(t, err, 409, "Not found in Salesforce")

	t.Setenv("MINICRM_SF_SYNC", "off")
	before := len(f.queries)
	_, err = a.sfUpdate(nil)
	wantErr(t, err, 409, "turned off")
	if len(f.queries) != before {
		t.Error("sf was called although Salesforce is turned off")
	}
}

func TestSFUpdateUsesTheEmailInAboutYou(t *testing.T) {
	f := sampleBook()
	a, _ := newBookApp(t, f)
	if _, err := a.updateSettings(map[string]any{"csmEmail": "o'neil@example.com"}); err != nil {
		t.Fatal(err)
	}
	res, err := a.sfUpdate(nil)
	if err != nil {
		t.Fatal(err)
	}
	if parts := partsOf(res); parts["tasks"] != "skipped" || parts["account"] != "ok" || res.ReadAs != "" {
		t.Errorf("no user has that email, yet: %+v", res)
	}
	asked := false
	for _, q := range f.queries {
		asked = asked || strings.Contains(q, `Email = 'o\'neil@example.com'`)
	}
	if !asked {
		t.Errorf("the email was not asked for safely: %v", f.queries)
	}
	f.recs["user"] = []any{map[string]any{"Id": meSfID, "Name": "Casey O'Neil", "Email": "o'neil@example.com"}}
	res, err = a.sfUpdate(nil)
	if err != nil || res.ReadAs != "Casey O'Neil (from About you)" || partsOf(res)["tasks"] != "ok" {
		t.Errorf("update as the person in About you: %v, %+v", err, res)
	}
}

func TestSFUpdateRoute(t *testing.T) {
	f := sampleBook()
	a, _ := newBookApp(t, f)
	srv := httptest.NewServer(a)
	defer srv.Close()
	call := func(method, path, body, source string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		if source != "" {
			req.Header.Set(sourceHeader, source)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(raw)
	}
	if status, body := call("POST", "/api/sf/update", `{"accountId": 2}`, ""); status != 200 || !strings.Contains(body, `"scope":"account"`) {
		t.Errorf("POST /api/sf/update = %d %s", status, body)
	}
	if status, body := call("GET", "/api/accounts/2", "", ""); status != 200 || !strings.Contains(body, `"sfUpdatedAt"`) {
		t.Errorf("the account does not say when it was read: %d %s", status, body)
	}
	if status, body := call("GET", "/api", "", ""); status != 200 || !strings.Contains(body, "/api/sf/update") {
		t.Errorf("GET /api does not list the update: %d", status)
	}
	// A request cannot pass itself off as a Salesforce read: it counts as a person's change,
	// and a person cannot change what an update fills in.
	status, body := call("PATCH", "/api/accounts/1", `{"arr": 111, "renewalManager": "Someone"}`, sourceSF)
	if status != 400 || !strings.Contains(body, "arr is filled in by an update and cannot be changed here") {
		t.Errorf("PATCH with the Salesforce source = %d %s", status, body)
	}
	if status, body := call("GET", "/api/accounts/1", "", ""); status != 200 || strings.Contains(body, `"renewalManager":"Someone"`) || strings.Contains(body, `"arr":111,`) {
		t.Errorf("the refused PATCH left something behind: %d %s", status, body)
	}
}

func TestSFNewestAsksInThreeSteps(t *testing.T) {
	ids := []string{acmeSfID, globexSfID, goneSfID}
	f := &bookSF{fail: map[string]error{}, recs: map[string][]any{}}
	old := sfRunRead
	t.Cleanup(func() { sfRunRead = old })
	var asked []string
	full := make([]any, sfBatchRows) // a full answer about Globex only
	for i := range full {
		full[i] = map[string]any{"AccountId": globexSfID, "ActivityDate": "2024-05-05"}
	}
	sfRunRead = func(args ...string) ([]byte, error) {
		q := args[4]
		f.mu.Lock()
		asked = append(asked, q)
		f.mu.Unlock()
		recs := []any{}
		switch {
		case strings.Contains(q, "LAST_N_DAYS:365"): // the last year: only Acme
			recs = []any{map[string]any{"AccountId": acmeSfID, "ActivityDate": "2026-11-18"}, map[string]any{"AccountId": acmeSfID, "ActivityDate": "2026-11-01"}}
		case strings.Contains(q, " IN "):
			recs = full
		case strings.Contains(q, goneSfID):
			recs = []any{map[string]any{"AccountId": goneSfID, "ActivityDate": "2019-01-01"}}
		}
		return json.Marshal(map[string]any{"status": 0, "result": map[string]any{"records": recs, "totalSize": len(recs)}})
	}
	got, err := sfNewest(ids, "AccountId", qLastEmails, qLastEmail)
	if err != nil {
		t.Fatal(err)
	}
	day := func(id string) string { return sfDay(got[sfKey(id)]["ActivityDate"]) }
	if day(acmeSfID) != "2026-11-18" || day(globexSfID) != "2024-05-05" || day(goneSfID) != "2019-01-01" {
		t.Errorf("newest = %s / %s / %s", day(acmeSfID), day(globexSfID), day(goneSfID))
	}
	// Three queries: everyone for the last year, the two others for any date, and the one
	// the full answer left out on its own.
	if len(asked) != 3 || strings.Contains(asked[1], acmeSfID) || !strings.Contains(asked[2], "= '"+goneSfID+"'") {
		t.Errorf("queries:\n%s", strings.Join(asked, "\n"))
	}
	// A failed query is an error, never an empty answer.
	sfRunRead = func(args ...string) ([]byte, error) { return nil, errors.New("sf took too long to answer") }
	if _, err := sfNewest(ids, "AccountId", qLastEmails, qLastEmail); err == nil {
		t.Error("a failed query was taken for an empty answer")
	}
}

func TestSFReadHelpers(t *testing.T) {
	// One call counts once: an activity within a day of a Gong call is that call. As in
	// Hernan's script, the activities are taken oldest first and each Gong call is matched
	// once: the one of 30 Sep takes the call of 1 Oct, so the activity of 1 Oct counts as
	// another call, like the one of 3 Oct; the one of 6 Nov is the call of 5 Nov.
	days, extra := callDays([]string{"2026-11-05", "2026-10-01"}, []string{"2026-11-06", "2026-10-03", "2026-10-01", "2026-09-30"})
	if !reflect.DeepEqual(days, []string{"2026-10-01", "2026-11-05", "2026-10-01", "2026-10-03"}) || extra != 2 {
		t.Errorf("callDays = %v, %d extra", days, extra)
	}
	if days, extra := callDays(nil, nil); len(days) != 0 || extra != 0 {
		t.Errorf("callDays of nothing = %v, %d", days, extra)
	}

	// EWS: the renewal's subdomain, else the one already chosen, else the highest ARR with a score.
	rows := []sfRec{{"pd_subdomain__c": "big", "subdomain_EWS__c": nil}, {"pd_subdomain__c": "mid", "subdomain_EWS__c": "61"}, {"pd_subdomain__c": "Small", "subdomain_EWS__c": 70.0}}
	for _, c := range []struct {
		primary sfRec
		chosen  string
		score   float64
		sub     string
		ok      bool
	}{
		{sfRec{"PD_Data__r": map[string]any{"pd_subdomain__c": "ren", "subdomain_EWS__c": "33"}}, "small", 33, "ren", true},
		{sfRec{"PD_Data__r": nil}, "small", 70, "Small", true},
		{nil, "big", 61, "mid", true}, // the chosen one has no score now
		{nil, "", 61, "mid", true},
	} {
		if score, sub, ok := ewsOf(c.primary, rows, c.chosen); score != c.score || sub != c.sub || ok != c.ok {
			t.Errorf("ewsOf(%v, %q) = %v %q %v", c.primary, c.chosen, score, sub, ok)
		}
	}
	if _, _, ok := ewsOf(nil, rows[:1], ""); ok {
		t.Error("ewsOf found a score where there is none")
	}

	// A figure that no subdomain has is left out; the stated percentage wins over the computed one.
	got := adoptionOf([]sfRec{{"pd_plan_type__c": nil, "pd_subdomain__c": "solo", "Prepay_Percent_Deployed__c": 72.5, "pd_number_of_users__c": "12", "sso__c": false}})
	want := map[string]any{"plan": "", "plans": []string{""}, "sub": "solo", "subs": 1.0, "users": 12.0, "deployedPct": 72.0,
		"integ": []string{}, "integN": 0.0, "sso": false, "support": ""}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("adoptionOf = %v\n          want %v", got, want)
	}

	if got := plainText("A &amp; B<br>  <b>bold</b>\ttext "); got != "A & B\n bold text" {
		t.Errorf("plainText = %q", got)
	}
	if got := clip("one two three four", 9); got != "one two…" {
		t.Errorf("clip = %q", got)
	}
	if got := clip("short", 9); got != "short" {
		t.Errorf("clip = %q", got)
	}
	if got := soqlLike(`a_b%c'd`); got != `a\_b\%c\'d` {
		t.Errorf("soqlLike = %q", got)
	}
	if got := sfShort(errors.New("  several\n lines  ")); got != "several lines" {
		t.Errorf("sfShort = %q", got)
	}
	if got := chunks([]string{"a", "b", "c"}, 2); !reflect.DeepEqual(got, [][]string{{"a", "b"}, {"c"}}) {
		t.Errorf("chunks = %v", got)
	}
}

// The check must never read a record: every query in it names an id, or an address, that
// nothing has.
func TestSFCheckQueriesMatchNothing(t *testing.T) {
	list := sfCheckQueries()
	if len(list) < 20 {
		t.Fatalf("only %d queries are checked", len(list))
	}
	for _, c := range list {
		if !strings.Contains(c[1], "001000000000000AAA") && !strings.Contains(c[1], "005000000000000AAA") && !strings.Contains(c[1], "nobody@example.invalid") {
			t.Errorf("%s could return records: %s", c[0], c[1])
		}
	}
	f := &bookSF{fail: map[string]error{"usage": errors.New("ERROR at Row:1:Column:8 No such column 'x__c'")}, recs: map[string][]any{}}
	old := sfRunRead
	sfRunRead = f.run
	t.Cleanup(func() { sfRunRead = old })
	var out strings.Builder
	if failed := sfCheck(&out); failed != 1 || !strings.Contains(out.String(), "FAILED  EWS score, plan and usage: ERROR at Row:1:Column:8") ||
		strings.Count(out.String(), "ok      ") != len(list) {
		t.Errorf("sfCheck = %d failed:\n%s", failed, out.String())
	}
}
