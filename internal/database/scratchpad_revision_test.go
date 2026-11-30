package database

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

// Pad F2: a save names the revision it started from; a pad written in
// between refuses the save instead of the last writer erasing the other.
func TestUpdateScratchpad_RevisionCheck(t *testing.T) {
	f := newITFixture(t)
	pad, err := f.db.CreateScratchpad(f.ctx, f.username, "Rev pad")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = f.pool.Exec(f.ctx, `DELETE FROM scratchpad_revision WHERE scratchpad_id = $1`, pad.ScratchpadID)
		_, _ = f.pool.Exec(f.ctx, `DELETE FROM scratchpad WHERE scratchpad_id = $1`, pad.ScratchpadID)
	})
	doc := func(s string) json.RawMessage {
		return json.RawMessage(`{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"` + s + `"}]}]}`)
	}
	loaded, err := f.db.GetScratchpad(f.ctx, pad.ScratchpadID)
	if err != nil {
		t.Fatal(err)
	}
	base := loaded.Revision

	// Editor A saves on the revision it loaded.
	revA, err := f.db.UpdateScratchpad(f.ctx, pad.ScratchpadID, "Rev pad", doc("from A"), &base)
	if err != nil {
		t.Fatalf("A's save: %v", err)
	}
	if revA != base+1 {
		t.Errorf("revision after A = %d, want %d", revA, base+1)
	}
	// Editor B, still on the old revision, is refused.
	if _, err := f.db.UpdateScratchpad(f.ctx, pad.ScratchpadID, "Rev pad", doc("from B"), &base); !errors.Is(err, ErrScratchpadChanged) {
		t.Fatalf("B's stale save: %v, want ErrScratchpadChanged", err)
	}
	got, _ := f.db.GetScratchpad(f.ctx, pad.ScratchpadID)
	if !strings.Contains(string(got.Doc), "from A") {
		t.Errorf("B's refused save changed the doc: %s", got.Doc)
	}
	// A keeps saving on its new revision.
	if _, err := f.db.UpdateScratchpad(f.ctx, pad.ScratchpadID, "Rev pad", doc("A again"), &revA); err != nil {
		t.Fatalf("A's next save: %v", err)
	}
	// No base: an unconditional write (old clients).
	if _, err := f.db.UpdateScratchpad(f.ctx, pad.ScratchpadID, "Rev pad", doc("blind"), nil); err != nil {
		t.Fatalf("unconditional save: %v", err)
	}
}
