package suggestion

import (
	"reflect"
	"testing"

	"github.com/slackwing/manuscript-studio/internal/models"
)

func status(s string) *string { return &s }

var (
	accepted = status(models.ReviewAccepted)
	rejected = status(models.ReviewRejected)
)

func TestKey_OnlyWhitespaceIsNormalized(t *testing.T) {
	if Key("  a\n\tb  c ") != "a b c" {
		t.Errorf("whitespace not collapsed: %q", Key("  a\n\tb  c "))
	}
	for _, pair := range [][2]string{{"Hello world.", "Hello, world."}, {"It is.", "It *is*."}, {"Go.", "go."}} {
		if Key(pair[0]) == Key(pair[1]) {
			t.Errorf("%q and %q compare equal; punctuation, emphasis and case must count", pair[0], pair[1])
		}
	}
}

func TestSettle_Rules(t *testing.T) {
	texts := map[string]string{"s1": "One.", "s2": "Two, now.", "s3": "Three."}
	order := []string{"s1", "s2", "s3"}
	cases := []struct {
		name      string
		rows      []Row
		applied   map[string]bool
		retire    []int
		unaccepts []int
	}{
		{"rule A: accepted and applied retires the whole group",
			[]Row{{ID: 1, SentenceID: "s2", Text: "Two, now.", Status: accepted}, {ID: 2, SentenceID: "s2", Text: "Deux.", Status: rejected}},
			nil, []int{1, 2}, nil},
		{"rule A: all rejected retires",
			[]Row{{ID: 3, SentenceID: "s1", Text: "Uno.", Status: rejected}},
			nil, []int{3}, nil},
		{"an unreviewed sibling keeps the group whole, applied row included",
			[]Row{{ID: 4, SentenceID: "s2", Text: "Two, now.", Status: accepted}, {ID: 5, SentenceID: "s2", Text: "Deux."}},
			nil, nil, nil},
		{"rule B: a stale, unapplied acceptance resets",
			[]Row{{ID: 6, SentenceID: "s1", Text: "Won.", Status: accepted, Stale: true}, {ID: 7, SentenceID: "s1", Text: "Uno."}},
			nil, nil, []int{6}},
		{"an accepted row that is not stale and not applied waits",
			[]Row{{ID: 8, SentenceID: "s1", Text: "Won.", Status: accepted}},
			nil, nil, nil},
		{"a punctuation-only edit is not applied",
			[]Row{{ID: 9, SentenceID: "s2", Text: "Two now.", Status: accepted, Stale: true}},
			nil, nil, []int{9}},
		{"applied across neighbours (a resegmented multi-sentence edit)",
			[]Row{{ID: 10, SentenceID: "s2", Text: "Two, now. Three.", Status: accepted, Stale: true}},
			nil, []int{10}, nil},
		{"push provenance makes an accepted deletion applied",
			[]Row{{ID: 11, SentenceID: "s3", Text: "", Status: accepted, Stale: true, PushedIn: "abc"}},
			map[string]bool{"abc": true}, []int{11}, nil},
		{"an empty suggestion without provenance is never applied by the window",
			[]Row{{ID: 12, SentenceID: "s3", Text: "", Status: accepted, Stale: true, PushedIn: "zzz"}},
			map[string]bool{"abc": true}, nil, []int{12}},
	}
	for _, c := range cases {
		d := Settle(SettleInput{Order: order, Texts: texts, Rows: c.rows, AppliedCommits: c.applied})
		var un []int
		for _, u := range d.Unaccepts {
			un = append(un, u.Row.ID)
			if u.Committed != texts[u.Row.SentenceID] {
				t.Errorf("%s: event committed text %q, want %q", c.name, u.Committed, texts[u.Row.SentenceID])
			}
		}
		if !reflect.DeepEqual(d.Retire, c.retire) || !reflect.DeepEqual(un, c.unaccepts) {
			t.Errorf("%s: retire %v unaccept %v, want %v %v", c.name, d.Retire, un, c.retire, c.unaccepts)
		}
	}
}

func TestSettle_WindowIsTwelveEachSide(t *testing.T) {
	var order []string
	texts := map[string]string{}
	for i := 0; i < 30; i++ {
		id := string(rune('a'+i/26)) + string(rune('a'+i%26))
		order = append(order, id)
		texts[id] = "Sentence " + id + "."
	}
	span := func(from, to int) string {
		s := ""
		for i := from; i <= to; i++ {
			if s != "" {
				s += " "
			}
			s += texts[order[i]]
		}
		return s
	}
	own := 13
	in := func(text string) SettleInput {
		return SettleInput{Order: order, Texts: texts, Rows: []Row{{ID: 1, SentenceID: order[own], Text: text, Status: accepted}}}
	}
	if d := Settle(in(span(own-Window, own+Window))); len(d.Retire) != 1 {
		t.Error("a run of 12 on each side was not recognised as applied")
	}
	if d := Settle(in(span(own-Window-1, own))); len(d.Retire) != 0 {
		t.Error("a run of 13 before was recognised; the window is 12")
	}
}

// The decision lists come out in document order, rows by id — the history
// events and writes are the same on every run (they followed map order).
func TestSettle_DecisionIsInDocumentOrder(t *testing.T) {
	texts := map[string]string{}
	var order []string
	var rows []Row
	for i := 0; i < 20; i++ {
		id := "s" + string(rune('A'+i))
		order = append(order, id)
		texts[id] = "Text " + id + "."
		rows = append(rows, Row{ID: 100 - i, SentenceID: id, Text: "Other " + id + ".", Status: accepted, Stale: true})
	}
	for run := 0; run < 20; run++ {
		d := Settle(SettleInput{Order: order, Texts: texts, Rows: rows})
		if len(d.Unaccepts) != 20 {
			t.Fatalf("%d unaccepts, want 20", len(d.Unaccepts))
		}
		for i, u := range d.Unaccepts {
			if u.Row.SentenceID != order[i] {
				t.Fatalf("run %d: event %d is on %s, want %s", run, i, u.Row.SentenceID, order[i])
			}
		}
	}
}
