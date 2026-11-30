package handlers

// POST /api/manuscripts — in-app manuscript creation (Phase 1,
// MANUSCRIPT_LIFECYCLE_PLAN §2). v1 supports storage='local' only; github
// mode arrives with Phase 4 (repo picker + git_repo_access grants).

import (
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
	"github.com/slackwing/manuscript-studio/internal/manuscript"
)

type ManuscriptCreateHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
	Config       *config.Config
	Jobs         MigrationQueue // the bootstrap migration
}

func (h *ManuscriptCreateHandlers) HandleCreateManuscript(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return
	}

	var body struct {
		DisplayName string  `json:"display_name"`
		Name        string  `json:"name"`
		Storage     string  `json:"storage"`
		Birthday    *string `json:"birthday"`
		WordGoal    *int    `json:"word_goal"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	var birthday *time.Time
	if body.Birthday != nil && *body.Birthday != "" {
		t, err := time.Parse("2006-01-02", *body.Birthday)
		if err != nil {
			httperr.Write(w, http.StatusBadRequest, "birthday must be YYYY-MM-DD")
			return
		}
		birthday = &t
	}
	row, seedSHA, err := manuscript.Create(ctx, h.DB, h.Config, manuscript.New{
		DisplayName: body.DisplayName, Name: body.Name, Storage: body.Storage,
		Birthday: birthday, WordGoal: body.WordGoal, Creator: session.Username,
	})
	if err != nil {
		serviceError(w, r, "Failed to create manuscript", err)
		return
	}

	migrationID, err := h.Jobs.Enqueue(ctx, row, seedSHA)
	if err != nil && !errors.Is(err, database.ErrMigrationInProgress) {
		// Repo + row + grant all exist — don't roll back a working
		// manuscript over a bootstrap that can be retried via sync.
		log.Printf("create manuscript %q: bootstrap enqueue: %v", row.Name, err)
	}

	writeJSON(w, r, http.StatusCreated, map[string]interface{}{
		"manuscript":   row,
		"migration_id": migrationID,
		"commit_sha":   seedSHA,
	})
}
