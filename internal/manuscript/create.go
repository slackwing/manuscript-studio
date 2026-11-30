// Package manuscript holds the manuscript lifecycle steps that are more
// than one write: creating one is rows, roles, a git repository and its
// first commit, all or nothing.
package manuscript

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/problem"
	"github.com/slackwing/manuscript-studio/internal/repos"
)

// New is a manuscript to create.
type New struct {
	DisplayName string
	Name        string // the repo name; derived from DisplayName when empty
	Storage     string // "" or models.StorageLocal (github-mode creation is not built)
	Birthday    *time.Time
	WordGoal    *int
	Creator     string // gets admin + author
}

// The file and the first commit's message every new manuscript starts with.
const (
	FilePath      = "book.manuscript"
	SeedMessage   = "Initial manuscript"
	creatorAdmin  = "admin"
	creatorAuthor = "author"
)

// Create makes the manuscript: its row (and meta), the creator's roles, a
// local repository and its seed commit, in one transaction with the git
// work inside it — a failure anywhere rolls the rows back and removes the
// repository directory this call made (one that was already there is never
// removed), so a retry is never blocked by a half-created name. Returns the
// row and the seed commit; problem errors for the caller's mistakes
// (invalid input, a taken name).
func Create(ctx context.Context, db *database.DB, cfg *config.Config, in New) (*models.Manuscript, string, error) {
	display := strings.TrimSpace(in.DisplayName)
	if display == "" {
		return nil, "", problem.Invalidf("display_name is required")
	}
	if in.Storage != "" && in.Storage != models.StorageLocal {
		return nil, "", problem.Invalidf("only storage \"local\" is supported (github-mode creation is not built yet)")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" {
		name = Slugify(display)
	}
	if err := cfg.ValidateLocalName(name); err != nil {
		return nil, "", problem.Invalidf("invalid name: %v", err)
	}
	if in.WordGoal != nil && *in.WordGoal < 1 {
		return nil, "", problem.Invalidf("word_goal must be positive")
	}

	var row *models.Manuscript
	var seedSHA, madeDir string
	err := db.InTx(ctx, func(tx *database.DB) error {
		var err error
		if row, err = tx.CreateLocalManuscript(ctx, name, FilePath, display); err != nil {
			return err
		}
		if in.Birthday != nil || in.WordGoal != nil {
			if row, err = tx.UpdateManuscriptMeta(ctx, row.ManuscriptID, in.Birthday, in.WordGoal, nil); err != nil {
				return fmt.Errorf("meta: %w", err)
			}
		}
		// Admin to manage the book; author because whoever mints a
		// manuscript is presumed to be writing it (reassign in settings).
		for _, role := range []string{creatorAdmin, creatorAuthor} {
			if err := tx.GrantRole(ctx, in.Creator, row.ManuscriptID, role); err != nil {
				return fmt.Errorf("grant %s: %w", role, err)
			}
		}
		gitRepo, err := repos.For(cfg, row)
		if err != nil {
			return fmt.Errorf("resolve repo: %w", err)
		}
		if _, statErr := os.Stat(gitRepo.Path); os.IsNotExist(statErr) {
			madeDir = gitRepo.Path
		}
		if err := gitRepo.InitLocal(ctx); err != nil {
			return fmt.Errorf("init repo: %w", err)
		}
		if seedSHA, err = gitRepo.CommitSeedFile(ctx, SeedContent(display), SeedMessage, repos.ServerAuthor, repos.ServerEmail); err != nil {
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
			return nil, "", problem.Conflictf("a manuscript named %q already exists", name)
		}
		return nil, "", err
	}
	return row, seedSHA, nil
}

// SeedContent is the new manuscript's file: `&title{<Title>}` — the house
// heading command (command.js renders &title as the title page) — and
// centred chapter headings (per Slackwing, 2026-08-21; deletable like any
// sentence). Never empty, so docx import, which files a composed
// suggestion, always has a committed sentence to anchor to. Braces would
// break command parsing, so they become parentheses.
func SeedContent(displayName string) []byte {
	clean := strings.NewReplacer("{", "(", "}", ")").Replace(displayName)
	return []byte("&title{" + clean + "}\n\n&meta{chapter-align}{center}\n")
}

var slugCleanup = regexp.MustCompile(`[^a-z0-9]+`)

// Slugify: "The Argument" → "the-argument". An empty result fails name
// validation.
func Slugify(s string) string {
	s = strings.ToLower(s)
	s = slugCleanup.ReplaceAllString(s, "-")
	return strings.Trim(s, "-")
}
