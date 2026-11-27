package main

// Pure business rules: bucket waterfall, fiscal quarters, inactive rule, account presentation.

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	cadenceOptions   = []string{"Weekly", "Biweekly", "Monthly", "Bi-Monthly", "Quarterly", "Bi-Annual"}
	renewalStatuses  = []string{"Red", "Yellow", "Purple", "Green"}
	contractOutcomes = []string{"Renewed", "Churned", "New CSM"}
)

const isoDate = "2006-01-02"

var (
	reISO = regexp.MustCompile(`^(\d{4})-(\d{1,2})-(\d{1,2})$`)
	reUS  = regexp.MustCompile(`^(\d{1,2})/(\d{1,2})/(\d{4})$`)
)

// parseDate normalises a date to ISO YYYY-MM-DD. It returns (nil, true) for "no date"
// (null, "", "—", "Month-to-Month") and ok=false when the value is not a real date.
func parseDate(v any) (iso *string, ok bool) {
	if v == nil {
		return nil, true
	}
	s, isStr := v.(string)
	if !isStr {
		return nil, false
	}
	s = strings.TrimSpace(s)
	if s == "" || s == "—" || strings.EqualFold(s, "month-to-month") {
		return nil, true
	}
	var y, m, d int
	if g := reISO.FindStringSubmatch(s); g != nil {
		y, _ = strconv.Atoi(g[1])
		m, _ = strconv.Atoi(g[2])
		d, _ = strconv.Atoi(g[3])
	} else if g := reUS.FindStringSubmatch(s); g != nil {
		m, _ = strconv.Atoi(g[1])
		d, _ = strconv.Atoi(g[2])
		y, _ = strconv.Atoi(g[3])
	} else {
		return nil, false
	}
	t := time.Date(y, time.Month(m), d, 0, 0, 0, 0, time.UTC)
	if t.Year() != y || int(t.Month()) != m || t.Day() != d { // e.g. Feb 31 rolls over
		return nil, false
	}
	out := t.Format(isoDate)
	return &out, true
}

func todayISO() string { return time.Now().Format(isoDate) }

func nowISO() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

// daysBetween returns whole days from one ISO date to another (positive when `to` is later).
func daysBetween(from, to string) int {
	a, _ := time.Parse(isoDate, from[:10])
	b, _ := time.Parse(isoDate, to[:10])
	return int(math.Round(b.Sub(a).Hours() / 24))
}

// fiscalQuarter: the fiscal year starts in February (Feb–Apr = Q1 … Nov–Jan = Q4);
// calendar 2026 = FY2027. Returns the label and a sortable ordinal.
func fiscalQuarter(termEnd *string) (label string, ord int, ok bool) {
	if termEnd == nil {
		return "", 0, false
	}
	year, _ := strconv.Atoi((*termEnd)[:4])
	month, _ := strconv.Atoi((*termEnd)[5:7])
	q := 4
	switch {
	case month >= 2 && month <= 4:
		q = 1
	case month >= 5 && month <= 7:
		q = 2
	case month >= 8 && month <= 10:
		q = 3
	}
	fy := year + 1
	if month == 1 {
		fy = year
	}
	return fmt.Sprintf("FY%d Q%d", fy, q), fy*10 + q, true
}

// row is one record of the accounts table.
type row struct {
	ID                     int64
	Name                   string
	Arr                    float64
	TermEnd                *string
	Autorenew              *bool
	AccountOwner           string
	AccountLink            string  // Salesforce URL
	AccountOwnerLink       string  // Slack URL
	SlackChannel           string  // free text; the UI renders [name](https://…) as a link
	RenewalManagerLink     string  // Slack URL
	Details                string  // one free-text box, overwritten on edit (unlike Notes)
	MtmSyncedText          *string // MtmComments as last sent to Salesforce (nil before the first edit)
	MtmComments            string  // month-to-month comments, one free-text box like Details (Salesforce: Account Summary > MTM Comments)
	RenewalStatus          string
	Ews                    string
	RenewalManager         string
	LastEmail              *string
	LastGong               *string
	SourceActive           bool
	DroppedAt              *string
	Risk                   *string
	Cadence                *string
	Notes                  []noteItem // newest first
	RenewalManagerOverride *string
	ContractOutcome        *string
	ContractNewArr         *float64
	ContractNewTermEnd     *string
	ContractNewAutorenew   *bool
	ContractUpdatedAt      *string
	CreatedAt              string
	UpdatedAt              string
	AiUpdatedAt            *string
	ManualUpdatedAt        *string
	SfUpdatedAt            *string // last read from Salesforce with the sf CLI (sfread.go)
	SfPushedAt             *string // last time a change typed here was written to Salesforce (updates.go)
	SfPushedWhat           string  // what that change was, for example "Renewal status, CSG notes"

	// Added for the Hernan and Haroldo views (see addedColumns in store.go).
	SfID             string   // Salesforce Account Id; taken from AccountLink when not given
	PdArr            *float64 // no longer used: the pd_arr column of older databases. Arr (Account.Total_ARR__c) is the only ARR
	Country          string
	Team             string
	ActiveSubdomains *int64
	Subdomain        string
	EwsM1            *float64 // EWS 1, 3 and 6 months ago
	EwsM3            *float64
	EwsM6            *float64
	EwsAsOf          *string
	LastGongMine     *string // last Gong call the CSM was on (LastGong is anyone's)
	LastEngDate      *string // newest completed task or past event
	LastEngType      string
	LastEngSubject   string
	ContactStatus    *string // the CSM's own tracking, never sent to Salesforce
	LastContact      *string
	LastChannel      *string
	NextFollowup     *string
	FollowupNote     string
	ReplyDismissed   *string
	Adoption         string // JSON object, "" when not set
	Engagement       string // JSON object, "" when not set
	Recommendations  string // JSON object written by the AI, "" when not set
	Opps             []Opportunity
	Contacts         []contactItem // newest first
}

type contractInfo struct {
	Outcome      *string  `json:"outcome"`
	NewArr       *float64 `json:"newArr"`
	NewTermEnd   *string  `json:"newTermEnd"`
	NewAutorenew *bool    `json:"newAutorenew"`
	UpdatedAt    *string  `json:"updatedAt"`
}

type sourceInfo struct {
	Arr            float64 `json:"arr"`
	TermEnd        *string `json:"termEnd"`
	Autorenew      *bool   `json:"autorenew"`
	RenewalStatus  string  `json:"renewalStatus"`
	RenewalManager string  `json:"renewalManager"`
}

// Account is the API representation of an account.
type Account struct {
	ID                 int64          `json:"id"`
	Name               string         `json:"name"`
	Arr                float64        `json:"arr"`
	TermEnd            *string        `json:"termEnd"`
	Days               *int           `json:"days"`
	Autorenew          *bool          `json:"autorenew"`
	BucketID           int64          `json:"bucketId"`
	BucketName         string         `json:"bucketName"`
	TermType           string         `json:"termType"`
	FiscalQuarter      *string        `json:"fiscalQuarter"`
	AccountOwner       string         `json:"accountOwner"`
	AccountLink        string         `json:"accountLink"`
	AccountOwnerLink   string         `json:"accountOwnerLink"`
	SlackChannel       string         `json:"slackChannel"`
	RenewalStatus      string         `json:"renewalStatus"`
	Ews                *float64       `json:"ews"` // null when not set
	RenewalManager     string         `json:"renewalManager"`
	RenewalManagerLink string         `json:"renewalManagerLink"`
	LastEmail          *string        `json:"lastEmail"`
	LastEmailDaysAgo   *int           `json:"lastEmailDaysAgo"`
	LastGong           *string        `json:"lastGong"`
	LastGongDaysAgo    *int           `json:"lastGongDaysAgo"`
	Status             string         `json:"status"`
	InactiveReason     *string        `json:"inactiveReason"`
	InactiveRule       string         `json:"inactiveRule"` // which rule made it inactive: dropped, reassigned, churned or noArr; empty when active
	InactiveSince      *string        `json:"inactiveSince"`
	Risk               *string        `json:"risk"`
	Cadence            *string        `json:"cadence"`
	Details            string         `json:"details"`
	MtmComments        string         `json:"mtmComments"`
	MtmSync            *mtmSyncResult `json:"mtmSync,omitempty"` // only on a PATCH that changed MtmComments
	Notes              []noteItem     `json:"extra_notes"`       // every note, newest first
	NotesUpdatedAt     *string        `json:"notesUpdatedAt"`
	NoteCount          int            `json:"noteCount"`
	Contract           contractInfo   `json:"contract"`
	Source             sourceInfo     `json:"source"`
	CreatedAt          string         `json:"createdAt"`
	UpdatedAt          string         `json:"updatedAt"`
	AiUpdatedAt        *string        `json:"aiUpdatedAt,omitempty"`
	ManualUpdatedAt    *string        `json:"manualUpdatedAt,omitempty"`
	SfUpdatedAt        *string        `json:"sfUpdatedAt,omitempty"`
	SfPushedAt         *string        `json:"sfPushedAt,omitempty"`   // a change typed here was written to Salesforce
	SfPushedWhat       string         `json:"sfPushedWhat,omitempty"` // which fields that was

	SfID             string          `json:"sfId"`
	Country          string          `json:"country"`
	Team             string          `json:"team"`
	ActiveSubdomains *int64          `json:"activeSubdomains"`
	Subdomain        string          `json:"subdomain"`
	EwsM1            *float64        `json:"ewsM1"`
	EwsM3            *float64        `json:"ewsM3"`
	EwsM6            *float64        `json:"ewsM6"`
	EwsAsOf          *string         `json:"ewsAsOf"`
	LastGongMine     *string         `json:"lastGongMine"`
	LastEngDate      *string         `json:"lastEngDate"`
	LastEngType      string          `json:"lastEngType"`
	LastEngSubject   string          `json:"lastEngSubject"`
	ContactStatus    *string         `json:"contactStatus"`
	LastContact      *string         `json:"lastContact"`
	LastChannel      *string         `json:"lastChannel"`
	NextFollowup     *string         `json:"nextFollowup"`
	FollowupNote     string          `json:"followupNote"`
	ReplyDismissed   *string         `json:"replyDismissed"`
	Adoption         json.RawMessage `json:"adoption"`        // object or null
	Engagement       json.RawMessage `json:"engagement"`      // object or null
	Recommendations  json.RawMessage `json:"recommendations"` // object or null
	Opportunities    []Opportunity   `json:"opportunities"`   // open renewals, earliest close date first
	Contacts         []contactItem   `json:"contacts"`        // the contact log, newest first
}

// rawOrNull returns stored JSON text as is, or JSON null when nothing is stored.
func rawOrNull(s string) json.RawMessage {
	if s == "" {
		return json.RawMessage("null")
	}
	return json.RawMessage(s)
}

func strPtr(s string) *string { return &s }

// present turns a DB row into the API representation, applying contract overrides and the
// waterfall as of the given date.
func present(r row, asOf string) Account {
	outcome := ""
	if r.ContractOutcome != nil {
		outcome = *r.ContractOutcome
	}
	arr, termEnd, autorenew, renewalStatus := r.Arr, r.TermEnd, r.Autorenew, r.RenewalStatus
	if outcome == "Renewed" {
		if r.ContractNewArr != nil {
			arr = *r.ContractNewArr
		}
		if r.ContractNewTermEnd != nil && *r.ContractNewTermEnd != "" {
			termEnd = r.ContractNewTermEnd
		}
		if r.ContractNewAutorenew != nil {
			autorenew = r.ContractNewAutorenew
		}
		renewalStatus = "Green"
	}

	var days *int
	if termEnd != nil {
		d := daysBetween(asOf, *termEnd)
		days = &d
	}
	bucket := bucketFor(arr, days, autorenew, termEnd)

	status, inactiveRule := "Active", ""
	var inactiveReason, inactiveSince *string
	switch {
	case !r.SourceActive:
		status, inactiveRule = "Inactive", "dropped"
		inactiveReason = strPtr("Dropped from latest import (reassigned, or account no longer on file)")
		inactiveSince = r.DroppedAt
	case outcome == "Churned" || outcome == "New CSM":
		status = "Inactive"
		if outcome == "New CSM" {
			inactiveRule, inactiveReason = "reassigned", strPtr("Reassigned to a new CSM")
		} else {
			inactiveRule, inactiveReason = "churned", strPtr("Manually marked churned by CSM")
		}
		inactiveSince = r.ContractUpdatedAt
	case outcome != "Renewed" && arr == 0 && (days == nil || *days > 30):
		status, inactiveRule = "Inactive", "noArr"
		inactiveReason = strPtr("Churned — $0 ARR, no renewal due within 30 days")
	}

	a := Account{
		ID: r.ID, Name: r.Name, Arr: arr, TermEnd: termEnd, Days: days, Autorenew: autorenew,
		BucketID: bucket.ID, BucketName: bucket.Name, TermType: "Termed",
		AccountLink: r.AccountLink, AccountOwnerLink: r.AccountOwnerLink, SlackChannel: r.SlackChannel, RenewalManagerLink: r.RenewalManagerLink,
		AccountOwner: r.AccountOwner, RenewalStatus: renewalStatus, RenewalManager: r.RenewalManager,
		LastEmail: r.LastEmail, LastGong: r.LastGong,
		Status: status, InactiveReason: inactiveReason, InactiveRule: inactiveRule, InactiveSince: inactiveSince,
		Risk: r.Risk, Cadence: r.Cadence, Details: r.Details, MtmComments: r.MtmComments, Notes: r.Notes, NoteCount: len(r.Notes),
		Contract:  contractInfo{r.ContractOutcome, r.ContractNewArr, r.ContractNewTermEnd, r.ContractNewAutorenew, r.ContractUpdatedAt},
		Source:    sourceInfo{r.Arr, r.TermEnd, r.Autorenew, r.RenewalStatus, r.RenewalManager},
		CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
		AiUpdatedAt: r.AiUpdatedAt, ManualUpdatedAt: r.ManualUpdatedAt, SfUpdatedAt: r.SfUpdatedAt,
		SfPushedAt: r.SfPushedAt, SfPushedWhat: r.SfPushedWhat,
		SfID: r.SfID, Country: r.Country, Team: r.Team, ActiveSubdomains: r.ActiveSubdomains, Subdomain: r.Subdomain,
		EwsM1: r.EwsM1, EwsM3: r.EwsM3, EwsM6: r.EwsM6, EwsAsOf: r.EwsAsOf,
		LastGongMine: r.LastGongMine, LastEngDate: r.LastEngDate, LastEngType: r.LastEngType, LastEngSubject: r.LastEngSubject,
		ContactStatus: r.ContactStatus, LastContact: r.LastContact, LastChannel: r.LastChannel,
		NextFollowup: r.NextFollowup, FollowupNote: r.FollowupNote, ReplyDismissed: r.ReplyDismissed,
		Adoption: rawOrNull(r.Adoption), Engagement: rawOrNull(r.Engagement), Recommendations: rawOrNull(r.Recommendations),
		Opportunities: r.Opps, Contacts: r.Contacts,
	}
	if a.SfID == "" {
		a.SfID = sfIDFromLink(r.AccountLink)
	}
	if a.Opportunities == nil {
		a.Opportunities = []Opportunity{} // JSON [] rather than null
	}
	if a.Contacts == nil {
		a.Contacts = []contactItem{}
	}
	if len(a.Notes) == 0 {
		a.Notes = []noteItem{} // JSON [] rather than null
	} else {
		a.NotesUpdatedAt = &a.Notes[0].CreatedAt
	}
	if n, err := strconv.ParseFloat(r.Ews, 64); err == nil {
		a.Ews = &n
	}
	if termEnd == nil {
		a.TermType = "Evergreen"
	}
	if label, _, ok := fiscalQuarter(termEnd); ok {
		a.FiscalQuarter = &label
	}
	if r.RenewalManagerOverride != nil && *r.RenewalManagerOverride != "" {
		a.RenewalManager = *r.RenewalManagerOverride
	}
	if r.LastEmail != nil {
		d := daysBetween(*r.LastEmail, asOf)
		a.LastEmailDaysAgo = &d
	}
	if r.LastGong != nil {
		d := daysBetween(*r.LastGong, asOf)
		a.LastGongDaysAgo = &d
	}
	return a
}
