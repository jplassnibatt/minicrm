package main

// Update from Salesforce (POST /api/sf/update, the "Update from Salesforce" buttons).
//
// MiniCRM reads the accounts it holds straight from Salesforce with the installed `sf` CLI,
// under the user's own login, and applies what it read the way an import does. No AI takes
// part and nothing is written to Salesforce.
//
// What is read: the account's own fields, its open renewals, the EWS score, plan and usage,
// the last email and calls, the CSM's own emails, calls and last engagement, the CSM's open
// Salesforce tasks and, when every account is updated, the CSM's coming meetings and recent
// calls. What Salesforce does not hold stays with the AI update: Slack links, the details
// text, mail and Slack messages waiting for a reply, task candidates, the EWS history, and
// the term type of an account that has no open renewal.
//
// Each part is read on its own. A part that fails is reported and leaves its fields as they
// were: a failed query is never taken for an empty answer.

import (
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"math"
	"net/url"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	sfReadLimit   = 3 * time.Minute  // one sf query
	sfUpdateLimit = 30 * time.Minute // one whole update request
	sfChunk       = 150              // account ids per query, so the query stays a reasonable length
	sfBatchRows   = 2000             // rows asked for by a "newest first" query
	sfWorkers     = 4                // single-account look-ups running at the same time
)

var (
	// sfRunRead runs one sf read; tests replace it. A read can return thousands of rows, so it
	// gets more time than a write.
	sfRunRead = func(args ...string) ([]byte, error) { return runSFFor(sfReadLimit, args...) }

	sfUpdateMu sync.Mutex // one update at a time

	reTag       = regexp.MustCompile(`<[^>]+>`)
	reBlanks    = regexp.MustCompile(`[ \t]+`)
	reSpaces    = regexp.MustCompile(`\s+`)
	reHref      = regexp.MustCompile(`href="([^"]+)"`)
	reGongTag   = regexp.MustCompile(`^\[Gong\]\s*`)
	reCancel    = regexp.MustCompile(`(?i)cancel`)
	reBullet    = regexp.MustCompile(`^[*\-•]\s*`)
	reAutoReply = regexp.MustCompile(`(?i)out of office|automatic reply|auto-?reply|autoreply|undeliverable`)
	reQuoted    = regexp.MustCompile(`"([^"]+)"`)
	reDay       = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}`)
)

// ---------------------------------------------------------------- the queries
//
// Every query MiniCRM sends is written here, so `minicrm sf-check` can try each of them.
// "in" is a list of account ids, as soqlIn writes it.

type sfRec = map[string]any

type sfUser struct{ ID, Name, Email string }

func soqlStr(s string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(s) + "'"
}

// soqlLike is s as part of a LIKE pattern: its own % and _ are taken literally.
func soqlLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `'`, `\'`, `%`, `\%`, `_`, `\_`).Replace(s)
}

func soqlIn(ids []string) string { return "('" + strings.Join(ids, "','") + "')" }

func qAccounts(in string) string {
	return "SELECT Id, Name, Owner.Name, Total_ARR__c, BillingCountry, OwnerUserTeam__c, " +
		"of_Active_PD_Datas__c, Renewal_Rep_Lookup__r.Name FROM Account WHERE Id IN " + in
}

// qRenewals: the open opportunities of a renewal type (see renewalTypes).
func qRenewals(in string) string {
	return "SELECT Id, Name, AccountId, Type, StageName, CloseDate, " +
		"Subscription_Term_End_Date__c, Subscription_Term_Type__c, Subscription_Autorenew__c, Subdomain__c, " +
		"Renewal_Rep__r.Name, Renewal_Rep__r.Manager.Name, RenewalRepManager__r.Name, " +
		"Renewal_Amount__c, Renewal_Risk__c, RenewalRiskBestCase__c, RenewalRiskWorstCase__c, " +
		"Renewal_Status__c, CSM_Notes__c, " +
		"NextStep, Next_Steps_Last_Modified_Date__c, Current_Status__c, Current_Status_Last_Modified__c, " +
		"PD_Data__r.pd_subdomain__c, PD_Data__r.subdomain_EWS__c " +
		"FROM Opportunity WHERE AccountId IN " + in +
		" AND IsClosed = false AND Type IN ('" + strings.Join(renewalTypes, "', '") + "') ORDER BY CloseDate ASC"
}

// qUsage: the active subdomains of the accounts, the one with the highest ARR first.
func qUsage(in string) string {
	return "SELECT SFDC_Account__c, pd_subdomain__c, PD_ARR__c, pd_plan_type__c, subdomain_EWS__c, " +
		"pd_number_of_users__c, pd_number_of_users_30days_ago__c, pd_number_of_billable_users__c, " +
		"pd_number_of_contracted_users__c, Prepay_Percent_Deployed__c, " +
		"pd_active_users_receiving_alerts__c, pd_active_users_not_receiving_alerts__c, " +
		"pd_number_of_services__c, pd_number_of_unused_services__c, " +
		"pd_number_of_schedules__c, pd_number_of_used_schedules__c, pd_number_of_escalation_policies__c, " +
		"pd_integration_list__c, pd_number_of_mobile_apps__c, sso__c, " +
		"pd_average_seconds_to_ack_past_30d__c, pd_average_seconds_to_resolve_past_30d__c, " +
		"pd_number_of_incidents_this_month__c, pd_number_of_incidents_prev_three_months__c, " +
		"Number_of_events_entitled_yearly_term__c, Number_of_events_used_year_to_date__c, " +
		"fml_OfEventsUsedDuringTheYearlyTerm__c, CustomerSupportLevel__c, pd_number_of_read_only_users__c " +
		"FROM PD_Data__c WHERE State__c = 'active' AND SFDC_Account__c IN " + in +
		" ORDER BY SFDC_Account__c, PD_ARR__c DESC NULLS LAST"
}

// newestFirst ends a query whose first row per account is the newest one. recent limits it
// to the last year, which keeps the answer small when many accounts are asked for at once.
func newestFirst(recent bool) string {
	q := " AND ActivityDate != null"
	if recent {
		q += " AND ActivityDate >= LAST_N_DAYS:365"
	}
	return q + " ORDER BY ActivityDate DESC LIMIT " + strconv.Itoa(sfBatchRows)
}

// qLastEmails: logged emails, anyone's (TaskSubtype 'Email' leaves the marketing sends out).
func qLastEmails(in string, recent bool) string {
	return "SELECT AccountId, ActivityDate FROM Task WHERE AccountId IN " + in + " AND TaskSubtype = 'Email'" + newestFirst(recent)
}

func qLastEmail(id string) string {
	return "SELECT AccountId, ActivityDate FROM Task WHERE AccountId = '" + id +
		"' AND TaskSubtype = 'Email' AND ActivityDate != null ORDER BY ActivityDate DESC LIMIT 1"
}

// qLastGong: the newest external call of each account in the last two years, anyone's.
func qLastGong(in string) string {
	return "SELECT Gong__Primary_Account__c a, MAX(Gong__Call_Start__c) d FROM Gong__Gong_Call__c " +
		"WHERE Gong__Primary_Account__c IN " + in +
		" AND Gong__Scope__c = 'External' AND Gong__Call_Start__c = LAST_N_DAYS:730 GROUP BY Gong__Primary_Account__c"
}

// gongMine is the test "the CSM was on this call": they led it, or their address is among
// the participants.
func gongMine(u sfUser) string {
	c := "Gong__Primary_User__c = '" + u.ID + "'"
	if u.Email != "" {
		c = "(" + c + " OR Gong__Participants_Emails__c LIKE '%" + soqlLike(u.Email) + "%')"
	}
	return c
}

func qMyGongCalls(in string, u sfUser) string {
	return "SELECT Gong__Primary_Account__c, Gong__Call_Start__c FROM Gong__Gong_Call__c " +
		"WHERE Gong__Primary_Account__c IN " + in +
		" AND Gong__Scope__c = 'External' AND Gong__Call_Start__c = LAST_N_DAYS:730 AND " + gongMine(u) +
		" ORDER BY Gong__Call_Start__c DESC"
}

// qMyEmails: the emails Gong logged for the CSM, sent ([Gong Out]) and received ([Gong In]).
// Only the day and the subject are read, never the text of the email.
func qMyEmails(in, uid string) string {
	return "SELECT AccountId, ActivityDate, Subject FROM Task WHERE OwnerId = '" + uid + "' AND Type = 'Email' " +
		"AND AccountId IN " + in + " AND ActivityDate >= LAST_N_DAYS:730 AND ActivityDate <= TODAY " +
		"AND (Subject LIKE '[Gong Out]%' OR Subject LIKE '[Gong In]%') ORDER BY ActivityDate DESC"
}

// qMyCallActs: the call and meeting activities the CSM logged.
func qMyCallActs(in, uid string) string {
	return "SELECT AccountId, ActivityDate FROM Task WHERE OwnerId = '" + uid + "' AND (TaskSubtype = 'Call' OR Type = 'Meeting') " +
		"AND ActivityDate >= LAST_N_DAYS:730 AND ActivityDate <= TODAY AND AccountId IN " + in + " ORDER BY ActivityDate DESC"
}

// qEngTasks and qEngEvents: the CSM's completed tasks and past events, newest first.
func qEngTasks(in, uid string, recent bool) string {
	return "SELECT AccountId, Subject, Type, ActivityDate FROM Task WHERE OwnerId = '" + uid +
		"' AND Status = 'Completed' AND AccountId IN " + in + newestFirst(recent)
}

func qEngTask(id, uid string) string {
	return "SELECT AccountId, Subject, Type, ActivityDate FROM Task WHERE OwnerId = '" + uid +
		"' AND Status = 'Completed' AND AccountId = '" + id + "' AND ActivityDate != null ORDER BY ActivityDate DESC LIMIT 1"
}

func qEngEvents(in, uid string, recent bool) string {
	return "SELECT AccountId, Subject, Type, ActivityDate FROM Event WHERE OwnerId = '" + uid +
		"' AND AccountId IN " + in + " AND ActivityDate <= TODAY" + newestFirst(recent)
}

func qEngEvent(id, uid string) string {
	return "SELECT AccountId, Subject, Type, ActivityDate FROM Event WHERE OwnerId = '" + uid +
		"' AND AccountId = '" + id + "' AND ActivityDate != null AND ActivityDate <= TODAY ORDER BY ActivityDate DESC LIMIT 1"
}

// qOpenTasks: the CSM's open tasks, on one account when acct is given.
func qOpenTasks(uid, acct string) string {
	q := "SELECT Id, AccountId, Account.Name, What.Name, Subject, Status, Priority, ActivityDate, Description, Type " +
		"FROM Task WHERE OwnerId = '" + uid + "' AND IsClosed = false"
	if acct != "" {
		q += " AND AccountId = '" + acct + "'"
	}
	return q + " ORDER BY ActivityDate ASC NULLS LAST"
}

func qMeetings(uid string) string {
	return "SELECT Id, StartDateTime, EndDateTime, AccountId, Account.Name, Subject FROM Event WHERE OwnerId = '" + uid +
		"' AND StartDateTime >= YESTERDAY AND StartDateTime <= NEXT_N_DAYS:14 AND AccountId != null " +
		"ORDER BY StartDateTime ASC LIMIT 100"
}

// qCalls reads Gong's own summary fields of the CSM's recent calls, never a recording or a
// transcript.
func qCalls(u sfUser) string {
	return "SELECT Id, Gong__Primary_Account__c, Gong__Primary_Account__r.Name, Gong__Title__c, Gong__Call_Start__c, " +
		"Gong__Call_Duration_sec__c, Gong__View_call__c, Gong__Call_Brief__c, Gong__Call_Highlights_Next_Steps__c " +
		"FROM Gong__Gong_Call__c WHERE Gong__Scope__c = 'External' AND Gong__Call_Start__c = LAST_N_DAYS:14 AND " + gongMine(u) +
		" ORDER BY Gong__Call_Start__c DESC LIMIT 30"
}

// qCallLogs: the call activities the CSM created lately, to tell which calls are logged.
func qCallLogs(uid string) string {
	return "SELECT AccountId, ActivityDate, CreatedDate FROM Task WHERE OwnerId = '" + uid +
		"' AND TaskSubtype = 'Call' AND CreatedDate = LAST_N_DAYS:10 AND AccountId != null ORDER BY CreatedDate DESC LIMIT 300"
}

func qUserByEmail(email string) string {
	return "SELECT Id, Name, Email FROM User WHERE Email = " + soqlStr(email) + " AND IsActive = true LIMIT 1"
}

// ---------------------------------------------------------------- running a query

// sfSelect runs one query. short says Salesforce has more rows than sf returned.
func sfSelect(q string) (recs []sfRec, short bool, err error) {
	out, err := sfRunRead("data", "query", "--json", "--query", q)
	if err != nil {
		return nil, false, err
	}
	var res struct {
		Result struct {
			Records   []sfRec `json:"records"`
			TotalSize int     `json:"totalSize"`
		} `json:"result"`
	}
	if err := decodeSFJSON(out, &res); err != nil {
		return nil, false, errors.New("could not read the answer from sf")
	}
	return res.Result.Records, res.Result.TotalSize > len(res.Result.Records), nil
}

func chunks(ids []string, n int) [][]string {
	var out [][]string
	for len(ids) > n {
		out, ids = append(out, ids[:n]), ids[n:]
	}
	if len(ids) > 0 {
		out = append(out, ids)
	}
	return out
}

// sfSelectIn runs a query once for each chunk of account ids and joins the rows.
func sfSelectIn(ids []string, q func(in string) string) ([]sfRec, bool, error) {
	var all []sfRec
	short := false
	for _, c := range chunks(ids, sfChunk) {
		recs, s, err := sfSelect(q(soqlIn(c)))
		if err != nil {
			return nil, false, err
		}
		all, short = append(all, recs...), short || s
	}
	return all, short, nil
}

// sfNewest returns, for each account, the first row of a "newest first" query. It asks in
// three steps so that a large book costs few queries and an old last contact is still found:
// the last year for every account at once; then any date, for the accounts with nothing in
// the last year; then one account at a time, for those a full answer may have left out.
func sfNewest(ids []string, field string, batch func(in string, recent bool) string, one func(id string) string) (map[string]sfRec, error) {
	out := map[string]sfRec{}
	take := func(recs []sfRec) {
		for _, r := range recs {
			if k := sfKey(sfText(r, field)); k != "" && out[k] == nil {
				out[k] = r
			}
		}
	}
	missing := func(from []string) []string {
		var rest []string
		for _, id := range from {
			if out[sfKey(id)] == nil {
				rest = append(rest, id)
			}
		}
		return rest
	}
	for _, c := range chunks(ids, sfChunk) {
		recs, _, err := sfSelect(batch(soqlIn(c), true))
		if err != nil {
			return nil, err
		}
		take(recs)
	}
	var single []string
	for _, c := range chunks(missing(ids), sfChunk) {
		recs, _, err := sfSelect(batch(soqlIn(c), false))
		if err != nil {
			return nil, err
		}
		take(recs)
		if len(recs) >= sfBatchRows { // a full answer: an account missing from it may still have a row
			single = append(single, missing(c)...)
		}
	}
	type answer struct {
		id  string
		rec sfRec
		err error
	}
	jobs, answers := make(chan string), make(chan answer)
	for w := 0; w < sfWorkers; w++ {
		go func() {
			for id := range jobs {
				recs, _, err := sfSelect(one(id))
				a := answer{id: id, err: err}
				if len(recs) > 0 {
					a.rec = recs[0]
				}
				answers <- a
			}
		}()
	}
	go func() {
		for _, id := range single {
			jobs <- id
		}
		close(jobs)
	}()
	var failed error
	for range single {
		a := <-answers
		switch {
		case a.err != nil:
			failed = a.err
		case a.rec != nil:
			out[sfKey(a.id)] = a.rec
		}
	}
	if failed != nil {
		return nil, failed
	}
	return out, nil
}

// ---------------------------------------------------------------- reading a record

// sfAt follows names into a record ("Owner", "Name"); nil when a step is missing or null.
func sfAt(r sfRec, path ...string) any {
	var cur any = r
	for _, p := range path {
		m, ok := cur.(map[string]any)
		if !ok {
			return nil
		}
		cur = m[p]
	}
	return cur
}

func sfText(r sfRec, path ...string) string {
	s, _ := sfAt(r, path...).(string)
	return s
}

// sfNum reads a number, also when Salesforce holds it as text ("52").
func sfNum(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, !math.IsNaN(x) && !math.IsInf(x, 0)
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(x), 64)
		return f, err == nil && !math.IsNaN(f) && !math.IsInf(f, 0)
	}
	return 0, false
}

// sfDay is the day of a Salesforce date or date-time, "" when there is none.
func sfDay(v any) string {
	s, _ := v.(string)
	return reDay.FindString(s)
}

// sfShort is an error from sf on one line: for a rejected query, the part that says why.
func sfShort(err error) string {
	s := err.Error()
	if i := strings.Index(s, "ERROR at Row"); i >= 0 {
		s = s[i:]
	}
	s = strings.TrimSpace(reSpaces.ReplaceAllString(s, " "))
	if r := []rune(s); len(r) > 300 {
		s = string(r[:300]) + "…"
	}
	return s
}

// plainText removes HTML from a text: line breaks stay, entities and tags go.
func plainText(s string) string {
	s = html.UnescapeString(strings.NewReplacer("<br>", "\n", "<br/>", "\n").Replace(s))
	return strings.TrimSpace(reBlanks.ReplaceAllString(reTag.ReplaceAllString(s, ""), " "))
}

// clip shortens a text to n characters, at a word, and marks the cut.
func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	cut := string(r[:n])
	if i := strings.LastIndex(cut, " "); i >= 0 {
		cut = cut[:i]
	}
	return cut + "…"
}

// jsonRound gives a value the shape it would have after travelling in a request body.
func jsonRound(v any) any {
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	var out any
	if json.Unmarshal(b, &out) != nil {
		return nil
	}
	return out
}

// ---------------------------------------------------------------- what an account gets

// keepSnowflakeIncidents leaves the incident counts the AI sent from Snowflake as they are.
// Salesforce counts incidents over the last 30 and 90 days and its "this month" count starts
// again at 0 when the month changes, so it is wrong for the calendar month and the three
// before it. An account whose stored usage figures carry incAvg3m (the average of the three
// months before this one, which only Snowflake gives) keeps that and its incMonth; every
// other figure is still the one Salesforce says. stored is the account's usage figures as
// JSON, "" when it has none.
func keepSnowflakeIncidents(stored string, ad map[string]any) {
	if stored == "" {
		return
	}
	var old map[string]any
	if json.Unmarshal([]byte(stored), &old) != nil || old["incAvg3m"] == nil {
		return
	}
	ad["incAvg3m"] = old["incAvg3m"]
	if old["incMonth"] != nil {
		ad["incMonth"] = old["incMonth"]
	}
}

// adoptionOf builds the plan and usage figures of an account from its active subdomains,
// the one with the highest ARR first. "Primary" values come from that first one, the counts
// are added over all of them. A figure no subdomain has is left out.
func adoptionOf(rows []sfRec) map[string]any {
	p := rows[0]
	out := map[string]any{}
	total := func(key, field string) (float64, bool) {
		sum, has := 0.0, false
		for _, r := range rows {
			if n, ok := sfNum(r[field]); ok {
				sum, has = sum+n, true
			}
		}
		if has {
			sum = math.RoundToEven(sum)
			out[key] = sum
		}
		return sum, has
	}
	first := func(key, field string) (float64, bool) {
		n, ok := sfNum(p[field])
		if ok {
			out[key] = n
		}
		return n, ok
	}
	plans := map[string]bool{}
	for _, r := range rows {
		plans[sfText(r, "pd_plan_type__c")] = true
	}
	list := make([]string, 0, len(plans))
	for name := range plans {
		list = append(list, name)
	}
	sort.Strings(list)
	out["plan"], out["plans"] = sfText(p, "pd_plan_type__c"), list
	out["sub"], out["subs"] = sfText(p, "pd_subdomain__c"), float64(len(rows))

	users, hasUsers := total("users", "pd_number_of_users__c")
	total("users30", "pd_number_of_users_30days_ago__c")
	contracted, hasContracted := total("contracted", "pd_number_of_contracted_users__c")
	total("billable", "pd_number_of_billable_users__c")
	if pct, ok := sfNum(p["Prepay_Percent_Deployed__c"]); ok {
		out["deployedPct"] = math.RoundToEven(pct)
	} else if hasUsers && hasContracted && contracted != 0 {
		out["deployedPct"] = math.RoundToEven(math.RoundToEven(users / contracted * 100))
	}
	total("recv", "pd_active_users_receiving_alerts__c")
	total("notRecv", "pd_active_users_not_receiving_alerts__c")
	total("services", "pd_number_of_services__c")
	total("unused", "pd_number_of_unused_services__c")
	total("schedules", "pd_number_of_schedules__c")
	total("usedSched", "pd_number_of_used_schedules__c")
	total("eps", "pd_number_of_escalation_policies__c")
	total("mobile", "pd_number_of_mobile_apps__c")
	total("readOnly", "pd_number_of_read_only_users__c")
	total("incMonth", "pd_number_of_incidents_this_month__c")
	total("inc3m", "pd_number_of_incidents_prev_three_months__c")
	total("evEnt", "Number_of_events_entitled_yearly_term__c")
	total("evUsed", "Number_of_events_used_year_to_date__c")
	first("atta", "pd_average_seconds_to_ack_past_30d__c")
	first("attr", "pd_average_seconds_to_resolve_past_30d__c")
	first("evPct", "fml_OfEventsUsedDuringTheYearlyTerm__c")

	// The integrations are the names between double quotes, each once, in the order given.
	seen, names := map[string]bool{}, []string{}
	for _, m := range reQuoted.FindAllStringSubmatch(sfText(p, "pd_integration_list__c"), -1) {
		if !seen[m[1]] {
			seen[m[1]] = true
			names = append(names, m[1])
		}
	}
	out["integN"] = float64(len(names))
	if len(names) > 12 {
		names = names[:12]
	}
	out["integ"] = names
	switch v := p["sso__c"].(type) {
	case bool:
		out["sso"] = v
	case string:
		out["sso"] = v != ""
	case float64:
		out["sso"] = v != 0
	default:
		out["sso"] = false
	}
	out["support"] = sfText(p, "CustomerSupportLevel__c")
	// Several active subdomains: the same figures for each one alone, with its ARR and EWS.
	if len(rows) > 1 {
		list := make([]any, 0, len(rows))
		for _, r := range rows {
			s := adoptionOf([]sfRec{r})
			delete(s, "plans")
			delete(s, "subs")
			if n, ok := sfNum(r["PD_ARR__c"]); ok {
				s["arr"] = n
			}
			if n, ok := sfNum(r["subdomain_EWS__c"]); ok {
				s["ews"] = n
			}
			list = append(list, s)
		}
		out["bySub"] = list
	}
	return out
}

// ewsOf picks the account's EWS score and the subdomain it belongs to: the subdomain of the
// primary renewal; else the subdomain already chosen for the account here, while it is
// active and has a score; else the active subdomain with the highest ARR that has a score.
func ewsOf(primary sfRec, rows []sfRec, chosen string) (score float64, subdomain string, ok bool) {
	if n, ok := sfNum(sfAt(primary, "PD_Data__r", "subdomain_EWS__c")); ok && primary != nil {
		return n, sfText(primary, "PD_Data__r", "pd_subdomain__c"), true
	}
	if chosen != "" {
		for _, r := range rows {
			if n, ok := sfNum(r["subdomain_EWS__c"]); ok && strings.EqualFold(sfText(r, "pd_subdomain__c"), chosen) {
				return n, sfText(r, "pd_subdomain__c"), true
			}
		}
	}
	for _, r := range rows {
		if n, ok := sfNum(r["subdomain_EWS__c"]); ok {
			return n, sfText(r, "pd_subdomain__c"), true
		}
	}
	return 0, "", false
}

// callDays joins the days of the CSM's Gong calls and of the call activities they logged. A
// call counts once: an activity within a day of a Gong call not yet matched is that same
// call. It returns every day that counts and how many of them are activities with no call.
func callDays(gong, logged []string) (days []string, extra int) {
	gong = append([]string(nil), gong...)
	logged = append([]string(nil), logged...)
	sort.Strings(gong)
	sort.Strings(logged)
	free := append([]string(nil), gong...)
	days = gong
	for _, d := range logged {
		hit := -1
		for i, g := range free {
			if n, ok := daysApart(g, d); ok && n <= 1 {
				hit = i
				break
			}
		}
		if hit >= 0 {
			free = append(free[:hit], free[hit+1:]...)
			continue
		}
		days = append(days, d)
		extra++
	}
	return days, extra
}

func daysApart(a, b string) (int, bool) {
	ta, err1 := time.Parse(isoDate, a)
	tb, err2 := time.Parse(isoDate, b)
	if err1 != nil || err2 != nil {
		return 0, false
	}
	n := int(math.Round(ta.Sub(tb).Hours() / 24))
	if n < 0 {
		n = -n
	}
	return n, true
}

// span is the newest and oldest day of a series, and how many there are.
type span struct {
	last, first string
	n           int
}

func (s *span) add(day string) {
	if s.n == 0 || day > s.last {
		s.last = day
	}
	if s.n == 0 || day < s.first {
		s.first = day
	}
	s.n++
}

func (s *span) put(out map[string]any, prefix string) {
	if s != nil && s.n > 0 {
		out[prefix+"Last"], out[prefix+"First"], out[prefix+"Count"] = s.last, s.first, float64(s.n)
	}
}

// ---------------------------------------------------------------- the update

type sfPart struct {
	Key    string `json:"key"`
	Label  string `json:"label"`
	Status string `json:"status"` // ok, skipped or failed
	Detail string `json:"detail"`
}

type sfAccountChange struct {
	ID     int64    `json:"id"`
	Name   string   `json:"name"`
	Fields []string `json:"fields"`
}

type sfUpdateResult struct {
	Scope      string            `json:"scope"`    // "all" or "account"
	ReadAs     string            `json:"readAs"`   // whose emails, calls, tasks and meetings were read; "" when not known
	Accounts   int               `json:"accounts"` // accounts read from Salesforce
	Parts      []sfPart          `json:"parts"`
	Changes    []sfAccountChange `json:"changes"` // the accounts where something differed
	Tasks      *taskImportResult `json:"tasks,omitempty"`
	Notes      []string          `json:"notes"`
	StartedAt  string            `json:"startedAt"`
	FinishedAt string            `json:"finishedAt"`
}

type sfTarget struct {
	row       row
	sfID      string
	key       string // the first 15 characters of the Salesforce id
	found     bool
	noPrimary bool           // the renewals were read and none has a term end
	body      map[string]any // what the account will be sent, as PATCH /api/accounts/:id takes it
}

type sfJob struct {
	a            *App
	res          *sfUpdateResult
	one          bool
	targets      []*sfTarget
	byKey        map[string]*sfTarget
	ids          []string // the Salesforce ids of the accounts found there
	user         *sfUser
	noUser       string           // why the user is not known
	primary      map[string]sfRec // the primary renewal of each account
	renewalsRead bool
}

func (j *sfJob) part(key, label, status, detail string) {
	j.res.Parts = append(j.res.Parts, sfPart{key, label, status, detail})
}

func (j *sfJob) note(format string, args ...any) {
	j.res.Notes = append(j.res.Notes, fmt.Sprintf(format, args...))
}

// step runs one part and records how it went.
func (j *sfJob) step(key, label string, needsUser bool, f func() (string, error)) {
	if needsUser && j.user == nil {
		j.part(key, label, "skipped", j.noUser)
		return
	}
	detail, err := f()
	if err != nil {
		j.part(key, label, "failed", sfShort(err))
		return
	}
	j.part(key, label, "ok", detail)
}

// tally says how many of the accounts read have something ("a score", "a logged email"), in
// words that also fit a single account. With kept, the accounts that have none keep what
// they had.
func (j *sfJob) tally(n int, what string, kept bool) string {
	if len(j.ids) == 1 {
		switch {
		case n > 0:
			return "Found " + what
		case kept:
			return "Nothing in Salesforce; what the account had is kept"
		}
		return "Nothing in Salesforce"
	}
	s := fmt.Sprintf("%d of %d accounts have %s", n, len(j.ids), what)
	if kept && n < len(j.ids) {
		s += "; the others keep what they had"
	}
	return s
}

func (j *sfJob) found() []*sfTarget {
	var out []*sfTarget
	for _, t := range j.targets {
		if t.found {
			out = append(out, t)
		}
	}
	return out
}

func joinNames(names []string) string {
	sort.Strings(names)
	if len(names) > 12 {
		return strings.Join(names[:12], ", ") + fmt.Sprintf(" and %d more", len(names)-12)
	}
	return strings.Join(names, ", ")
}

// sfUpdate reads Salesforce and updates the accounts: all of them (body {} or none), or the
// one named by accountId.
func (a *App) sfUpdate(body any) (*sfUpdateResult, error) {
	if sfSyncOff() {
		return nil, &httpError{409, "Salesforce is turned off for this MiniCRM (MINICRM_SF_SYNC=off)"}
	}
	one := ""
	switch obj := body.(type) {
	case nil:
	case map[string]any:
		for k, v := range obj {
			if k != "accountId" {
				return nil, bad("Unknown field: %s", k)
			}
			switch x := v.(type) {
			case nil:
			case float64:
				one = strconv.FormatInt(int64(x), 10)
			case string:
				one = strings.TrimSpace(x)
			default:
				return nil, bad("accountId must be a number")
			}
		}
	default:
		return nil, bad("Request body must be a JSON object")
	}
	if !sfUpdateMu.TryLock() {
		return nil, &httpError{409, "An update from Salesforce is already running. Wait for it to finish."}
	}
	defer sfUpdateMu.Unlock()

	j := &sfJob{a: a, byKey: map[string]*sfTarget{}, primary: map[string]sfRec{},
		res: &sfUpdateResult{Scope: "all", StartedAt: nowISO(), Parts: []sfPart{}, Changes: []sfAccountChange{}, Notes: []string{}}}
	if err := j.pick(one); err != nil {
		return nil, err
	}
	// The accounts themselves come first: when this fails, Salesforce cannot be read at all.
	if err := j.readAccounts(); err != nil {
		return nil, err
	}
	if u, from, err := a.sfWho(); err != nil {
		// Said once, in front of the other notes; each part that needs the user points to it.
		j.noUser = "Not read: your Salesforce user is not known (see the note below)"
		j.res.Notes = append([]string{"Your own emails, calls, tasks and meetings were not read: " + sfShort(err) + "."}, j.res.Notes...)
	} else {
		j.user, j.res.ReadAs = &u, strings.TrimSpace(u.Name+" ("+from+")")
	}
	j.step("renewals", "Open renewals", false, j.readRenewals)
	j.readUsage()
	j.step("lastEmail", "Last email", false, j.readLastEmail)
	j.step("lastGong", "Last call, anyone's", false, j.readLastGong)
	j.step("engagement", "Your emails and calls", true, j.readEngagement)
	j.step("lastEng", "Your last task or meeting", true, j.readLastEng)
	j.apply()
	j.step("tasks", "Your open Salesforce tasks", true, j.readTasks)
	if j.one {
		j.part("meetings", "Coming meetings", "skipped", "Read when every account is updated")
		j.part("calls", "Recent calls", "skipped", "Read when every account is updated")
	} else {
		j.step("meetings", "Coming meetings", true, j.readMeetings)
		j.step("calls", "Recent calls", true, j.readCalls)
	}
	j.res.FinishedAt = nowISO()
	if !j.one { // the last update of the whole book from Salesforce (GET /api/updates)
		failed := 0
		for _, p := range j.res.Parts {
			if p.Status == "failed" {
				failed++
			}
		}
		if err := setMark(a.db, markSFBook, updateMark{At: j.res.FinishedAt, Accounts: j.res.Accounts, Failed: failed}); err != nil {
			j.note("The accounts were updated, but the date of this update could not be saved: %s", err.Error())
		}
	}
	return j.res, nil
}

// pick chooses the accounts to read: the one asked for, or every account that has a
// Salesforce id and is still the CSM's (not dropped from an import, churned or reassigned).
func (j *sfJob) pick(one string) error {
	add := func(r row) string {
		id := r.SfID
		if id == "" {
			id = sfIDFromLink(r.AccountLink)
		}
		if !reSFIDStr.MatchString(id) {
			return "none"
		}
		if j.byKey[sfKey(id)] != nil {
			return "twice"
		}
		t := &sfTarget{row: r, sfID: id, key: sfKey(id), body: map[string]any{}}
		j.targets, j.byKey[t.key] = append(j.targets, t), t
		return ""
	}
	if one != "" {
		r, err := getRow(j.a.db, one)
		if err != nil {
			return err
		}
		j.one, j.res.Scope = true, "account"
		if add(r) != "" {
			return &httpError{409, fmt.Sprintf("%s has no Salesforce id. Add its Salesforce link first.", r.Name)}
		}
		return nil
	}
	rows, err := allRows(j.a.db)
	if err != nil {
		return err
	}
	var noID, twice []string
	inactive := 0
	for _, r := range rows {
		if !r.SourceActive || r.ContractOutcome != nil && (*r.ContractOutcome == "Churned" || *r.ContractOutcome == "New CSM") {
			inactive++
			continue
		}
		switch add(r) {
		case "none":
			noID = append(noID, r.Name)
		case "twice":
			twice = append(twice, r.Name)
		}
	}
	if len(j.targets) == 0 {
		return &httpError{409, "No account has a Salesforce id yet. Add an account's Salesforce link, or add accounts with the AI update first."}
	}
	if len(noID) > 0 {
		j.note("Left out, no Salesforce id: %s. Add the account's Salesforce link to include it.", joinNames(noID))
	}
	if len(twice) > 0 {
		j.note("Left out, same Salesforce id as another account: %s.", joinNames(twice))
	}
	if inactive == 1 {
		j.note("1 inactive account was left out (dropped from an import, churned or reassigned).")
	} else if inactive > 1 {
		j.note("%d inactive accounts were left out (dropped from an import, churned or reassigned).", inactive)
	}
	return nil
}

// readAccounts reads the accounts' own fields and finds out which accounts Salesforce has.
func (j *sfJob) readAccounts() error {
	ids := make([]string, len(j.targets))
	for i, t := range j.targets {
		ids[i] = t.sfID
	}
	recs, _, err := sfSelectIn(ids, qAccounts)
	if err != nil {
		return &httpError{502, "Salesforce could not be read: " + sfShort(err)}
	}
	var noARR, typed []string
	for _, r := range recs {
		t := j.byKey[sfKey(sfText(r, "Id"))]
		if t == nil {
			continue
		}
		t.found = true
		j.ids = append(j.ids, t.sfID)
		b := t.body
		b["accountOwner"] = sfText(r, "Owner", "Name")
		if n, ok := sfNum(r["Total_ARR__c"]); ok {
			b["arr"] = n
		} else {
			noARR = append(noARR, t.row.Name)
		}
		b["country"] = sfText(r, "BillingCountry")
		b["team"] = sfText(r, "OwnerUserTeam__c")
		b["activeSubdomains"] = r["of_Active_PD_Datas__c"]
		rep := sfText(r, "Renewal_Rep_Lookup__r", "Name")
		b["renewalManager"] = rep
		if o := t.row.RenewalManagerOverride; o != nil && *o != "" && *o != rep {
			typed = append(typed, t.row.Name)
		}
	}
	var gone []string
	for _, t := range j.targets {
		if !t.found {
			gone = append(gone, t.row.Name)
		}
	}
	if len(j.ids) == 0 {
		return &httpError{409, "Not found in Salesforce (deleted, merged, or not visible to your login): " + joinNames(gone)}
	}
	j.res.Accounts = len(j.ids)
	read := "Owner, ARR, country, team, active subdomains, renewal manager"
	if len(j.ids) > 1 {
		read = fmt.Sprintf("%d accounts: owner, ARR, country, team, active subdomains, renewal manager", len(j.ids))
	}
	j.part("account", "Account fields", "ok", read)
	if len(gone) > 0 {
		j.note("Not found in Salesforce (deleted, merged, or not visible to your login): %s.", joinNames(gone))
	}
	if len(noARR) > 0 {
		j.note("ARR is empty in Salesforce, so it was left as it was: %s.", joinNames(noARR))
	}
	if len(typed) > 0 {
		j.note("A renewal manager set through the API is shown instead of the one in Salesforce: %s. To show Salesforce's, have your AI assistant send \"renewalManager\": null for the account.", joinNames(typed))
	}
	return nil
}

// sfWho finds the Salesforce user whose emails, calls, tasks and meetings are read: the
// person with the email set in About you, or, when that is empty, whoever is logged in to sf.
func (a *App) sfWho() (sfUser, string, error) {
	st, err := a.settings()
	if err != nil {
		return sfUser{}, "", err
	}
	if email, _ := st["csmEmail"].(string); strings.TrimSpace(email) != "" {
		recs, _, err := sfSelect(qUserByEmail(strings.TrimSpace(email)))
		if err != nil {
			return sfUser{}, "", err
		}
		if len(recs) == 0 || !reSFIDStr.MatchString(sfText(recs[0], "Id")) {
			return sfUser{}, "", fmt.Errorf("no active Salesforce user has the email set in About you (%s); correct it there, or clear it to use your Salesforce login", strings.TrimSpace(email))
		}
		return sfUser{sfText(recs[0], "Id"), sfText(recs[0], "Name"), sfText(recs[0], "Email")}, "from About you", nil
	}
	u, err := sfLogin()
	return u, "your Salesforce login", err
}

// sfLogin asks Salesforce who the sf login belongs to. It uses the address that names the
// user, not `sf org display`, whose answer carries the login's access token.
func sfLogin() (sfUser, error) {
	out, err := sfRunRead("api", "request", "rest", "/services/oauth2/userinfo")
	if err != nil {
		return sfUser{}, err
	}
	var me struct {
		ID    string `json:"user_id"`
		Name  string `json:"name"`
		Email string `json:"email"`
	}
	if decodeSFJSON(out, &me) != nil || !reSFIDStr.MatchString(me.ID) {
		return sfUser{}, errors.New("sf did not say who is logged in; set your email in About you")
	}
	return sfUser{me.ID, me.Name, me.Email}, nil
}

// readRenewals gives every account its complete list of open renewals.
func (j *sfJob) readRenewals() (string, error) {
	recs, short, err := sfSelectIn(j.ids, qRenewals)
	if err != nil {
		return "", err
	}
	if short {
		return "", errors.New("Salesforce has more open renewals than sf returned, so the lists were left as they were")
	}
	amount := func(r sfRec) float64 { n, _ := sfNum(r["Renewal_Amount__c"]); return n }
	lists := map[string][]any{}
	for _, r := range recs {
		t := j.byKey[sfKey(sfText(r, "AccountId"))]
		if t == nil || !reSFIDStr.MatchString(sfText(r, "Id")) {
			continue
		}
		manager := sfAt(r, "Renewal_Rep__r", "Manager", "Name")
		if manager == nil {
			manager = sfAt(r, "RenewalRepManager__r", "Name")
		}
		// Every field is sent, null when Salesforce has none: a renewal MiniCRM already holds
		// takes only what is sent, and its copy has to equal what Salesforce holds.
		lists[t.key] = append(lists[t.key], map[string]any{
			"sfId": r["Id"], "name": r["Name"], "type": r["Type"], "stage": r["StageName"], "closeDate": r["CloseDate"],
			"termEnd": r["Subscription_Term_End_Date__c"], "termType": r["Subscription_Term_Type__c"],
			"autorenew": r["Subscription_Autorenew__c"], "subdomain": r["Subdomain__c"],
			"renewalRep": sfAt(r, "Renewal_Rep__r", "Name"), "renewalRepManager": manager,
			"renewalAmount": r["Renewal_Amount__c"], "riskMostLikely": r["Renewal_Risk__c"],
			"riskBest": r["RenewalRiskBestCase__c"], "riskWorst": r["RenewalRiskWorstCase__c"],
			"renewalStatus": r["Renewal_Status__c"], "csgNotes": r["CSM_Notes__c"],
			"nextStep": r["NextStep"], "nextStepDate": r["Next_Steps_Last_Modified_Date__c"],
			"currentStatus": r["Current_Status__c"], "currentStatusDate": r["Current_Status_Last_Modified__c"],
		})
		// The primary renewal, by the rule of primaryOpp: the earliest term end, the larger amount on a tie.
		if end := sfDay(r["Subscription_Term_End_Date__c"]); end != "" {
			p := j.primary[t.key]
			if pEnd := sfDay(p["Subscription_Term_End_Date__c"]); p == nil || end < pEnd || end == pEnd && amount(r) > amount(p) {
				j.primary[t.key] = r
			}
		}
	}
	with := 0
	for _, t := range j.found() {
		list := lists[t.key]
		if list == nil {
			list = []any{}
		} else {
			with++
		}
		t.body["opportunities"], t.noPrimary = list, j.primary[t.key] == nil
	}
	j.renewalsRead = true
	if len(recs) == 0 {
		return "None open", nil
	}
	if len(j.ids) == 1 {
		return fmt.Sprintf("%d open", len(recs)), nil
	}
	return fmt.Sprintf("%d open, on %d of %d accounts", len(recs), with, len(j.ids)), nil
}

// readUsage reads the active subdomains once, for two parts: the EWS score and the plan and
// usage figures.
func (j *sfJob) readUsage() {
	const ews, usage = "EWS score", "Plan and usage"
	recs, short, err := sfSelectIn(j.ids, qUsage)
	if err == nil && short {
		err = errors.New("Salesforce has more subdomains than sf returned")
	}
	if err != nil {
		j.part("ews", ews, "failed", sfShort(err))
		j.part("adoption", usage, "failed", sfShort(err))
		return
	}
	groups := map[string][]sfRec{}
	for _, r := range recs {
		if k := sfKey(sfText(r, "SFDC_Account__c")); j.byKey[k] != nil {
			groups[k] = append(groups[k], r)
		}
	}
	scored, used := 0, 0
	for _, t := range j.found() {
		rows := groups[t.key]
		if len(rows) > 0 {
			ad := adoptionOf(rows)
			keepSnowflakeIncidents(t.row.Adoption, ad)
			t.body["adoption"] = ad
			used++
		} else {
			t.body["adoption"] = nil // no active subdomain
		}
		if !j.renewalsRead {
			continue
		}
		if score, sub, ok := ewsOf(j.primary[t.key], rows, t.row.Subdomain); ok {
			t.body["ews"] = score
			if sub != "" {
				t.body["subdomain"] = sub
			}
			scored++
		}
	}
	if j.renewalsRead {
		j.part("ews", ews, "ok", j.tally(scored, "a score", true))
	} else {
		j.part("ews", ews, "skipped", "The score of the renewal's subdomain comes first, and the open renewals could not be read")
	}
	j.part("adoption", usage, "ok", j.tally(used, "an active subdomain", false))
}

func (j *sfJob) readLastEmail() (string, error) {
	newest, err := sfNewest(j.ids, "AccountId", qLastEmails, qLastEmail)
	if err != nil {
		return "", err
	}
	n := 0
	for k, r := range newest {
		if d := sfDay(r["ActivityDate"]); d != "" && j.byKey[k] != nil {
			j.byKey[k].body["lastEmail"] = d
			n++
		}
	}
	return j.tally(n, "a logged email", true), nil
}

func (j *sfJob) readLastGong() (string, error) {
	recs, _, err := sfSelectIn(j.ids, qLastGong)
	if err != nil {
		return "", err
	}
	n := 0
	for _, r := range recs {
		if t, d := j.byKey[sfKey(sfText(r, "a"))], sfDay(r["d"]); t != nil && d != "" {
			t.body["lastGong"] = d
			n++
		}
	}
	return j.tally(n, "an external call in the last two years", true), nil
}

// readEngagement counts the CSM's own emails and calls of the last two years on each account.
func (j *sfJob) readEngagement() (string, error) {
	u := *j.user
	calls, s1, err := sfSelectIn(j.ids, func(in string) string { return qMyGongCalls(in, u) })
	if err != nil {
		return "", err
	}
	mails, s2, err := sfSelectIn(j.ids, func(in string) string { return qMyEmails(in, u.ID) })
	if err != nil {
		return "", err
	}
	acts, s3, err := sfSelectIn(j.ids, func(in string) string { return qMyCallActs(in, u.ID) })
	if err != nil {
		return "", err
	}
	gong, logged := map[string][]string{}, map[string][]string{}
	sent, received := map[string]*span{}, map[string]*span{}
	for _, r := range calls {
		if k, d := sfKey(sfText(r, "Gong__Primary_Account__c")), sfDay(r["Gong__Call_Start__c"]); d != "" {
			gong[k] = append(gong[k], d)
		}
	}
	for _, r := range acts {
		if k, d := sfKey(sfText(r, "AccountId")), sfDay(r["ActivityDate"]); d != "" {
			logged[k] = append(logged[k], d)
		}
	}
	for _, r := range mails {
		k, d, subject := sfKey(sfText(r, "AccountId")), sfDay(r["ActivityDate"]), sfText(r, "Subject")
		if d == "" || reAutoReply.MatchString(subject) { // automatic replies are not contact
			continue
		}
		into := received
		switch {
		case strings.HasPrefix(subject, "[Gong Out]"):
			into = sent
		case !strings.HasPrefix(subject, "[Gong In]"):
			continue
		}
		if into[k] == nil {
			into[k] = &span{}
		}
		into[k].add(d)
	}
	n := 0
	for _, t := range j.found() {
		eng := map[string]any{}
		sent[t.key].put(eng, "emailOut")
		received[t.key].put(eng, "emailIn")
		if days, extra := callDays(gong[t.key], logged[t.key]); len(days) > 0 {
			all := &span{}
			for _, d := range days {
				all.add(d)
			}
			all.put(eng, "call")
			eng["callGong"], eng["callSf"] = float64(len(days)-extra), float64(extra)
		}
		if len(eng) == 0 {
			t.body["engagement"] = nil
		} else {
			t.body["engagement"] = eng
			n++
		}
		if g := gong[t.key]; len(g) > 0 {
			sort.Strings(g)
			t.body["lastGongMine"] = g[len(g)-1]
		}
	}
	if s1 || s2 || s3 {
		j.note("Salesforce has more of your emails or calls than sf returned, so some counts may be short.")
	}
	return j.tally(n, "emails or calls of yours in the last two years", false), nil
}

// readLastEng finds the CSM's newest completed task or past event on each account.
func (j *sfJob) readLastEng() (string, error) {
	uid := j.user.ID
	tasks, err := sfNewest(j.ids, "AccountId",
		func(in string, recent bool) string { return qEngTasks(in, uid, recent) },
		func(id string) string { return qEngTask(id, uid) })
	if err != nil {
		return "", err
	}
	events, err := sfNewest(j.ids, "AccountId",
		func(in string, recent bool) string { return qEngEvents(in, uid, recent) },
		func(id string) string { return qEngEvent(id, uid) })
	if err != nil {
		return "", err
	}
	n := 0
	for _, t := range j.found() {
		best, kind := tasks[t.key], "Task"
		if e := events[t.key]; e != nil && (best == nil || sfDay(e["ActivityDate"]) > sfDay(best["ActivityDate"])) {
			best, kind = e, "Event"
		}
		day := sfDay(best["ActivityDate"])
		if best == nil || day == "" {
			continue
		}
		if typ := sfText(best, "Type"); typ != "" {
			kind = typ
		}
		t.body["lastEngDate"], t.body["lastEngType"], t.body["lastEngSubject"] = day, kind, sfText(best, "Subject")
		n++
	}
	return j.tally(n, "a completed task or a past meeting of yours", true), nil
}

// apply sends each account what was read for it, through the same code as PATCH
// /api/accounts/:id, and notes where something differed.
func (j *sfJob) apply() {
	var kept []string
	for _, t := range j.found() {
		id := strconv.FormatInt(t.row.ID, 10)
		cur, err := getRow(j.a.db, id)
		if err != nil {
			j.note("%s was not updated: %s", t.row.Name, err.Error())
			continue
		}
		// No open renewal with a term end: a renewal that just closed, with the next one not
		// open yet. The term end stays; whether the account is now month-to-month is a
		// question for the AI update, which can look at the term type.
		if _, read := t.body["opportunities"]; read && t.noPrimary && cur.TermEnd != nil {
			t.body["termEnd"] = *cur.TermEnd
			if primaryOpp(cur.Opps) != nil {
				kept = append(kept, cur.Name)
			}
		}
		keys := make([]string, 0, len(t.body))
		for k := range t.body {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		body := map[string]any{}
		for _, k := range keys {
			v := jsonRound(t.body[k])
			if _, err := fields[k].validate(v, k); err != nil {
				j.note("%s: %s was left as it was (%s).", cur.Name, k, err.Error())
				continue
			}
			body[k] = v
		}
		after, err := j.a.updateAccount(id, body, sourceSF)
		if err != nil {
			j.note("%s was not updated: %s", cur.Name, err.Error())
			continue
		}
		if changed := changedFields(accountShape(cur), accountShape(after)); len(changed) > 0 {
			j.res.Changes = append(j.res.Changes, sfAccountChange{cur.ID, after.Name, changed})
		}
	}
	if len(kept) > 0 {
		j.note("No open renewal with a term end in Salesforce any more, so the term end was kept: %s. Ask the AI to update these, to check whether they are now month-to-month.", joinNames(kept))
	}
}

// sfUnchanging are the fields left out when two states of an account are compared: the
// computed ones and the dates of the updates themselves.
var sfUnchanging = append([]string{"aiUpdatedAt", "manualUpdatedAt", "sfUpdatedAt", "sfPushedAt", "sfPushedWhat", notesField}, readOnlyFields...)

func accountShape(r row) map[string]any {
	m, _ := jsonRound(present(r, todayISO())).(map[string]any)
	return m
}

// withoutStamps drops the "updatedAt" of nested rows, which moves on every update.
func withoutStamps(v any) any {
	switch x := v.(type) {
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = withoutStamps(item)
		}
		return out
	case map[string]any:
		out := map[string]any{}
		for k, item := range x {
			if k != "updatedAt" {
				out[k] = withoutStamps(item)
			}
		}
		return out
	}
	return v
}

func changedFields(before, after map[string]any) []string {
	var out []string
	for k, v := range after {
		if !contains(sfUnchanging, k) && !reflect.DeepEqual(withoutStamps(before[k]), withoutStamps(v)) {
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out
}

// readTasks loads the CSM's open Salesforce tasks. For every account the list is complete, so
// tasks no longer in it are removed; for one account only that account's tasks are settled.
func (j *sfJob) readTasks() (string, error) {
	acct := ""
	if j.one {
		acct = j.targets[0].sfID
	}
	recs, short, err := sfSelect(qOpenTasks(j.user.ID, acct))
	if err != nil {
		return "", err
	}
	if short {
		return "", errors.New("Salesforce has more open tasks than sf returned, so the tasks were left as they were")
	}
	list, seen := []any{}, map[string]bool{}
	for _, r := range recs {
		id := sfText(r, "Id")
		if !reSFIDStr.MatchString(id) || seen[sfTaskPrefix+id] {
			continue
		}
		seen[sfTaskPrefix+id] = true
		title := sfText(r, "Subject")
		if title == "" {
			title = "(no subject)"
		}
		list = append(list, map[string]any{
			"extId": sfTaskPrefix + id, "title": title, "status": r["Status"], "priority": r["Priority"],
			"due": r["ActivityDate"], "comments": r["Description"], "type": r["Type"], "related": sfAt(r, "What", "Name"),
			"accountSfId": r["AccountId"], "accountName": sfAt(r, "Account", "Name"),
		})
	}
	if j.one { // a task of this account that Salesforce no longer lists as open is closed
		held, err := listTasks(j.a.db, "WHERE ext_id LIKE 'sfdc:%' AND account_id = ?", j.targets[0].row.ID)
		if err != nil {
			return "", err
		}
		for _, t := range held {
			if !seen[t.ExtID] {
				list = append(list, map[string]any{"extId": t.ExtID, "closed": true})
			}
		}
	}
	res, err := j.a.importTasks(jsonRound(map[string]any{"tasks": list, "replaceSalesforce": !j.one}))
	if err != nil {
		return "", err
	}
	j.res.Tasks = &res
	detail := "None open"
	if len(recs) > 0 {
		detail = fmt.Sprintf("%d open: %d new, %d already here", len(recs), res.Created, res.Updated)
	}
	if res.Removed > 0 {
		detail += fmt.Sprintf("; %d no longer open, removed", res.Removed)
	}
	return detail, nil
}

// readMeetings loads the CSM's customer meetings from yesterday to two weeks ahead.
func (j *sfJob) readMeetings() (string, error) {
	recs, _, err := sfSelect(qMeetings(j.user.ID))
	if err != nil {
		return "", err
	}
	items, seen := []any{}, map[string]bool{}
	for _, r := range recs {
		id, acct, subject := sfText(r, "Id"), sfText(r, "AccountId"), sfText(r, "Subject")
		if id == "" || acct == "" || reCancel.MatchString(subject) {
			continue
		}
		subject = strings.TrimSpace(reGongTag.ReplaceAllString(subject, ""))
		// Gong copies each meeting with a [Gong] mark in front: one per account, start and subject.
		k := acct + "|" + sfText(r, "StartDateTime") + "|" + strings.ToLower(subject)
		if seen[k] {
			continue
		}
		seen[k] = true
		items = append(items, map[string]any{
			"extId": id, "startsAt": r["StartDateTime"], "endsAt": r["EndDateTime"],
			"accountSfId": acct, "accountName": sfAt(r, "Account", "Name"), "title": subject,
		})
	}
	if _, err := j.a.replaceFeed("meeting", jsonRound(map[string]any{"items": items})); err != nil {
		return "", err
	}
	return fmt.Sprintf("%d, as your Salesforce calendar has them (not checked against Google Calendar or handoff emails)", len(items)), nil
}

// readCalls loads the CSM's calls of the last two weeks with Gong's summary of each, and
// whether the CSM logged the call in Salesforce.
func (j *sfJob) readCalls() (string, error) {
	recs, _, err := sfSelect(qCalls(*j.user))
	if err != nil {
		return "", err
	}
	logs, _, err := sfSelect(qCallLogs(j.user.ID))
	if err != nil {
		return "", err
	}
	created := map[string][]string{} // account -> when the CSM created a call activity
	for _, r := range logs {
		if at := sfText(r, "CreatedDate"); len(at) >= 19 {
			k := sfKey(sfText(r, "AccountId"))
			created[k] = append(created[k], at[:19])
		}
	}
	// A call is logged when a call activity was created on its account after it started and
	// before the account's next call.
	starts := map[string][]string{}
	for _, r := range recs {
		if at := sfText(r, "Gong__Call_Start__c"); len(at) >= 19 {
			k := sfKey(sfText(r, "Gong__Primary_Account__c"))
			starts[k] = append(starts[k], at[:19])
		}
	}
	for k := range starts {
		sort.Strings(starts[k])
	}
	logged := func(acct, start string) bool {
		if len(start) < 19 {
			return false
		}
		lo, hi := start[:19], "9999"
		for _, s := range starts[acct] {
			if s > lo {
				hi = s
				break
			}
		}
		for _, at := range created[acct] {
			if lo <= at && at < hi {
				return true
			}
		}
		return false
	}
	items, seen := []any{}, map[string]bool{}
	for _, r := range recs {
		id := sfText(r, "Id")
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		acct, start := sfText(r, "Gong__Primary_Account__c"), sfText(r, "Gong__Call_Start__c")
		steps := []any{}
		for _, line := range strings.Split(sfText(r, "Gong__Call_Highlights_Next_Steps__c"), "<br>") {
			if line = reBullet.ReplaceAllString(plainText(line), ""); line != "" && len(steps) < 8 {
				steps = append(steps, clip(line, 240))
			}
		}
		minutes, _ := sfNum(r["Gong__Call_Duration_sec__c"])
		item := map[string]any{
			"extId": id, "accountSfId": acct, "accountName": sfAt(r, "Gong__Primary_Account__r", "Name"),
			"title": clip(plainText(sfText(r, "Gong__Title__c")), 120), "startsAt": r["Gong__Call_Start__c"],
			"body":  clip(plainText(sfText(r, "Gong__Call_Brief__c")), 1990),
			"extra": map[string]any{"minutes": math.RoundToEven(minutes / 60), "steps": steps, "logged": logged(sfKey(acct), start)},
		}
		// The link field holds an HTML link: only its address is kept, and only a web address.
		if m := reHref.FindStringSubmatch(sfText(r, "Gong__View_call__c")); m != nil {
			link := html.UnescapeString(m[1])
			if u, err := url.Parse(link); err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" {
				item["url"] = link
			}
		}
		items = append(items, item)
	}
	if _, err := j.a.replaceFeed("call", jsonRound(map[string]any{"items": items})); err != nil {
		return "", err
	}
	return fmt.Sprintf("%d in the last two weeks, with Gong's summary", len(items)), nil
}

// ---------------------------------------------------------------- minicrm sf-check

// sfCheckQueries is every query of the update, written for ids that no record has. Salesforce
// then checks the object and field names and returns nothing.
func sfCheckQueries() [][2]string {
	const acct, uid = "001000000000000AAA", "005000000000000AAA"
	in, u := soqlIn([]string{acct}), sfUser{ID: uid, Email: "nobody@example.invalid"}
	return [][2]string{
		{"Account fields", qAccounts(in)},
		{"Open renewals", qRenewals(in)},
		{"EWS score, plan and usage", qUsage(in)},
		{"Last email, the last year", qLastEmails(in, true)},
		{"Last email, any date", qLastEmails(in, false)},
		{"Last email, one account", qLastEmail(acct)},
		{"Last call, anyone's", qLastGong(in)},
		{"Your calls", qMyGongCalls(in, u)},
		{"Your emails", qMyEmails(in, uid)},
		{"Your call activities", qMyCallActs(in, uid)},
		{"Your last task, the last year", qEngTasks(in, uid, true)},
		{"Your last task, any date", qEngTasks(in, uid, false)},
		{"Your last task, one account", qEngTask(acct, uid)},
		{"Your last meeting, the last year", qEngEvents(in, uid, true)},
		{"Your last meeting, any date", qEngEvents(in, uid, false)},
		{"Your last meeting, one account", qEngEvent(acct, uid)},
		{"Your open tasks", qOpenTasks(uid, "")},
		{"Your open tasks, one account", qOpenTasks(uid, acct)},
		{"Coming meetings", qMeetings(uid)},
		{"Recent calls", qCalls(u)},
		{"Logged calls", qCallLogs(uid)},
		{"User by email", qUserByEmail(u.Email)},
	}
}

// sfCheck tries the sf login and every query of the update without reading a record, and
// prints how each went. It returns how many failed.
func sfCheck(w io.Writer) int {
	failed := 0
	line := func(label string, err error) {
		if err != nil {
			failed++
			fmt.Fprintf(w, "FAILED  %s: %s\n", label, sfShort(err))
			return
		}
		fmt.Fprintf(w, "ok      %s\n", label)
	}
	_, err := sfLogin()
	line("Who is logged in to sf", err)
	for _, c := range sfCheckQueries() {
		recs, _, err := sfSelect(c[1])
		if err == nil && len(recs) > 0 {
			err = errors.New("the check returned records, which it never should")
		}
		line(c[0], err)
	}
	return failed
}
