package database

// HomeNote readers: the landing grid and the daily-tasks page (split out of
// queries.go, 2026-08 — pure code motion).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/slackwing/manuscript-studio/internal/models"
)

// HomeNote is a note plus a display context, for the landing grid.
type HomeNote struct {
	NoteID          int
	Color           string
	Body            *string
	DefaultBody     *string // 052: shown while Body is blank
	Priority        string
	TaskType        string
	Impact          string
	Blocked         bool
	UpdatedAt       time.Time
	CreatedAt       time.Time // only ListNotesForSearch sets it (results sort by it)
	ManuscriptID    *int
	ScratchpadID    *int
	SentenceID      string
	Context         string // fallback manuscript label (repo basename etc.); the handler prefers the config name
	ScratchpadTitle string // the scratchpad title, if the note lives on one — shown alongside the manuscript
	// Set for a sketch note (026): its card context shows "Sketch", not a
	// pad title — a sketch's variations can live across multiple pads.
	SketchID *string
	Tags     []models.Tag
	// DoneToday: the daily-tasks page's "already worked" marker — points
	// were awarded to this note today. Only ListDailyTaskNotes sets it.
	DoneToday bool
	// CompletedAt: set when the note is completed. The All-notes view shows
	// completed notes (2026-09-09); the landing grid filters them client-side.
	CompletedAt *time.Time
	// PinnedAt (048): pinned to the manuscript's daily-tasks board.
	PinnedAt *time.Time
	// DeletedAt: only GetHomeNoteByID sets it (the settings note modal can
	// show a soft-deleted note from the actions audit table).
	DeletedAt *time.Time
	// Owner: the note's user — set by ListRecentNotesForUser, whose rows may
	// be someone else's (notes on a manuscript you hold a role on).
	Owner string
	// PlacedManuscriptID: the manuscript of the note's primary sentence
	// placement (ListRecentNotesForUser, ListBoardNotes) — the context when
	// manuscript_id was never stamped on the row (legacy / raw-inserted notes).
	PlacedManuscriptID *int
	// Board sort inputs (060, ListBoardNotes only): the viewer's touch, and
	// the primary placement's migration + ordinal (nil = not on a sentence).
	TouchedAt        *time.Time
	PlaceMigrationID *int
	PlaceOrdinal     *int
}

// homeNoteSelect is the shared column list of the two home-note readers
// (ListNotesForHome, ListDailyTaskNotes) — one copy so they can't drift
// (they had ~35 lines duplicated verbatim). Pairs with homeNoteFrom.
const homeNoteSelect = `
		SELECT n.note_id, n.color, n.body, n.default_body, n.priority, COALESCE(n.task_type, '') AS task_type, n.impact, n.blocked, n.updated_at,
		       n.manuscript_id,
		       -- The card's pad: the note's first LIVE pad placement, else the
		       -- pad it was last in (a completed pad note keeps its context),
		       -- else — a sketch note has no pad of its own — the sketch's
		       -- HOME pad (earliest variation's scratchpad).
		       COALESCE(pad.scratchpad_id,
		           (SELECT sk.scratchpad_id FROM variation sk
		            WHERE sk.sketch_id = n.sketch_id AND sk.scratchpad_id IS NOT NULL
		            ORDER BY sk.variation_id LIMIT 1)),
		       COALESCE(place.sentence_id, ''),
		       -- Fallback manuscript label (used only when the note has a
		       -- manuscript_id but the handler can't resolve a name):
		       -- display_name, else the row's name (037), else the repo folder
		       -- name (minus a trailing .git) for pre-reconcile legacy rows.
		       COALESCE(
		           NULLIF(m.display_name, ''),
		           NULLIF(m.name, ''),
		           NULLIF(regexp_replace(regexp_replace(m.git_repo_path, '\.git/?$', ''), '^.*/', ''), ''),
		           ''
		       ) AS context,
		       COALESCE(pad.title, '') AS scratchpad_title,
		       n.sketch_id,
		       -- Tags for the card (read-only chips). Aggregated here to avoid an
		       -- N+1 per note; empty array when none.
		       COALESCE(
		           (SELECT json_agg(json_build_object('tag_id', t.tag_id, 'tag_name', t.tag_name) ORDER BY t.tag_name)
		            FROM note_tag nt JOIN tag t ON t.tag_id = nt.tag_id
		            WHERE nt.note_id = n.note_id),
		           '[]'::json
		       ) AS tags,
		       n.completed_at, n.pinned_at`

// Placements (NOTE_PLACEMENTS_PLAN.md phase 2): the card shows ONE pad and
// ONE sentence — live pad placements first, then the most recent closed one
// (deleted pads never); the primary (earliest) sentence placement.
const homeNoteFrom = `
		FROM note n
		LEFT JOIN LATERAL (
		    SELECT p.scratchpad_id, sp.title
		    FROM note_scratchpad p JOIN scratchpad sp ON sp.scratchpad_id = p.scratchpad_id AND sp.deleted_at IS NULL
		    WHERE p.note_id = n.note_id
		    ORDER BY (p.removed_at IS NOT NULL), p.created_at
		    LIMIT 1
		) pad ON true
		LEFT JOIN LATERAL (
		    SELECT ns.sentence_id FROM note_sentence ns WHERE ns.note_id = n.note_id
		    ORDER BY ns.created_at, ns.sentence_id LIMIT 1
		) place ON true
		LEFT JOIN manuscript  m ON m.manuscript_id  = n.manuscript_id`

// ListNotesForHome returns a user's most-recently-touched active notes with a
// display context. Scratchpad notes show the scratchpad title; manuscript/
// sentence notes show the manuscript's display name (falls back to name).
func (db *DB) ListNotesForHome(ctx context.Context, username string, limit int) ([]HomeNote, error) {
	// Completed notes are INCLUDED (2026-09-09: All-notes shows them; the
	// landing grid drops them client-side via completed_at). Notes you hid
	// with the eye are NOT (2026-10-19) — they still count on your daily
	// tasks board, which reads its own query.
	rows, err := db.Pool.Query(ctx, homeNoteSelect+homeNoteFrom+`
		WHERE n.user_id = $1
		  AND n.deleted_at IS NULL
		  AND NOT EXISTS (SELECT 1 FROM note_hide h WHERE h.note_id = n.note_id AND h.username = $1)
		ORDER BY n.updated_at DESC
		LIMIT $2
	`, username, limit)
	if err != nil {
		return nil, fmt.Errorf("list notes for home: %w", err)
	}
	defer rows.Close()
	var out []HomeNote
	for rows.Next() {
		var h HomeNote
		var tagsJSON []byte
		if err := rows.Scan(&h.NoteID, &h.Color, &h.Body, &h.DefaultBody, &h.Priority, &h.TaskType, &h.Impact, &h.Blocked, &h.UpdatedAt,
			&h.ManuscriptID, &h.ScratchpadID, &h.SentenceID, &h.Context, &h.ScratchpadTitle, &h.SketchID, &tagsJSON, &h.CompletedAt, &h.PinnedAt); err != nil {
			return nil, fmt.Errorf("scan home note: %w", err)
		}
		if len(tagsJSON) > 0 {
			_ = json.Unmarshal(tagsJSON, &h.Tags) // best-effort; tags are decorative
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// GetHomeNoteByID: one note in the home-card shape, completed and
// soft-deleted included — the settings note modal shows any note the
// actions audit table references. Nil when the note isn't the user's.
func (db *DB) GetHomeNoteByID(ctx context.Context, username string, noteID int) (*HomeNote, error) {
	row := db.Pool.QueryRow(ctx, homeNoteSelect+`, n.deleted_at`+homeNoteFrom+`
		WHERE n.user_id = $1 AND n.note_id = $2
	`, username, noteID)
	var h HomeNote
	var tagsJSON []byte
	if err := row.Scan(&h.NoteID, &h.Color, &h.Body, &h.DefaultBody, &h.Priority, &h.TaskType, &h.Impact, &h.Blocked, &h.UpdatedAt,
		&h.ManuscriptID, &h.ScratchpadID, &h.SentenceID, &h.Context, &h.ScratchpadTitle, &h.SketchID, &tagsJSON,
		&h.CompletedAt, &h.PinnedAt, &h.DeletedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, fmt.Errorf("get home note %d: %w", noteID, err)
	}
	if len(tagsJSON) > 0 {
		_ = json.Unmarshal(tagsJSON, &h.Tags)
	}
	return &h, nil
}

// ListDailyTaskNotes: the daily-tasks page's deterministic "random" pick of
// a manuscript's live TASK notes. Determinism: rows created before dayStart
// (today's midnight in the configured timezone) ordered by md5(note_id ||
// seed) — same date + same data → same set. DoneToday marks notes that got
// points awarded since dayStart (already worked today).
// Returns ALL eligible candidates in the deterministic order — the caller
// applies the daily rules (ApplyDailyRules) and cuts to the page size.
// asOf (049): the board AS OF an instant — notes deleted or pinned after it
// still count (the live page passes now; the points backfill passes each
// event's scored_at).
func (db *DB) ListDailyTaskNotes(ctx context.Context, username string, manuscriptID int, seed string, dayStart, asOf time.Time) ([]HomeNote, error) {
	rows, err := db.Pool.Query(ctx, homeNoteSelect+`,
		       (EXISTS(
		           SELECT 1 FROM point_event pe
		           WHERE pe.note_id = n.note_id AND pe.scored_at >= $4
		       ) OR (n.completed_at IS NOT NULL AND n.completed_at >= $4)) AS done_today`+homeNoteFrom+`
		WHERE n.user_id = $1
		  AND (n.deleted_at IS NULL OR n.deleted_at > $5)
		  -- Completed tasks stay on TODAY'S page (the satisfaction of the
		  -- checkmark); they leave tomorrow.
		  AND (n.completed_at IS NULL OR n.completed_at >= $4)
		  AND n.manuscript_id = $2
		  AND n.created_at < $4
		  AND (n.pinned_at IS NULL OR n.pinned_at > $5)
		  AND EXISTS (SELECT 1 FROM task_type tt WHERE tt.name = n.task_type AND tt.is_task)
		ORDER BY md5(n.note_id::text || $3)
	`, username, manuscriptID, seed, dayStart, asOf)
	if err != nil {
		return nil, fmt.Errorf("list daily task notes: %w", err)
	}
	defer rows.Close()
	var out []HomeNote
	for rows.Next() {
		var h HomeNote
		var tagsJSON []byte
		if err := rows.Scan(&h.NoteID, &h.Color, &h.Body, &h.DefaultBody, &h.Priority, &h.TaskType, &h.Impact, &h.Blocked, &h.UpdatedAt,
			&h.ManuscriptID, &h.ScratchpadID, &h.SentenceID, &h.Context, &h.ScratchpadTitle, &h.SketchID, &tagsJSON, &h.CompletedAt, &h.PinnedAt, &h.DoneToday); err != nil {
			return nil, fmt.Errorf("scan daily task note: %w", err)
		}
		if len(tagsJSON) > 0 {
			_ = json.Unmarshal(tagsJSON, &h.Tags)
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// ListPinnedDailyNotes (048): the notes PINNED to a manuscript's daily-tasks
// board, most recently pinned first. Pins appear no matter what — no
// task-type, created-before-today or rule filter (the caller counts them
// against the rules' quotas). Like the day's pick, a pin completed today
// stays for the checkmark and leaves tomorrow; deleted notes never show.
func (db *DB) ListPinnedDailyNotes(ctx context.Context, username string, manuscriptID int, dayStart, asOf time.Time) ([]HomeNote, error) {
	rows, err := db.Pool.Query(ctx, homeNoteSelect+`,
		       (EXISTS(
		           SELECT 1 FROM point_event pe
		           WHERE pe.note_id = n.note_id AND pe.scored_at >= $3
		       ) OR (n.completed_at IS NOT NULL AND n.completed_at >= $3)) AS done_today`+homeNoteFrom+`
		WHERE n.user_id = $1
		  AND (n.deleted_at IS NULL OR n.deleted_at > $4)
		  AND (n.completed_at IS NULL OR n.completed_at >= $3)
		  AND n.manuscript_id = $2
		  AND n.pinned_at IS NOT NULL AND n.pinned_at <= $4
		ORDER BY n.pinned_at DESC, n.note_id DESC
	`, username, manuscriptID, dayStart, asOf)
	if err != nil {
		return nil, fmt.Errorf("list pinned daily notes: %w", err)
	}
	defer rows.Close()
	var out []HomeNote
	for rows.Next() {
		var h HomeNote
		var tagsJSON []byte
		if err := rows.Scan(&h.NoteID, &h.Color, &h.Body, &h.DefaultBody, &h.Priority, &h.TaskType, &h.Impact, &h.Blocked, &h.UpdatedAt,
			&h.ManuscriptID, &h.ScratchpadID, &h.SentenceID, &h.Context, &h.ScratchpadTitle, &h.SketchID, &tagsJSON, &h.CompletedAt, &h.PinnedAt, &h.DoneToday); err != nil {
			return nil, fmt.Errorf("scan pinned daily note: %w", err)
		}
		if len(tagsJSON) > 0 {
			_ = json.Unmarshal(tagsJSON, &h.Tags)
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// ListRecentNotesForUser (NOTE_UI_PLAN.md phase 2): the notes a user may
// PLACE somewhere — live notes they own, plus live notes others placed on
// (or linked to) one of othersVisible, the manuscripts on which the caller
// decided the user may see others' notes — minus the ones they hid,
// optionally filtered by text. The picker's feed. Order: the viewer's last
// 3 touched (focused / created / updated — note_touch, 058) newest touch
// first, then the rest newest-updated first.
func (db *DB) ListRecentNotesForUser(ctx context.Context, username, q string, limit int, othersVisible []int) ([]HomeNote, error) {
	if othersVisible == nil {
		othersVisible = []int{}
	}
	rows, err := db.Pool.Query(ctx, homeNoteSelect+`, n.user_id,
		       (SELECT mg.manuscript_id FROM sentence s JOIN migration mg ON mg.migration_id = s.migration_id
		        WHERE s.sentence_id = place.sentence_id) AS placed_manuscript_id`+homeNoteFrom+`
		WHERE n.deleted_at IS NULL
		  AND NOT EXISTS (SELECT 1 FROM note_hide h WHERE h.note_id = n.note_id AND h.username = $1)
		  AND (n.user_id = $1
		       OR EXISTS (SELECT 1 FROM note_sentence ns
		                  JOIN sentence s ON s.sentence_id = ns.sentence_id
		                  JOIN migration mg ON mg.migration_id = s.migration_id
		                  WHERE ns.note_id = n.note_id AND mg.manuscript_id = ANY($4::int[]))
		       OR n.manuscript_id = ANY($4::int[]))
		  AND ($2 = '' OR n.body ILIKE '%' || $2 || '%' OR n.default_body ILIKE '%' || $2 || '%')
		ORDER BY (SELECT t.touched_at FROM note_touch t WHERE t.note_id = n.note_id AND t.username = $1) DESC NULLS LAST,
		         n.updated_at DESC
		LIMIT $3
	`, username, q, limit, othersVisible)
	if err != nil {
		return nil, fmt.Errorf("list recent notes: %w", err)
	}
	defer rows.Close()
	var out []HomeNote
	for rows.Next() {
		var h HomeNote
		var tagsJSON []byte
		if err := rows.Scan(&h.NoteID, &h.Color, &h.Body, &h.DefaultBody, &h.Priority, &h.TaskType, &h.Impact, &h.Blocked, &h.UpdatedAt,
			&h.ManuscriptID, &h.ScratchpadID, &h.SentenceID, &h.Context, &h.ScratchpadTitle, &h.SketchID, &tagsJSON, &h.CompletedAt, &h.PinnedAt, &h.Owner, &h.PlacedManuscriptID); err != nil {
			return nil, fmt.Errorf("scan recent note: %w", err)
		}
		if len(tagsJSON) > 0 {
			_ = json.Unmarshal(tagsJSON, &h.Tags)
		}
		out = append(out, h)
	}
	return out, rows.Err()
}
