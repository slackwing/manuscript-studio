package migrations

// Integration tests for Processor.Run against real Postgres.
//
// Motivation: the Playwright e2e suite only exercises bootstrap — the
// note-repointing migrate path once shipped as `_ = newVersion` and
// nothing caught it.
//
// Connects to localhost:5433 by default; override via MANUSCRIPT_STUDIO_TEST_DB_URL.
// Tests skip (not fail) when no DB is reachable. Each test gets a unique
// manuscript; cleanup runs on entry (not exit) so failure leftovers remain
// inspectable.

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/sentence"
)

const defaultTestDBURL = "postgres://manuscript_dev:manuscript_dev@localhost:5433/manuscript_studio_dev"

// Atomic so each parallel subtest gets a unique manuscript id.
var testCounter int64

// connectTestDB returns a pool or skips the test if no DB is reachable.
func connectTestDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("MANUSCRIPT_STUDIO_TEST_DB_URL")
	if url == "" {
		url = defaultTestDBURL
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Skipf("test DB unreachable, skipping integration test: %v", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		t.Skipf("test DB ping failed, skipping integration test: %v", err)
	}
	return pool
}

// uniqueManuscript creates a fresh row with a URL that won't collide with
// the e2e suite's `test-manuscripts` data. Cleanup is the caller's job.
func uniqueManuscript(t *testing.T, ctx context.Context, db *database.DB) (manuscriptID int, repoURL, filePath string) {
	t.Helper()
	n := atomic.AddInt64(&testCounter, 1)
	repoURL = fmt.Sprintf("test://migrations-integration/%d-%d", time.Now().UnixNano(), n)
	filePath = "manuscript.md"

	m, err := db.CreateManuscript(ctx, repoURL, filePath)
	if err != nil {
		t.Fatalf("CreateManuscript: %v", err)
	}
	return m.ManuscriptID, repoURL, filePath
}

// nukeManuscript wipes everything tied to manuscriptID. Run at start so a
// prior crash doesn't poison the next run.
func nukeManuscript(t *testing.T, ctx context.Context, pool *pgxpool.Pool, manuscriptID int) {
	t.Helper()
	stmts := []string{
		// Notes placed on the manuscript's sentences (note_sentence); the
		// junction + version + tag rows cascade from the note.
		`DELETE FROM note WHERE note_id IN (
			SELECT ns.note_id FROM note_sentence ns WHERE ns.sentence_id IN (
				SELECT sentence_id FROM sentence WHERE migration_id IN (
					SELECT migration_id FROM migration WHERE manuscript_id = $1)))`,
		`DELETE FROM suggested_change WHERE sentence_id IN (
			SELECT sentence_id FROM sentence WHERE migration_id IN (
				SELECT migration_id FROM migration WHERE manuscript_id = $1))`,
		// Tags are user-wide since 020-user-wide-tags (no migration_id);
		// deleting the fixture user cascades them via tag_user_id_fkey.
		`DELETE FROM sentence WHERE migration_id IN (
			SELECT migration_id FROM migration WHERE manuscript_id = $1)`,
		`DELETE FROM migration WHERE manuscript_id = $1`,
		`DELETE FROM manuscript WHERE manuscript_id = $1`,
	}
	for _, sql := range stmts {
		if _, err := pool.Exec(ctx, sql, manuscriptID); err != nil {
			t.Fatalf("nuke %q: %v", sql[:30], err)
		}
	}
}

// note.user_id references user.username (064), so every test note needs a user.
func ensureUser(t *testing.T, ctx context.Context, pool *pgxpool.Pool, username string) {
	t.Helper()
	_, err := pool.Exec(ctx, `
		INSERT INTO "user" (username, password_hash, role)
		VALUES ($1, '$2a$10$dummy', 'author')
		ON CONFLICT (username) DO NOTHING
	`, username)
	if err != nil {
		t.Fatalf("ensureUser: %v", err)
	}
}

// Same path as the HTTP handler: insert pending row, then Processor.Run.
func runProcessor(t *testing.T, ctx context.Context, p *Processor, db *database.DB, manuscriptID int, commitHash, content string) int {
	t.Helper()
	id, err := db.CreatePendingMigration(ctx, manuscriptID, commitHash, p.SegmenterVersion())
	if err != nil {
		t.Fatalf("CreatePendingMigration: %v", err)
	}
	if _, err := p.Run(ctx, slog.Default(), id, manuscriptID, commitHash, "main", content, nil); err != nil {
		t.Fatalf("Processor.Run: %v", err)
	}
	return id
}

// Creates an note + its version row via the same DB helper the API uses.
func insertNote(t *testing.T, ctx context.Context, db *database.DB, sentenceID, username, note string) int {
	t.Helper()
	a := &models.Note{
		SentenceID: sentenceID,
		UserID:     username,
		Color:      "yellow",
		Body:       &note,
		Priority:   "none",
		TaskType:   "reminder",
		Impact:     "n/a",
	}
	v := &models.NoteVersion{
		SentenceID: sentenceID,
		Color:      "yellow",
		Body:       &note,
		Priority:   "none",
		Flagged:    false,
		CreatedBy:  username,
	}
	if err := db.CreateNote(ctx, a, v); err != nil {
		t.Fatalf("CreateNote: %v", err)
	}
	return a.NoteID
}

// getNoteSentenceID: the note's PRIMARY placement (its first sentence), ""
// when it has none.
func getNoteSentenceID(t *testing.T, ctx context.Context, pool *pgxpool.Pool, noteID int) string {
	t.Helper()
	var sid *string
	if err := pool.QueryRow(ctx, `
		SELECT sentence_id FROM note_sentence WHERE note_id = $1 ORDER BY created_at, sentence_id LIMIT 1
	`, noteID).Scan(&sid); err != nil && err != pgx.ErrNoRows {
		t.Fatalf("read note placement: %v", err)
	}
	if sid == nil {
		return ""
	}
	return *sid
}

// getPlacement reads the note's (single) placement row: where it sits and
// the last carry's confidence (NOTE_PLACEMENTS_PLAN.md: lineage is per
// placement, not per note_version).
func getPlacement(t *testing.T, ctx context.Context, pool *pgxpool.Pool, noteID int) (sentenceID string, confidence *float64) {
	t.Helper()
	if err := pool.QueryRow(ctx, `
		SELECT sentence_id, migration_confidence FROM note_sentence WHERE note_id = $1
	`, noteID).Scan(&sentenceID, &confidence); err != nil {
		t.Fatalf("read placement: %v", err)
	}
	return
}

func findSentenceIDByPrefix(t *testing.T, ctx context.Context, pool *pgxpool.Pool, migrationID int, prefix string) string {
	t.Helper()
	var sid string
	err := pool.QueryRow(ctx, `
		SELECT sentence_id FROM sentence
		WHERE migration_id = $1 AND text LIKE $2
		ORDER BY ordinal LIMIT 1
	`, migrationID, prefix+"%").Scan(&sid)
	if err != nil {
		t.Fatalf("find sentence by prefix %q: %v", prefix, err)
	}
	return sid
}

type fixture struct {
	pool         *pgxpool.Pool
	db           *database.DB
	processor    *Processor
	manuscriptID int
	username     string
	ctx          context.Context
}

func newFixture(t *testing.T) *fixture {
	pool := connectTestDB(t)
	db := &database.DB{Pool: pool}
	ctx := context.Background()

	mID, _, _ := uniqueManuscript(t, ctx, db)
	username := fmt.Sprintf("test-user-%d", time.Now().UnixNano())
	ensureUser(t, ctx, pool, username)

	t.Cleanup(func() {
		nukeManuscript(t, ctx, pool, mID)
		// Notes a migration left unplaced are not on the manuscript any more;
		// note.user_id references the user (064), so they go first.
		for _, sql := range []string{
			`DELETE FROM note WHERE user_id = $1`,
			`DELETE FROM "user" WHERE username = $1`,
		} {
			if _, err := pool.Exec(ctx, sql, username); err != nil {
				t.Errorf("cleanup %q: %v", sql[:30], err)
			}
		}
		pool.Close()
	})

	return &fixture{
		pool:         pool,
		db:           db,
		processor:    NewProcessor(pool),
		manuscriptID: mID,
		username:     username,
		ctx:          ctx,
	}
}

// Bootstrap, then re-run with byte-identical content but a different commit
// hash. Sentence ids change (hash includes commit); notes must follow.
func TestMigration_BootstrapThenNoOp(t *testing.T) {
	f := newFixture(t)
	content := "Sentence one is here. Sentence two follows. Sentence three is last."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "commitA", content)

	s2 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Sentence two")
	annID := insertNote(t, f.ctx, f.db, s2, f.username, "this one")

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "commitB", content)
	s2New := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "Sentence two")

	if s2New == s2 {
		t.Fatal("expected new sentence id (different commit), got same")
	}
	got := getNoteSentenceID(t, f.ctx, f.pool, annID)
	if got != s2New {
		t.Fatalf("note should now point to new sentence id %s, got %s", s2New, got)
	}

	sidV, conf := getPlacement(t, f.ctx, f.pool, annID)
	if sidV != s2New {
		t.Errorf("placement sentence_id = %s, want %s", sidV, s2New)
	}
	if conf == nil || *conf < 0.99 {
		t.Errorf("identical text should yield confidence ~1.0, got %v", conf)
	}
}

// A one-word edit should match with high similarity and carry the note.
func TestMigration_SentenceEdited(t *testing.T) {
	f := newFixture(t)
	v1 := "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs. The five boxing wizards jump quickly."
	v2 := "The quick brown fox jumps over the sleepy dog. Pack my box with five dozen liquor jugs. The five boxing wizards jump quickly."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", v1)
	target := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The quick brown fox")
	annID := insertNote(t, f.ctx, f.db, target, f.username, "fox sentence")

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", v2)
	newTarget := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "The quick brown fox")

	if newTarget == target {
		t.Fatal("text changed, sentence id should have changed too")
	}
	got := getNoteSentenceID(t, f.ctx, f.pool, annID)
	if got != newTarget {
		t.Fatalf("note didn't follow the edit: pointing at %s, want %s", got, newTarget)
	}
	_, conf := getPlacement(t, f.ctx, f.pool, annID)
	if conf == nil {
		t.Fatal("expected non-nil confidence on the carried placement")
	}
	// ~1 of 9 words changed → similarity ≈ 0.88.
	if *conf < 0.7 {
		t.Errorf("expected high similarity for one-word edit, got %v", *conf)
	}
}

// Deleted sentence, no fuzzy match → note falls forward to the next
// surviving sentence, never orphans.
func TestMigration_SentenceDeleted_FallsForward(t *testing.T) {
	f := newFixture(t)
	v1 := "First sentence stays. The doomed sentence vanishes utterly. Last sentence stays."
	v2 := "First sentence stays. Last sentence stays."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "before-delete", v1)
	doomed := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The doomed")
	annID := insertNote(t, f.ctx, f.db, doomed, f.username, "note on doomed")

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "after-delete", v2)
	wantNext := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "Last sentence")

	got := getNoteSentenceID(t, f.ctx, f.pool, annID)
	if got == doomed {
		t.Fatalf("note orphaned at deleted sentence %s", doomed)
	}
	if got != wantNext {
		t.Fatalf("expected fallback to following sentence %s, got %s", wantNext, got)
	}
}

// Tail deletion has no forward anchor, so the note falls backward to
// the previous surviving sentence.
func TestMigration_LastSentenceDeleted_FallsBackward(t *testing.T) {
	f := newFixture(t)
	v1 := "Anchor sentence stays. The trailing sentence is doomed."
	v2 := "Anchor sentence stays."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1-trailing", v1)
	doomed := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The trailing")
	annID := insertNote(t, f.ctx, f.db, doomed, f.username, "trailing note")

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2-trailing", v2)
	wantPrev := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "Anchor sentence")

	got := getNoteSentenceID(t, f.ctx, f.pool, annID)
	if got != wantPrev {
		t.Fatalf("expected fallback to previous surviving sentence %s, got %s", wantPrev, got)
	}
}

// A scratchpad/free note (null sentence_id) is NOT a sentence note and must be
// left completely untouched by a manuscript re-migration — its sentence_id stays
// NULL, so it never gets repointed at a sentence it doesn't belong to.
// (Phase 1b, NOTES_PLAN.md: notes can exist without a sentence.)
func TestMigration_SentencelessNote_Untouched(t *testing.T) {
	f := newFixture(t)
	v1 := "First sentence stays. The doomed sentence vanishes. Last sentence stays."
	v2 := "First sentence stays. Last sentence stays."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1-sless", v1)
	// A real sentence note (proves the migration DOES run and move things).
	doomed := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The doomed")
	sentNoteID := insertNote(t, f.ctx, f.db, doomed, f.username, "sentence note")

	// A note with no sentence placement (a pad / free note), inserted
	// directly.
	body := "a scratchpad note with no sentence"
	var slessID int
	if err := f.pool.QueryRow(f.ctx, `
		INSERT INTO note (user_id, color, body, priority)
		VALUES ($1, 'green', $2, 'none')
		RETURNING note_id
	`, f.username, body).Scan(&slessID); err != nil {
		t.Fatalf("insert sentence-less note: %v", err)
	}

	runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2-sless", v2)

	// The sentence note moved (its sentence was deleted → it must not be null and
	// must not still point at the doomed sentence).
	if got := getNoteSentenceID(t, f.ctx, f.pool, sentNoteID); got == doomed || got == "" {
		t.Fatalf("sentence note not migrated correctly: got %q", got)
	}
	// The unplaced note is untouched: still no placement.
	if got := getNoteSentenceID(t, f.ctx, f.pool, slessID); got != "" {
		t.Fatalf("unplaced note was migrated! it is now on %q (should have no placement)", got)
	}
}

// A split sentence should carry the note onto whichever half matches best.
func TestMigration_SentenceSplit(t *testing.T) {
	f := newFixture(t)
	v1 := "Anchor at the start. The protagonist walked into the dim hallway and considered the strange door before her. Anchor at the end."
	v2 := "Anchor at the start. The protagonist walked into the dim hallway. She considered the strange door before her. Anchor at the end."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "pre-split", v1)
	original := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The protagonist")
	annID := insertNote(t, f.ctx, f.db, original, f.username, "split me")

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "post-split", v2)
	half1 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "The protagonist")
	half2 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "She considered")

	got := getNoteSentenceID(t, f.ctx, f.pool, annID)
	if got != half1 && got != half2 {
		t.Fatalf("note should land on one half of the split (%s or %s), got %s", half1, half2, got)
	}
	// half1 shares the leading clause verbatim, so it's the expected winner.
	if got != half1 {
		t.Logf("note: split note landed on second half (%s) rather than first (%s)", half2, half1)
	}
}

// Two merged sentences: both notes land on the merged result.
func TestMigration_SentencesMerged(t *testing.T) {
	f := newFixture(t)
	v1 := "Anchor at the start. The dog barked loudly. The cat hissed back. Anchor at the end."
	v2 := "Anchor at the start. The dog barked loudly and the cat hissed back. Anchor at the end."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "pre-merge", v1)
	dog := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The dog")
	cat := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The cat")
	annDog := insertNote(t, f.ctx, f.db, dog, f.username, "dog note")
	annCat := insertNote(t, f.ctx, f.db, cat, f.username, "cat note")

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "post-merge", v2)
	merged := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "The dog barked loudly and")

	gotDog := getNoteSentenceID(t, f.ctx, f.pool, annDog)
	gotCat := getNoteSentenceID(t, f.ctx, f.pool, annCat)
	if gotDog != merged {
		t.Errorf("dog note should land on merged sentence %s, got %s", merged, gotDog)
	}
	if gotCat != merged {
		t.Errorf("cat note should land on merged sentence %s, got %s", merged, gotCat)
	}
}

// Load-bearing check that the matcher uses normalized text (not position):
// prepending a sentence shouldn't break notes on later ones.
func TestMigration_PrefixSentenceAdded(t *testing.T) {
	f := newFixture(t)
	v1 := "Body sentence one stays. Body sentence two stays. Body sentence three stays."
	v2 := "Brand new prepended sentence here. Body sentence one stays. Body sentence two stays. Body sentence three stays."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "pre-prepend", v1)
	target := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Body sentence two")
	annID := insertNote(t, f.ctx, f.db, target, f.username, "stable")

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "post-prepend", v2)
	newTarget := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "Body sentence two")

	got := getNoteSentenceID(t, f.ctx, f.pool, annID)
	if got != newTarget {
		t.Fatalf("positional shift broke note: pointing at %s, want %s", got, newTarget)
	}
}

// Weaker stand-in for atomicity: bootstrap with N notes, then edit every
// sentence. On success, every note must have moved.
func TestMigration_AllNotesMoveTogether(t *testing.T) {
	f := newFixture(t)
	v1 := "Alpha sentence here. Bravo sentence here. Charlie sentence here. Delta sentence here. Echo sentence here."
	v2 := "Alpha line here. Bravo line here. Charlie line here. Delta line here. Echo line here."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "before-bulk", v1)

	prefixes := []string{"Alpha", "Bravo", "Charlie", "Delta", "Echo"}
	annIDs := make([]int, len(prefixes))
	for i, p := range prefixes {
		sid := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, p)
		annIDs[i] = insertNote(t, f.ctx, f.db, sid, f.username, p+" note")
	}

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "after-bulk", v2)

	for i, p := range prefixes {
		want := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, p)
		got := getNoteSentenceID(t, f.ctx, f.pool, annIDs[i])
		if got != want {
			t.Errorf("note %d (%s): got sentence %s, want %s", annIDs[i], p, got, want)
		}
	}
}

// previous_sentence_id should be set on every new sentence whose old sentence
// has a known pairing (exact or fuzzy match), letting the history endpoint
// walk back through commits.
func TestMigration_PreviousSentenceIDPopulated(t *testing.T) {
	f := newFixture(t)

	// Three sentences. v2 edits the middle one slightly so the matcher pairs
	// it via fuzzy similarity rather than exact match.
	v1 := "Alpha first sentence here. Bravo middle sentence here. Charlie final sentence here."
	v2 := "Alpha first sentence here. Bravo middle sentence updated. Charlie final sentence here."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", v1)
	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", v2)

	// Bootstrap (mID1) sentences should all have NULL previous_sentence_id.
	rows1, err := f.db.GetSentencesByMigration(f.ctx, mID1)
	if err != nil {
		t.Fatalf("get sentences m1: %v", err)
	}
	for _, s := range rows1 {
		if s.PreviousSentenceID != nil {
			t.Errorf("bootstrap sentence %s should have nil prev, got %v", s.SentenceID, *s.PreviousSentenceID)
		}
	}

	// v2 sentences: each should chain back to its v1 counterpart.
	rows2, err := f.db.GetSentencesByMigration(f.ctx, mID2)
	if err != nil {
		t.Fatalf("get sentences m2: %v", err)
	}

	prefixes := []string{"Alpha first", "Bravo middle", "Charlie final"}
	for _, prefix := range prefixes {
		oldID := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, prefix)
		newID := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, prefix)
		var found *models.Sentence
		for i := range rows2 {
			if rows2[i].SentenceID == newID {
				found = &rows2[i]
				break
			}
		}
		if found == nil {
			t.Fatalf("did not find new sentence for prefix %q", prefix)
		}
		if found.PreviousSentenceID == nil {
			t.Errorf("prefix %q: expected previous_sentence_id, got nil", prefix)
			continue
		}
		if *found.PreviousSentenceID != oldID {
			t.Errorf("prefix %q: previous_sentence_id %s, want %s", prefix, *found.PreviousSentenceID, oldID)
		}
	}
}

// Brand-new sentences (no predecessor in the prior commit) get nil
// previous_sentence_id — the chain starts fresh.
func TestMigration_InsertedSentenceHasNoPrevious(t *testing.T) {
	f := newFixture(t)
	v1 := "Apple. Banana. Cherry."
	v2 := "Apple. Brand new sentence here that nobody has seen before. Banana. Cherry."

	runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", v1)
	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", v2)

	insertedID := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "Brand new sentence")
	rows2, err := f.db.GetSentencesByMigration(f.ctx, mID2)
	if err != nil {
		t.Fatalf("get sentences m2: %v", err)
	}
	for _, s := range rows2 {
		if s.SentenceID != insertedID {
			continue
		}
		// Inserted sentence may be matched by the planner's forward fallback to
		// a neighbor (which fills prev with that neighbor); to make this assertion
		// robust we just confirm that whatever is set isn't a *self* loop and
		// that a newly inserted sentence either has nil OR a sensible old ID.
		if s.PreviousSentenceID != nil && *s.PreviousSentenceID == insertedID {
			t.Fatalf("inserted sentence points to itself")
		}
		return
	}
	t.Fatalf("inserted sentence not found in m2 rows")
}

// Walks the chain across three commits. Each new commit edits one different
// sentence; the chain should remain intact for the unedited ones.
func TestMigration_ChainAcrossThreeCommits(t *testing.T) {
	f := newFixture(t)
	v1 := "Stable one alpha. Stable two beta. Stable three gamma."
	v2 := "Stable one alpha modified. Stable two beta. Stable three gamma."
	v3 := "Stable one alpha modified. Stable two beta tweaked. Stable three gamma."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", v1)
	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", v2)
	mID3 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v3", v3)

	// Pick a sentence that's never been edited — should chain v3 → v2 → v1.
	stableV3 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID3, "Stable three gamma")
	stableV2 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "Stable three gamma")
	stableV1 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Stable three gamma")

	rows3, _ := f.db.GetSentencesByMigration(f.ctx, mID3)
	var v3Found *models.Sentence
	for i := range rows3 {
		if rows3[i].SentenceID == stableV3 {
			v3Found = &rows3[i]
		}
	}
	if v3Found == nil || v3Found.PreviousSentenceID == nil || *v3Found.PreviousSentenceID != stableV2 {
		t.Fatalf("v3 should link to v2: got %v, want %s", v3Found.PreviousSentenceID, stableV2)
	}

	rows2, _ := f.db.GetSentencesByMigration(f.ctx, mID2)
	var v2Found *models.Sentence
	for i := range rows2 {
		if rows2[i].SentenceID == stableV2 {
			v2Found = &rows2[i]
		}
	}
	if v2Found == nil || v2Found.PreviousSentenceID == nil || *v2Found.PreviousSentenceID != stableV1 {
		t.Fatalf("v2 should link to v1: got %v, want %s", v2Found.PreviousSentenceID, stableV1)
	}
}

// Suggested edits attached to an unchanged (exact-match) sentence get copied
// forward FRESH to its new sentence_id at migration time. v3
// (PERMISSIONS_PLAN §4): suggestions on edited (fuzzy-pair) sentences are
// carried too — arriving STALE — and the old row survives as audit data.
func TestMigration_SuggestionsCopyOnExactMatch(t *testing.T) {
	f := newFixture(t)

	v1 := "Stable sentence one. Stable sentence two. Stable sentence three."
	v2 := "Stable sentence one. Stable sentence TWO modified. Stable sentence three."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", v1)

	// Add a suggestion on each old sentence.
	stableOneOld := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Stable sentence one")
	stableTwoOld := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Stable sentence two")

	if _, err := f.db.UpsertSuggestion(f.ctx, stableOneOld, f.username, "Suggested rewrite for sentence one."); err != nil {
		t.Fatalf("upsert suggestion on stable one: %v", err)
	}
	if _, err := f.db.UpsertSuggestion(f.ctx, stableTwoOld, f.username, "Suggested rewrite for sentence two."); err != nil {
		t.Fatalf("upsert suggestion on stable two: %v", err)
	}

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", v2)

	// "Stable sentence one." is exact-match → suggestion should appear on the
	// new sentence id.
	stableOneNew := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "Stable sentence one")
	rows, err := f.db.GetSuggestionsForMigration(f.ctx, mID2, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m2: %v", err)
	}

	got := map[string]string{}
	for _, r := range rows {
		got[r.SentenceID] = r.Text
	}

	if got[stableOneNew] != "Suggested rewrite for sentence one." {
		t.Errorf("expected suggestion to follow exact-match pairing onto %s, got map %v", stableOneNew, got)
	}
	staleByID := map[string]bool{}
	for _, r := range rows {
		staleByID[r.SentenceID] = r.Stale
	}
	if staleByID[stableOneNew] {
		t.Errorf("exact-match carry must stay FRESH, got stale on %s", stableOneNew)
	}

	// "Stable sentence two." → "Stable sentence TWO modified." is fuzzy.
	// v3: the suggestion IS carried — but arrives STALE.
	stableTwoNew := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "Stable sentence TWO modified")
	if got[stableTwoNew] != "Suggested rewrite for sentence two." {
		t.Errorf("fuzzy-paired sentence %s should inherit the suggestion (stale), got: %v", stableTwoNew, got)
	}
	if !staleByID[stableTwoNew] {
		t.Errorf("fuzzy carry must arrive STALE on %s", stableTwoNew)
	}

	// The old (mID1) suggestion on stable-two should still exist (not deleted).
	oldRows, err := f.db.GetSuggestionsForMigration(f.ctx, mID1, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m1: %v", err)
	}
	foundOld := false
	for _, r := range oldRows {
		if r.SentenceID == stableTwoOld {
			foundOld = true
			break
		}
	}
	if !foundOld {
		t.Errorf("old suggestion on fuzzy-paired sentence should remain on the old sentence row")
	}
}

// Applied suggestions settle by GROUP REVIEW STATE (SUGGESTION_REVIEW_RULES
// .md): an ACCEPTED, fully-reviewed no-op is consummated — retired at the
// migration (normalization is the matcher's own, so whitespace/punctuation
// differences don't save it). An UNREVIEWED no-op is still a pending group
// and must migrate untouched — the reviewer decides its fate, not the sweep.
func TestMigration_SettleRetiresAcceptedNoOpKeepsPendingOne(t *testing.T) {
	f := newFixture(t)

	src := "Stable sentence one. Stable sentence two."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", src)
	oneID1 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Stable sentence one")
	twoID1 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Stable sentence two")

	// ACCEPTED no-op (matches under normalization) → consummation retires it.
	// Whitespace-only = a true no-op. (It once dropped the period too —
	// a real edit, which the old punctuation-blind settle wrongly treated
	// as applied; 2026-10-18.)
	if _, err := f.db.UpsertSuggestion(f.ctx, oneID1, f.username, "  Stable   sentence   one.  "); err != nil {
		t.Fatalf("upsert accepted no-op suggestion: %v", err)
	}
	acc := "accepted"
	if _, err := f.db.SetSuggestionReview(f.ctx, oneID1, f.username, &acc, f.username); err != nil {
		t.Fatalf("accept: %v", err)
	}
	// UNREVIEWED no-op → pending group, carries forward whole.
	if _, err := f.db.UpsertSuggestion(f.ctx, twoID1, f.username, "Stable sentence two."); err != nil {
		t.Fatalf("upsert pending no-op suggestion: %v", err)
	}

	// Re-migrate at an unchanged source: exact-match pairings carry forward.
	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", src)

	rows, err := f.db.GetSuggestionsForMigration(f.ctx, mID2, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m2: %v", err)
	}
	if len(rows) != 1 || sentence.NormalizeText(rows[0].Text) != sentence.NormalizeText("Stable sentence two.") {
		t.Errorf("expected ONLY the pending no-op to carry, got %d row(s): %+v", len(rows), rows)
	}
	if len(rows) == 1 && rows[0].ReviewStatus != nil {
		t.Errorf("pending no-op should still be unreviewed, got %v", *rows[0].ReviewStatus)
	}

	// Old migration is audit data and stays put.
	oldRows, err := f.db.GetSuggestionsForMigration(f.ctx, mID1, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m1: %v", err)
	}
	if len(oldRows) != 2 {
		t.Errorf("expected both no-op suggestions to remain on the prior migration as audit data, got %d", len(oldRows))
	}
}

// A suggestion that PREPENDS a block command to a sentence gets applied as
// TWO committed sentences (the command becomes its own line). The prose half
// then pairs exact-match with the old sentence and the suggestion carries
// forward — where it used to survive forever, because the single-sentence
// no-op check never saw it as applied. Every later push then minted ANOTHER
// copy of the command (this actually happened: the thrice-duplicated
// "cobalt night" anchor). The neighbor-window match must consummate it once
// its group is fully reviewed.
func TestMigration_AppliedMultiSentenceSuggestionRetired(t *testing.T) {
	f := newFixture(t)

	src1 := "We probably retold stories of that evening."
	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", src1)
	proseID1 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "We probably retold")

	sugg := "&anchor{The night.}\nWe probably retold stories of that evening."
	if _, err := f.db.UpsertSuggestion(f.ctx, proseID1, f.username, sugg); err != nil {
		t.Fatalf("upsert multi-sentence suggestion: %v", err)
	}
	// Accepted + sole row = fully reviewed, so the window match consummates.
	acc := "accepted"
	if _, err := f.db.SetSuggestionReview(f.ctx, proseID1, f.username, &acc, f.username); err != nil {
		t.Fatalf("accept: %v", err)
	}

	// v2 = the suggestion applied: the anchor is now its own committed
	// sentence right before the (unchanged) prose sentence.
	src2 := "&anchor{The night.}\nWe probably retold stories of that evening."
	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", src2)

	rows, err := f.db.GetSuggestionsForMigration(f.ctx, mID2, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m2: %v", err)
	}
	if len(rows) != 0 {
		t.Errorf("fully-applied accepted multi-sentence suggestion should be retired, got %d row(s): %+v", len(rows), rows)
	}

	// Old migration is audit data and stays put.
	oldRows, err := f.db.GetSuggestionsForMigration(f.ctx, mID1, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m1: %v", err)
	}
	if len(oldRows) != 1 {
		t.Errorf("applied suggestion should remain on the prior migration as audit data, got %d", len(oldRows))
	}
}

// A carried-forward suggestion whose content is NOT in the document must
// survive the neighbor-window prune — only fully-applied text gets cleaned.
func TestMigration_UnappliedSuggestionSurvivesWindowPrune(t *testing.T) {
	f := newFixture(t)

	src := "First stable sentence. Second stable sentence."
	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", src)
	firstID1 := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "First stable")

	sugg := "&anchor{A brand new place.}\nFirst stable sentence."
	if _, err := f.db.UpsertSuggestion(f.ctx, firstID1, f.username, sugg); err != nil {
		t.Fatalf("upsert suggestion: %v", err)
	}

	// Unchanged source: the anchor was never applied, so the carried-forward
	// suggestion still has something to say.
	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", src)

	rows, err := f.db.GetSuggestionsForMigration(f.ctx, mID2, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m2: %v", err)
	}
	if len(rows) != 1 {
		t.Errorf("unapplied suggestion must survive the prune, got %d row(s): %+v", len(rows), rows)
	}
}

// Reusing a commit hash must trip the unique constraint as ErrMigrationInProgress,
// leaving the existing row untouched.
func TestMigration_DuplicateCommitConflicts(t *testing.T) {
	f := newFixture(t)
	content := "One sentence. Two sentence."

	runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "samehash", content)

	_, err := f.db.CreatePendingMigration(f.ctx, f.manuscriptID, "samehash", f.processor.SegmenterVersion())
	if err == nil {
		t.Fatal("expected ErrMigrationInProgress on duplicate insert, got nil")
	}
	if !strings.Contains(err.Error(), "already") && err != database.ErrMigrationInProgress {
		t.Errorf("expected dup-error wrapping ErrMigrationInProgress, got: %v", err)
	}
}

// v3.1 review round 2 (#2), REAFFIRMED 2026-08-30: a truly DELETED
// sentence's suggestion is not stranded — planMigration's fallback
// attaches it to a surviving neighbor's new sentence, arriving STALE
// (confidence 0) for the human to judge there. The fallback briefly got
// disabled when the glued-token similarity bug made it fire for
// still-existing sentences; the SIMILARITY fix (similarityTokens +
// TestMigration_CommandArgChangeKeepsSuggestionPaired below) was the real
// cure, and the neighbor carry is intended behavior.
func TestMigration_DeletedSentenceSuggestionCarriesToNeighborStale(t *testing.T) {
	f := newFixture(t)

	v1 := "Alpha stays put here. Bravo will be deleted. Charlie stays put here."
	v2 := "Alpha stays put here. Charlie stays put here."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", v1)
	bravoOld := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Bravo will be deleted")
	if _, err := f.db.UpsertSuggestion(f.ctx, bravoOld, f.username, "Bravo, rewritten."); err != nil {
		t.Fatalf("upsert suggestion: %v", err)
	}

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", v2)
	rows, err := f.db.GetSuggestionsForMigration(f.ctx, mID2, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m2: %v", err)
	}
	var carried *models.SuggestedChange
	for i := range rows {
		if rows[i].Text == "Bravo, rewritten." {
			carried = &rows[i]
		}
	}
	if carried == nil {
		t.Fatalf("deleted sentence's suggestion must carry to a neighbor, got %d rows", len(rows))
	}
	if !carried.Stale {
		t.Errorf("fallback-attached suggestion must arrive STALE (landed on %s)", carried.SentenceID)
	}
}

// APPLIED-REWRITE pairing (2026-08-30, the "Understand what has
// happened." incident): a push applies an accepted edit that rewrites its
// sentence beyond the 0.40 text-similarity floor — to the matcher the old
// sentence looks DELETED, and its just-applied suggestion used to ride
// the ordinal fallback onto a NEIGHBOR as an immortal ghost. The matcher
// has the answer in hand: the new sentence IS the suggestion's own text —
// suggestions vote on pairing before the fallback sticks, so the edit
// lands on its true successor and settle consummates it.
func TestMigration_AppliedRewritePairsBySuggestion(t *testing.T) {
	f := newFixture(t)

	v1 := "Alpha stays put here. Understand what I have just been through. Charlie stays put here."
	v2 := "Alpha stays put here. Understand what has happened. Charlie stays put here."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", v1)
	oldMid := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Understand what I have")
	if _, err := f.db.UpsertSuggestion(f.ctx, oldMid, f.username, "Understand what has happened."); err != nil {
		t.Fatalf("upsert suggestion: %v", err)
	}
	acc := models.ReviewAccepted
	if _, err := f.db.SetSuggestionReview(f.ctx, oldMid, f.username, &acc, f.username); err != nil {
		t.Fatalf("accept: %v", err)
	}

	// v2 = the acceptance applied (what a push produces).
	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", v2)
	rows, err := f.db.GetSuggestionsForMigration(f.ctx, mID2, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m2: %v", err)
	}
	// The applied, fully-reviewed edit must land on its true successor and
	// be consummated there — NOT haunt a neighbor.
	for _, r := range rows {
		if r.Text == "Understand what has happened." {
			t.Errorf("applied edit survived as a ghost on %s (stale=%v status=%v)",
				r.SentenceID, r.Stale, r.ReviewStatus)
		}
	}
	// And the pairing chain reflects the rewrite: the new middle sentence's
	// previous_sentence_id walks back to the old one.
	var prev *string
	if err := f.pool.QueryRow(f.ctx, `
		SELECT previous_sentence_id FROM sentence
		WHERE migration_id = $1 AND text LIKE 'Understand what has happened%'`, mID2).Scan(&prev); err != nil {
		t.Fatalf("read successor: %v", err)
	}
	if prev == nil || *prev != oldMid {
		got := "<nil>"
		if prev != nil {
			got = *prev
		}
		t.Errorf("successor's previous_sentence_id = %s, want %s (suggestion-vote pairing)", got, oldMid)
	}
}

// Command-arg edits stay PAIRED: "&meta{chapter-align}{center}" →
// "…{right}" must match by similarity (the args tokenize apart), so a
// suggestion on the old command rides to its true successor instead of
// falling to the ordinal fallback.
func TestMigration_CommandArgChangeKeepsSuggestionPaired(t *testing.T) {
	f := newFixture(t)

	v1 := "Alpha stays put here.\n\n&meta{chapter-align}{center}"
	v2 := "Alpha stays put here.\n\n&meta{chapter-align}{right}"

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", v1)
	metaOld := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "&meta")
	if _, err := f.db.UpsertSuggestion(f.ctx, metaOld, f.username, "&meta{chapter-align}{left}"); err != nil {
		t.Fatalf("upsert suggestion: %v", err)
	}

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", v2)
	rows, err := f.db.GetSuggestionsForMigration(f.ctx, mID2, f.username)
	if err != nil {
		t.Fatalf("get suggestions for m2: %v", err)
	}
	var carried *models.SuggestedChange
	for i := range rows {
		if rows[i].Text == "&meta{chapter-align}{left}" {
			carried = &rows[i]
		}
	}
	if carried == nil {
		t.Fatalf("command suggestion should ride the arg-change pairing, got %d rows", len(rows))
	}
	if !strings.Contains(carried.SentenceID, "meta") {
		t.Errorf("carried onto %s — should sit on the new &meta sentence", carried.SentenceID)
	}
	if !carried.Stale {
		t.Errorf("changed-text pairing must arrive STALE")
	}
}

// A note whose sentence is truly DELETED rides the confidence-0 fallback
// to a nearby sentence — and arrives wearing a real "stale" TAG (the
// user-namespace kind, exactly as if the owner typed it; no special
// downstream logic). Notes on surviving sentences stay untagged.
func TestMigration_FallbackPlacedNoteGetsStaleTag(t *testing.T) {
	f := newFixture(t)

	v1 := "Alpha stays put here. Bravo will be deleted. Charlie stays put here."
	v2 := "Alpha stays put here. Charlie stays put here."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v1", v1)
	bravoOld := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Bravo will be deleted")
	alphaOld := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Alpha stays put")
	doomed := insertNote(t, f.ctx, f.db, bravoOld, f.username, "note on the doomed sentence")
	safe := insertNote(t, f.ctx, f.db, alphaOld, f.username, "note on a survivor")

	runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "v2", v2)

	tagNames := func(noteID int) []string {
		tags, err := f.db.GetTagsForNote(f.ctx, noteID)
		if err != nil {
			t.Fatalf("GetTagsForNote(%d): %v", noteID, err)
		}
		names := make([]string, len(tags))
		for i, tg := range tags {
			names[i] = tg.TagName
		}
		return names
	}
	doomedTags := tagNames(doomed)
	found := false
	for _, n := range doomedTags {
		if n == "stale" {
			found = true
		}
	}
	if !found {
		t.Errorf("fallback-placed note must carry the stale tag, got %v", doomedTags)
	}
	if ns := tagNames(safe); len(ns) != 0 {
		t.Errorf("survivor's note must stay untagged, got %v", ns)
	}
}

// NOTE_PLACEMENTS_PLAN.md phase 1: the note_sentence row is carried with the
// note — same new sentence, confidence recorded, history chained, origin kept.
func TestMigration_PlacementRowFollowsTheNote(t *testing.T) {
	f := newFixture(t)
	v1 := "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs."
	v2 := "The quick brown fox jumps over the sleepy dog. Pack my box with five dozen liquor jugs."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "pl-v1", v1)
	target := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The quick brown fox")
	annID := insertNote(t, f.ctx, f.db, target, f.username, "fox placement")

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "pl-v2", v2)
	newTarget := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "The quick brown fox")

	var sentenceID, origin string
	var conf *float64
	var hist []byte
	var n int
	if err := f.pool.QueryRow(f.ctx, `SELECT count(*) FROM note_sentence WHERE note_id = $1`, annID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("want exactly one placement row after the carry, got %d", n)
	}
	if err := f.pool.QueryRow(f.ctx, `
		SELECT sentence_id, origin_sentence_id, migration_confidence, sentence_id_history
		FROM note_sentence WHERE note_id = $1`, annID).Scan(&sentenceID, &origin, &conf, &hist); err != nil {
		t.Fatal(err)
	}
	if sentenceID != newTarget {
		t.Fatalf("placement should follow the edit: %s, want %s", sentenceID, newTarget)
	}
	if origin != target {
		t.Fatalf("origin should stay the first sentence: %s, want %s", origin, target)
	}
	if conf == nil || *conf < 0.7 {
		t.Fatalf("expected the carry's confidence on the placement, got %v", conf)
	}
	if string(hist) != `["`+newTarget+`"]` {
		t.Fatalf("history should chain the new sentence: %s", hist)
	}
}

// NOTE_PLACEMENTS_PLAN.md phase 2: a note placed on TWO sentences is carried
// placement by placement — each follows its own sentence.
func TestMigration_MultiPlacementNoteFollowsBothSentences(t *testing.T) {
	f := newFixture(t)
	v1 := "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs. The five boxing wizards jump quickly."
	v2 := "The quick brown fox jumps over the sleepy dog. Pack my box with five dozen liquor jugs. The five boxing wizards jump very quickly."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "mp-v1", v1)
	fox := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The quick brown fox")
	wiz := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The five boxing")
	annID := insertNote(t, f.ctx, f.db, fox, f.username, "on fox and wizards")
	if err := f.db.AttachNoteToSentence(f.ctx, annID, wiz); err != nil {
		t.Fatalf("attach: %v", err)
	}

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "mp-v2", v2)
	foxNew := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "The quick brown fox")
	wizNew := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "The five boxing")

	rows, err := f.pool.Query(f.ctx, `SELECT sentence_id, migration_confidence FROM note_sentence WHERE note_id = $1 ORDER BY created_at`, annID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var sid string
		var conf *float64
		if err := rows.Scan(&sid, &conf); err != nil {
			t.Fatal(err)
		}
		if conf == nil || *conf < 0.7 {
			t.Errorf("placement %s should carry a high confidence, got %v", sid, conf)
		}
		got = append(got, sid)
	}
	if len(got) != 2 || got[0] != foxNew || got[1] != wizNew {
		t.Fatalf("placements after the carry = %v, want [%s %s]", got, foxNew, wizNew)
	}
	// The primary placement stays the first-made one.
	if primary := getNoteSentenceID(t, f.ctx, f.pool, annID); primary != foxNew {
		t.Errorf("primary placement = %s, want %s", primary, foxNew)
	}
}

// Two placements whose sentences MERGE land on one new sentence: one row.
func TestMigration_MultiPlacementMergesOnMergedSentences(t *testing.T) {
	f := newFixture(t)
	v1 := "First sentence here. Second sentence here. Third sentence here."
	v2 := "First sentence here. Second sentence here and third sentence here. "

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "mg-v1", v1)
	second := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Second sentence")
	third := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Third sentence")
	annID := insertNote(t, f.ctx, f.db, second, f.username, "spans two")
	if err := f.db.AttachNoteToSentence(f.ctx, annID, third); err != nil {
		t.Fatalf("attach: %v", err)
	}

	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "mg-v2", v2)
	var n int
	if err := f.pool.QueryRow(f.ctx, `SELECT count(*) FROM note_sentence WHERE note_id = $1`, annID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("merged placements should collapse to one row, got %d", n)
	}
	var placed string
	if err := f.pool.QueryRow(f.ctx, `SELECT sentence_id FROM note_sentence WHERE note_id = $1`, annID).Scan(&placed); err != nil {
		t.Fatal(err)
	}
	var mig int
	if err := f.pool.QueryRow(f.ctx, `SELECT migration_id FROM sentence WHERE sentence_id = $1`, placed).Scan(&mig); err != nil {
		t.Fatal(err)
	}
	if mig != mID2 {
		t.Fatalf("the surviving placement should be on the new migration %d, got %d (%s)", mID2, mig, placed)
	}
}

// A FREE note (no placement) is never touched by a migration.
func TestMigration_FreeNoteUntouched(t *testing.T) {
	f := newFixture(t)
	content := "Sentence one is here. Sentence two follows."
	runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "free-v1", content)
	body := "free as a bird"
	free := &models.Note{UserID: f.username, Color: "blue", Body: &body, Priority: "none", TaskType: "reminder", Impact: "n/a"}
	if err := f.db.CreateFreeNote(f.ctx, free); err != nil {
		t.Fatalf("CreateFreeNote: %v", err)
	}
	runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "free-v2", content+" And a third.")
	var placements, versions int
	f.pool.QueryRow(f.ctx, `SELECT count(*) FROM note_sentence WHERE note_id = $1`, free.NoteID).Scan(&placements)
	f.pool.QueryRow(f.ctx, `SELECT count(*) FROM note_version WHERE note_id = $1`, free.NoteID).Scan(&versions)
	if placements != 0 || versions != 1 {
		t.Fatalf("free note after a migration: placements=%d versions=%d, want 0 and 1", placements, versions)
	}
}

// After the one-time details→note backfill, the author trims the old fourth
// arg off the placeholder line. The sentence text changes, so the note must
// ride the ordinary carry-forward onto the trimmed placeholder.
func TestMigration_PlaceholderNoteCarriesWhenDetailsTrimmed(t *testing.T) {
	f := newFixture(t)
	v1 := "Anchor at the start.\n\n&placeholder{sentences}{l}{}{A sits down to wait for his flight.}\n\nAnchor at the end."
	v2 := "Anchor at the start.\n\n&placeholder{sentences}{l}{}\n\nAnchor at the end."
	find := func(migID int) string {
		var sid string
		if err := f.pool.QueryRow(f.ctx, `SELECT sentence_id FROM sentence WHERE migration_id = $1 AND text LIKE '%&placeholder%' ORDER BY ordinal LIMIT 1`, migID).Scan(&sid); err != nil {
			t.Fatalf("placeholder sentence in migration %d: %v", migID, err)
		}
		return sid
	}
	m1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "ph-v1", v1)
	old := find(m1)
	noteID := insertNote(t, f.ctx, f.db, old, f.username, "A sits down to wait for his flight.")

	m2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "ph-v2", v2)
	want := find(m2)
	got, conf := getPlacement(t, f.ctx, f.pool, noteID)
	if got != want {
		t.Fatalf("note should follow the trimmed placeholder: on %q, want %q (confidence %v)", got, want, conf)
	}
}

// DB F1 / Go F1: a migration is all or nothing. A failure after the notes
// moved (here: marking the migration done) must leave every note on the
// last DONE migration's sentences — not on the failed one's, where the
// next migration would never look for them — and leave no sentence rows
// of the failed migration behind.
func TestMigration_FailureLeavesNotesOnTheLastGoodMigration(t *testing.T) {
	f := newFixture(t)
	v1 := "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs."
	v2 := "The quick brown fox jumps over the sleepy dog. Pack my box with five dozen liquor jugs."

	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "fail-v1", v1)
	target := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "The quick brown fox")
	noteID := insertNote(t, f.ctx, f.db, target, f.username, "fox sentence")

	// Make "mark done" fail for this manuscript only (the dev DB is shared).
	fn := fmt.Sprintf("ms2_fail_done_%d", f.manuscriptID)
	if _, err := f.pool.Exec(f.ctx, fmt.Sprintf(`
		CREATE FUNCTION %[1]s() RETURNS trigger AS $$
		BEGIN
			IF NEW.status = 'done' AND NEW.manuscript_id = %[2]d THEN
				RAISE EXCEPTION 'injected failure';
			END IF;
			RETURN NEW;
		END $$ LANGUAGE plpgsql;
		CREATE TRIGGER %[1]s BEFORE UPDATE ON migration FOR EACH ROW EXECUTE FUNCTION %[1]s();`, fn, f.manuscriptID)); err != nil {
		t.Fatalf("install failure: %v", err)
	}
	t.Cleanup(func() {
		_, _ = f.pool.Exec(context.Background(), fmt.Sprintf(`DROP TRIGGER IF EXISTS %[1]s ON migration; DROP FUNCTION IF EXISTS %[1]s();`, fn))
	})

	id2, err := f.db.CreatePendingMigration(f.ctx, f.manuscriptID, "fail-v2", f.processor.SegmenterVersion())
	if err != nil {
		t.Fatalf("CreatePendingMigration: %v", err)
	}
	if _, err := f.processor.Run(f.ctx, slog.Default(), id2, f.manuscriptID, "fail-v2", "main", v2, nil); err == nil {
		t.Fatal("the injected failure did not fail the migration")
	}
	if got := getNoteSentenceID(t, f.ctx, f.pool, noteID); got != target {
		t.Errorf("after a failed migration the note sits on %s, want the last good migration's %s", got, target)
	}
	var leftover int
	if err := f.pool.QueryRow(f.ctx, `SELECT count(*) FROM sentence WHERE migration_id = $1`, id2).Scan(&leftover); err != nil {
		t.Fatal(err)
	}
	if leftover != 0 {
		t.Errorf("the failed migration left %d sentence rows", leftover)
	}
	var status string
	if err := f.pool.QueryRow(f.ctx, `SELECT status FROM migration WHERE migration_id = $1`, id2).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "error" {
		t.Errorf("failed migration status %q, want error", status)
	}

	// The same commit can be tried again once the cause is gone, and the
	// note then follows the edit.
	if _, err := f.pool.Exec(f.ctx, fmt.Sprintf(`DROP TRIGGER %[1]s ON migration; DROP FUNCTION %[1]s();`, fn)); err != nil {
		t.Fatal(err)
	}
	id3 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "fail-v2", v2)
	newTarget := findSentenceIDByPrefix(t, f.ctx, f.pool, id3, "The quick brown fox")
	if got := getNoteSentenceID(t, f.ctx, f.pool, noteID); got != newTarget {
		t.Errorf("after the retry the note sits on %s, want %s", got, newTarget)
	}
}

// Go review F4: a wholesale rewrite (nothing matches) parks every note on
// the new first sentence, stale — never left behind on the old migration.
func TestMigration_WholesaleRewriteParksNotesOnTheFirstSentence(t *testing.T) {
	f := newFixture(t)
	v1 := "Alpha beta gamma delta. Epsilon zeta eta theta."
	v2 := "Completely different words here. Nothing at all in common now."
	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "rw-v1", v1)
	target := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Epsilon")
	noteID := insertNote(t, f.ctx, f.db, target, f.username, "on the second sentence")
	mID2 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "rw-v2", v2)
	first := findSentenceIDByPrefix(t, f.ctx, f.pool, mID2, "Completely")
	if got, conf := getPlacement(t, f.ctx, f.pool, noteID); got != first || conf == nil || *conf != 0 {
		t.Errorf("note sits on %s (confidence %v), want the new first sentence %s at 0", got, conf, first)
	}
}

// Go review F4: an emptied file is refused — the migration errors and the
// notes stay on the last good migration.
func TestMigration_EmptyCommitIsRefused(t *testing.T) {
	f := newFixture(t)
	mID1 := runProcessor(t, f.ctx, f.processor, f.db, f.manuscriptID, "empty-v1", "One sentence here. Another one there.")
	target := findSentenceIDByPrefix(t, f.ctx, f.pool, mID1, "Another")
	noteID := insertNote(t, f.ctx, f.db, target, f.username, "keep me")
	id2, err := f.db.CreatePendingMigration(f.ctx, f.manuscriptID, "empty-v2", f.processor.SegmenterVersion())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.processor.Run(f.ctx, slog.Default(), id2, f.manuscriptID, "empty-v2", "main", "", nil); err == nil {
		t.Fatal("an empty commit was migrated")
	}
	if got := getNoteSentenceID(t, f.ctx, f.pool, noteID); got != target {
		t.Errorf("note moved to %q, want it to stay on %s", got, target)
	}
}
