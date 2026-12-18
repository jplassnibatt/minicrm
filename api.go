package main

// REST API: routing, validation, filtering, sorting.

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

type httpError struct {
	status int
	msg    string
}

func (e *httpError) Error() string { return e.msg }

func bad(format string, args ...any) error { return &httpError{400, fmt.Sprintf(format, args...)} }

type App struct {
	db     *sql.DB
	apiKey string
}

// ---------------------------------------------------------------- validation
// Validators return a normalised value: string, float64, int64 (0/1 for booleans) or nil.

type validator func(v any, key string) (any, error)

func vText(max int) validator {
	return func(v any, k string) (any, error) {
		if v == nil {
			return "", nil
		}
		s, ok := v.(string)
		if !ok {
			return nil, bad("%s must be a string", k)
		}
		if len([]rune(s)) > max {
			return nil, bad("%s must be at most %d characters", k, max)
		}
		return strings.TrimSpace(s), nil
	}
}

func vName(v any, k string) (any, error) {
	s, ok := v.(string)
	if !ok || strings.TrimSpace(s) == "" {
		return nil, bad("%s must be a non-empty string", k)
	}
	return strings.TrimSpace(s), nil
}

func vMoney(nullable bool) validator {
	return func(v any, k string) (any, error) {
		if nullable && (v == nil || v == "") {
			return nil, nil
		}
		var n float64
		switch x := v.(type) {
		case float64:
			n = x
		case string:
			f, err := strconv.ParseFloat(strings.NewReplacer("$", "", ",", "", " ", "").Replace(x), 64)
			if err != nil {
				return nil, bad("%s must be a non-negative number", k)
			}
			n = f
		default:
			return nil, bad("%s must be a non-negative number", k)
		}
		if math.IsNaN(n) || math.IsInf(n, 0) || n < 0 {
			return nil, bad("%s must be a non-negative number", k)
		}
		return n, nil
	}
}

func vDate(v any, k string) (any, error) {
	d, ok := parseDate(v)
	if !ok {
		return nil, bad("%s must be a date (YYYY-MM-DD or MM/DD/YYYY) or null", k)
	}
	if d == nil {
		return nil, nil
	}
	return *d, nil
}

// vLink accepts "", an http(s) URL, or a markdown link "[text](https://…)", of which only the
// URL is kept. Anything else (e.g. javascript:) is rejected because the UI renders these as
// clickable links.
func vLink(v any, k string) (any, error) {
	val, err := vText(2000)(v, k)
	if err != nil || val == "" {
		return val, err
	}
	s := val.(string)
	if m := reNameLink.FindStringSubmatch(s); m != nil {
		s = m[2]
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, bad("%s must be a web link starting with http:// or https://, or [text](https://…)", k)
	}
	return s, nil
}

func vTriBool(v any, k string) (any, error) {
	switch v {
	case nil, "":
		return nil, nil
	case true, "Yes", "yes", "true":
		return int64(1), nil
	case false, "No", "no", "false":
		return int64(0), nil
	}
	return nil, bad("%s must be true, false or null", k)
}

func vOneOf(list []string) validator {
	return func(v any, k string) (any, error) {
		if v == nil || v == "" {
			return nil, nil
		}
		if s, ok := v.(string); ok {
			for _, o := range list {
				if o == s {
					return s, nil
				}
			}
		}
		return nil, bad("%s must be one of: %s, or null", k, strings.Join(list, ", "))
	}
}

// vNum accepts any finite number (or numeric text), or null.
func vNum(v any, k string) (any, error) {
	switch x := v.(type) {
	case nil:
		return nil, nil
	case string:
		s := strings.NewReplacer("$", "", ",", "", " ", "").Replace(x)
		if s == "" {
			return nil, nil
		}
		if n, err := strconv.ParseFloat(s, 64); err == nil && !math.IsNaN(n) && !math.IsInf(n, 0) {
			return n, nil
		}
	case float64:
		if !math.IsNaN(x) && !math.IsInf(x, 0) {
			return x, nil
		}
	}
	return nil, bad("%s must be a number or null", k)
}

// vCount accepts a whole number, 0 or more, or null.
func vCount(v any, k string) (any, error) {
	n, err := vNum(v, k)
	if err != nil || n == nil {
		return nil, err
	}
	if f := n.(float64); f >= 0 && f == math.Trunc(f) {
		return int64(f), nil
	}
	return nil, bad("%s must be a whole number, 0 or more, or null", k)
}

var reStampDay = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})[T ]\d{2}:\d{2}`)

// vDay is vDate that also takes a Salesforce date-time ("2026-11-25T14:00:00.000+0000"), of
// which it keeps the day.
func vDay(v any, k string) (any, error) {
	if s, ok := v.(string); ok {
		if m := reStampDay.FindStringSubmatch(strings.TrimSpace(s)); m != nil {
			v = m[1]
		}
	}
	return vDate(v, k)
}

// vSfID accepts "" or a 15 or 18 character Salesforce record id.
func vSfID(v any, k string) (any, error) {
	s, err := vText(18)(v, k)
	if err != nil || s == "" {
		return s, err
	}
	if !reSFIDStr.MatchString(s.(string)) {
		return nil, bad("%s must be a 15 or 18 character Salesforce id", k)
	}
	return s, nil
}

// vGroup accepts an object (or null) whose keys all come from the list and whose values are
// numbers, text, true/false, null or lists of text. It is stored as JSON text, "" when empty.
func vGroup(keys []string) validator {
	return func(v any, k string) (any, error) {
		if v == nil {
			return "", nil
		}
		obj, ok := v.(map[string]any)
		if !ok {
			return nil, bad("%s must be an object or null", k)
		}
		for name, val := range obj {
			if !contains(keys, name) {
				return nil, bad("Unknown field: %s.%s", k, name)
			}
			switch x := val.(type) {
			case nil, bool, float64:
			case string:
				if len([]rune(x)) > 2000 {
					return nil, bad("%s.%s must be at most 2000 characters", k, name)
				}
			case []any:
				for _, item := range x {
					if _, ok := item.(string); !ok || len(x) > 100 {
						return nil, bad("%s.%s must be a list of up to 100 strings", k, name)
					}
				}
			default:
				return nil, bad("%s.%s must be a number, a string, true, false, null or a list of strings", k, name)
			}
		}
		if len(obj) == 0 {
			return "", nil
		}
		raw, err := json.Marshal(obj) // keys come out sorted, so equal objects give equal text
		if err != nil {
			return nil, bad("%s is not valid", k)
		}
		return string(raw), nil
	}
}

// vAdoption is vGroup(adoptionKeys) plus "bySub": on an account with several active
// subdomains, the same figures for each one alone, with its "arr" and "ews".
func vAdoption(v any, k string) (any, error) {
	obj, _ := v.(map[string]any)
	subs, has := obj["bySub"]
	if !has {
		return vGroup(adoptionKeys)(v, k)
	}
	list, ok := subs.([]any)
	if !ok || len(list) > 50 {
		return nil, bad("%s.bySub must be a list of up to 50 objects", k)
	}
	subKeys := append([]string{"arr", "ews"}, adoptionKeys...)
	for i, s := range list {
		if _, ok := s.(map[string]any); !ok {
			return nil, bad("%s.bySub must be a list of up to 50 objects", k)
		}
		if _, err := vGroup(subKeys)(s, fmt.Sprintf("%s.bySub[%d]", k, i)); err != nil {
			return nil, err
		}
	}
	rest := map[string]any{}
	for name, val := range obj {
		if name != "bySub" {
			rest[name] = val
		}
	}
	if _, err := vGroup(adoptionKeys)(rest, k); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(obj) // keys come out sorted, so equal objects give equal text
	if err != nil {
		return nil, bad("%s is not valid", k)
	}
	return string(raw), nil
}

// vRecs checks the recommendations the AI wrote for an account: the plan in words, the day
// they were written, one line on why the account needs attention now, and up to three items in each of "adopt", "verify" and "expand". An
// item has a title and may have the evidence and a question to ask.
func vRecs(v any, k string) (any, error) {
	if v == nil {
		return "", nil
	}
	obj, ok := v.(map[string]any)
	if !ok {
		return nil, bad("%s must be an object or null", k)
	}
	text := func(v any, name string, max int) error {
		s, ok := v.(string)
		if v != nil && !ok || len([]rune(s)) > max {
			return bad("%s must be text of at most %d characters", name, max)
		}
		return nil
	}
	for name, val := range obj {
		switch name {
		case "plan", "why": // why: one line on why the account needs attention now, shown under the radar signals
			if err := text(val, k+"."+name, 200); err != nil {
				return nil, err
			}
		case "asOf":
			s, _ := val.(string)
			if _, err := time.Parse("2006-01-02", s); val != nil && err != nil {
				return nil, bad("%s.asOf must be a day (YYYY-MM-DD)", k)
			}
		case "adopt", "verify", "expand":
			list, ok := val.([]any)
			if val != nil && !ok || len(list) > 3 {
				return nil, bad("%s.%s must be a list of up to 3 items", k, name)
			}
			for i, it := range list {
				item, ok := it.(map[string]any)
				at := fmt.Sprintf("%s.%s[%d]", k, name, i)
				if !ok {
					return nil, bad("%s must be an object with a title", at)
				}
				for f, x := range item {
					if !contains([]string{"title", "evidence", "ask"}, f) {
						return nil, bad("Unknown field: %s.%s", at, f)
					}
					if err := text(x, at+"."+f, 500); err != nil {
						return nil, err
					}
				}
				if t, _ := item["title"].(string); strings.TrimSpace(t) == "" {
					return nil, bad("%s.title is required", at)
				}
			}
		default:
			return nil, bad("Unknown field: %s.%s", k, name)
		}
	}
	if len(obj) == 0 {
		return "", nil
	}
	raw, err := json.Marshal(obj) // keys come out sorted, so equal objects give equal text
	if err != nil {
		return nil, bad("%s is not valid", k)
	}
	return string(raw), nil
}

func validStamp(s string) bool { _, err := time.Parse(time.RFC3339, s); return err == nil }

// newNote is a note supplied in a request. ID is set when the item was copied from a GET
// response; such a note already on the account is not added again.
type newNote struct {
	ID        int64
	Text      string
	CreatedAt string // only used by import, to keep a note's original time
}

// vNotes accepts a single string, or a list of strings or {"text": ...} objects (the shape
// GET returns), so a fetched account can be sent back as is.
func vNotes(v any, k string) (any, error) {
	list, isList := v.([]any)
	if !isList {
		list = []any{v}
	}
	out := []newNote{}
	for _, item := range list {
		var n newNote
		if obj, ok := item.(map[string]any); ok {
			item = obj["text"]
			if id, ok := obj["id"].(float64); ok {
				n.ID = int64(id)
			}
			if c, ok := obj["createdAt"].(string); ok && validStamp(c) {
				n.CreatedAt = c
			}
		}
		text, err := vText(20000)(item, k)
		if err != nil {
			return nil, bad(`%s must be a string, or a list of strings or {"text": "..."} objects`, k)
		}
		if n.Text = text.(string); n.Text != "" {
			out = append(out, n)
		}
	}
	return out, nil
}

// readOnlyFields are computed by the server. They are ignored in request bodies, so an
// account fetched with GET can be sent back unchanged; unknown names are still rejected.
var readOnlyFields = []string{"id", "days", "bucketId", "bucketName", "termType", "fiscalQuarter", "status",
	"inactiveReason", "inactiveRule", "inactiveSince", "lastEmailDaysAgo", "lastGongDaysAgo", "notesUpdatedAt", "noteCount",
	"contract", "source", "createdAt", "updatedAt", "contacts",
	"pdArr"} // pdArr was a second ARR; "arr" is the only one now, and older files and scripts may still send it

// The CSM's own tracking of an account (the Hernan view). Never sent to Salesforce.
var (
	contactStatuses = []string{"Not contacted", "Contacted", "Following up", "Active risk", "Healthy"}
	contactChannels = []string{"Call", "Email", "Meeting", "Slack", "LinkedIn"}
)

// adoptionKeys are the plan and usage figures of an account, from its active PD_Data__c rows
// in Salesforce. engagementKeys are email and call dates and counts. Both are stored as one
// JSON object per account; the README says what each key means.
var (
	adoptionKeys = []string{"plan", "plans", "sub", "subs", "users", "users30", "contracted", "billable", "deployedPct",
		"recv", "notRecv", "services", "unused", "schedules", "usedSched", "eps", "integ", "integN", "mobile", "sso",
		"atta", "attr", "incMonth", "inc3m", "incAvg3m", "evEnt", "evUsed", "evPct", "readOnly", "support"}
	engagementKeys = []string{"emailOutLast", "emailOutFirst", "emailOutCount", "emailInLast", "emailInFirst", "emailInCount",
		"callLast", "callFirst", "callCount", "callGong", "callSf"}
)

type fieldDef struct {
	col      string
	validate validator
}

// API field -> DB column and validator.
var fields = map[string]fieldDef{
	"name":               {"name", vName},
	"arr":                {"arr", vMoney(false)},
	"termEnd":            {"term_end", vDate},
	"autorenew":          {"autorenew", vTriBool},
	"accountOwner":       {"account_owner", vText(200)},
	"accountLink":        {"account_link", vLink},
	"accountOwnerLink":   {"account_owner_link", vLink},
	"renewalManagerLink": {"renewal_manager_link", vLink},
	"slackChannel":       {"slack_channel", vText(2000)},
	// Usually Red/Yellow/Purple/Green, but exports carry others (e.g. "Confirmed Churn").
	"renewalStatus": {"renewal_status", vText(50)},
	// A number. Numeric text ("66", as Salesforce stores it) is accepted; the column stays
	// text so existing databases need no change.
	"ews": {"ews", func(v any, k string) (any, error) {
		if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
			n, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
			if err != nil {
				return nil, bad("%s must be a number or null", k)
			}
			v = n
		}
		switch n := v.(type) {
		case nil, string: // null or ""
			return "", nil
		case float64:
			if !math.IsNaN(n) && !math.IsInf(n, 0) {
				return strconv.FormatFloat(n, 'f', -1, 64), nil
			}
		}
		return nil, bad("%s must be a number or null", k)
	}},
	"lastEmail": {"last_email", vDate},
	"lastGong":  {"last_gong", vDate},
	"risk":      {"risk", vOneOf([]string{"Yes", "No"})},
	"cadence":   {"cadence", vOneOf(cadenceOptions)},
	notesField:  {"notes", vNotes},
	"details":   {"details", vText(20000)},
	// Same limit as the Salesforce field (32,768) so a later sync cannot truncate it.
	"mtmComments": {"mtm_comments", vText(32768)},
	"renewalManager": {"renewal_manager_override", func(v any, k string) (any, error) {
		s, err := vText(200)(v, k)
		if err != nil || s == "" {
			return nil, err
		}
		return s, nil
	}},

	// Added for the Hernan and Haroldo views.
	"sfId":             {"sf_id", vSfID},
	"country":          {"country", vText(200)},
	"team":             {"team", vText(200)},
	"activeSubdomains": {"active_subdomains", vCount},
	"subdomain":        {"subdomain", vText(200)},
	"ewsM1":            {"ews_m1", vNum},
	"ewsM3":            {"ews_m3", vNum},
	"ewsM6":            {"ews_m6", vNum},
	"ewsAsOf":          {"ews_as_of", vDay},
	"lastGongMine":     {"last_gong_mine", vDay},
	"lastEngDate":      {"last_eng_date", vDay},
	"lastEngType":      {"last_eng_type", vText(100)},
	"lastEngSubject":   {"last_eng_subject", vText(500)},
	"contactStatus":    {"contact_status", vOneOf(contactStatuses)},
	"lastContact":      {"last_contact", vDate},
	"lastChannel":      {"last_channel", vOneOf(contactChannels)},
	"nextFollowup":     {"next_followup", vDate},
	"followupNote":     {"followup_note", vText(120)},
	"replyDismissed":   {"reply_dismissed", vDate},
	"adoption":         {"adoption", vAdoption},
	"engagement":       {"engagement", vGroup(engagementKeys)},
	"recommendations":  {"recommendations", vRecs},
	// The account's open renewals. Like "extra_notes", they are rows of their own (see opps.go).
	"opportunities": {"opportunities", vOpps},
}

// rowFields are stored outside the accounts table, so they never appear in its INSERT or UPDATE.
var rowFields = []string{notesField, "opportunities"}

var (
	// sourceHeader is the header AI sends on its API writes so MiniCRM can
	// distinguish an AI sync from a human change.
	sourceHeader = "X-MiniCRM-Source"
	sourceAI     = "ai"
	// sourceLegacyAI is the value earlier scripts send; still accepted so they keep working.
	sourceLegacyAI = "claude-code"
	// sourceSF marks what MiniCRM itself read from Salesforce with the sf CLI (sfread.go). It
	// is set by the server only: a request that sends it in the header is treated as a person's.
	sourceSF = "salesforce"

	// renewalFields are API field names whose change by a non-AI source counts as
	// a manual renewal-field change. A person can no longer change them on an existing
	// account (see personFields); this still applies to an account created without the
	// AI's source header and to a contract outcome.
	renewalFields = map[string]bool{
		"arr": true, "termEnd": true, "autorenew": true, "renewalStatus": true, "contract": true,
	}

	// personFields are the account fields a person may change here (PATCH /api/accounts/:id
	// without the AI's source header): their own tracking, which has no other source, and the
	// MTM comments, which go on to Salesforce. Every other field is filled in by an update,
	// from Salesforce or by the AI, and a person's change to it is refused.
	personFields = map[string]bool{
		"risk": true, "cadence": true, notesField: true, "mtmComments": true,
		"contactStatus": true, "lastContact": true, "lastChannel": true,
		"nextFollowup": true, "followupNote": true, "replyDismissed": true,
	}

	allFields = func() []string {
		out := make([]string, 0, len(fields))
		for k := range fields {
			out = append(out, k)
		}
		return out
	}()
)

// isAISource reports whether a request says it comes from the AI assistant.
func isAISource(source string) bool { return source == sourceAI || source == sourceLegacyAI }

var reNameLink = regexp.MustCompile(`^\[(.+)\]\((https?://\S+)\)$`)

type fieldVal struct {
	key, col string
	value    any
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// notesField is the account field that carries its notes: text or a list that adds notes in
// a request, the list of every note in an answer. It was called "notes" before; a request or
// an export file that still uses that name is read as before.
const (
	notesField       = "extra_notes"
	legacyNotesField = "notes"
)

// withExtraNotes returns obj with a "notes" field renamed to "extra_notes". When both are
// sent, "extra_notes" is the one that counts. obj itself is left as it is.
func withExtraNotes(obj map[string]any) map[string]any {
	old, ok := obj[legacyNotesField]
	if !ok {
		return obj
	}
	out := make(map[string]any, len(obj))
	for k, v := range obj {
		if k != legacyNotesField {
			out[k] = v
		}
	}
	if _, has := out[notesField]; !has {
		out[notesField] = old
	}
	return out
}

// validateFields checks a JSON object against the allowed fields; the result is sorted by key.
func validateFields(body any, allowed []string) ([]fieldVal, error) {
	obj, ok := body.(map[string]any)
	if !ok {
		return nil, bad("Request body must be a JSON object")
	}
	obj = withExtraNotes(obj)
	keys := make([]string, 0, len(obj))
	for k := range obj {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]fieldVal, 0, len(keys))
	for _, k := range keys {
		if contains(readOnlyFields, k) {
			continue
		}
		if !contains(allowed, k) {
			return nil, bad("Unknown field: %s", k)
		}
		def := fields[k]
		v, err := def.validate(obj[k], k)
		if err != nil {
			return nil, err
		}
		out = append(out, fieldVal{k, def.col, v})
	}
	// Like the UI's Account name box: "[Name](https://…)" is the name plus its accountLink.
	if n := findField(out, "name"); n != nil && findField(out, "accountLink") == nil && contains(allowed, "accountLink") {
		if m := reNameLink.FindStringSubmatch(n.value.(string)); m != nil {
			if _, err := vLink(m[2], "accountLink"); err == nil {
				n.value = m[1]
				out = append(out, fieldVal{"accountLink", "account_link", m[2]})
				sort.Slice(out, func(i, j int) bool { return out[i].key < out[j].key })
			}
		}
	}
	// A Salesforce account link carries the account id; keep it as sfId unless one is given.
	if l := findField(out, "accountLink"); l != nil && findField(out, "sfId") == nil && contains(allowed, "sfId") {
		if id := sfIDFromLink(l.value.(string)); id != "" {
			out = append(out, fieldVal{"sfId", "sf_id", id})
			sort.Slice(out, func(i, j int) bool { return out[i].key < out[j].key })
		}
	}
	return out, nil
}

func findField(f []fieldVal, key string) *fieldVal {
	for i := range f {
		if f[i].key == key {
			return &f[i]
		}
	}
	return nil
}

func ptrStr(p *string) any {
	if p == nil {
		return nil
	}
	return *p
}

func ptrBool(p *bool) any {
	if p == nil {
		return nil
	}
	if *p {
		return int64(1)
	}
	return int64(0)
}

// col returns the stored value of a writable column, normalised like validator output.
func (r row) col(c string) any {
	switch c {
	case "name":
		return r.Name
	case "arr":
		return r.Arr
	case "term_end":
		return ptrStr(r.TermEnd)
	case "autorenew":
		return ptrBool(r.Autorenew)
	case "account_owner":
		return r.AccountOwner
	case "account_link":
		return r.AccountLink
	case "account_owner_link":
		return r.AccountOwnerLink
	case "slack_channel":
		return r.SlackChannel
	case "renewal_manager_link":
		return r.RenewalManagerLink
	case "details":
		return r.Details
	case "mtm_comments":
		return r.MtmComments
	case "renewal_status":
		return r.RenewalStatus
	case "ews":
		return r.Ews
	case "last_email":
		return ptrStr(r.LastEmail)
	case "last_gong":
		return ptrStr(r.LastGong)
	case "risk":
		return ptrStr(r.Risk)
	case "cadence":
		return ptrStr(r.Cadence)
	case "renewal_manager_override":
		return ptrStr(r.RenewalManagerOverride)
	case "renewal_manager": // the value from the source, written by an import or a Salesforce read
		return r.RenewalManager
	case "sf_id":
		return r.SfID
	case "country":
		return r.Country
	case "team":
		return r.Team
	case "active_subdomains":
		if r.ActiveSubdomains == nil {
			return nil
		}
		return *r.ActiveSubdomains
	case "subdomain":
		return r.Subdomain
	case "ews_m1":
		return ptrNum(r.EwsM1)
	case "ews_m3":
		return ptrNum(r.EwsM3)
	case "ews_m6":
		return ptrNum(r.EwsM6)
	case "ews_as_of":
		return ptrStr(r.EwsAsOf)
	case "last_gong_mine":
		return ptrStr(r.LastGongMine)
	case "last_eng_date":
		return ptrStr(r.LastEngDate)
	case "last_eng_type":
		return r.LastEngType
	case "last_eng_subject":
		return r.LastEngSubject
	case "contact_status":
		return ptrStr(r.ContactStatus)
	case "last_contact":
		return ptrStr(r.LastContact)
	case "last_channel":
		return ptrStr(r.LastChannel)
	case "next_followup":
		return ptrStr(r.NextFollowup)
	case "followup_note":
		return r.FollowupNote
	case "reply_dismissed":
		return ptrStr(r.ReplyDismissed)
	case "adoption":
		return r.Adoption
	case "engagement":
		return r.Engagement
	case "recommendations":
		return r.Recommendations
	}
	return nil
}

func ptrNum(p *float64) any {
	if p == nil {
		return nil
	}
	return *p
}

func sameValue(a, b any) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	num := func(v any) (float64, bool) {
		switch x := v.(type) {
		case float64:
			return x, true
		case int64:
			return float64(x), true
		}
		return 0, false
	}
	if x, ok := num(a); ok {
		y, ok2 := num(b)
		return ok2 && x == y
	}
	return a == b
}

func placeholders(n int) string { return strings.TrimSuffix(strings.Repeat("?,", n), ",") }

// hasRenewalFields reports whether any of the given fields is a renewal field (ARR, term
// end, AutoRenew, renewal status, or contract). Used to decide whether a non-AI write
// should stamp manual_updated_at.
func hasRenewalFields(f []fieldVal) bool {
	for _, fv := range f {
		if renewalFields[fv.key] {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------- writes

func (a *App) createAccount(body any, source string) (row, error) {
	f, err := validateFields(body, allFields)
	if err != nil {
		return row{}, err
	}
	name := findField(f, "name")
	if name == nil {
		return row{}, bad("name is required")
	}
	var out row
	err = inTx(a.db, func(tx *sql.Tx) error {
		if exists, err := nameExists(tx, name.value.(string)); err != nil {
			return err
		} else if exists {
			return &httpError{409, fmt.Sprintf("Account %q already exists", name.value)}
		}
		ts := nowISO()
		ai := isAISource(source)
		cols := []string{"created_at", "updated_at"}
		vals := []any{ts, ts}
		if ai {
			cols = append(cols, "ai_updated_at")
			vals = append(vals, ts)
		} else if hasRenewalFields(f) {
			cols = append(cols, "manual_updated_at")
			vals = append(vals, ts)
		}
		for _, fv := range f {
			if contains(rowFields, fv.key) { // stored as rows of their own, below
				continue
			}
			cols = append(cols, fv.col)
			vals = append(vals, fv.value)
		}
		res, err := tx.Exec("INSERT INTO accounts("+strings.Join(cols, ",")+") VALUES("+placeholders(len(cols))+")", vals...)
		if err != nil {
			return err
		}
		id, _ := res.LastInsertId()
		if out, err = getRow(tx, strconv.FormatInt(id, 10)); err != nil {
			return err
		}
		if err := logActivity(tx, out.ID, out.Name, "created", nil, out.Name); err != nil {
			return err
		}
		if n := findField(f, notesField); n != nil {
			if err := addNotes(tx, out, n.value.([]newNote)); err != nil {
				return err
			}
		}
		if o := findField(f, "opportunities"); o != nil {
			if err := replaceOpps(tx, out, o.value.([]oppInput), source, sentTermEnd(f)); err != nil {
				return err
			}
		}
		out, err = getRow(tx, strconv.FormatInt(id, 10))
		return err
	})
	return out, err
}

func (a *App) updateAccount(id string, body any, source string) (row, error) {
	f, err := validateFields(body, allFields)
	if err != nil {
		return row{}, err
	}
	fromSF := source == sourceSF
	ai := isAISource(source)
	if fromSF {
		// Like an import: the renewal manager read from Salesforce is the source value, not a
		// name typed here.
		if rm := findField(f, "renewalManager"); rm != nil {
			rm.col = "renewal_manager"
			if rm.value == nil {
				rm.value = ""
			}
		}
	}
	var out row
	err = inTx(a.db, func(tx *sql.Tx) error {
		cur, err := getRow(tx, id)
		if err != nil {
			return err
		}
		out = cur
		var changes []fieldVal
		var opps []oppInput
		hasOpps := false
		for _, fv := range f {
			switch {
			case fv.key == notesField || fv.key == "opportunities":
			case !sameValue(cur.col(fv.col), fv.value):
				changes = append(changes, fv)
			}
		}
		// A person changes only what is theirs. Checked before anything is written, so a
		// refused request leaves no note behind.
		if !ai && !fromSF {
			for _, fv := range f {
				if fv.key == "opportunities" || !personFields[fv.key] && findField(changes, fv.key) != nil {
					return bad("%s is filled in by an update and cannot be changed here", fv.key)
				}
			}
		}
		for _, fv := range f {
			switch fv.key {
			case notesField: // appends notes; never overwrites earlier ones
				if err := addNotes(tx, cur, fv.value.([]newNote)); err != nil {
					return err
				}
			case "opportunities":
				opps, hasOpps = fv.value.([]oppInput), true
			}
		}
		if n := findField(changes, "name"); n != nil {
			if exists, err := nameExists(tx, n.value.(string)); err != nil {
				return err
			} else if exists {
				return &httpError{409, fmt.Sprintf("Account %q already exists", n.value)}
			}
		}
		if len(changes) > 0 {
			ts := nowISO()
			var sets []string
			var vals []any
			for _, c := range changes {
				sets = append(sets, c.col+" = ?")
				vals = append(vals, c.value)
			}
			if ai {
				sets = append(sets, "ai_updated_at = ?")
				vals = append(vals, ts)
			}
			// First edit of the MTM comments: what was there before is what Salesforce already has.
			if findField(changes, "mtmComments") != nil && cur.MtmSyncedText == nil {
				sets = append(sets, "mtm_synced_text = ?")
				vals = append(vals, cur.MtmComments)
			}
			vals = append(vals, ts, cur.ID)
			if _, err := tx.Exec("UPDATE accounts SET "+strings.Join(sets, ", ")+", updated_at = ? WHERE id = ?", vals...); err != nil {
				return err
			}
			for _, c := range changes {
				if err := logActivity(tx, cur.ID, cur.Name, c.key, cur.col(c.col), c.value); err != nil {
					return err
				}
			}
		}
		// The renewals go last: the term end, AutoRenew and renewal status of the account follow
		// the earliest one, whatever the same request says about those three fields. Only when
		// no renewal has a term end does a term end sent in the request stand.
		if hasOpps {
			if err := replaceOpps(tx, cur, opps, source, sentTermEnd(f)); err != nil {
				return err
			}
		}
		if fromSF { // read from Salesforce just now, whether or not anything differed
			if _, err := tx.Exec("UPDATE accounts SET sf_updated_at = ? WHERE id = ?", nowISO(), cur.ID); err != nil {
				return err
			}
		}
		out, err = getRow(tx, id)
		return err
	})
	return out, err
}

func describeContract(outcome, arr, termEnd, autorenew any) any {
	if outcome == nil {
		return nil
	}
	if outcome != "Renewed" {
		return outcome
	}
	or := func(v any) any {
		if v == nil {
			return "unchanged"
		}
		return displayValue(v)
	}
	ar := "unchanged"
	if autorenew != nil {
		ar = "No"
		if autorenew == int64(1) {
			ar = "Yes"
		}
	}
	return fmt.Sprintf("Renewed (ARR %v, term end %v, autorenew %s)", or(arr), or(termEnd), ar)
}

// validateContract checks a contract update; the new values only apply to a renewal.
func validateContract(obj map[string]any) (outcome, newArr, newTermEnd, newAutorenew any, err error) {
	if outcome, err = vOneOf(contractOutcomes)(obj["outcome"], "outcome"); err != nil || outcome != "Renewed" {
		return
	}
	if newArr, err = vMoney(true)(obj["newArr"], "newArr"); err != nil {
		return
	}
	if newTermEnd, err = vDate(obj["newTermEnd"], "newTermEnd"); err != nil {
		return
	}
	newAutorenew, err = vTriBool(obj["newAutorenew"], "newAutorenew")
	return
}

func (a *App) setContract(id string, body any, source string) (row, error) {
	obj, ok := body.(map[string]any)
	if !ok {
		return row{}, bad("Request body must be a JSON object")
	}
	outcome, newArr, newTermEnd, newAutorenew, err := validateContract(obj)
	if err != nil {
		return row{}, err
	}
	var out row
	err = inTx(a.db, func(tx *sql.Tx) error {
		cur, err := getRow(tx, id)
		if err != nil {
			return err
		}
		var oldArr any
		if cur.ContractNewArr != nil {
			oldArr = *cur.ContractNewArr
		}
		before := describeContract(ptrStr(cur.ContractOutcome), oldArr, ptrStr(cur.ContractNewTermEnd), ptrBool(cur.ContractNewAutorenew))
		after := describeContract(outcome, newArr, newTermEnd, newAutorenew)
		if before == after { // nothing changed (e.g. applying "No change" twice): no write, no log entry
			out = cur
			return nil
		}
		ts := nowISO()
		var updatedAt any
		if outcome != nil {
			updatedAt = ts
		}
		ai := isAISource(source)
		if ai {
			if _, err := tx.Exec(`UPDATE accounts SET contract_outcome = ?, contract_new_arr = ?, contract_new_term_end = ?,
				contract_new_autorenew = ?, contract_updated_at = ?, updated_at = ?, ai_updated_at = ? WHERE id = ?`,
				outcome, newArr, newTermEnd, newAutorenew, updatedAt, ts, ts, cur.ID); err != nil {
				return err
			}
		} else {
			if _, err := tx.Exec(`UPDATE accounts SET contract_outcome = ?, contract_new_arr = ?, contract_new_term_end = ?,
				contract_new_autorenew = ?, contract_updated_at = ?, updated_at = ?, manual_updated_at = ? WHERE id = ?`,
				outcome, newArr, newTermEnd, newAutorenew, updatedAt, ts, ts, cur.ID); err != nil {
				return err
			}
		}
		if err := logActivity(tx, cur.ID, cur.Name, "contract", before, after); err != nil {
			return err
		}
		out, err = getRow(tx, id)
		return err
	})
	return out, err
}

type importResult struct {
	BucketsCreated int `json:"bucketsCreated"`
	Created        int `json:"created"`
	Updated        int `json:"updated"`
	MarkedInactive int `json:"markedInactive"`
	Total          int `json:"total"`
}

// importAccounts adds or updates many accounts at once. An account in the body is the stored
// one with the same Salesforce id (sfId), else the one with the same name. Only the fields
// present in the body are written, so a plain export of source fields leaves risk, cadence,
// details, notes and contract updates alone, while a file from GET /api/export restores those
// too. Notes and contact log entries are added, never removed. "buckets" in the body adds the
// rule buckets whose name does not exist yet; "tasks", "views" and "settings" are what a
// GET /api/export file carries besides.
func (a *App) importAccounts(body any, source string) (importResult, error) {
	var res importResult
	list, isArray := body.([]any)
	obj, _ := body.(map[string]any)
	if !isArray {
		list, _ = obj["accounts"].([]any)
	}
	if len(list) == 0 {
		return res, bad(`Body must be { "accounts": [...] } with at least one account`)
	}
	markMissing := true
	if v, ok := obj["markMissingInactive"].(bool); ok {
		markMissing = v
	}
	allowed := allFields
	parsed := make([][]fieldVal, len(list))
	for i, item := range list {
		acct, ok := item.(map[string]any)
		if !ok {
			return res, bad("accounts[%d] must be an object", i)
		}
		acct = withExtraNotes(acct) // a file exported before the field was renamed
		picked := map[string]any{}
		for _, k := range allowed {
			if v, ok := acct[k]; ok {
				picked[k] = v
			}
		}
		f, err := validateFields(picked, allowed)
		if err == nil && findField(f, "name") == nil {
			err = bad("name is required")
		}
		if err != nil {
			return res, bad("accounts[%d]: %s", i, err.Error())
		}
		if c, ok := acct["contract"].(map[string]any); ok && err == nil {
			outcome, newArr, newTermEnd, newAutorenew, cerr := validateContract(c)
			var updatedAt any
			if outcome != nil {
				updatedAt = nowISO()
				if s, ok := c["updatedAt"].(string); ok && validStamp(s) {
					updatedAt = s
				}
			}
			err = cerr
			f = append(f, fieldVal{"contract", "contract_outcome", outcome}, fieldVal{"contract", "contract_new_arr", newArr},
				fieldVal{"contract", "contract_new_term_end", newTermEnd}, fieldVal{"contract", "contract_new_autorenew", newAutorenew},
				fieldVal{"contract", "contract_updated_at", updatedAt})
		}
		if raw, ok := acct["contacts"]; ok && err == nil {
			var list []contactItem
			list, err = parseContacts(raw)
			f = append(f, fieldVal{"contacts", "contacts", list})
		}
		if err != nil {
			return res, bad("accounts[%d]: %s", i, err.Error())
		}
		// In an import, renewalManager is the source value, not the manual override.
		if rm := findField(f, "renewalManager"); rm != nil {
			rm.col = "renewal_manager"
			if rm.value == nil {
				rm.value = ""
			}
		}
		parsed[i] = f
	}
	var snapshot *string
	_, hasSnapshot := obj["snapshotDate"]
	if hasSnapshot {
		d, ok := parseDate(obj["snapshotDate"])
		if !ok {
			return res, bad("snapshotDate must be a date (YYYY-MM-DD or MM/DD/YYYY) or null")
		}
		snapshot = d
	}

	// Buckets first (each in its own transaction): rule buckets not here yet, appended in file order.
	if list, ok := obj["buckets"].([]any); ok {
		for i, item := range list {
			b, _ := item.(map[string]any)
			name, _ := b["name"].(string)
			if kind, _ := b["kind"].(string); b == nil || (kind != "" && kind != "rule") {
				continue
			}
			if taken, err := bucketNameTaken(a.db, strings.TrimSpace(name), 0); err != nil {
				return res, err
			} else if taken {
				continue
			}
			fresh := map[string]any{}
			for k, v := range b {
				if k != "position" {
					fresh[k] = v
				}
			}
			if _, err := a.createBucket(fresh); err != nil {
				return res, bad("buckets[%d]: %s", i, err.Error())
			}
			res.BucketsCreated++
		}
	}

	res.Total = len(parsed)
	err := inTx(a.db, func(tx *sql.Tx) error {
		ts := nowISO()
		seen := map[string]bool{}
		kept := map[int64]bool{}
		for i, f := range parsed {
			name := findField(f, "name").value.(string)
			if seen[name] {
				return bad("Duplicate account name in import: %s", name)
			}
			seen[name] = true
			// The same account is the one with the same Salesforce id, else the same name.
			sfID := ""
			if s := findField(f, "sfId"); s != nil {
				sfID = s.value.(string)
			}
			var id int64
			var oldName, oldSfID string
			err := sql.ErrNoRows
			if sfID != "" {
				err = tx.QueryRow("SELECT id, name, sf_id FROM accounts WHERE sf_id != '' AND substr(sf_id, 1, 15) = substr(?, 1, 15)", sfID).Scan(&id, &oldName, &oldSfID)
			}
			if err == sql.ErrNoRows {
				err = tx.QueryRow("SELECT id, name, sf_id FROM accounts WHERE name = ?", name).Scan(&id, &oldName, &oldSfID)
				if err == nil && sfID != "" && oldSfID != "" {
					return bad("accounts[%d]: two different Salesforce accounts are named %q, and names must be unique here", i, name)
				}
			} else if err == nil && oldName != name {
				if exists, err := nameExists(tx, name); err != nil {
					return err
				} else if exists {
					return bad("accounts[%d]: another account is already named %q", i, name)
				}
			}
			if err != nil && err != sql.ErrNoRows {
				return err
			}
			if err == nil {
				var sets []string
				var vals []any
				for _, fv := range f {
					if contains(rowFields, fv.key) || fv.key == "contacts" { // rows of their own, below
						continue
					}
					sets = append(sets, fv.col+" = ?")
					vals = append(vals, fv.value)
				}
				if isAISource(source) {
					sets = append(sets, "ai_updated_at = ?")
					vals = append(vals, ts)
				} else if hasRenewalFields(f) {
					sets = append(sets, "manual_updated_at = ?")
					vals = append(vals, ts)
				}
				vals = append(vals, ts, id)
				if _, err := tx.Exec("UPDATE accounts SET "+strings.Join(sets, ", ")+", source_active = 1, dropped_at = NULL, updated_at = ? WHERE id = ?", vals...); err != nil {
					return err
				}
				res.Updated++
			} else {
				cols := []string{"created_at", "updated_at"}
				vals := []any{ts, ts}
				if isAISource(source) {
					cols = append(cols, "ai_updated_at")
					vals = append(vals, ts)
				} else if hasRenewalFields(f) {
					cols = append(cols, "manual_updated_at")
					vals = append(vals, ts)
				}
				for _, fv := range f {
					if contains(rowFields, fv.key) || fv.key == "contacts" {
						continue
					}
					cols = append(cols, fv.col)
					vals = append(vals, fv.value)
				}
				ins, err := tx.Exec("INSERT INTO accounts("+strings.Join(cols, ",")+") VALUES("+placeholders(len(cols))+")", vals...)
				if err != nil {
					return err
				}
				id, _ = ins.LastInsertId()
				res.Created++
			}
			kept[id] = true
			if of := findField(f, "opportunities"); of != nil {
				acct, err := getRow(tx, strconv.FormatInt(id, 10))
				if err != nil {
					return err
				}
				if err := replaceOpps(tx, acct, of.value.([]oppInput), source, sentTermEnd(f)); err != nil {
					return err
				}
			}
			// The contact log of an export file: add the entries this account does not have yet.
			if cf := findField(f, "contacts"); cf != nil {
				list := cf.value.([]contactItem)
				for j := len(list) - 1; j >= 0; j-- {
					c := list[j]
					if _, err := tx.Exec(`INSERT INTO contacts(account_id, date, channel, status, note, created_at) SELECT ?, ?, ?, ?, ?, ?
						WHERE NOT EXISTS (SELECT 1 FROM contacts WHERE account_id = ? AND date = ? AND channel = ? AND status = ? AND note = ?)`,
						id, c.Date, c.Channel, c.Status, c.Note, firstNonEmpty(c.CreatedAt, ts), id, c.Date, c.Channel, c.Status, c.Note); err != nil {
						return err
					}
				}
			}
			// Notes are newest first in the file; add the ones this account does not have yet,
			// oldest first, keeping their original time when the file gives one.
			if nf := findField(f, notesField); nf != nil {
				notes := nf.value.([]newNote)
				for i := len(notes) - 1; i >= 0; i-- {
					created := notes[i].CreatedAt
					if _, err := tx.Exec(`INSERT INTO notes(account_id, body, created_at) SELECT ?, ?, ?
						WHERE NOT EXISTS (SELECT 1 FROM notes WHERE account_id = ? AND body = ? AND (? = '' OR created_at = ?))`,
						id, notes[i].Text, firstNonEmpty(created, ts), id, notes[i].Text, created, created); err != nil {
						return err
					}
				}
			}
		}
		if markMissing {
			rows, err := tx.Query("SELECT id FROM accounts WHERE source_active = 1")
			if err != nil {
				return err
			}
			var missing []int64
			for rows.Next() {
				var id int64
				if err := rows.Scan(&id); err != nil {
					rows.Close()
					return err
				}
				if !kept[id] {
					missing = append(missing, id)
				}
			}
			rows.Close()
			for _, id := range missing {
				if _, err := tx.Exec("UPDATE accounts SET source_active = 0, dropped_at = ?, updated_at = ? WHERE id = ?", ts, ts, id); err != nil {
					return err
				}
			}
			res.MarkedInactive = len(missing)
		}
		if hasSnapshot {
			if err := setSetting(tx, "snapshotDate", snapshot); err != nil {
				return err
			}
		}
		// Several accounts written by the AI in one go: the last update of the book by the AI.
		if isAISource(source) && len(parsed) > 1 {
			if err := setMark(tx, markAIBook, updateMark{At: nowISO(), Accounts: len(parsed)}); err != nil {
				return err
			}
		}
		return logActivity(tx, 0, "", "import", nil,
			fmt.Sprintf("%d created, %d updated, %d marked inactive", res.Created, res.Updated, res.MarkedInactive))
	})
	if err != nil {
		return res, err
	}
	// What a GET /api/export file carries besides accounts and buckets.
	if list, ok := obj["tasks"].([]any); ok && len(list) > 0 {
		if _, err := a.importTasks(map[string]any{"tasks": list}); err != nil {
			return res, err
		}
	}
	if list, ok := obj["views"].([]any); ok {
		for i, item := range list {
			if _, err := a.saveView(0, item, true); err != nil {
				return res, bad("views[%d]: %s", i, err.Error())
			}
		}
	}
	// The file may be a teammate's. So its settings never say who you are, and the others
	// (thresholds, radar, health check sources) only fill in what is not set here.
	if s, ok := obj["settings"].(map[string]any); ok {
		cur, err := a.settings()
		if err != nil {
			return res, err
		}
		fresh := map[string]any{}
		for k, v := range s {
			if v != nil && cur[k] == nil && contains(settingKeys, k) && !contains(personalSettings, k) {
				fresh[k] = v
			}
		}
		if len(fresh) > 0 {
			if _, err := a.updateSettings(fresh); err != nil {
				return res, err
			}
		}
	}
	return res, nil
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// exportData returns what is needed to recreate the accounts and buckets elsewhere: stored
// values (not the computed ones), every note, the contract update and the rule buckets.
// POST /api/import accepts it as is, and it never marks other accounts inactive.
func (a *App) exportData() (map[string]any, error) {
	rows, err := allRows(a.db)
	if err != nil {
		return nil, err
	}
	sort.Slice(rows, func(i, j int) bool { return strings.ToLower(rows[i].Name) < strings.ToLower(rows[j].Name) })
	accounts := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		p := present(r, todayISO())
		notes := make([]map[string]any, 0, len(r.Notes))
		for _, n := range r.Notes {
			notes = append(notes, map[string]any{"text": n.Text, "createdAt": n.CreatedAt})
		}
		accounts = append(accounts, map[string]any{
			"name": r.Name, "arr": r.Arr, "termEnd": r.TermEnd, "autorenew": r.Autorenew,
			"accountOwner": r.AccountOwner, "accountLink": r.AccountLink, "accountOwnerLink": r.AccountOwnerLink,
			"slackChannel": r.SlackChannel, "renewalStatus": r.RenewalStatus, "ews": p.Ews,
			"renewalManager": p.RenewalManager, "renewalManagerLink": r.RenewalManagerLink,
			"lastEmail": r.LastEmail, "lastGong": r.LastGong, "risk": r.Risk, "cadence": r.Cadence,
			"details": r.Details, "mtmComments": r.MtmComments, notesField: notes, "contract": p.Contract,
			"sfId": r.SfID, "country": r.Country, "team": r.Team, "activeSubdomains": r.ActiveSubdomains,
			"subdomain": r.Subdomain, "ewsM1": r.EwsM1, "ewsM3": r.EwsM3, "ewsM6": r.EwsM6, "ewsAsOf": r.EwsAsOf,
			"lastGongMine": r.LastGongMine, "lastEngDate": r.LastEngDate, "lastEngType": r.LastEngType, "lastEngSubject": r.LastEngSubject,
			"contactStatus": r.ContactStatus, "lastContact": r.LastContact, "lastChannel": r.LastChannel,
			"nextFollowup": r.NextFollowup, "followupNote": r.FollowupNote, "replyDismissed": r.ReplyDismissed,
			"adoption": p.Adoption, "engagement": p.Engagement, "recommendations": p.Recommendations,
			"opportunities": exportOpps(r.Opps), "contacts": exportContacts(r.Contacts),
		})
	}
	buckets := []bucket{}
	for _, b := range currentBuckets() {
		if b.Kind == "rule" {
			buckets = append(buckets, b)
		}
	}
	tasks, err := a.exportTasks()
	if err != nil {
		return nil, err
	}
	views, err := a.exportViews()
	if err != nil {
		return nil, err
	}
	settings, err := a.settings()
	if err != nil {
		return nil, err
	}
	return map[string]any{"app": "minicrm", "exportedAt": nowISO(), "markMissingInactive": false,
		"buckets": buckets, "accounts": accounts, "tasks": tasks, "views": views, "settings": settings}, nil
}

// ---------------------------------------------------------------- querying

func csvParam(v string, fn func(string) string) []string {
	var out []string
	for _, s := range strings.Split(v, ",") {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, fn(s))
		}
	}
	return out
}

func numParam(q url.Values, k string) (*float64, error) {
	if q.Get(k) == "" {
		return nil, nil
	}
	n, err := strconv.ParseFloat(strings.TrimSpace(q.Get(k)), 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return nil, bad("%s must be a number", k)
	}
	return &n, nil
}

func filterAccounts(items []Account, q url.Values) ([]Account, error) {
	lc := strings.ToLower
	status := lc(q.Get("status"))
	if status == "" {
		status = "active"
	}
	if status != "active" && status != "inactive" && status != "all" {
		return nil, bad("status must be active, inactive or all")
	}
	wantBuckets := map[int64]bool{}
	for _, v := range csvParam(q.Get("bucketId"), strings.TrimSpace) {
		id, err := strconv.ParseInt(v, 10, 64)
		if _, ok := bucketByID(id); err != nil || !ok {
			return nil, bad("Unknown bucketId: %s", v)
		}
		wantBuckets[id] = true
	}
	ids := csvParam(q.Get("id"), strings.TrimSpace)
	owners := csvParam(q.Get("accountOwner"), lc)
	managers := csvParam(q.Get("renewalManager"), lc)
	quarters := csvParam(q.Get("fiscalQuarter"), lc)
	statuses := csvParam(q.Get("renewalStatus"), lc)
	cadences := csvParam(q.Get("cadence"), lc) // "unset" is an account with none
	termTypes := csvParam(q.Get("termType"), lc)
	autorenew, risk, hasNotes := lc(q.Get("autorenew")), lc(q.Get("risk")), lc(q.Get("hasNotes"))
	search := strings.TrimSpace(lc(q.Get("q")))
	var minDays, maxDays, minArr, maxArr *float64
	var err error
	for k, dst := range map[string]**float64{"minDays": &minDays, "maxDays": &maxDays, "minArr": &minArr, "maxArr": &maxArr} {
		if *dst, err = numParam(q, k); err != nil {
			return nil, err
		}
	}

	out := make([]Account, 0, len(items))
	for _, a := range items {
		fq := ""
		if a.FiscalQuarter != nil {
			fq = *a.FiscalQuarter
		}
		riskVal := ""
		if a.Risk != nil {
			riskVal = *a.Risk
		}
		noted := a.NoteCount > 0
		cadence := "unset"
		if a.Cadence != nil {
			cadence = lc(*a.Cadence)
		}
		switch {
		case status != "all" && lc(a.Status) != status,
			len(wantBuckets) > 0 && !wantBuckets[a.BucketID],
			len(ids) > 0 && !contains(ids, strconv.FormatInt(a.ID, 10)),
			len(owners) > 0 && !contains(owners, lc(a.AccountOwner)),
			len(managers) > 0 && !contains(managers, lc(a.RenewalManager)),
			len(quarters) > 0 && !contains(quarters, lc(fq)),
			len(statuses) > 0 && !contains(statuses, lc(a.RenewalStatus)),
			len(cadences) > 0 && !contains(cadences, cadence),
			len(termTypes) > 0 && !contains(termTypes, lc(oppTermType(a))),
			autorenew == "yes" && (a.Autorenew == nil || !*a.Autorenew),
			autorenew == "no" && (a.Autorenew == nil || *a.Autorenew),
			risk == "yes" && riskVal != "Yes",
			risk == "no" && riskVal != "No",
			risk == "unset" && riskVal != "",
			minDays != nil && (a.Days == nil || float64(*a.Days) < *minDays),
			maxDays != nil && (a.Days == nil || float64(*a.Days) > *maxDays),
			minArr != nil && a.Arr < *minArr,
			maxArr != nil && a.Arr > *maxArr,
			hasNotes == "true" && !noted,
			hasNotes == "false" && noted,
			search != "" && !strings.Contains(lc(a.Name+" "+a.AccountOwner+" "+a.RenewalManager), search):
			continue
		}
		out = append(out, a)
	}
	return out, nil
}

var sortKeys = []string{"name", "arr", "days", "termEnd", "autorenew", "renewalStatus", "ews", "accountOwner", "renewalManager",
	"engagement", "risk", "cadence", "bucket", "status", "fiscalQuarter", "updatedAt", "notesUpdatedAt",
	"activeSubdomains", "nextFollowup", "termType", "worstCase"}

// oppTermType is the term type of the account's primary open renewal, as Salesforce names it.
func oppTermType(a Account) string {
	if p := primaryOpp(a.Opportunities); p != nil {
		return p.TermType
	}
	return ""
}

// sortVal is a sort key: blank, a number, or a string.
type sortVal struct {
	null  bool
	isNum bool
	num   float64
	str   string
}

func indexOf(list []string, s string) int {
	for i, x := range list {
		if x == s {
			return i
		}
	}
	return -1
}

func sortValue(a Account, key string) sortVal {
	num := func(n float64) sortVal { return sortVal{isNum: true, num: n} }
	str := func(s string) sortVal { return sortVal{null: s == "", str: s} }
	pstr := func(p *string) sortVal {
		if p == nil {
			return sortVal{null: true}
		}
		return str(*p)
	}
	null := sortVal{null: true}
	switch key {
	case "name":
		return str(a.Name)
	case "arr":
		return num(a.Arr)
	case "days":
		if a.Days == nil {
			return null
		}
		return num(float64(*a.Days))
	case "termEnd":
		return pstr(a.TermEnd)
	case "autorenew":
		if a.Autorenew == nil {
			return null
		}
		if *a.Autorenew {
			return num(1)
		}
		return num(0)
	case "renewalStatus":
		return str(a.RenewalStatus)
	case "ews":
		if a.Ews == nil {
			return null
		}
		return num(*a.Ews)
	case "accountOwner":
		return str(a.AccountOwner)
	case "renewalManager":
		return str(a.RenewalManager)
	case "engagement":
		best := math.Inf(1)
		for _, d := range []*int{a.LastEmailDaysAgo, a.LastGongDaysAgo} {
			if d != nil {
				best = math.Min(best, float64(*d))
			}
		}
		if math.IsInf(best, 1) {
			return null
		}
		return num(best)
	case "risk":
		return pstr(a.Risk)
	case "cadence":
		if a.Cadence == nil {
			return null
		}
		return num(float64(indexOf(cadenceOptions, *a.Cadence)))
	case "bucket":
		return num(float64(bucketIndex(a.BucketID)))
	case "status":
		return str(a.Status)
	case "fiscalQuarter":
		return pstr(a.FiscalQuarter)
	case "updatedAt":
		return str(a.UpdatedAt)
	case "notesUpdatedAt":
		return pstr(a.NotesUpdatedAt)
	case "activeSubdomains":
		if a.ActiveSubdomains == nil {
			return null
		}
		return num(float64(*a.ActiveSubdomains))
	case "nextFollowup":
		return pstr(a.NextFollowup)
	case "termType":
		return str(oppTermType(a))
	case "worstCase":
		if p := primaryOpp(a.Opportunities); p != nil && p.RiskWorst != nil {
			return num(*p.RiskWorst)
		}
		return null
	}
	return null
}

// collate compares case-insensitively, falling back to a plain comparison on ties.
func collate(a, b string) int {
	if c := strings.Compare(strings.ToLower(a), strings.ToLower(b)); c != 0 {
		return c
	}
	return strings.Compare(a, b)
}

func sortAccounts(items []Account, q url.Values) ([]Account, error) {
	key := q.Get("sort")
	if key == "" {
		key = "arr"
	}
	if !contains(sortKeys, key) {
		return nil, bad("sort must be one of: %s", strings.Join(sortKeys, ", "))
	}
	order := strings.ToLower(q.Get("order"))
	if order == "" && key == "arr" {
		order = "desc"
	}
	dir := 1
	if order == "desc" {
		dir = -1
	}
	vals := make(map[int64]sortVal, len(items))
	for _, a := range items {
		vals[a.ID] = sortValue(a, key)
	}
	sort.SliceStable(items, func(i, j int) bool {
		x, y := vals[items[i].ID], vals[items[j].ID]
		byName := collate(items[i].Name, items[j].Name) < 0
		switch {
		case x.null && y.null:
			return byName
		case x.null: // blanks always last
			return false
		case y.null:
			return true
		}
		c := 0
		if x.isNum && y.isNum {
			switch {
			case x.num < y.num:
				c = -1
			case x.num > y.num:
				c = 1
			}
		} else {
			c = strings.Compare(strings.ToLower(x.str), strings.ToLower(y.str))
		}
		if c == 0 {
			return byName
		}
		return c*dir < 0
	})
	return items, nil
}

func round2(n float64) float64 { return math.Round(n*100) / 100 }

func sumArr(items []Account) float64 {
	t := 0.0
	for _, a := range items {
		t += a.Arr
	}
	return round2(t)
}

// bucketInfo is a bucket as the API returns it: the stored record plus what is derived from it.
type bucketInfo struct {
	bucket
	Conditions []string `json:"conditions"`
	Rule       string   `json:"rule"`   // the conditions as one line
	System     bool     `json:"system"` // built-in: no conditions, cannot be deleted or reordered
	Count      *int     `json:"count,omitempty"`
	Arr        *float64 `json:"arr,omitempty"`
}

func newBucketInfo(b bucket) bucketInfo {
	cond := b.conditions()
	return bucketInfo{bucket: b, Conditions: cond, Rule: strings.Join(cond, " · "), System: b.Kind != "rule"}
}

func bucketInfos() []bucketInfo {
	all := currentBuckets()
	out := make([]bucketInfo, len(all))
	for i, b := range all {
		out[i] = newBucketInfo(b)
	}
	return out
}

func summary(items []Account, asOf string) map[string]any {
	var active, noAr []Account
	flagged, cadence, notes := 0, 0, 0
	perBucket := map[int64][]Account{}
	for _, a := range items {
		if a.Status != "Active" {
			continue
		}
		active = append(active, a)
		perBucket[a.BucketID] = append(perBucket[a.BucketID], a)
		if a.Risk != nil && *a.Risk == "Yes" {
			flagged++
		}
		if a.Cadence != nil {
			cadence++
		}
		if a.NoteCount > 0 {
			notes++
		}
		if a.Autorenew != nil && !*a.Autorenew && a.Days != nil && *a.Days < 90 {
			noAr = append(noAr, a)
		}
	}
	bs := bucketInfos()
	for i := range bs {
		n, arr := len(perBucket[bs[i].ID]), sumArr(perBucket[bs[i].ID])
		bs[i].Count, bs[i].Arr = &n, &arr
	}
	return map[string]any{
		"asOf": asOf, "total": len(items), "active": len(active), "inactive": len(items) - len(active),
		"activeArr": sumArr(active), "flaggedAtRisk": flagged, "cadenceSet": cadence, "notesAdded": notes,
		"noAutorenewUnder90": map[string]any{"count": len(noAr), "arr": sumArr(noAr)},
		"buckets":            bs,
	}
}

func uniqSorted(list []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, s := range list {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool { return collate(out[i], out[j]) < 0 })
	return out
}

func (a *App) meta(items []Account, asOf string) (map[string]any, error) {
	// Statuses offered in the UI: the standard four, then any others present in the data
	// (exports carry values such as "Confirmed Churn").
	var owners, managers, otherStatuses, termTypes []string
	fqs := map[string]int{}
	for _, it := range items {
		owners = append(owners, it.AccountOwner)
		managers = append(managers, it.RenewalManager)
		termTypes = append(termTypes, oppTermType(it))
		if st := it.Source.RenewalStatus; !contains(renewalStatuses, st) {
			otherStatuses = append(otherStatuses, st)
		}
		if label, ord, ok := fiscalQuarter(it.TermEnd); ok {
			fqs[label] = ord
		}
	}
	quarters := make([]string, 0, len(fqs))
	for l := range fqs {
		quarters = append(quarters, l)
	}
	sort.Slice(quarters, func(i, j int) bool { return fqs[quarters[i]] < fqs[quarters[j]] })
	snapshot, err := getSetting(a.db, "snapshotDate")
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"version": version, "asOf": asOf, "snapshotDate": snapshot, "today": todayISO(),
		"buckets": bucketInfos(), "cadenceOptions": cadenceOptions, "renewalStatuses": append(append([]string{}, renewalStatuses...), uniqSorted(otherStatuses)...),
		"contractOutcomes": contractOutcomes, "accountOwners": uniqSorted(owners), "renewalManagers": uniqSorted(managers),
		"fiscalQuarters": quarters, "sortKeys": sortKeys, "termTypes": uniqSorted(termTypes),
		"contactStatuses": contactStatuses, "contactChannels": contactChannels, "renewalTypes": renewalTypes,
		"taskKinds": taskKinds, "taskSources": taskSources, "taskStatuses": ownStatuses, "feedKinds": feedKinds,
		"sfSync": !sfSyncOff(),
	}, nil
}

// ---------------------------------------------------------------- HTTP

var endpoints = [][3]string{
	{"GET", "/api/health", "Liveness check (no auth)"},
	{"GET", "/api/meta", "Buckets, option lists, account owners, renewal managers, fiscal quarters, as-of date"},
	{"GET", "/api/summary", "Dashboard counts and per-bucket totals"},
	{"GET", "/api/accounts", "List accounts — filter, sort, paginate"},
	{"POST", "/api/accounts", "Create an account; \"name\" is required and may be \"[Name](https://…)\" to set accountLink too"},
	{"GET", "/api/accounts/:id", "Get one account, including all of its notes"},
	{"PATCH", "/api/accounts/:id", "Update account fields. A person may change risk, cadence, mtmComments and the contact tracking, and \"extra_notes\" adds a note. Every other field (names and their links, slackChannel, details, arr, termEnd, ews, \"opportunities\", …) is filled in by an update and needs the header X-MiniCRM-Source: ai"},
	{"DELETE", "/api/accounts/:id", "Delete an account"},
	{"PUT", "/api/accounts/:id/contract", "Record a contract outcome: Renewed / Churned / New CSM / null to clear (API only: the account panel has no form for it)"},
	{"GET", "/api/accounts/:id/activity", "Change history for one account"},
	{"GET", "/api/accounts/:id/notes", "Notes on one account, newest first"},
	{"POST", "/api/accounts/:id/notes", "Add a timestamped note: { \"text\": \"...\" }"},
	{"POST", "/api/accounts/:id/mtm-refresh", "Replace the account's MTM comments with the current Salesforce MTM Comments (sf CLI)"},
	{"DELETE", "/api/accounts/:id/notes/:noteId", "Delete one note"},
	{"GET", "/api/notes", "Every note across all accounts, newest first"},
	{"GET", "/api/activity", "Change history across all accounts"},
	{"GET", "/api/export", "Everything in one JSON file: accounts with their notes, contract updates, open renewals and contact log, plus the buckets, tasks, saved views and settings"},
	{"POST", "/api/import", "Add or update many accounts at once, matched by Salesforce id (sfId) and then by name, from a list of accounts or from a GET /api/export file. Accounts missing from the list become inactive unless \"markMissingInactive\" is false"},
	{"GET", "/api/buckets", "All buckets with their ids and conditions, in evaluation order"},
	{"POST", "/api/buckets", "Create a bucket: name, conditions, optional color, description and position"},
	{"GET", "/api/buckets/:id", "Get one bucket"},
	{"PATCH", "/api/buckets/:id", "Rename, recolor, reorder or change the conditions of a bucket"},
	{"DELETE", "/api/buckets/:id", "Delete a bucket; its accounts fall through to the next match"},
	{"POST", "/api/buckets/defaults", "Add the standard six buckets (only when none with conditions exist)"},
	{"GET", "/api/keys", "API keys (names and prefixes only) and whether a key is required"},
	{"POST", "/api/keys", "Create an API key: { \"name\": \"...\" }. The key is returned once"},
	{"DELETE", "/api/keys/:id", "Revoke an API key"},
	{"POST", "/api/accounts/:id/contacts", "Add an entry to the account's contact log: { \"date\", \"channel\", \"status\", \"note\" }"},
	{"DELETE", "/api/accounts/:id/contacts/:contactId", "Delete one contact log entry"},
	{"PATCH", "/api/opportunities/:id", "Change an open renewal. A person may edit riskMostLikely, riskBest, riskWorst, renewalStatus, csgNotes, nextStep and currentStatus; they are written to Salesforce first (sf CLI). ?force=1 overwrites a newer Salesforce value"},
	{"GET", "/api/tasks", "Every task: Salesforce tasks, the CSM's own, candidates and discarded ones"},
	{"POST", "/api/tasks", "Add a task: \"title\" is required; kind, source, due, accountId or accountName are optional"},
	{"POST", "/api/tasks/import", "Upsert tasks by extId: { \"tasks\": [...], \"replaceSalesforce\": true } also removes Salesforce tasks that are not in the list"},
	{"PATCH", "/api/tasks/:id", "Change a task. A person's status and comments on a Salesforce task are written to Salesforce first (sf CLI). ?force=1 overwrites a newer Salesforce value"},
	{"DELETE", "/api/tasks/:id", "Delete one of the CSM's own tasks"},
	{"GET", "/api/feed", "Meetings, calls, mail and Slack waiting for a reply, and when each kind was last loaded"},
	{"PUT", "/api/feed/:kind", "Replace one kind (meeting, call, waiting, slack): { \"items\": [...] }"},
	{"PATCH", "/api/feed/:id", "Mark a feed item done or not: { \"done\": true }"},
	{"GET", "/api/views", "Saved views made in the view builder"},
	{"POST", "/api/views", "Save a view: { \"name\": \"...\", \"config\": { ... } }"},
	{"PATCH", "/api/views/:id", "Rename a saved view or change its config"},
	{"DELETE", "/api/views/:id", "Delete a saved view"},
	{"GET", "/api/settings", "Settings the views share: csmName, csmEmail, csmInitials, arrThreshold, radar, healthSources"},
	{"PATCH", "/api/settings", "Change settings; null clears one"},
	{"GET", "/api/sf/picklists", "Renewal statuses and task statuses for the edit boxes. ?refresh=1 reads them from Salesforce (sf CLI)"},
	{"POST", "/api/sf/update", "Read the accounts from Salesforce with the sf CLI and update them here. Body {} for every active account with a Salesforce id, or { accountId } for one. Nothing is written to Salesforce"},
	{"GET", "/api/updates", "When data last changed, who did it and which way it moved: read from Salesforce by MiniCRM, written by the AI, a person's change written to Salesforce, and a person's change of a renewal value kept here; for the whole book and for the last single account"},
}

var resources = []string{"health", "meta", "summary", "accounts", "notes", "activity", "import", "export", "buckets", "keys",
	"opportunities", "tasks", "feed", "views", "settings", "sf", "updates"}

const maxBody = 10 << 20

func readBody(w http.ResponseWriter, r *http.Request) (any, error) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return nil, &httpError{413, "Request body too large"}
		}
		return nil, bad("Could not read request body")
	}
	if strings.TrimSpace(string(raw)) == "" {
		return nil, nil
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, bad("Request body is not valid JSON")
	}
	return v, nil
}

func sendJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(body); err != nil {
		log.Printf("writing response: %v", err)
	}
}

func paging(q url.Values) (limit, offset int, err error) {
	limit = 100
	if s := q.Get("limit"); s != "" {
		if limit, err = strconv.Atoi(s); err != nil || limit < 1 || limit > 1000 {
			return 0, 0, bad("limit must be an integer between 1 and 1000")
		}
	}
	if s := q.Get("offset"); s != "" {
		if offset, err = strconv.Atoi(s); err != nil || offset < 0 {
			return 0, 0, bad("offset must be a non-negative integer")
		}
	}
	return limit, offset, nil
}

// asOfDate is the date days are counted from: today, unless one request asks for another
// day with ?asOf= (a read-only "what if"; nothing is stored).
func (a *App) asOfDate(q url.Values) (string, error) {
	if s := q.Get("asOf"); s != "" {
		d, ok := parseDate(s)
		if !ok || d == nil {
			return "", bad("asOf must be a date (YYYY-MM-DD)")
		}
		return *d, nil
	}
	return todayISO(), nil
}

func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	status, body, err := a.route(w, r)
	if err != nil {
		var he *httpError
		if errors.As(err, &he) {
			sendJSON(w, he.status, map[string]string{"error": he.msg})
			return
		}
		var ce *conflictError
		if errors.As(err, &ce) { // Salesforce holds something newer: say what, so the page can show it
			sendJSON(w, 409, map[string]any{"error": ce.msg, "conflict": true, "current": ce.current})
			return
		}
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
		sendJSON(w, 500, map[string]string{"error": "Internal server error"})
		return
	}
	if status == http.StatusNoContent {
		w.WriteHeader(status)
		return
	}
	sendJSON(w, status, body)
}

type activityItem struct {
	ID          int64   `json:"id"`
	AccountID   *int64  `json:"accountId"`
	AccountName *string `json:"accountName"`
	Field       string  `json:"field"`
	OldValue    *string `json:"oldValue"`
	NewValue    *string `json:"newValue"`
	At          string  `json:"at"`
}

func (a *App) route(w http.ResponseWriter, r *http.Request) (int, any, error) {
	q := r.URL.Query()
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, "/api"), "/"), "/")
	if parts[0] == "" {
		parts = nil
	}
	part := func(i int) string {
		if i < len(parts) {
			return parts[i]
		}
		return ""
	}
	resource, id, sub, m := part(0), part(1), part(2), r.Method

	if resource == "health" && m == "GET" {
		return 200, map[string]bool{"ok": true}, nil
	}
	if !a.authorised(r) {
		return 0, nil, &httpError{401, `Missing or invalid API key (send the header "MiniCRM-X-Key: <key>")`}
	}
	if r.Header.Get(sourceHeader) == sourceSF { // only the server itself reads Salesforce
		r.Header.Del(sourceHeader)
	}

	switch {
	case resource == "" && m == "GET":
		list := make([]map[string]string, len(endpoints))
		for i, e := range endpoints {
			list[i] = map[string]string{"method": e[0], "path": e[1], "description": e[2]}
		}
		return 200, map[string]any{"name": "MiniCRM API", "endpoints": list}, nil

	case (resource == "meta" || resource == "summary") && m == "GET":
		asOf, err := a.asOfDate(q)
		if err != nil {
			return 0, nil, err
		}
		items, err := allAccounts(a.db, asOf)
		if err != nil {
			return 0, nil, err
		}
		if resource == "summary" {
			return 200, summary(items, asOf), nil
		}
		meta, err := a.meta(items, asOf)
		return 200, meta, err

	case resource == "accounts":
		asOf, err := a.asOfDate(q)
		if err != nil {
			return 0, nil, err
		}
		switch {
		case id == "" && m == "GET":
			limit, offset, err := paging(q)
			if err != nil {
				return 0, nil, err
			}
			items, err := allAccounts(a.db, asOf)
			if err != nil {
				return 0, nil, err
			}
			if items, err = filterAccounts(items, q); err != nil {
				return 0, nil, err
			}
			if items, err = sortAccounts(items, q); err != nil {
				return 0, nil, err
			}
			page := []Account{}
			if offset < len(items) {
				page = items[offset:min(offset+limit, len(items))]
			}
			return 200, map[string]any{"asOf": asOf, "total": len(items), "totalArr": sumArr(items),
				"limit": limit, "offset": offset, "items": page}, nil
		case id == "" && m == "POST":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			row, err := a.createAccount(body, r.Header.Get(sourceHeader))
			if err != nil {
				return 0, nil, err
			}
			return 201, present(row, asOf), nil
		case id != "" && sub == "" && m == "GET":
			row, err := getRow(a.db, id)
			if err != nil {
				return 0, nil, err
			}
			return 200, present(row, asOf), nil
		case id != "" && sub == "" && m == "PATCH":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			row, err := a.updateAccount(id, body, r.Header.Get(sourceHeader))
			if err != nil {
				return 0, nil, err
			}
			acct := present(row, asOf)
			if obj, ok := body.(map[string]any); ok {
				if _, touched := obj["mtmComments"]; touched {
					if isAISource(r.Header.Get(sourceHeader)) {
						// A sync from Salesforce (the skill), not an entry typed here: nothing to send back.
						a.setMTMSynced(row.ID, row.MtmComments)
					} else {
						acct.MtmSync = a.syncMTM(row)
						if pushed(acct.MtmSync) { // the answer says when the entry went to Salesforce
							if fresh, err := getRow(a.db, id); err == nil {
								acct.SfPushedAt, acct.SfPushedWhat = fresh.SfPushedAt, fresh.SfPushedWhat
							}
						}
					}
				}
			}
			return 200, acct, nil
		case id != "" && sub == "" && m == "DELETE":
			err := inTx(a.db, func(tx *sql.Tx) error {
				row, err := getRow(tx, id)
				if err != nil {
					return err
				}
				if _, err := tx.Exec("DELETE FROM accounts WHERE id = ?", row.ID); err != nil {
					return err
				}
				if _, err := tx.Exec("DELETE FROM notes WHERE account_id = ?", row.ID); err != nil {
					return err
				}
				// Its renewals and contact log go with it; tasks and feed items stay, unlinked.
				for _, stmt := range []string{"DELETE FROM opportunities WHERE account_id = ?", "DELETE FROM contacts WHERE account_id = ?",
					"UPDATE tasks SET account_id = NULL WHERE account_id = ?", "UPDATE feed SET account_id = NULL WHERE account_id = ?"} {
					if _, err := tx.Exec(stmt, row.ID); err != nil {
						return err
					}
				}
				return logActivity(tx, row.ID, row.Name, "deleted", row.Name, nil)
			})
			return 204, nil, err
		case sub == "mtm-refresh" && m == "POST":
			row, res, err := a.refreshMTM(id)
			if err != nil {
				return 0, nil, err
			}
			acct := present(row, asOf)
			acct.MtmSync = res
			return 200, acct, nil
		case sub == "contract" && m == "PUT":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			row, err := a.setContract(id, body, r.Header.Get(sourceHeader))
			if err != nil {
				return 0, nil, err
			}
			return 200, present(row, asOf), nil
		case sub == "notes" && part(3) == "" && m == "GET":
			row, err := getRow(a.db, id)
			if err != nil {
				return 0, nil, err
			}
			return 200, map[string]any{"total": len(row.Notes), "items": present(row, asOf).Notes}, nil
		case sub == "notes" && part(3) == "" && m == "POST":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			obj, _ := body.(map[string]any)
			text, err := vText(20000)(obj["text"], "text")
			if err != nil {
				return 0, nil, err
			}
			if text == "" {
				return 0, nil, bad(`Body must be { "text": "..." } with a non-empty note`)
			}
			var row row
			if err := inTx(a.db, func(tx *sql.Tx) error {
				if row, err = getRow(tx, id); err != nil {
					return err
				}
				if err = addNote(tx, row, text.(string)); err != nil {
					return err
				}
				row, err = getRow(tx, id)
				return err
			}); err != nil {
				return 0, nil, err
			}
			return 201, present(row, asOf), nil
		case sub == "notes" && part(3) != "" && m == "DELETE":
			var row row
			err := inTx(a.db, func(tx *sql.Tx) error {
				var err error
				if row, err = getRow(tx, id); err != nil {
					return err
				}
				var body string
				noteID, _ := strconv.ParseInt(part(3), 10, 64)
				err = tx.QueryRow("SELECT body FROM notes WHERE id = ? AND account_id = ?", noteID, row.ID).Scan(&body)
				if err == sql.ErrNoRows {
					return &httpError{404, fmt.Sprintf("Note %s not found on account %s", part(3), id)}
				} else if err != nil {
					return err
				}
				if _, err = tx.Exec("DELETE FROM notes WHERE id = ?", noteID); err != nil {
					return err
				}
				if err = logActivity(tx, row.ID, row.Name, "notes", body, nil); err != nil {
					return err
				}
				row, err = getRow(tx, id)
				return err
			})
			if err != nil {
				return 0, nil, err
			}
			return 200, present(row, asOf), nil
		case sub == "activity" && m == "GET":
			row, err := getRow(a.db, id)
			if err != nil {
				return 0, nil, err
			}
			items, err := a.activity("WHERE account_id = ? ORDER BY id DESC", row.ID)
			return 200, map[string]any{"items": items}, err
		case sub == "contacts" && part(3) == "" && m == "POST":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			row, err := a.addContact(id, body)
			if err != nil {
				return 0, nil, err
			}
			return 201, present(row, asOf), nil
		case sub == "contacts" && part(3) != "" && m == "DELETE":
			row, err := a.deleteContact(id, part(3))
			if err != nil {
				return 0, nil, err
			}
			return 200, present(row, asOf), nil
		}

	case resource == "opportunities" && id != "" && sub == "" && m == "PATCH":
		body, err := readBody(w, r)
		if err != nil {
			return 0, nil, err
		}
		opp, err := a.updateOpp(id, body, r.Header.Get(sourceHeader), q.Get("force") == "1")
		if err != nil {
			return 0, nil, err
		}
		return 200, opp, nil

	case resource == "tasks":
		switch {
		case id == "" && m == "GET":
			items, err := listTasks(a.db, "")
			return 200, map[string]any{"total": len(items), "items": items}, err
		case id == "" && m == "POST":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			task, err := a.createTask(body)
			if err != nil {
				return 0, nil, err
			}
			return 201, task, nil
		case id == "import" && sub == "" && m == "POST":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			res, err := a.importTasks(body)
			return 200, res, err
		case id != "" && sub == "" && m == "PATCH":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			task, gone, err := a.updateTask(id, body, r.Header.Get(sourceHeader), q.Get("force") == "1")
			if err != nil {
				return 0, nil, err
			}
			return 200, map[string]any{"task": task, "removed": gone}, nil
		case id != "" && sub == "" && m == "DELETE":
			return 204, nil, a.deleteTask(id)
		}

	case resource == "feed":
		switch {
		case id == "" && m == "GET":
			feed, err := a.feed()
			return 200, feed, err
		case id != "" && sub == "" && m == "PUT":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			res, err := a.replaceFeed(id, body)
			return 200, res, err
		case id != "" && sub == "" && m == "PATCH":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			item, err := a.markFeed(id, body)
			return 200, item, err
		}

	case resource == "views":
		switch {
		case id == "" && m == "GET":
			items, err := listViews(a.db)
			return 200, map[string]any{"items": items}, err
		case id == "" && m == "POST":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			view, err := a.saveView(0, body, false)
			if err != nil {
				return 0, nil, err
			}
			return 201, view, nil
		case id != "" && sub == "" && (m == "PATCH" || m == "DELETE"):
			vid, err := parseID(id, "View")
			if err != nil {
				return 0, nil, err
			}
			if m == "DELETE" {
				return 204, nil, a.deleteView(vid)
			}
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			view, err := a.saveView(vid, body, false)
			return 200, view, err
		}

	case resource == "settings" && id == "" && m == "GET":
		s, err := a.settings()
		return 200, s, err
	case resource == "settings" && id == "" && m == "PATCH":
		body, err := readBody(w, r)
		if err != nil {
			return 0, nil, err
		}
		obj, _ := body.(map[string]any)
		s, err := a.updateSettings(obj)
		return 200, s, err

	case resource == "sf" && id == "picklists" && sub == "" && m == "GET":
		p, err := a.picklists(q.Get("refresh") == "1")
		return 200, p, err

	case resource == "sf" && id == "update" && sub == "" && m == "POST":
		// Reading a whole book takes many sf calls: give this one request more time than the
		// server's usual limit.
		rc := http.NewResponseController(w)
		limit := time.Now().Add(sfUpdateLimit)
		_ = rc.SetReadDeadline(limit)
		_ = rc.SetWriteDeadline(limit)
		body, err := readBody(w, r)
		if err != nil {
			return 0, nil, err
		}
		res, err := a.sfUpdate(body)
		if err != nil {
			return 0, nil, err
		}
		return 200, res, nil

	case resource == "updates" && id == "" && m == "GET":
		u, err := a.lastUpdates()
		return 200, u, err

	case resource == "notes" && m == "GET":
		asOf, err := a.asOfDate(q)
		if err != nil {
			return 0, nil, err
		}
		items, err := allAccounts(a.db, asOf)
		if err != nil {
			return 0, nil, err
		}
		byID := make(map[int64]Account, len(items))
		for _, it := range items {
			byID[it.ID] = it
		}
		notes, err := listNotes(a.db, "ORDER BY id DESC")
		if err != nil {
			return 0, nil, err
		}
		out := make([]map[string]any, 0, len(notes))
		for _, n := range notes {
			acct := byID[n.AccountID]
			out = append(out, map[string]any{"id": n.ID, "accountId": n.AccountID, "name": acct.Name, "bucketId": acct.BucketID,
				"bucketName": acct.BucketName, "accountOwner": acct.AccountOwner, "status": acct.Status, "note": n.Text, "updatedAt": n.CreatedAt})
		}
		return 200, map[string]any{"total": len(out), "items": out}, nil

	case resource == "activity" && m == "GET":
		limit, offset, err := paging(q)
		if err != nil {
			return 0, nil, err
		}
		var total int
		if err := a.db.QueryRow("SELECT COUNT(*) FROM activity").Scan(&total); err != nil {
			return 0, nil, err
		}
		items, err := a.activity("ORDER BY id DESC LIMIT ? OFFSET ?", limit, offset)
		return 200, map[string]any{"total": total, "limit": limit, "offset": offset, "items": items}, err

	case resource == "export" && m == "GET":
		data, err := a.exportData()
		return 200, data, err

	case resource == "import" && m == "POST":
		body, err := readBody(w, r)
		if err != nil {
			return 0, nil, err
		}
		res, err := a.importAccounts(body, r.Header.Get(sourceHeader))
		return 200, res, err

	case resource == "buckets":
		one := func(bid int64) (int, any, error) {
			b, ok := bucketByID(bid)
			if !ok {
				return 0, nil, &httpError{404, fmt.Sprintf("Bucket %d not found", bid)}
			}
			return 200, newBucketInfo(b), nil
		}
		switch {
		case id == "" && m == "GET":
			return 200, map[string]any{"items": bucketInfos()}, nil
		case id == "" && m == "POST":
			body, err := readBody(w, r)
			if err != nil {
				return 0, nil, err
			}
			bid, err := a.createBucket(body)
			if err != nil {
				return 0, nil, err
			}
			_, b, err := one(bid)
			return 201, b, err
		case id == "defaults" && sub == "" && m == "POST":
			if err := a.addDefaultBuckets(); err != nil {
				return 0, nil, err
			}
			return 201, map[string]any{"items": bucketInfos()}, nil
		case id != "" && sub == "" && (m == "GET" || m == "PATCH" || m == "DELETE"):
			bid, err := strconv.ParseInt(id, 10, 64)
			if err != nil {
				return 0, nil, &httpError{404, fmt.Sprintf("Bucket %s not found", id)}
			}
			switch m {
			case "PATCH":
				body, err := readBody(w, r)
				if err != nil {
					return 0, nil, err
				}
				if err := a.updateBucket(bid, body); err != nil {
					return 0, nil, err
				}
			case "DELETE":
				if err := a.deleteBucket(bid); err != nil {
					return 0, nil, err
				}
				return 204, nil, nil
			}
			return one(bid)
		}

	case resource == "keys" && id == "" && m == "GET":
		items, err := listKeys(a.db)
		return 200, map[string]any{"items": items, "required": a.keyRequired(), "envKey": a.apiKey != ""}, err
	case resource == "keys" && id == "" && m == "POST":
		body, err := readBody(w, r)
		if err != nil {
			return 0, nil, err
		}
		obj, _ := body.(map[string]any)
		name, _ := obj["name"].(string)
		info, key, err := a.createKey(name)
		if err != nil {
			return 0, nil, err
		}
		return 201, map[string]any{"id": info.ID, "name": info.Name, "prefix": info.Prefix, "createdAt": info.CreatedAt, "key": key}, nil
	case resource == "keys" && id != "" && sub == "" && m == "DELETE":
		kid, err := strconv.ParseInt(id, 10, 64)
		if err != nil {
			return 0, nil, &httpError{404, fmt.Sprintf("API key %s not found", id)}
		}
		return 204, nil, a.deleteKey(kid)
	}

	status := 404
	if contains(resources, resource) {
		status = 405
	}
	return 0, nil, &httpError{status, fmt.Sprintf("No route for %s %s", m, r.URL.Path)}
}

func (a *App) activity(clause string, args ...any) ([]activityItem, error) {
	rows, err := a.db.Query("SELECT id, account_id, account_name, field, old_value, new_value, at FROM activity "+clause, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []activityItem{}
	for rows.Next() {
		var it activityItem
		if err := rows.Scan(&it.ID, &it.AccountID, &it.AccountName, &it.Field, &it.OldValue, &it.NewValue, &it.At); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}
