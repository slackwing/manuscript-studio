package database

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/sentence"
)

// Derived state rides the write that changes it (DB review F9), not a
// second best-effort call the boot repair mends later.

// A sentence note's default text (052) is set by CreateNote itself.
func TestCreateNote_DefaultTextInTheSameWrite(t *testing.T) {
	f := newITFixture(t)
	text := "The whole sentence is the default, here."
	_, sids := f.makeDoneMigration(t, "c-f9-def", text, "Another sentence.")
	note := &models.Note{SentenceID: sids[0], UserID: f.username, Color: "yellow", Priority: "none", Impact: "n/a"}
	if err := f.db.CreateNote(f.ctx, note, &models.NoteVersion{}); err != nil {
		t.Fatalf("CreateNote: %v", err)
	}
	var got *string
	if err := f.pool.QueryRow(f.ctx, `SELECT default_body FROM note WHERE note_id = $1`, note.NoteID).Scan(&got); err != nil {
		t.Fatal(err)
	}
	want := sentence.NoteDefault(text, false)
	if got == nil || *got != want {
		t.Errorf("default_body = %v, want %q — set by the create itself", got, want)
	}
}

// A pad's note placements (note_scratchpad) follow its doc in the same
// save: a note node in the doc is placed, a removed one is closed.
func TestUpdateScratchpad_PlacementsInTheSameWrite(t *testing.T) {
	f := newITFixture(t)
	pad, err := f.db.CreateScratchpad(f.ctx, f.username, "F9 pad")
	if err != nil {
		t.Fatal(err)
	}
	_, sids := f.makeDoneMigration(t, "c-f9-pad", "A sentence for the note.")
	note := f.createNote(t, sids[0], "a note to place")
	doc := func(withNote bool) json.RawMessage {
		inner := `{"type":"paragraph","content":[{"type":"text","text":"hello"}]}`
		if withNote {
			inner += fmt.Sprintf(`,{"type":"noteBlock","attrs":{"noteId":%d}}`, note.NoteID)
		}
		return json.RawMessage(`{"type":"doc","content":[` + inner + `]}`)
	}
	live := func() int {
		var n int
		if err := f.pool.QueryRow(f.ctx, `SELECT count(*) FROM note_scratchpad WHERE scratchpad_id = $1 AND note_id = $2 AND removed_at IS NULL`, pad.ScratchpadID, note.NoteID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if _, err := f.db.UpdateScratchpad(f.ctx, pad.ScratchpadID, "F9 pad", doc(true), nil); err != nil {
		t.Fatalf("save with the note: %v", err)
	}
	if live() != 1 {
		t.Errorf("after a save whose doc holds the note: %d live placements, want 1", live())
	}
	if _, err := f.db.UpdateScratchpad(f.ctx, pad.ScratchpadID, "F9 pad", doc(false), nil); err != nil {
		t.Fatalf("save without the note: %v", err)
	}
	if live() != 0 {
		t.Errorf("after a save whose doc dropped the note: %d live placements, want 0", live())
	}
}
