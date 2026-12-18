package database

import (
	"testing"
	"time"
)

// Search reads the notes the landing shows that have words of their own:
// not deleted, completed, hidden, blank — and never another user's.
func TestListNotesForSearch(t *testing.T) {
	f := newITFixture(t)
	_, sids := f.makeDoneMigration(t, "srch-n1", "A sentence.")
	keep := f.createNote(t, sids[0], "keep me")
	newer := f.createNote(t, sids[0], "newer")
	gone := f.createNote(t, sids[0], "deleted")
	done := f.createNote(t, sids[0], "completed")
	hidden := f.createNote(t, sids[0], "hidden")
	blank := f.createNote(t, sids[0], "   ")
	f.createNoteAs(t, f.newUser(t), sids[0], "someone else's")
	if err := f.db.SoftDeleteNote(f.ctx, gone.NoteID); err != nil {
		t.Fatal(err)
	}
	if err := f.db.CompleteNote(f.ctx, done.NoteID); err != nil {
		t.Fatal(err)
	}
	if err := f.db.HideNote(f.ctx, f.username, hidden.NoteID); err != nil {
		t.Fatal(err)
	}
	// created_at decides the order, not the id.
	if _, err := f.pool.Exec(f.ctx, `UPDATE note SET created_at = NOW() - interval '1 day' WHERE note_id = $1`, newer.NoteID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE note SET created_at = NOW() WHERE note_id = $1`, keep.NoteID); err != nil {
		t.Fatal(err)
	}
	got, err := f.db.ListNotesForSearch(f.ctx, f.username)
	if err != nil {
		t.Fatal(err)
	}
	var ids []int
	for _, n := range got {
		ids = append(ids, n.NoteID)
		if n.CreatedAt.IsZero() {
			t.Errorf("note %d has no created_at", n.NoteID)
		}
	}
	if len(ids) != 2 || ids[0] != keep.NoteID || ids[1] != newer.NoteID {
		t.Errorf("got %v, want [%d %d] (blank %d excluded)", ids, keep.NoteID, newer.NoteID, blank.NoteID)
	}
}

// A sentence's origin is the oldest row of its lineage — every version
// re-inserts the manuscript, so its own row is only as old as the version.
func TestSentenceOrigins(t *testing.T) {
	f := newITFixture(t)
	_, v1 := f.makeDoneMigration(t, "srch-o1", "Old one.", "Edited.")
	_, v2 := f.makeDoneMigration(t, "srch-o2", "Old one.", "Edited, now.", "Brand new.")
	link := func(id, prev string, ago string) {
		t.Helper()
		if _, err := f.pool.Exec(f.ctx, `UPDATE sentence SET previous_sentence_id = NULLIF($2, ''), created_at = NOW() - $3::interval WHERE sentence_id = $1`, id, prev, ago); err != nil {
			t.Fatal(err)
		}
	}
	link(v1[0], "", "10 days")
	link(v1[1], "", "9 days")
	link(v2[0], v1[0], "1 day")
	link(v2[1], v1[1], "1 day")
	link(v2[2], "", "1 day")
	got, err := f.db.SentenceOrigins(f.ctx, []string{v2[0], v2[1], v2[2], "no-such-sentence"})
	if err != nil {
		t.Fatal(err)
	}
	age := func(id string) int { return int(time.Since(got[id]).Hours()/24 + 0.5) }
	if len(got) != 3 || age(v2[0]) != 10 || age(v2[1]) != 9 || age(v2[2]) != 1 {
		t.Errorf("origins (days ago): %d %d %d (%d found)", age(v2[0]), age(v2[1]), age(v2[2]), len(got))
	}
}

// Variations of the user's own sketches; a deleted one is gone, and one
// whose pad was deleted has no pad.
func TestListVariationsForSearch(t *testing.T) {
	f := newVarFixture(t)
	pad := f.newPad(t, "Pad")
	other := f.newPad(t, "Doomed")
	sk := f.newSketch(t, &pad)
	sk2 := f.newSketch(t, &other)
	gone := f.insertVariation(t, sk.Sketch.SketchID, 2, "deleted", "draft")
	if _, err := f.pool.Exec(f.ctx, `UPDATE variation SET deleted_at = NOW() WHERE variation_id = $1`, gone); err != nil {
		t.Fatal(err)
	}
	if err := f.db.SoftDeleteScratchpad(f.ctx, other); err != nil {
		t.Fatal(err)
	}
	theirs, err := f.db.CreateSketch(f.ctx, f.other, nil)
	if err != nil {
		t.Fatal(err)
	}
	got, err := f.db.ListVariationsForSearch(f.ctx, f.user)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[int]SearchVariation{}
	for _, v := range got {
		byID[v.VariationID] = v
	}
	a, b := byID[sk.Variation.VariationID], byID[sk2.Variation.VariationID]
	if len(got) != 2 || a.ScratchpadID == nil || *a.ScratchpadID != pad || a.PadTitle != "Pad" || b.ScratchpadID != nil {
		t.Errorf("got %+v", got)
	}
	if _, ok := byID[theirs.Variation.VariationID]; ok {
		t.Error("another user's variation was listed")
	}
}
