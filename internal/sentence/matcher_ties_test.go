package sentence

import "testing"

// Go review F6 (verified by execution then): with one old sentence and
// several equally similar new ones, the pairing followed Go's map order —
// a note could land on a different sentence each run. Ties now go to the
// candidate nearest in document position, every time.
func TestComputeMigrationMap_TiesAreDeterministicAndNearest(t *testing.T) {
	old := map[string]string{"o0": "Keep this first line.", "o1": "The cat sat on the mat today.", "o2": "Keep this last line."}
	oldOrder := []string{"o0", "o1", "o2"}
	// Three candidates, each one word off the old sentence — equal scores.
	nw := map[string]string{
		"n0": "Keep this first line.",
		"n1": "The cat sat on the rug today.",
		"n2": "The cat sat on the hat today.",
		"n3": "The cat sat on the bed today.",
		"n4": "Keep this last line.",
	}
	newOrder := []string{"n0", "n1", "n2", "n3", "n4"}
	if ComputeSimilarity(old["o1"], nw["n1"]) != ComputeSimilarity(old["o1"], nw["n3"]) {
		t.Fatal("fixture: the candidates are meant to tie")
	}
	seen := map[string]int{}
	for i := 0; i < 200; i++ {
		diff := ComputeSentenceDiff(old, nw, oldOrder, newOrder)
		for _, m := range ComputeMigrationMap(diff) {
			if m.OldSentenceID == "o1" {
				seen[m.NewSentenceID]++
			}
		}
	}
	if len(seen) != 1 {
		t.Fatalf("o1 paired with different sentences across runs: %v", seen)
	}
	// o1 sits at position 1; n1 is at position 1 too — the nearest.
	if seen["n1"] != 200 {
		t.Errorf("o1 paired with %v, want n1 (the nearest by position)", seen)
	}
}

// The match list itself comes out in the same order every run.
func TestComputeMigrationMap_StableOrder(t *testing.T) {
	old := map[string]string{"a": "One.", "b": "Two.", "c": "Three changed.", "d": "Four."}
	nw := map[string]string{"w": "One.", "x": "Two.", "y": "Three, changed.", "z": "Four."}
	var first []string
	for i := 0; i < 100; i++ {
		var got []string
		for _, m := range ComputeMigrationMap(ComputeSentenceDiff(old, nw, []string{"a", "b", "c", "d"}, []string{"w", "x", "y", "z"})) {
			got = append(got, m.OldSentenceID+">"+m.NewSentenceID)
		}
		if first == nil {
			first = got
			continue
		}
		if len(got) != len(first) {
			t.Fatalf("run %d: %v vs %v", i, got, first)
		}
		for k := range got {
			if got[k] != first[k] {
				t.Fatalf("run %d: order %v vs %v", i, got, first)
			}
		}
	}
	if first[0] != "a>w" {
		t.Errorf("matches not in document order: %v", first)
	}
}
