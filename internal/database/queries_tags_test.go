package database

// AREA 2 §2.4 "Tags, users/access" — rows #47–#56 (the reorder rows went
// with the note-reorder API, removed 2026-11-30).

import (
	"testing"
)

// #47: tags are namespaced per user — the same name is a distinct row per
// owner, and re-resolving returns the same row. (Note: GetOrCreateTag has no
// ON CONFLICT — a concurrent create of the same (user, name) hits the
// uq_tag_name_user unique index and errors rather than retrying. Documented
// here; not simulated.)
func TestGetOrCreateTag_PerUserNamespace(t *testing.T) {
	f := newITFixture(t)
	other := f.newUser(t)

	mine, err := f.db.GetOrCreateTag(f.ctx, "idea", f.username)
	if err != nil {
		t.Fatalf("create mine: %v", err)
	}
	theirs, err := f.db.GetOrCreateTag(f.ctx, "idea", other)
	if err != nil {
		t.Fatalf("create theirs: %v", err)
	}
	if mine.TagID == theirs.TagID {
		t.Errorf("same tag row shared across users: %d", mine.TagID)
	}
	if mine.UserID != f.username || theirs.UserID != other {
		t.Errorf("owners = (%s, %s)", mine.UserID, theirs.UserID)
	}

	again, err := f.db.GetOrCreateTag(f.ctx, "idea", f.username)
	if err != nil {
		t.Fatalf("re-get: %v", err)
	}
	if again.TagID != mine.TagID {
		t.Errorf("re-get minted a new row: %d → %d", mine.TagID, again.TagID)
	}
}

// #48: double-add is a no-op (idempotent), and creates the tag if missing.
func TestAddTagToNote_Idempotent(t *testing.T) {
	f := newITFixture(t)
	_, sids := f.makeDoneMigration(t, "c48", "A sentence.")
	note := f.createNote(t, sids[0], "tagged")

	if err := f.db.AddTagToNote(f.ctx, note.NoteID, "twice", f.username); err != nil {
		t.Fatalf("add 1: %v", err)
	}
	if err := f.db.AddTagToNote(f.ctx, note.NoteID, "twice", f.username); err != nil {
		t.Fatalf("add 2: %v", err)
	}
	tags, err := f.db.GetTagsForNote(f.ctx, note.NoteID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if len(tags) != 1 || tags[0].TagName != "twice" {
		t.Errorf("tags = %+v, want exactly one 'twice'", tags)
	}
}

// #49: removing a tag that isn't on the note errors.
func TestRemoveTagFromNote_MissingErrors(t *testing.T) {
	f := newITFixture(t)
	_, sids := f.makeDoneMigration(t, "c49", "A sentence.")
	note := f.createNote(t, sids[0], "tagged")

	if err := f.db.AddTagToNote(f.ctx, note.NoteID, "present", f.username); err != nil {
		t.Fatalf("add: %v", err)
	}
	tags, _ := f.db.GetTagsForNote(f.ctx, note.NoteID)
	if len(tags) != 1 {
		t.Fatalf("setup: %+v", tags)
	}
	if err := f.db.RemoveTagFromNote(f.ctx, note.NoteID, tags[0].TagID); err != nil {
		t.Fatalf("remove: %v", err)
	}
	err := f.db.RemoveTagFromNote(f.ctx, note.NoteID, tags[0].TagID)
	if err == nil {
		t.Fatal("second remove must error")
	}
	if err.Error() != "tag not found on note" {
		t.Errorf("error = %q", err)
	}
}

// #50: counts exclude deleted notes but INCLUDE completed ones (pinning the
// current, surprising behavior), ranked most-common first.
func TestListTagCounts_DeletedExcluded_CompletedIncluded(t *testing.T) {
	f := newITFixture(t)
	_, sids := f.makeDoneMigration(t, "c50", "A sentence.")

	active1 := f.createNote(t, sids[0], "a1")
	active2 := f.createNote(t, sids[0], "a2")
	completed := f.createNote(t, sids[0], "done")
	deleted := f.createNote(t, sids[0], "gone")

	for _, n := range []int{active1.NoteID, active2.NoteID} {
		if err := f.db.AddTagToNote(f.ctx, n, "common", f.username); err != nil {
			t.Fatalf("tag: %v", err)
		}
	}
	if err := f.db.AddTagToNote(f.ctx, completed.NoteID, "kept", f.username); err != nil {
		t.Fatalf("tag completed: %v", err)
	}
	if err := f.db.AddTagToNote(f.ctx, deleted.NoteID, "dropped", f.username); err != nil {
		t.Fatalf("tag deleted: %v", err)
	}
	if err := f.db.CompleteNote(f.ctx, completed.NoteID); err != nil {
		t.Fatalf("complete: %v", err)
	}
	if err := f.db.SoftDeleteNote(f.ctx, deleted.NoteID); err != nil {
		t.Fatalf("delete: %v", err)
	}

	counts, err := f.db.ListTagCounts(f.ctx, f.username)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	got := map[string]int{}
	for _, c := range counts {
		got[c.TagName] = c.Count
	}
	if got["common"] != 2 {
		t.Errorf("common = %d, want 2", got["common"])
	}
	if got["kept"] != 1 {
		t.Errorf("completed note's tag must still count (current behavior), got %d", got["kept"])
	}
	if _, ok := got["dropped"]; ok {
		t.Error("deleted note's tag must not count")
	}
	if len(counts) > 0 && counts[0].TagName != "common" {
		t.Errorf("ranked order broken: first = %+v", counts[0])
	}
}

// #51: tags come back in name order.
func TestGetTagsForNote_NameOrder(t *testing.T) {
	f := newITFixture(t)
	_, sids := f.makeDoneMigration(t, "c51", "A sentence.")
	note := f.createNote(t, sids[0], "tagged")

	for _, name := range []string{"zebra", "apple", "mango"} {
		if err := f.db.AddTagToNote(f.ctx, note.NoteID, name, f.username); err != nil {
			t.Fatalf("add %s: %v", name, err)
		}
	}
	tags, err := f.db.GetTagsForNote(f.ctx, note.NoteID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if len(tags) != 3 || tags[0].TagName != "apple" || tags[1].TagName != "mango" || tags[2].TagName != "zebra" {
		t.Errorf("tags = %+v, want [apple mango zebra]", tags)
	}
}

// #53: (nil, nil) on a missing user.
func TestGetUserByUsername_NilOnMissing(t *testing.T) {
	f := newITFixture(t)

	u, err := f.db.GetUserByUsername(f.ctx, "no-such-user-ever")
	if err != nil {
		t.Fatalf("err = %v, want nil", err)
	}
	if u != nil {
		t.Errorf("u = %+v, want nil", u)
	}

	u, err = f.db.GetUserByUsername(f.ctx, f.username)
	if err != nil {
		t.Fatalf("fixture user: %v", err)
	}
	if u == nil || u.Username != f.username || u.Role != "author" {
		t.Errorf("u = %+v", u)
	}
}

// #54: access list is name-ordered; HasManuscriptAccess is an EXISTS check.
func TestGetHasManuscriptAccess(t *testing.T) {
	f := newITFixture(t)

	for _, name := range []string{"zz-test-ms", "aa-test-ms"} {
		if _, err := f.pool.Exec(f.ctx, `
			INSERT INTO manuscript_access (username, manuscript_name) VALUES ($1, $2)
		`, f.username, name); err != nil {
			t.Fatalf("grant %s: %v", name, err)
		}
	}

	access, err := f.db.GetManuscriptAccessForUser(f.ctx, f.username)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(access) != 2 || access[0].ManuscriptName != "aa-test-ms" || access[1].ManuscriptName != "zz-test-ms" {
		t.Errorf("access = %+v, want name order [aa-test-ms zz-test-ms]", access)
	}

	has, err := f.db.HasManuscriptAccess(f.ctx, f.username, "aa-test-ms")
	if err != nil || !has {
		t.Errorf("granted access = (%v, %v), want (true, nil)", has, err)
	}
	has, err = f.db.HasManuscriptAccess(f.ctx, f.username, "never-granted")
	if err != nil || has {
		t.Errorf("ungranted access = (%v, %v), want (false, nil)", has, err)
	}
}

// #56: the 0 sentinel that drives 404s.
func TestGetMigrationIDForSentence_ZeroOnMissing(t *testing.T) {
	f := newITFixture(t)
	migID, sids := f.makeDoneMigration(t, "c56", "A sentence.")

	got, err := f.db.GetMigrationIDForSentence(f.ctx, sids[0])
	if err != nil {
		t.Fatalf("existing: %v", err)
	}
	if got != migID {
		t.Errorf("migration id = %d, want %d", got, migID)
	}

	got, err = f.db.GetMigrationIDForSentence(f.ctx, "no-such-sentence")
	if err != nil {
		t.Fatalf("missing: %v", err)
	}
	if got != 0 {
		t.Errorf("missing sentence = %d, want 0", got)
	}
}
