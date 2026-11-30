package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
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
			id, err := resolveManuscript(r, db, from)
			var d denial
			switch {
			case errors.As(err, &d):
				httperr.Write(w, d.status, d.msg)
				return
			case err != nil:
				serverError(w, r, "Failed to resolve the manuscript", err)
				return
			}
			if !requireAction(w, r, db, id, action) {
				return
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), manuscriptKey{}, id)))
		})
	}
}

// denial is a 4xx the guard answers itself (bad or unknown id); any other
// error from resolveManuscript is a failure to look it up.
type denial struct {
	status int
	msg    string
}

func (d denial) Error() string { return d.msg }

func resolveManuscript(r *http.Request, db *database.DB, from Resource) (int, error) {
	ctx := r.Context()
	byMigration := func(n int) (int, error) {
		m, err := db.GetMigrationByID(ctx, n)
		if err != nil {
			return 0, fmt.Errorf("load migration %d: %w", n, err)
		}
		if m == nil {
			return 0, denial{http.StatusNotFound, "Migration not found"}
		}
		return m.ManuscriptID, nil
	}
	switch from {
	case ByManuscript, ByManuscriptQuery:
		raw := chi.URLParam(r, "manuscript_id")
		if from == ByManuscriptQuery {
			raw = r.URL.Query().Get("manuscript_id")
		}
		n, err := strconv.Atoi(raw)
		if err != nil || n <= 0 {
			return 0, denial{http.StatusBadRequest, "manuscript_id required"}
		}
		return n, nil
	case ByMigration:
		n, err := strconv.Atoi(chi.URLParam(r, "migration_id"))
		if err != nil || n <= 0 {
			return 0, denial{http.StatusBadRequest, "Invalid migration_id"}
		}
		return byMigration(n)
	case BySentence:
		sid := chi.URLParam(r, "sentence_id")
		if sid == "" {
			return 0, denial{http.StatusBadRequest, "sentence_id required"}
		}
		migrationID, err := db.GetMigrationIDForSentence(ctx, sid)
		if err != nil {
			return 0, fmt.Errorf("load sentence %s: %w", sid, err)
		}
		if migrationID == 0 {
			return 0, denial{http.StatusNotFound, "Sentence not found"}
		}
		return byMigration(migrationID)
	}
	return 0, fmt.Errorf("route guard: unknown resource %d", from)
}
