package main

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func mustUpdates(t *testing.T, a *App) lastUpdates {
	t.Helper()
	u, err := a.lastUpdates()
	if err != nil {
		t.Fatal(err)
	}
	return u
}

// later makes sure the next date written is after the ones written so far (dates have
// milliseconds, and a test runs faster than that).
func later() { time.Sleep(3 * time.Millisecond) }

func TestLastUpdatesFromSalesforce(t *testing.T) {
	f := sampleBook()
	a, _ := newBookApp(t, f)
	if u := mustUpdates(t, a); u.FromSalesforce.Book != nil || u.FromSalesforce.One != nil || u.FromAI.Book != nil || u.FromAI.One != nil || u.ToSalesforce != nil {
		t.Fatalf("a book nothing has updated yet: %+v", u)
	}

	// The whole book: one mark for it, and no single account after it.
	res, err := a.sfUpdate(nil)
	if err != nil {
		t.Fatal(err)
	}
	u := mustUpdates(t, a)
	if b := u.FromSalesforce.Book; b == nil || b.At != res.FinishedAt || b.Accounts != 2 || b.Failed != 0 || u.FromSalesforce.One != nil {
		t.Errorf("after the whole book: %+v, one %+v", u.FromSalesforce.Book, u.FromSalesforce.One)
	}
	if u.FromAI.Book != nil || u.FromAI.One != nil || u.ToSalesforce != nil {
		t.Errorf("reading Salesforce counted as something else: %+v", u)
	}

	// One account after it: the book's date stays, and the account is named.
	later()
	if _, err := a.sfUpdate(mustJSON(t, `{"accountId": 1}`)); err != nil {
		t.Fatal(err)
	}
	u = mustUpdates(t, a)
	if b, o := u.FromSalesforce.Book, u.FromSalesforce.One; b == nil || b.At != res.FinishedAt || o == nil || o.AccountID != 1 || o.Account != "Acme" || o.At <= b.At {
		t.Errorf("after one account: book %+v, one %+v", u.FromSalesforce.Book, u.FromSalesforce.One)
	}
	if p := mustAccount(t, a, "1"); str(p.SfUpdatedAt) != u.FromSalesforce.One.At {
		t.Errorf("the account says %s, the book %s", str(p.SfUpdatedAt), u.FromSalesforce.One.At)
	}

	// The whole book again, with a part that fails: the failure is counted, and the single
	// account is part of this update now.
	later()
	f.fail["lastGong"] = errors.New("sf took too long to answer")
	res, err = a.sfUpdate(nil)
	if err != nil {
		t.Fatal(err)
	}
	u = mustUpdates(t, a)
	if b := u.FromSalesforce.Book; b == nil || b.At != res.FinishedAt || b.Failed != 1 || u.FromSalesforce.One != nil {
		t.Errorf("after a second whole book: %+v, one %+v", u.FromSalesforce.Book, u.FromSalesforce.One)
	}
}

func TestLastUpdatesFromTheAI(t *testing.T) {
	a := newMergeApp(t, nil)
	for _, body := range []string{`{"name": "Acme", "arr": 100}`, `{"name": "Globex", "arr": 200}`} {
		if _, err := a.createAccount(mustJSON(t, body), ""); err != nil {
			t.Fatal(err)
		}
	}
	// A person's change is no update.
	if _, err := a.updateAccount("1", mustJSON(t, `{"risk": "Yes"}`), ""); err != nil {
		t.Fatal(err)
	}
	if u := mustUpdates(t, a); u.FromAI.Book != nil || u.FromAI.One != nil {
		t.Fatalf("a person's change counted as the AI's: %+v", u.FromAI)
	}
	// The AI writes one account.
	if _, err := a.updateAccount("2", mustJSON(t, `{"ews": 50}`), "ai"); err != nil {
		t.Fatal(err)
	}
	u := mustUpdates(t, a)
	if o := u.FromAI.One; u.FromAI.Book != nil || o == nil || o.AccountID != 2 || o.Account != "Globex" {
		t.Errorf("after the AI wrote one account: %+v", u.FromAI)
	}
	// The AI imports the book: that is the update of the book, and no single account is later.
	later()
	both := `{"markMissingInactive": false, "accounts": [{"name": "Acme", "arr": 300}, {"name": "Globex", "arr": 400}]}`
	if _, err := a.importAccounts(mustJSON(t, both), "ai"); err != nil {
		t.Fatal(err)
	}
	u = mustUpdates(t, a)
	if b := u.FromAI.Book; b == nil || b.Accounts != 2 || u.FromAI.One != nil {
		t.Errorf("after the AI's import: %+v", u.FromAI)
	}
	at := u.FromAI.Book.At
	// The same file loaded by a person is not the AI's, and one account is not the book.
	later()
	if _, err := a.importAccounts(mustJSON(t, both), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.importAccounts(mustJSON(t, `{"markMissingInactive": false, "accounts": [{"name": "Acme", "arr": 500}]}`), "ai"); err != nil {
		t.Fatal(err)
	}
	u = mustUpdates(t, a)
	if b, o := u.FromAI.Book, u.FromAI.One; b == nil || b.At != at || o == nil || o.Account != "Acme" {
		t.Errorf("after a person's import and an import of one: %+v", u.FromAI)
	}
	if u.FromSalesforce.Book != nil || u.FromSalesforce.One != nil || u.ToSalesforce != nil {
		t.Errorf("the AI's writes counted as something else: %+v", u)
	}
}

func TestLastUpdatesToSalesforce(t *testing.T) {
	a, sf := newOppApp(t)
	if p := mustAccount(t, a, "1"); p.SfPushedAt != nil || p.SfPushedWhat != "" {
		t.Fatalf("a new account already says it was written to Salesforce: %+v", p)
	}
	// A person's edit of a renewal goes to Salesforce: the account and the book say so.
	if _, err := a.updateOpp("1", mustJSON(t, `{"riskWorst": 2500, "renewalStatus": "Red"}`), "", false); err != nil {
		t.Fatal(err)
	}
	p := mustAccount(t, a, "1")
	if p.SfPushedAt == nil || p.SfPushedWhat != "Renewal status, Risk, worst case" {
		t.Fatalf("after the edit: %s %q", str(p.SfPushedAt), p.SfPushedWhat)
	}
	u := mustUpdates(t, a)
	if m := u.ToSalesforce; m == nil || m.At != *p.SfPushedAt || m.AccountID != 1 || m.Account != "Acme" || m.What != p.SfPushedWhat {
		t.Errorf("the book says %+v", u.ToSalesforce)
	}
	at := *p.SfPushedAt

	// What the AI copies from Salesforce is not sent there, and a save while Salesforce is
	// turned off is not either: the date does not move.
	later()
	if _, err := a.updateOpp("1", mustJSON(t, `{"csgNotes": "as Salesforce has it"}`), "ai", false); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MINICRM_SF_SYNC", "off")
	if o, err := a.updateOpp("1", mustJSON(t, `{"csgNotes": "typed while off"}`), "", false); err != nil || o.SfSync == nil || o.SfSync.Status != "off" {
		t.Fatalf("a save with Salesforce off: %v %+v", err, o.SfSync)
	}
	t.Setenv("MINICRM_SF_SYNC", "")
	if p := mustAccount(t, a, "1"); str(p.SfPushedAt) != at || len(sf.patches) != 1 {
		t.Errorf("the date moved to %s with %d writes to Salesforce", str(p.SfPushedAt), len(sf.patches))
	}

	// Salesforce refuses: nothing is saved and the date stays.
	sf.fields["CSM_Notes__c"] = "typed while off"
	sf.failPatch = errors.New("INSUFFICIENT_ACCESS")
	_, err := a.updateOpp("1", mustJSON(t, `{"csgNotes": "refused"}`), "", false)
	wantErr(t, err, 502, "Salesforce was not updated")
	if p := mustAccount(t, a, "1"); str(p.SfPushedAt) != at {
		t.Errorf("a refused write moved the date to %s", str(p.SfPushedAt))
	}
}

func TestLastUpdatesFromATask(t *testing.T) {
	sf := &recordSF{fields: map[string]any{"Status": "Not Started", "Description": nil}}
	a := newMergeApp(t, sf)
	if _, err := a.createAccount(mustJSON(t, `{"name": "Acme", "accountLink": "`+acmeLink+`"}`), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.importTasks(mustJSON(t, `{"tasks": [
		{"extId": "sfdc:00T000000000001", "title": "QBR prep", "status": "Not Started", "accountSfId": "`+acmeSfID+`"},
		{"extId": "sfdc:00T000000000002", "title": "Send recap", "status": "Not Started", "accountName": "Other Co"}]}`)); err != nil {
		t.Fatal(err)
	}
	list, err := listTasks(a.db, "")
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]string{}
	for _, x := range list {
		ids[x.ExtID] = itoa(x.ID)
	}
	// A task of an account in the book: the account says so.
	if _, _, err := a.updateTask(ids["sfdc:00T000000000001"], mustJSON(t, `{"comments": "called them"}`), "", false); err != nil {
		t.Fatal(err)
	}
	p := mustAccount(t, a, "1")
	if p.SfPushedAt == nil || p.SfPushedWhat != "Task comments" {
		t.Fatalf("after the task edit: %s %q", str(p.SfPushedAt), p.SfPushedWhat)
	}
	// A task of an account outside the book: only the book's own mark moves.
	later()
	sf.fields["Description"] = nil
	if _, _, err := a.updateTask(ids["sfdc:00T000000000002"], mustJSON(t, `{"comments": "sent"}`), "", false); err != nil {
		t.Fatal(err)
	}
	u := mustUpdates(t, a)
	if m := u.ToSalesforce; m == nil || m.AccountID != 0 || m.Account != "Other Co" || m.What != "Task comments" || m.At <= *p.SfPushedAt {
		t.Errorf("the book says %+v", u.ToSalesforce)
	}
	if q := mustAccount(t, a, "1"); str(q.SfPushedAt) != *p.SfPushedAt {
		t.Errorf("another account's task moved Acme's date")
	}
}

func TestLastUpdatesFromMTMComments(t *testing.T) {
	sf := &fakeSF{existing: "02/07/25 old"}
	a := newSyncApp(t, sf)
	newMTMAccount(t, a, lumaLink, "02/07/25 old")
	if res := edit(t, a, "02/07/25 old\n11/24/26 new"); !pushed(res) {
		t.Fatalf("result %+v", res)
	}
	p := mustAccount(t, a, "1")
	if p.SfPushedAt == nil || p.SfPushedWhat != "MTM comments" {
		t.Fatalf("after the new entry: %s %q", str(p.SfPushedAt), p.SfPushedWhat)
	}
	if m := mustUpdates(t, a).ToSalesforce; m == nil || m.Account != "Luma" || m.What != "MTM comments" {
		t.Errorf("the book says %+v", m)
	}
	// Earlier text rewritten: nothing goes to Salesforce, so the date stays.
	later()
	if res := edit(t, a, "02/07/25 changed\n11/24/26 new"); res == nil || res.Status != "skipped" {
		t.Fatalf("result %+v", res)
	}
	if q := mustAccount(t, a, "1"); str(q.SfPushedAt) != *p.SfPushedAt {
		t.Errorf("an entry that was not sent moved the date")
	}
}

func TestLastUpdatesKeptInMiniCRM(t *testing.T) {
	a, _ := newOppApp(t)
	if u := mustUpdates(t, a); u.InMiniCRM != nil {
		t.Fatalf("an account nobody changed by hand: %+v", u.InMiniCRM)
	}
	// What the AI writes is not a change by hand.
	if _, err := a.updateAccount("1", mustJSON(t, `{"arr": 5000}`), "ai"); err != nil {
		t.Fatal(err)
	}
	if u := mustUpdates(t, a); u.InMiniCRM != nil {
		t.Fatalf("the AI's write counted as a change by hand: %+v", u.InMiniCRM)
	}
	// A person cannot change a renewal value of the account itself, and their own tracking is
	// not a renewal value.
	_, err := a.updateAccount("1", mustJSON(t, `{"arr": 7000}`), "")
	wantErr(t, err, 400, "arr is filled in by an update")
	if _, err := a.updateAccount("1", mustJSON(t, `{"risk": "Yes"}`), ""); err != nil {
		t.Fatal(err)
	}
	if u := mustUpdates(t, a); u.InMiniCRM != nil {
		t.Fatalf("a refused change or a risk flag counted as a change by hand: %+v", u.InMiniCRM)
	}
	// A person records a contract outcome: it stays here, and the book says so.
	if _, err := a.setContract("1", mustJSON(t, `{"outcome": "Renewed", "newArr": 7000}`), ""); err != nil {
		t.Fatal(err)
	}
	p := mustAccount(t, a, "1")
	u := mustUpdates(t, a)
	if m := u.InMiniCRM; p.ManualUpdatedAt == nil || p.SfPushedAt != nil || m == nil || m.At != *p.ManualUpdatedAt || m.AccountID != 1 || m.Account != "Acme" || u.ToSalesforce != nil {
		t.Fatalf("after a contract outcome recorded here: account %s / %s, book %+v / %+v", str(p.ManualUpdatedAt), str(p.SfPushedAt), u.InMiniCRM, u.ToSalesforce)
	}
	typed := *p.ManualUpdatedAt

	// A renewal status a person changes goes to Salesforce and becomes the account's status
	// too. That is one save, written to Salesforce: not a change kept here.
	later()
	if _, err := a.updateOpp("1", mustJSON(t, `{"renewalStatus": "Red"}`), "", false); err != nil {
		t.Fatal(err)
	}
	p = mustAccount(t, a, "1")
	if p.ManualUpdatedAt == nil || *p.ManualUpdatedAt <= typed || p.SfPushedAt == nil || !sameSave(*p.ManualUpdatedAt, *p.SfPushedAt) {
		t.Fatalf("after the renewal edit: by hand %s, to Salesforce %s", str(p.ManualUpdatedAt), str(p.SfPushedAt))
	}
	if u := mustUpdates(t, a); u.InMiniCRM != nil || u.ToSalesforce == nil {
		t.Errorf("a change written to Salesforce counted as kept here: %+v / %+v", u.InMiniCRM, u.ToSalesforce)
	}

	// Another account's contract outcome, recorded here: that one is the last change kept here.
	later()
	if _, err := a.createAccount(mustJSON(t, `{"name": "Globex", "arr": 200}`), "ai"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.setContract("2", mustJSON(t, `{"outcome": "Churned"}`), ""); err != nil {
		t.Fatal(err)
	}
	if m := mustUpdates(t, a).InMiniCRM; m == nil || m.AccountID != 2 || m.Account != "Globex" {
		t.Errorf("after a contract outcome: %+v", m)
	}
}

func TestSameSave(t *testing.T) {
	for _, c := range []struct {
		manual, pushed string
		want           bool
	}{
		{"2026-11-26T02:25:00.101Z", "2026-11-26T02:25:00.104Z", true},
		{"2026-11-26T02:25:01.900Z", "2026-11-26T02:25:00.000Z", true},
		{"2026-11-26T02:25:00.000Z", "2026-11-26T02:25:02.000Z", false},
		{"2026-11-20T20:22:48.270Z", "2026-11-26T02:25:00.000Z", false},
		{"not a date", "2026-11-26T02:25:00.000Z", false},
		{"2026-11-26T02:25:00.000Z", "", false},
	} {
		if got := sameSave(c.manual, c.pushed); got != c.want {
			t.Errorf("sameSave(%q, %q) = %v, want %v", c.manual, c.pushed, got, c.want)
		}
	}
}

func TestUpdatesRoute(t *testing.T) {
	a, _ := newOppApp(t)
	srv := httptest.NewServer(a)
	defer srv.Close()
	call := func(method, path, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(raw)
	}
	if status, body := call("GET", "/api/updates", ""); status != 200 || !strings.Contains(body, `"fromSalesforce":{"book":null,"one":null}`) || !strings.Contains(body, `"toSalesforce":null`) {
		t.Errorf("GET /api/updates = %d %s", status, body)
	}
	if status, body := call("PATCH", "/api/opportunities/1", `{"renewalStatus": "Red"}`); status != 200 {
		t.Fatalf("PATCH = %d %s", status, body)
	}
	if status, body := call("GET", "/api/updates", ""); status != 200 || !strings.Contains(body, `"account":"Acme","what":"Renewal status"`) {
		t.Errorf("GET /api/updates after an edit = %d %s", status, body)
	}
	if status, body := call("GET", "/api/accounts/1", ""); status != 200 || !strings.Contains(body, `"sfPushedWhat":"Renewal status"`) {
		t.Errorf("the account does not say what was written: %d %s", status, body)
	}
	// The marks cannot be set from outside, and GET /api lists the address.
	if status, _ := call("PATCH", "/api/settings", `{"last.push": "{}"}`); status != 400 {
		t.Errorf("PATCH /api/settings with a mark = %d, want 400", status)
	}
	if status, _ := call("POST", "/api/updates", `{}`); status == 200 {
		t.Errorf("POST /api/updates = %d", status)
	}
	if status, body := call("GET", "/api", ""); status != 200 || !strings.Contains(body, "/api/updates") {
		t.Errorf("GET /api does not list it: %d", status)
	}
}
