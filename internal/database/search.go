package database

// Readers for search (internal/search): everything of a user's that search
// reads, whole — the matching happens in Go, one rule for every source.

import (
	"context"
	"encoding/json"
	"fmt"
	"time"
)

// ListNotesForSearch: the user's notes that have text of their own — the
// notes their landing shows (live, not completed, not hidden), newest
// created first. A blank note only shows its default (its sentence, its
// sketch), which search finds at the source instead.
func (db *DB) ListNotesForSearch(ctx context.Context, username string) ([]HomeNote, error) {
	rows, err := db.Pool.Query(ctx, homeNoteSelect+`, n.created_at`+homeNoteFrom+`
		WHERE n.user_id = $1
		  AND n.deleted_at IS NULL
		  AND n.completed_at IS NULL
		  AND btrim(COALESCE(n.body, '')) <> ''
		  AND NOT EXISTS (SELECT 1 FROM note_hide h WHERE h.note_id = n.note_id AND h.username = $1)
		ORDER BY n.created_at DESC, n.note_id DESC
	`, username)
	if err != nil {
		return nil, fmt.Errorf("list notes for search: %w", err)
	}
	defer rows.Close()
	var out []HomeNote
	for rows.Next() {
		var h HomeNote
		var tagsJSON []byte
		if err := rows.Scan(&h.NoteID, &h.Color, &h.Body, &h.DefaultBody, &h.Priority, &h.TaskType, &h.Impact, &h.Blocked, &h.UpdatedAt,
			&h.ManuscriptID, &h.ScratchpadID, &h.SentenceID, &h.Context, &h.ScratchpadTitle, &h.SketchID, &tagsJSON, &h.CompletedAt, &h.PinnedAt,
			&h.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan search note: %w", err)
		}
		if len(tagsJSON) > 0 {
			_ = json.Unmarshal(tagsJSON, &h.Tags) // tags are decorative
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// SearchVariation: one live variation of the user's sketches, with the pad
// its widget lives in (nil when it has none, or that pad was deleted).
type SearchVariation struct {
	VariationID  int
	SketchID     string
	Ordinal      int
	State        string
	Text         string
	CreatedAt    time.Time
	ScratchpadID *int
	PadTitle     string
}

func (db *DB) ListVariationsForSearch(ctx context.Context, username string) ([]SearchVariation, error) {
	rows, err := db.Pool.Query(ctx, `
		SELECT v.variation_id, v.sketch_id, v.ordinal, v.state, v.text, v.created_at,
		       sp.scratchpad_id, COALESCE(sp.title, '')
		FROM variation v
		JOIN sketch s ON s.sketch_id = v.sketch_id
		LEFT JOIN scratchpad sp ON sp.scratchpad_id = v.scratchpad_id AND sp.deleted_at IS NULL
		WHERE s.user_id = $1 AND v.deleted_at IS NULL
		ORDER BY v.created_at DESC, v.variation_id DESC
	`, username)
	if err != nil {
		return nil, fmt.Errorf("list variations for search: %w", err)
	}
	defer rows.Close()
	var out []SearchVariation
	for rows.Next() {
		var v SearchVariation
		if err := rows.Scan(&v.VariationID, &v.SketchID, &v.Ordinal, &v.State, &v.Text, &v.CreatedAt, &v.ScratchpadID, &v.PadTitle); err != nil {
			return nil, fmt.Errorf("scan search variation: %w", err)
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// SentenceOrigins: when each sentence was first written — the creation
// time of the oldest row in its lineage (previous_sentence_id), since every
// migration re-inserts the whole manuscript. Ids it can't find are absent.
func (db *DB) SentenceOrigins(ctx context.Context, sentenceIDs []string) (map[string]time.Time, error) {
	out := make(map[string]time.Time, len(sentenceIDs))
	if len(sentenceIDs) == 0 {
		return out, nil
	}
	rows, err := db.Pool.Query(ctx, `
		WITH RECURSIVE chain AS (
			SELECT s.sentence_id AS hit, s.previous_sentence_id, s.created_at, 0 AS depth
			FROM sentence s WHERE s.sentence_id = ANY($1::text[])
			UNION ALL
			SELECT c.hit, p.previous_sentence_id, p.created_at, c.depth + 1
			FROM chain c JOIN sentence p ON p.sentence_id = c.previous_sentence_id
			WHERE c.depth < 10000
		)
		SELECT hit, min(created_at) FROM chain GROUP BY hit
	`, sentenceIDs)
	if err != nil {
		return nil, fmt.Errorf("sentence origins: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var t time.Time
		if err := rows.Scan(&id, &t); err != nil {
			return nil, fmt.Errorf("scan sentence origin: %w", err)
		}
		out[id] = t
	}
	return out, rows.Err()
}
