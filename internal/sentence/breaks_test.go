package sentence

import (
	"encoding/json"
	"os"
	"testing"
)

func TestCarryBreaks_SharedCorpus(t *testing.T) {
	raw, err := os.ReadFile("../../tests/fixtures/carry-breaks-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var corpus struct {
		Cases []struct {
			Name      string   `json:"name"`
			Committed []string `json:"committed"`
			Effective []string `json:"effective"`
			Want      []string `json:"want"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &corpus); err != nil {
		t.Fatal(err)
	}
	if len(corpus.Cases) == 0 {
		t.Fatal("empty corpus")
	}
	for _, c := range corpus.Cases {
		got := CarryBreaks(c.Committed, c.Effective)
		if len(got) != len(c.Want) {
			t.Errorf("%s: got %q, want %q", c.Name, got, c.Want)
			continue
		}
		for i := range got {
			if got[i] != c.Want[i] {
				t.Errorf("%s: [%d] = %q, want %q", c.Name, i, got[i], c.Want[i])
			}
		}
	}
}

// The push end to end: deleting a paragraph's opening sentences keeps the
// paragraph, and a deleted sentence leaves no stray space (it used to give
// "Before.    Stays." — one space per deleted sentence, the break gone).
func TestRebuildManuscript_DeletionsKeepParagraphs(t *testing.T) {
	ids := []string{"a", "b", "c", "d", "e", "f", "g"}
	committed := map[string]string{
		"a": "Before.", "b": "\n\tGone one.", "c": "Gone two.", "d": "Gone three.",
		"e": "Stays.", "f": "Mid.", "g": "End.",
	}
	got := RebuildManuscript(ids, committed, map[string]string{"b": "", "c": "", "d": "", "f": ""})
	if want := "Before.\n\tStays. End.\n"; got != want {
		t.Errorf("RebuildManuscript = %q, want %q", got, want)
	}
	// The result is canonical: rebuilding it as committed text changes nothing.
	again := RebuildManuscript([]string{"a", "e", "g"}, map[string]string{"a": "Before.", "e": "\n\tStays.", "g": "End."}, nil)
	if again != got {
		t.Errorf("not a fixed point: %q vs %q", again, got)
	}
}

// What the push writes segments back into the same paragraphs.
func TestRebuildManuscript_CarriedBreakRoundTrips(t *testing.T) {
	ids := []string{"a", "b", "c", "d"}
	committed := map[string]string{"a": "Before.", "b": "\n\nGone.", "c": "Stays.", "d": "\n\tNext."}
	got := RebuildManuscript(ids, committed, map[string]string{"b": ""})
	if want := "Before.\n\nStays.\n\tNext.\n"; got != want {
		t.Fatalf("RebuildManuscript = %q, want %q", got, want)
	}
	parts := NewTokenizer().TokenizeWithMarkers(got)
	if want := []string{"Before.", "\n\nStays.", "\n\tNext."}; len(parts) != len(want) || parts[1] != want[1] || parts[2] != want[2] {
		t.Errorf("segments = %q, want %q", parts, want)
	}
	if back := Reconstruct(parts); back != got {
		t.Errorf("round trip = %q, want %q", back, got)
	}
}
