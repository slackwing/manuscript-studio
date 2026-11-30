package suggestion

import (
	"reflect"
	"testing"

	"github.com/slackwing/manuscript-studio/internal/models"
)

func sug(id int, sid, user, text string, status *string, stale bool) models.SuggestedChange {
	return models.SuggestedChange{SuggestionID: id, SentenceID: sid, UserID: user, Text: text, ReviewStatus: status, Stale: stale}
}

func ids(set []models.SuggestedChange) []int {
	var out []int
	for _, s := range set {
		out = append(out, s.SuggestionID)
	}
	return out
}

func TestPushSet(t *testing.T) {
	rows := []models.SuggestedChange{
		sug(1, "a", "ann", "A1", accepted, false),
		sug(2, "a", "bob", "A2", rejected, false), // a: fully reviewed → 1 pushes
		sug(3, "b", "ann", "B1", accepted, false),
		sug(4, "b", "bob", "B2", nil, false),      // b: a sibling unreviewed → nothing
		sug(5, "c", "bob", "C1", accepted, true),  // stale → never
		sug(6, "d", "bob", "D1", accepted, false), // bob's
		sug(7, "e", "ann", "E1", rejected, false), // rejected → never
		sug(8, "f", "ann", "F1", accepted, false),
		sug(9, "f", "bob", "F2", accepted, false), // two accepted (old data): the first wins
	}
	cases := []struct {
		name, scope, user string
		want              []int
		dupes             []string
	}{
		{"everyone's accepted, fully reviewed", ScopeAllAccepted, "ann", []int{1, 6, 8}, []string{"f"}},
		{"the pusher's own", ScopeOwnAccepted, "ann", []int{1, 8}, nil},
		{"another pusher's own", ScopeOwnAccepted, "bob", []int{6, 9}, nil},
	}
	for _, c := range cases {
		set, dupes := PushSet(rows, c.scope, c.user)
		if !reflect.DeepEqual(ids(set), c.want) || !reflect.DeepEqual(dupes, c.dupes) {
			t.Errorf("%s: set %v dupes %v, want %v %v", c.name, ids(set), dupes, c.want, c.dupes)
		}
	}
}

func TestRebuild_AppliesTheSetAndSkipsVanishedSentences(t *testing.T) {
	sentences := []models.Sentence{{SentenceID: "s1", Text: "One."}, {SentenceID: "s2", Text: "Two."}}
	set := []models.SuggestedChange{
		sug(1, "s2", "ann", "Two, changed.", accepted, false),
		sug(2, "gone", "ann", "Elsewhere.", accepted, false),
	}
	content, results, applied, skipped := Rebuild(sentences, set)
	if applied != 1 || skipped != 1 {
		t.Fatalf("applied %d skipped %d, want 1 1", applied, skipped)
	}
	if !results[0].Applied || results[1].Applied || results[1].Reason == "" {
		t.Errorf("results = %+v", results)
	}
	if content != "One. Two, changed.\n" { // the file ends with a newline
		t.Errorf("content = %q", content)
	}
}
