package database

import "testing"

// System boards (061): a plug-in's board — ensured idempotently, named by
// kind, listed with the user's boards, and fed in code rather than by rules
// (mantras = the user's live notes tagged "mantra", any case).
func TestSystemBoardMantras(t *testing.T) {
	f := newITFixture(t)
	if _, err := f.db.EnsureSystemBoard(f.ctx, f.username, "nope"); err == nil {
		t.Errorf("an unknown kind must be refused")
	}
	b, err := f.db.EnsureSystemBoard(f.ctx, f.username, "mantras")
	if err != nil {
		t.Fatal(err)
	}
	if b.Name != "Mantras" || b.System != "mantras" || !b.IsSystem() {
		t.Errorf("system board = %+v, want Mantras/mantras", b)
	}
	again, err := f.db.EnsureSystemBoard(f.ctx, f.username, "mantras")
	if err != nil || again.BoardID != b.BoardID {
		t.Errorf("ensure is idempotent: got %+v (%v), want id %d", again, err, b.BoardID)
	}
	boards, err := f.db.ListBoards(f.ctx, f.username)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, x := range boards {
		if x.BoardID == b.BoardID && x.System == "mantras" {
			found = true
		}
	}
	if !found {
		t.Errorf("ListBoards must carry the system board with its kind: %+v", boards)
	}

	pad, err := f.db.CreateScratchpad(f.ctx, f.username, "Mantra pad")
	if err != nil {
		t.Fatal(err)
	}
	m1 := f.createPadNote(t, pad.ScratchpadID, "Keep going.")
	if err := f.db.AddTagToNote(f.ctx, m1.NoteID, "mantra", f.username); err != nil {
		t.Fatal(err)
	}
	m2 := f.createPadNote(t, pad.ScratchpadID, "Any case counts.")
	if err := f.db.AddTagToNote(f.ctx, m2.NoteID, "Mantra", f.username); err != nil {
		t.Fatal(err)
	}
	other := f.createPadNote(t, pad.ScratchpadID, "Not a mantra.")
	if err := f.db.AddTagToNote(f.ctx, other.NoteID, "mantras", f.username); err != nil { // near miss
		t.Fatal(err)
	}
	done := f.createPadNote(t, pad.ScratchpadID, "A completed mantra.")
	if err := f.db.AddTagToNote(f.ctx, done.NoteID, "mantra", f.username); err != nil {
		t.Fatal(err)
	}
	f.pool.Exec(f.ctx, `UPDATE note SET completed_at = now() WHERE note_id = $1`, done.NoteID)

	notes, err := f.db.BoardNotes(f.ctx, f.username, b)
	if err != nil {
		t.Fatal(err)
	}
	got := map[int]bool{}
	for _, n := range notes {
		got[n.NoteID] = true
	}
	if len(notes) != 2 || !got[m1.NoteID] || !got[m2.NoteID] {
		t.Errorf("Mantras board shows the live notes tagged mantra (any case) only: got %v", got)
	}

	if err := f.db.DeleteSystemBoard(f.ctx, f.username, "mantras"); err != nil {
		t.Fatal(err)
	}
	if g, _ := f.db.GetBoard(f.ctx, f.username, b.BoardID); g != nil {
		t.Errorf("the board goes with the feature: still live %+v", g)
	}
	fresh, err := f.db.EnsureSystemBoard(f.ctx, f.username, "mantras")
	if err != nil || fresh.BoardID == b.BoardID {
		t.Errorf("re-enabling makes a fresh board: %+v (%v)", fresh, err)
	}
}

// A read never creates the board (a GET must not write): SystemBoardID is 0
// until the feature's switch-on made it, then the live board's id.
func TestSystemBoardID_ReadsWithoutCreating(t *testing.T) {
	f := newITFixture(t)
	id, err := f.db.SystemBoardID(f.ctx, f.username, "mantras")
	if err != nil || id != 0 {
		t.Fatalf("before: id %d, err %v — want 0", id, err)
	}
	var n int
	if err := f.db.Pool.QueryRow(f.ctx, `SELECT count(*) FROM board WHERE user_id = $1 AND system = 'mantras'`, f.username).Scan(&n); err != nil || n != 0 {
		t.Fatalf("the read created %d board(s) (err %v)", n, err)
	}
	b, err := f.db.EnsureSystemBoard(f.ctx, f.username, "mantras")
	if err != nil {
		t.Fatal(err)
	}
	if id, err := f.db.SystemBoardID(f.ctx, f.username, "mantras"); err != nil || id != b.BoardID {
		t.Errorf("after: id %d, err %v — want %d", id, err, b.BoardID)
	}
}
