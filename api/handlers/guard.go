package handlers

import (
	"context"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/slackwing/manuscript-studio/internal/database"
)

// Resource names where a request's manuscript comes from — the URL piece
// the route guard resolves before the handler runs.
type Resource int

const (
	// ByManuscript: the {manuscript_id} path parameter.
	ByManuscript Resource = iota + 1
	// ByManuscriptQuery: the ?manuscript_id= query parameter.
	ByManuscriptQuery
	// ByMigration: the {migration_id} path parameter's manuscript.
	ByMigration
	// BySentence: the {sentence_id} path parameter's manuscript.
	BySentence
)

func (r Resource) String() string {
	switch r {
	case ByManuscript:
		return "{manuscript_id}"
	case ByManuscriptQuery:
		return "?manuscript_id="
	case ByMigration:
		return "{migration_id}"
	case BySentence:
		return "{sentence_id}"
	}
	return "?"
}

// AnyRole, as a route's action, admits any role row on the manuscript —
// for surfaces that are not the book itself (a pointer's daily tasks, the
// manuscript's name and settings, recency stamps).
const AnyRole = anyRole

type manuscriptKey struct{}

// ManuscriptID is the manuscript the route guard resolved and authorized
// for this request. Handlers behind a manuscript guard read it here instead
// of re-deriving (and re-checking) it.
func ManuscriptID(r *http.Request) int {
	id, _ := r.Context().Value(manuscriptKey{}).(int)
	return id
}

// Need is the route guard for manuscript-scoped routes: it resolves the
// request's manuscript from `from`, requires `action` on it (no role → 404,
// role without the action → 403), and hands the id to the handler. The
// route table (api/routes.go) is the one place guards are declared.
func Need(db *database.DB, action string, from Resource) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			id, status, msg := resolveManuscript(r, db, from)
			if status != 0 {
				http.Error(w, msg, status)
				return
			}
			if !requireAction(w, r, db, id, action) {
				return
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), manuscriptKey{}, id)))
		})
	}
}

func resolveManuscript(r *http.Request, db *database.DB, from Resource) (id, status int, msg string) {
	ctx := r.Context()
	switch from {
	case ByManuscript, ByManuscriptQuery:
		raw := chi.URLParam(r, "manuscript_id")
		if from == ByManuscriptQuery {
			raw = r.URL.Query().Get("manuscript_id")
		}
		n, err := strconv.Atoi(raw)
		if err != nil || n <= 0 {
			return 0, http.StatusBadRequest, "manuscript_id required"
		}
		return n, 0, ""
	case ByMigration:
		n, err := strconv.Atoi(chi.URLParam(r, "migration_id"))
		if err != nil || n <= 0 {
			return 0, http.StatusBadRequest, "Invalid migration_id"
		}
		m, err := db.GetMigrationByID(ctx, n)
		if err != nil {
			return 0, http.StatusInternalServerError, "Failed to load migration"
		}
		if m == nil {
			return 0, http.StatusNotFound, "Migration not found"
		}
		return m.ManuscriptID, 0, ""
	case BySentence:
		sid := chi.URLParam(r, "sentence_id")
		if sid == "" {
			return 0, http.StatusBadRequest, "sentence_id required"
		}
		migrationID, err := db.GetMigrationIDForSentence(ctx, sid)
		if err != nil {
			return 0, http.StatusInternalServerError, "Failed to load sentence"
		}
		if migrationID == 0 {
			return 0, http.StatusNotFound, "Sentence not found"
		}
		m, err := db.GetMigrationByID(ctx, migrationID)
		if err != nil {
			return 0, http.StatusInternalServerError, "Failed to load migration"
		}
		if m == nil {
			return 0, http.StatusNotFound, "Migration not found"
		}
		return m.ManuscriptID, 0, ""
	}
	return 0, http.StatusInternalServerError, "route guard: unknown resource"
}
