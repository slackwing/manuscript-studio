package handlers

// POST /api/manuscripts — in-app manuscript creation (Phase 1,
// MANUSCRIPT_LIFECYCLE_PLAN §2). v1 supports storage='local' only; github
// mode arrives with Phase 4 (repo picker + git_repo_access grants).

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/repos"
)

type ManuscriptCreateHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
	Config       *config.Config
	Jobs         MigrationQueue // the bootstrap migration
}

// The seeded file: `&title{<Title>}` — the house heading command (markdown
// # headers are deprecated; command.js structuralForm renders &title as the
// book's title page). Never empty, so docx import (which files a composed
// suggestion) always has a committed sentence to anchor to (§6). Braces
// would break command parsing, so they become parentheses.
func seedContent(displayName string) []byte {
	clean := strings.NewReplacer("{", "(", "}", ")").Replace(displayName)
	// Centered chapter headings by default (per Slackwing, 2026-08-21) —
	// deletable like any sentence if a book wants left-aligned.
	return []byte("&title{" + clean + "}\n\n&meta{chapter-align}{center}\n")
}

var slugCleanup = regexp.MustCompile(`[^a-z0-9]+`)

// slugify: "The Argument" → "the-argument". Empty result is the caller's
// problem (validated against ValidateLocalName).
func slugify(s string) string {
	s = strings.ToLower(s)
	s = slugCleanup.ReplaceAllString(s, "-")
	return strings.Trim(s, "-")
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
	body.DisplayName = strings.TrimSpace(body.DisplayName)
	if body.DisplayName == "" {
		httperr.Write(w, http.StatusBadRequest, "display_name is required")
		return
	}
	if body.Storage != "" && body.Storage != models.StorageLocal {
		httperr.Write(w, http.StatusBadRequest, "only storage \"local\" is supported (github-mode creation is not built yet)")
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" {
		name = slugify(body.DisplayName)
	}
	if err := h.Config.ValidateLocalName(name); err != nil {
		httperr.Write(w, http.StatusBadRequest, "invalid name: "+err.Error())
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
	if body.WordGoal != nil && *body.WordGoal < 1 {
		httperr.Write(w, http.StatusBadRequest, "word_goal must be positive")
		return
	}

	// One transaction for the rows (manuscript, meta, the creator's roles)
	// with the git side inside it: a failure anywhere rolls the rows back
	// and removes the repo directory this request made — a retry is never
	// blocked by a half-created name or a leftover repo. (A directory that
	// was already there is never removed.)
	var row *models.Manuscript
	var seedSHA, madeDir string
	err = h.DB.InTx(ctx, func(tx *database.DB) error {
		var err error
		if row, err = tx.CreateLocalManuscript(ctx, name, "book.manuscript", body.DisplayName); err != nil {
			return err
		}
		if birthday != nil || body.WordGoal != nil {
			if row, err = tx.UpdateManuscriptMeta(ctx, row.ManuscriptID, birthday, body.WordGoal, nil); err != nil {
				return fmt.Errorf("meta: %w", err)
			}
		}
		// The creator gets ADMIN + AUTHOR (v3.2): admin to manage the book,
		// author because whoever mints a manuscript is presumed to be
		// writing it — reassign in settings when that's not the case.
		for _, role := range []string{"admin", "author"} {
			if err := tx.GrantRole(ctx, session.Username, row.ManuscriptID, role); err != nil {
				return fmt.Errorf("grant %s: %w", role, err)
			}
		}
		gitRepo, err := repos.For(h.Config, row)
		if err != nil {
			return fmt.Errorf("resolve repo: %w", err)
		}
		if _, statErr := os.Stat(gitRepo.Path); os.IsNotExist(statErr) {
			madeDir = gitRepo.Path
		}
		if err := gitRepo.InitLocal(ctx); err != nil {
			return fmt.Errorf("init repo: %w", err)
		}
		if seedSHA, err = gitRepo.CommitSeedFile(ctx, seedContent(body.DisplayName), "Initial manuscript", repos.ServerAuthor, repos.ServerEmail); err != nil {
			return fmt.Errorf("seed: %w", err)
		}
		return nil
	})
	if err != nil {
		if madeDir != "" {
			if rmErr := os.RemoveAll(madeDir); rmErr != nil {
				log.Printf("create manuscript %q: removing %s: %v", name, madeDir, rmErr)
			}
		}
		if errors.Is(err, database.ErrDuplicateManuscriptName) {
			httperr.Write(w, http.StatusConflict, fmt.Sprintf("a manuscript named %q already exists", name))
			return
		}
		serverError(w, r, "Failed to create manuscript", err)
		return
	}

	migrationID, err := h.Jobs.Enqueue(ctx, row, seedSHA)
	if err != nil && !errors.Is(err, database.ErrMigrationInProgress) {
		// Repo + row + grant all exist — don't roll back a working
		// manuscript over a bootstrap that can be retried via sync.
		log.Printf("create manuscript %q: bootstrap enqueue: %v", name, err)
	}

	writeJSON(w, r, http.StatusCreated, map[string]interface{}{
		"manuscript":   row,
		"migration_id": migrationID,
		"commit_sha":   seedSHA,
	})
}
