package migrations

import (
	"context"
	"fmt"
	"log/slog"
	"sort"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/segman"
	"github.com/slackwing/manuscript-studio/internal/sentence"
)

// Stamped onto every migration row. Sourced from the vendored segman
// library's exported Version constant — re-vendoring against a new
// segman tag automatically updates this string. Format mirrors the
// historical "segman-X.Y.Z" stamp, plus TokenizerRevision: OUR pass over
// segman's output (sentence.TokenizeWithMarkers) shapes the rows too, so a
// change there bumps the revision and the startup re-segmentation
// (ResegmentOnSegmenterChange) rebuilds every manuscript's rows from git.
var SegmenterVersion = "segman-" + segman.Version + "+tok" + TokenizerRevision

// TokenizerRevision — bump on any change to how sentence rows are cut or
// cleaned from segman's segments.
//
//	2: a leading em dash stays on its sentence (2026-10-11); before, rows
//	   lost it and the next push rebuilt the file without it.
//	3: NO leading punctuation is stripped any more ("...", ". , ; : ! ? -"
//	   — 2026-10-18); a segment glued to the previous one (no whitespace)
//	   joins it verbatim. Rows now round-trip the source byte-for-byte.
const TokenizerRevision = "3"

// Lifecycle: caller reserves a row with CreatePendingMigration, then calls
// Run, which transitions running → done/error before returning.
type Processor struct {
	db               *pgxpool.Pool
	segmenterVersion string
}

func NewProcessor(db *pgxpool.Pool) *Processor {
	return &Processor{db: db, segmenterVersion: SegmenterVersion}
}

func (p *Processor) SegmenterVersion() string { return p.segmenterVersion }

type MigrationResult struct {
	MigrationID    int    `json:"migration_id"`
	Status         string `json:"status"`
	SentenceCount  int    `json:"sentence_count"`
	AdditionsCount int    `json:"additions_count"`
	DeletionsCount int    `json:"deletions_count"`
	ChangesCount   int    `json:"changes_count"`
	NotesMigrated  int    `json:"notes_migrated"`
	Message        string `json:"message"`
	// UnresolvedReferences are &reference#slug targets with no matching slug
	// in this migration — dangling links. Surfaced (warned), never fatal.
	UnresolvedReferences []string `json:"unresolved_references,omitempty"`
}

// Run always leaves the row at 'done' or 'error'.
//
// appliedPushCommits: pushed_in_commit SHAs the caller verified to be
// ancestors of commitHash (push provenance — see SettleSuggestionsForMigration).
// Nil is fine: settle falls back to fuzzy applied-matching alone.
func (p *Processor) Run(ctx context.Context, log *slog.Logger, migrationID, manuscriptID int, commitHash, branchName, content string, appliedPushCommits []string) (result *MigrationResult, err error) {
	db := &database.DB{Pool: p.db}
	if log == nil {
		log = slog.Default()
	}
	log = log.With(
		slog.Int("migration_id", migrationID),
		slog.Int("manuscript_id", manuscriptID),
		slog.String("commit", commitHash),
	)

	// Registered before MarkMigrationRunning: if even that first write fails,
	// the row must still be flipped to 'error' rather than sitting at
	// 'pending' forever (callers rely on Run always finishing the row).
	defer func() {
		if err != nil {
			if mErr := db.MarkMigrationError(context.Background(), migrationID, err.Error()); mErr != nil {
				log.Warn("failed to record migration error on row", slog.Any("err", mErr))
			}
		}
	}()

	if err := db.MarkMigrationRunning(ctx, migrationID); err != nil {
		return nil, err
	}

	newSentences, newSentenceIDs, newSentenceMap := segmentContent(content, commitHash, p.segmenterVersion, migrationID)

	// The whole write phase — sentences, slugs, the notes' moves, the
	// suggestions' carry and settle, marking done — is ONE transaction. A
	// failure (or a killed process) rolls all of it back: the notes stay on
	// the last done migration, where the next one looks for them. (Each
	// step used to commit on its own; a failure after the notes moved left
	// them on a migration nothing would read again.)
	err = db.InTx(ctx, func(tx *database.DB) error {
		parent, err := tx.GetLatestMigration(ctx, manuscriptID)
		if err != nil {
			return fmt.Errorf("get latest migration: %w", err)
		}
		if parent == nil {
			result, err = p.bootstrap(ctx, tx, log, migrationID, manuscriptID, commitHash, branchName, newSentences, newSentenceIDs)
			return err
		}
		log.Info("processor: migrating from prior",
			slog.Int("parent_migration_id", parent.MigrationID),
			slog.String("parent_commit", parent.CommitHash),
		)
		result, err = p.migrate(ctx, tx, log, migrationID, manuscriptID, commitHash, branchName, parent, newSentences, newSentenceIDs, newSentenceMap, appliedPushCommits)
		return err
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// bestEffort runs a cosmetic step in a savepoint: its failure is logged and
// rolled back to the savepoint, and the migration's transaction carries on.
// (A failed statement would otherwise abort the whole transaction.)
func bestEffort(ctx context.Context, db *database.DB, log *slog.Logger, what string, fn func(sp *database.DB) error) {
	if err := db.InTx(ctx, fn); err != nil {
		log.Warn(what+" failed (continuing)", slog.String("err", err.Error()))
	}
}

// bootstrap handles the first commit: every sentence is "added".
func (p *Processor) bootstrap(ctx context.Context, db *database.DB, log *slog.Logger, migrationID, manuscriptID int, commitHash, branchName string, newSentences []models.Sentence, newSentenceIDs []string) (*MigrationResult, error) {
	log.Info("bootstrap: segmented manuscript", slog.Int("sentences", len(newSentences)))

	if err := db.CreateSentences(ctx, newSentences); err != nil {
		return nil, fmt.Errorf("store sentences: %w", err)
	}

	if err := storeSlugs(ctx, db, migrationID, newSentences); err != nil {
		return nil, fmt.Errorf("store slugs: %w", err)
	}

	if err := db.MarkMigrationDone(ctx, &models.Migration{
		MigrationID:    migrationID,
		ManuscriptID:   manuscriptID,
		CommitHash:     commitHash,
		Segmenter:      p.segmenterVersion,
		BranchName:     branchName,
		SentenceCount:  len(newSentences),
		AdditionsCount: len(newSentences),
		// Bootstrap by definition has no tracked changes (nothing to pair
		// against), so changes_count is explicitly 0 — not "unset".
		ChangesCount:    0,
		SentenceIDArray: newSentenceIDs,
	}); err != nil {
		return nil, fmt.Errorf("mark migration done: %w", err)
	}

	unresolved := unresolvedReferences(newSentences)
	if len(unresolved) > 0 {
		log.Warn("bootstrap has dangling references", slog.Any("unresolved_references", unresolved))
	}

	log.Info("bootstrap complete", slog.Int("sentences", len(newSentences)), slog.Int("unresolved_references", len(unresolved)))
	return &MigrationResult{
		MigrationID:          migrationID,
		Status:               "bootstrap_complete",
		SentenceCount:        len(newSentences),
		AdditionsCount:       len(newSentences),
		Message:              fmt.Sprintf("Bootstrap complete: %d sentences", len(newSentences)),
		UnresolvedReferences: unresolved,
	}, nil
}

// migrate handles a commit with a prior migration to carry notes from.
func (p *Processor) migrate(ctx context.Context, db *database.DB, log *slog.Logger, migrationID, manuscriptID int, commitHash, branchName string, parent *models.Migration, newSentences []models.Sentence, newSentenceIDs []string, newSentenceMap map[string]string, appliedPushCommits []string) (*MigrationResult, error) {
	oldSentences, err := db.GetSentencesByMigration(ctx, parent.MigrationID)
	if err != nil {
		return nil, fmt.Errorf("get old sentences: %w", err)
	}
	oldSentenceMap := make(map[string]string, len(oldSentences))
	oldSentenceIDs := make([]string, len(oldSentences))
	for i, s := range oldSentences {
		oldSentenceMap[s.SentenceID] = s.Text
		oldSentenceIDs[i] = s.SentenceID
	}

	// An emptied file over a book with sentences is refused: migrating it
	// would detach every note and suggestion (Go review F4). A truncated or
	// wrong-file commit is far likelier than an intended empty book.
	if len(newSentences) == 0 && len(oldSentences) > 0 {
		return nil, fmt.Errorf("commit %s has no sentences; refusing to migrate a %d-sentence manuscript onto it", commitHash, len(oldSentences))
	}
	diff := sentence.ComputeSentenceDiff(oldSentenceMap, newSentenceMap, oldSentenceIDs, newSentenceIDs)
	firstNew := ""
	if len(newSentenceIDs) > 0 {
		firstNew = newSentenceIDs[0]
	}
	plan := planMigration(oldSentences, sentence.ComputeMigrationMap(diff), firstNew)

	// APPLIED-REWRITE pairing: an old sentence rewritten beyond the text-
	// similarity floor looks DELETED to the matcher — but if the rewrite IS
	// one of its own suggestions applied (the push case: "Understand what
	// I've just been through." → its accepted edit), the matcher has the
	// answer in hand. Before the ordinal fallback's positional guess
	// sticks, each fallback-paired old sentence's SUGGESTIONS vote against
	// the added sentences; a strong match (≥0.8) overrides the plan, so the
	// edit rides to its true successor (where settle can consummate it)
	// instead of haunting a neighbor.
	if len(diff.Added) > 0 {
		suggestions, err := db.GetAllSuggestionsForMigration(ctx, parent.MigrationID)
		if err != nil {
			return nil, fmt.Errorf("suggestions for applied-rewrite pairing: %w", err)
		}
		suggTexts := make(map[string][]string)
		for _, sg := range suggestions {
			suggTexts[sg.SentenceID] = append(suggTexts[sg.SentenceID], sg.Text)
		}
		for oldID, texts := range suggTexts {
			if mv, ok := plan[oldID]; ok && mv.Confidence > 0 {
				continue // a real text match already won
			}
			bestID, bestSim := "", 0.0
			for _, newID := range diff.Added {
				for _, t := range texts {
					if sim := sentence.ComputeSimilarity(t, newSentenceMap[newID]); sim > bestSim {
						bestSim, bestID = sim, newID
					}
				}
			}
			if bestSim >= 0.8 {
				plan[oldID] = plannedMove{NewSentenceID: bestID, Confidence: bestSim}
			}
		}
	}

	// TRIMMED-PLACEHOLDER pairing (2026-11-25, PLACEHOLDER_PLAN.md v2): a
	// block &placeholder whose arguments changed — the old {details} trimmed
	// off — shares no prose with its successor, so the matcher sees delete +
	// add and the ordinal fallback parks its notes on a neighbor. Same #slug
	// / unit / size / label (details ignored) IS the same placeholder; twins
	// pair in document order at 0.9 — a real match, no stale tag.
	if len(diff.Added) > 0 {
		twins := map[string][]string{} // identity → added ids, document order
		for _, newID := range diff.Added {
			if id, ok := sentence.PlaceholderIdentity(newSentenceMap[newID]); ok {
				twins[id] = append(twins[id], newID)
			}
		}
		for _, old := range oldSentences {
			if mv, ok := plan[old.SentenceID]; ok && mv.Confidence > 0 {
				continue
			}
			id, ok := sentence.PlaceholderIdentity(old.Text)
			if !ok || len(twins[id]) == 0 {
				continue
			}
			plan[old.SentenceID] = plannedMove{NewSentenceID: twins[id][0], Confidence: 0.9}
			twins[id] = twins[id][1:]
		}
	}

	log.Info("migrate: segmented and diffed",
		slog.Int("old_sentences", len(oldSentences)),
		slog.Int("new_sentences", len(newSentences)),
		slog.Int("added", len(diff.Added)),
		slog.Int("deleted", len(diff.Deleted)),
		slog.Int("unchanged", len(diff.Unchanged)),
		slog.Int("mapped", len(plan)),
	)

	// previous_sentence_id lets the history endpoint walk the chain. Pick the
	// highest-confidence pairing per new sentence — fallbacks (0) lose to real matches.
	prev := bestPreviousByNew(plan)
	for i := range newSentences {
		if pid, ok := prev[newSentences[i].SentenceID]; ok {
			pidCopy := pid
			newSentences[i].PreviousSentenceID = &pidCopy
		}
	}

	if err := db.CreateSentences(ctx, newSentences); err != nil {
		return nil, fmt.Errorf("store new sentences: %w", err)
	}

	if err := storeSlugs(ctx, db, migrationID, newSentences); err != nil {
		return nil, fmt.Errorf("store slugs: %w", err)
	}

	notesMigrated, err := p.migrateNotes(ctx, db, log, plan)
	if err != nil {
		return nil, fmt.Errorf("note migration: %w", err)
	}

	suggestionsMigrated, err := migrateSuggestions(ctx, db, plan)
	if err != nil {
		return nil, fmt.Errorf("suggestion migration: %w", err)
	}

	appliedCommits := make(map[string]bool, len(appliedPushCommits))
	for _, sha := range appliedPushCommits {
		appliedCommits[sha] = true
	}
	suggestionsRetired, suggestionsUnaccepted, err := db.SettleSuggestionsForMigration(ctx, migrationID, newSentenceIDs, appliedCommits)
	if err != nil {
		return nil, fmt.Errorf("settle suggestion groups: %w", err)
	}

	// Notes now on the new sentences show defaults from the new text (052)
	// — cosmetic, so a failure is logged, never fatal to the migration.
	bestEffort(ctx, db, log, "note defaults refresh", func(sp *database.DB) error {
		_, err := sp.RefreshNoteDefaultsForMigration(ctx, migrationID)
		return err
	})

	// "Changes" = sentences that were tracked to a successor but whose text
	// changed (fuzzy/fallback pairings). Exact matches aren't changes, and
	// deletions are already counted separately.
	changesCount := 0
	for _, move := range plan {
		if move.Confidence < 1.0 && !move.Parked {
			changesCount++
		}
	}

	parentID := parent.MigrationID
	if err := db.MarkMigrationDone(ctx, &models.Migration{
		MigrationID:       migrationID,
		ManuscriptID:      manuscriptID,
		CommitHash:        commitHash,
		Segmenter:         p.segmenterVersion,
		ParentMigrationID: &parentID,
		BranchName:        branchName,
		SentenceCount:     len(newSentences),
		AdditionsCount:    len(diff.Added),
		DeletionsCount:    len(diff.Deleted),
		ChangesCount:      changesCount,
		SentenceIDArray:   newSentenceIDs,
	}); err != nil {
		return nil, fmt.Errorf("mark migration done: %w", err)
	}

	unresolved := unresolvedReferences(newSentences)
	if len(unresolved) > 0 {
		log.Warn("migration has dangling references", slog.Any("unresolved_references", unresolved))
	}

	log.Info("migrate complete",
		slog.Int("sentences", len(newSentences)),
		slog.Int("notes_migrated", notesMigrated),
		slog.Int("suggestions_migrated", suggestionsMigrated),
		slog.Int("suggestions_retired", suggestionsRetired),
		slog.Int("suggestions_unaccepted", suggestionsUnaccepted),
		slog.Int("unresolved_references", len(unresolved)),
	)
	return &MigrationResult{
		MigrationID:          migrationID,
		Status:               "migration_complete",
		SentenceCount:        len(newSentences),
		AdditionsCount:       len(diff.Added),
		DeletionsCount:       len(diff.Deleted),
		ChangesCount:         changesCount,
		NotesMigrated:        notesMigrated,
		Message:              fmt.Sprintf("Migration complete: %d sentences, %d notes migrated", len(newSentences), notesMigrated),
		UnresolvedReferences: unresolved,
	}, nil
}

// migrateNotes runs the planned moves in one all-or-nothing tx.
func (p *Processor) migrateNotes(ctx context.Context, db *database.DB, log *slog.Logger, plan map[string]plannedMove) (int, error) {
	// ONE query for every mapped old sentence's notes — a round-trip per
	// sentence here made note collection the dominant cost of a migration.
	oldIDs := make([]string, 0, len(plan))
	for oldID := range plan {
		oldIDs = append(oldIDs, oldID)
	}
	notesByOld, err := db.GetActiveNotesForSentences(ctx, oldIDs)
	if err != nil {
		return 0, fmt.Errorf("get notes for mapped sentences: %w", err)
	}
	var items []database.NoteMigrationItem
	// A confidence-0 move is the nearby-sentence FALLBACK (the note's real
	// sentence is gone) — those notes get a "stale" tag after the move: an
	// ordinary user-namespace tag, exactly as if the owner typed it, so
	// there is no special logic downstream (filter it, delete it, reuse it).
	type staleNote struct {
		noteID int
		userID string
	}
	var stale []staleNote
	staleSeen := map[int]bool{}
	sources := 0
	// One item per PLACEMENT (NOTE_PLACEMENTS_PLAN.md phase 2): a note on
	// two mapped sentences is carried twice, each placement to its own
	// target; the DB merges them if the targets coincide.
	for oldID, move := range plan {
		annots := notesByOld[oldID]
		if len(annots) == 0 {
			continue
		}
		sources++
		for _, a := range annots {
			items = append(items, database.NoteMigrationItem{
				NoteID:        a.NoteID,
				OldSentenceID: oldID,
				NewSentenceID: move.NewSentenceID,
				Confidence:    move.Confidence,
			})
			if move.Confidence == 0 && !staleSeen[a.NoteID] {
				staleSeen[a.NoteID] = true
				stale = append(stale, staleNote{noteID: a.NoteID, userID: a.UserID})
			}
		}
	}

	if len(items) == 0 {
		log.Info("no notes needed migration")
		return 0, nil
	}
	log.Info("migrating notes",
		slog.Int("notes", len(items)),
		slog.Int("source_sentences", sources),
	)
	migrated, err := db.MigrateNotes(ctx, items)
	if err != nil {
		return 0, fmt.Errorf("atomic write rolled back: %w", err)
	}
	// Tag the fallback-placed notes "stale" — best-effort decoration: a tag
	// failure must not fail the migration.
	for _, s := range stale {
		s := s
		bestEffort(ctx, db, log.With(slog.Int("note_id", s.noteID)), "stale tag", func(sp *database.DB) error {
			return sp.AddTagToNote(ctx, s.noteID, "stale", s.userID)
		})
	}
	if len(stale) > 0 {
		log.Info("tagged fallback-placed notes stale", slog.Int("count", len(stale)))
	}
	log.Info("note migration committed", slog.Int("migrated", migrated))
	return migrated, nil
}

// plannedMove: where notes on a given old sentence should land.
type plannedMove struct {
	NewSentenceID string
	Confidence    float64
	// Parked: nothing in the commit matched, so the sentence's notes wait
	// on the new first sentence (planMigration) — not a tracked change.
	Parked bool
}

// migrateSuggestions carries suggested_change rows forward on EVERY pairing
// (v3, PERMISSIONS_PLAN §4 — suggestions are never destroyed by a
// migration). Exact matches (Confidence == 1.0) stay fresh; everything
// else arrives STALE — kept for review, excluded from live diff rendering.
// A truly DELETED sentence's edit rides the confidence-0 ordinal fallback
// to a NEARBY sentence by design ("not stranded" — the human decides its
// fate there). That fallback is trustworthy only because the matcher now
// recognizes real successors: the 2026-08-30 glued-token similarity bug
// made it fire for sentences that still existed, gluing edits onto
// unrelated neighbors (see similarityTokens in sentence/matcher.go and
// its regression pins).
func migrateSuggestions(ctx context.Context, db *database.DB, plan map[string]plannedMove) (int, error) {
	// All pairings in one statement — not a round-trip each.
	var fromIDs, toIDs []string
	var fuzzy []bool
	for oldID, move := range plan {
		if move.NewSentenceID == "" {
			continue
		}
		fromIDs = append(fromIDs, oldID)
		toIDs = append(toIDs, move.NewSentenceID)
		fuzzy = append(fuzzy, move.Confidence < 1.0)
	}
	moved, err := db.CarrySuggestionsForwardBulk(ctx, fromIDs, toIDs, fuzzy)
	if err != nil {
		return 0, fmt.Errorf("carry suggestions forward: %w", err)
	}
	return moved, nil
}

// RecomputePreviousByNew returns newID → bestOldID via the live pairing logic.
// Used by the backfill CLI so historical migrations match fresh ones.
func RecomputePreviousByNew(oldSentences, newSentences []models.Sentence) map[string]string {
	oldMap := make(map[string]string, len(oldSentences))
	oldIDs := make([]string, len(oldSentences))
	for i, s := range oldSentences {
		oldMap[s.SentenceID] = s.Text
		oldIDs[i] = s.SentenceID
	}
	newMap := make(map[string]string, len(newSentences))
	newIDs := make([]string, len(newSentences))
	for i, s := range newSentences {
		newMap[s.SentenceID] = s.Text
		newIDs[i] = s.SentenceID
	}
	diff := sentence.ComputeSentenceDiff(oldMap, newMap, oldIDs, newIDs)
	// No zero-match parking here: a sentence's predecessor is history, and a
	// wholesale rewrite has none.
	plan := planMigration(oldSentences, sentence.ComputeMigrationMap(diff), "")
	return bestPreviousByNew(plan)
}

// bestPreviousByNew inverts plan to newID → oldID, breaking ties by confidence.
func bestPreviousByNew(plan map[string]plannedMove) map[string]string {
	type pick struct {
		oldID      string
		confidence float64
	}
	best := make(map[string]pick, len(plan))
	// Sorted, so equal confidences resolve the same way every run (a map
	// range would pick a different predecessor each migration).
	oldIDs := make([]string, 0, len(plan))
	for oldID := range plan {
		oldIDs = append(oldIDs, oldID)
	}
	sort.Strings(oldIDs)
	for _, oldID := range oldIDs {
		move := plan[oldID]
		if move.NewSentenceID == "" {
			continue
		}
		cur, exists := best[move.NewSentenceID]
		if !exists || move.Confidence > cur.confidence {
			best[move.NewSentenceID] = pick{oldID: oldID, confidence: move.Confidence}
		}
	}
	out := make(map[string]string, len(best))
	for newID, p := range best {
		out[newID] = p.oldID
	}
	return out
}

// planMigration fills matcher gaps by forward-fallback, then backward-fallback
// for orphans after the last mapped sentence. Confidence = matcher similarity
// for real matches, 0 for fallbacks.
// planMigration turns the matcher's pairings into a move per old sentence.
// Unmatched sentences fall forward to the next matched one's target (or
// back to the last one at the end), at confidence 0 — the "stale" path.
// When nothing matched at all (Go review F4: a wholesale rewrite), every
// old sentence parks on firstNew at confidence 0 rather than being left
// behind on a migration nothing reads again.
func planMigration(oldSentences []models.Sentence, matches []sentence.SentenceMatch, firstNew string) map[string]plannedMove {
	plan := make(map[string]plannedMove, len(oldSentences))
	for _, m := range matches {
		if m.NewSentenceID != "" {
			plan[m.OldSentenceID] = plannedMove{NewSentenceID: m.NewSentenceID, Confidence: m.Similarity}
		}
	}

	var awaitingForwardFallback []string
	var lastMappedTarget string
	for _, s := range oldSentences {
		if move, ok := plan[s.SentenceID]; ok {
			for _, p := range awaitingForwardFallback {
				plan[p] = plannedMove{NewSentenceID: move.NewSentenceID, Confidence: 0}
			}
			awaitingForwardFallback = nil
			lastMappedTarget = move.NewSentenceID
			continue
		}
		awaitingForwardFallback = append(awaitingForwardFallback, s.SentenceID)
	}
	parked := false
	if lastMappedTarget == "" {
		lastMappedTarget, parked = firstNew, firstNew != ""
	}
	if lastMappedTarget != "" {
		for _, p := range awaitingForwardFallback {
			plan[p] = plannedMove{NewSentenceID: lastMappedTarget, Confidence: 0, Parked: parked}
		}
	}
	return plan
}

// storeSlugs extracts each block command's static #slug from the migration's
// sentences and writes the slug index. Auto-slugs (no #slug) are not stored.
// Each migration derives its own set, so re-migration re-points a slug to the
// new sentence automatically.
func storeSlugs(ctx context.Context, db *database.DB, migrationID int, sentences []models.Sentence) error {
	ids := make([]string, len(sentences))
	textByID := make(map[string]string, len(sentences))
	for i, s := range sentences {
		ids[i] = s.SentenceID
		textByID[s.SentenceID] = s.Text
	}
	slugs := sentence.ExtractStaticSlugs(ids, textByID)
	return db.StoreCommandSlugs(ctx, migrationID, slugs)
}

// unresolvedReferences returns the sorted, de-duplicated set of &reference
// slugs in the migration's sentences that don't resolve against its static
// slug set. Dangling references are surfaced (warned) but never fail the
// migration (TEX_COMMANDS_PLAN.md §4).
func unresolvedReferences(sentences []models.Sentence) []string {
	ids := make([]string, len(sentences))
	textByID := make(map[string]string, len(sentences))
	known := make(map[string]bool)
	for i, s := range sentences {
		ids[i] = s.SentenceID
		textByID[s.SentenceID] = s.Text
	}
	for _, ss := range sentence.ExtractStaticSlugs(ids, textByID) {
		known[ss.Slug] = true
	}
	seen := make(map[string]bool)
	var out []string
	for _, ref := range sentence.FindReferences(ids, textByID) {
		if ref.Slug == "" || known[ref.Slug] || seen[ref.Slug] {
			continue
		}
		seen[ref.Slug] = true
		out = append(out, ref.Slug)
	}
	sort.Strings(out)
	return out
}

// segmentContent returns sentences ready for db.CreateSentences, the id slice
// in document order, and an id→text map for diffing. Shared between bootstrap
// and migrate to prevent drift.
//
// Uses TokenizeWithMarkers so sentence.text carries any leading "\n\t" or
// "\n\n" structural marker (per UNIFIED_DATA_SHAPE_PLAN.md). Sentence IDs
// are stable across this change because GenerateSentenceID's normalizeText
// strips the marker before hashing.
func segmentContent(content, commitHash, segmenterVersion string, migrationID int) ([]models.Sentence, []string, map[string]string) {
	tokenizer := sentence.NewTokenizer()
	texts := tokenizer.TokenizeWithMarkers(content)

	sentences := make([]models.Sentence, len(texts))
	ids := make([]string, len(texts))
	textByID := make(map[string]string, len(texts))

	for i, t := range texts {
		id := sentence.GenerateSentenceID(t, i, commitHash, segmenterVersion)
		ids[i] = id
		textByID[id] = t
		sentences[i] = models.Sentence{
			SentenceID:  id,
			MigrationID: migrationID,
			CommitHash:  commitHash,
			Text:        t,
			Ordinal:     i,
		}
	}
	return sentences, ids, textByID
}
