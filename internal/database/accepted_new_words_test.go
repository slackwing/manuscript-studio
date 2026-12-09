package database

import "testing"

// NEW ACCEPTED: words added by the edits accepted RIGHT NOW — on the
// current version, not yet committed. Older versions, pending and
// rejected ones don't count; pushed-but-unmerged ones do.
func TestAcceptedNewWords_CurrentUncommittedOnly(t *testing.T) {
	f := newITFixture(t)
	_, s1 := f.makeDoneMigration(t, "anw-c1", "The cat sat.", "It was late.", "Leave me be.", "Go now.")
	_, s2 := f.makeDoneMigration(t, "anw-c2", "The cat sat.", "It was late.", "Leave me be.", "Go now.")
	accepted, rejected := "accepted", "rejected"
	put := func(sid, text string, status *string) {
		t.Helper()
		if _, err := f.db.UpsertSuggestion(f.ctx, sid, f.username, text); err != nil {
			t.Fatal(err)
		}
		if status != nil {
			if _, err := f.db.SetSuggestionReview(f.ctx, sid, f.username, status, f.username); err != nil {
				t.Fatal(err)
			}
		}
	}
	put(s1[0], "The cat sat on the mat today.", &accepted) // older version: no
	put(s2[0], "The cat sat on the mat.", &accepted)       // current: +3
	put(s2[1], "Late, it was, truly.", &accepted)          // current, a reorder +1
	put(s2[2], "Leave me alone, please.", nil)             // pending: no
	put(s2[3], "Go now, quickly, everyone.", &rejected)    // rejected: no
	got, err := f.db.AcceptedNewWords(f.ctx, f.manuscriptID)
	if err != nil {
		t.Fatal(err)
	}
	if got != 4 {
		t.Errorf("AcceptedNewWords = %d, want 4 (3 + 1)", got)
	}
	// Pushed to the suggestions branch, an edit still counts: it isn't in
	// the manuscript until that commit migrates (2026-12-09 — every push
	// zeroed NEW ACCEPTED while the branch sat unmerged).
	if _, err := f.pool.Exec(f.ctx, `UPDATE suggested_change SET pushed_in_commit = 'abc123' WHERE sentence_id = $1`, s2[0]); err != nil {
		t.Fatal(err)
	}
	if got, _ := f.db.AcceptedNewWords(f.ctx, f.manuscriptID); got != 4 {
		t.Errorf("after pushing one: %d, want 4 (pushed is not committed)", got)
	}
	// The next version is what resets it.
	f.makeDoneMigration(t, "anw-c3", "The cat sat on the mat.", "Late, it was, truly.", "Leave me be.", "Go now.")
	if got, _ := f.db.AcceptedNewWords(f.ctx, f.manuscriptID); got != 0 {
		t.Errorf("after the next version: %d, want 0", got)
	}
}
