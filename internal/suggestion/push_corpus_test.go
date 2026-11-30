package suggestion

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/slackwing/manuscript-studio/internal/models"
)

// The push gate's shared corpus: the browser's acceptedCount runs the same
// cases (tests/test-suggestion-store-units.js), so the button's count and
// what a push applies cannot drift apart.
func TestPushSet_SharedCorpus(t *testing.T) {
	raw, err := os.ReadFile("../../tests/fixtures/push-set-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var corpus struct {
		Cases []struct {
			Name   string
			Viewer string
			Scope  string
			Want   int
			Rows   []struct {
				SentenceID   string  `json:"sentence_id"`
				UserID       string  `json:"user_id"`
				ReviewStatus *string `json:"review_status"`
				Stale        bool    `json:"stale"`
			}
		}
	}
	if err := json.Unmarshal(raw, &corpus); err != nil {
		t.Fatal(err)
	}
	if len(corpus.Cases) == 0 {
		t.Fatal("empty corpus")
	}
	scopes := map[string]string{"all": ScopeAllAccepted, "own": ScopeOwnAccepted}
	for _, c := range corpus.Cases {
		scope, ok := scopes[c.Scope]
		if !ok {
			t.Fatalf("%s: unknown scope %q", c.Name, c.Scope)
		}
		rows := make([]models.SuggestedChange, len(c.Rows))
		for i, r := range c.Rows {
			rows[i] = models.SuggestedChange{SentenceID: r.SentenceID, UserID: r.UserID, ReviewStatus: r.ReviewStatus, Stale: r.Stale}
		}
		if set, _ := PushSet(rows, scope, c.Viewer); len(set) != c.Want {
			t.Errorf("%s: %d push, want %d", c.Name, len(set), c.Want)
		}
	}
}
