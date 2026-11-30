package main

// Incident figures from Snowflake: incAvg3m is accepted, and an update from Salesforce keeps
// it and incMonth instead of overwriting them with Salesforce's rolling counts.

import "testing"

func TestAdoptionTakesIncAvg3m(t *testing.T) {
	if _, err := vAdoption(map[string]any{"incMonth": 2962.0, "incAvg3m": 2404.0}, "adoption"); err != nil {
		t.Fatalf("incAvg3m should be accepted: %v", err)
	}
	// Also inside a bySub entry, which takes the same keys.
	if _, err := vAdoption(map[string]any{"bySub": []any{map[string]any{"incAvg3m": 10.0}}}, "adoption"); err != nil {
		t.Fatalf("incAvg3m in bySub should be accepted: %v", err)
	}
}

func TestKeepSnowflakeIncidents(t *testing.T) {
	fromSF := func() map[string]any {
		return map[string]any{"users": 50.0, "incMonth": 0.0, "inc3m": 9050.0}
	}

	// Stored figures with an average: the update keeps it and incMonth, and nothing else changes.
	ad := fromSF()
	keepSnowflakeIncidents(`{"users":40,"incMonth":2962,"incAvg3m":2404,"inc3m":9050}`, ad)
	if ad["incMonth"] != 2962.0 || ad["incAvg3m"] != 2404.0 {
		t.Fatalf("Snowflake figures were not kept: %v", ad)
	}
	if ad["users"] != 50.0 || ad["inc3m"] != 9050.0 {
		t.Fatalf("other figures must stay Salesforce's: %v", ad)
	}

	// No average stored (an account the AI never gave Snowflake figures): Salesforce's stand.
	for _, stored := range []string{"", `{"incMonth":7}`, `{"incAvg3m":null,"incMonth":7}`, "not json"} {
		ad = fromSF()
		keepSnowflakeIncidents(stored, ad)
		if ad["incMonth"] != 0.0 || ad["incAvg3m"] != nil {
			t.Fatalf("stored %q must change nothing: %v", stored, ad)
		}
	}

	// An average without incMonth keeps only the average.
	ad = fromSF()
	keepSnowflakeIncidents(`{"incAvg3m":5}`, ad)
	if ad["incAvg3m"] != 5.0 || ad["incMonth"] != 0.0 {
		t.Fatalf("got %v", ad)
	}
}
