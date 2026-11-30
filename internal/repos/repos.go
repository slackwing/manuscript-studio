package repos

// Package repos owns a manuscript's git checkout: resolving its row (+
// config's git_repos credential registry) into the migrations.GitRepository
// every git operation runs through, the per-checkout lock those operations
// take, and the startup reconciliation that moves legacy state into the
// current shape (MANUSCRIPT_LIFECYCLE_PLAN Phase 0).

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"

	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/migrations"
	"github.com/slackwing/manuscript-studio/internal/models"
)

// Commits made by the server itself (seeds, local commits) carry this
// author; user-attributed commits pass the username instead.
const (
	ServerAuthor = "manuscript-studio"
	ServerEmail  = "manuscript-studio@localhost"
)

// locks serializes every git operation per checkout path — migrations,
// pushes, seeds, warm clones. Concurrent runs (a webhook push and a manual
// sync for different commits, or two manuscripts sharing one clone) would
// otherwise race on the checkout (index.lock) and both carry notes forward
// from the same parent migration. A manuscript always resolves to exactly
// one path.
var locks sync.Map // checkout path → *sync.Mutex

// Lock takes the checkout's lock; call the returned func to release it.
func Lock(path string) (unlock func()) {
	v, _ := locks.LoadOrStore(path, &sync.Mutex{})
	mu := v.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

// For resolves the row into a ready-to-use GitRepository.
// github mode requires a git_repos registry entry (credentials live only in
// config); local mode needs nothing but the repos dir.
func For(cfg *config.Config, m *models.Manuscript) (*migrations.GitRepository, error) {
	switch m.Storage {
	case models.StorageLocal:
		return &migrations.GitRepository{
			Path:     cfg.GitLocalDir(m.Name),
			Branch:   m.Branch(),
			FilePath: m.FilePath,
			Local:    true,
		}, nil
	default: // github
		rc := cfg.GetGitRepo(m.GitRepoName)
		if rc == nil {
			return nil, fmt.Errorf("manuscript %q references git repo %q which is not in the git_repos registry", m.Name, m.GitRepoName)
		}
		return &migrations.GitRepository{
			Path:      cfg.GitRemoteDir(rc.Name),
			Branch:    m.Branch(),
			RemoteURL: rc.CloneURL(),
			FilePath:  m.FilePath,
			AuthToken: rc.AuthToken,
		}, nil
	}
}

// MigrateLayout moves flat legacy checkouts (ReposDir/<name>) into
// ReposDir/git/remote/<name>. Idempotent; errors are logged, never fatal —
// a missed move just means the next sync re-clones.
func MigrateLayout(cfg *config.Config) {
	root := cfg.ReposDir()
	entries, err := os.ReadDir(root)
	if err != nil {
		return // no repos dir yet — nothing to migrate
	}

	// Dev-style configs point a repo's clone URL at a directory INSIDE
	// repos_dir (the fixture repo is its own origin). Those are origins,
	// not checkouts — moving them would break every clone/pull against
	// them, so they stay put.
	isOrigin := make(map[string]bool)
	for _, g := range cfg.GitRepos {
		if g.URL != "" {
			if abs, err := filepath.Abs(g.URL); err == nil {
				isOrigin[filepath.Clean(abs)] = true
			}
		}
	}

	for _, e := range entries {
		if !e.IsDir() || e.Name() == "git" {
			continue
		}
		src := filepath.Join(root, e.Name())
		if abs, err := filepath.Abs(src); err == nil && isOrigin[filepath.Clean(abs)] {
			continue
		}
		if _, err := os.Stat(filepath.Join(src, ".git")); err != nil {
			continue // not a git checkout; leave it alone
		}
		dst := cfg.GitRemoteDir(e.Name())
		if _, err := os.Stat(dst); err == nil {
			continue // already migrated (or name collision — don't clobber)
		}
		if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
			log.Printf("repos layout: mkdir %s: %v", filepath.Dir(dst), err)
			continue
		}
		if err := os.Rename(src, dst); err != nil {
			log.Printf("repos layout: move %s -> %s: %v", src, dst, err)
			continue
		}
		log.Printf("repos layout: moved %s -> %s", src, dst)
	}
}

// Reconcile upserts every legacy config manuscripts: entry into the
// manuscript table (name/storage/git_repo_name/git_branch), warms missing
// checkouts, and expands legacy grants. Runs once at startup, after
// MigrateLayout. Errors are logged, never fatal.
func Reconcile(ctx context.Context, db *database.DB, cfg *config.Config) {
	for _, m := range cfg.Manuscripts {
		cloneURL := m.Repository.CloneURL()
		if cloneURL == "" {
			log.Printf("reconcile: manuscript %q has neither slug nor url; skipping", m.Name)
			continue
		}
		branch := m.Repository.Branch
		if branch == "" {
			branch = "main"
		}
		row, err := db.ReconcileManuscriptFromConfig(ctx, m.Name, cloneURL, m.Repository.Path, m.Name, branch)
		if err != nil {
			log.Printf("reconcile: %v", err)
			continue
		}
		if row.Name != m.Name {
			// Row predates 037 and was already named differently — surface it.
			log.Printf("reconcile: config manuscript %q maps to existing row named %q (manuscript_id=%d); config name ignored",
				m.Name, row.Name, row.ManuscriptID)
		}
	}

	// Warm missing checkouts: since the git/remote split, clones live apart
	// from their config-listed origins and would otherwise only materialize
	// at the first migration — leaving readyz "degraded" forever on a fresh
	// install. Failures are logged; the next sync retries.
	for i := range cfg.GitRepos {
		g := &cfg.GitRepos[i]
		url := g.CloneURL()
		if url == "" {
			continue
		}
		// Branch comes from a bound manuscript row (clone -b fails on a
		// nonexistent branch); a repo with no manuscripts yet can wait for
		// its first sync.
		rows, err := db.GetManuscriptsByGitRepoName(ctx, g.Name)
		if err != nil || len(rows) == 0 {
			continue
		}
		repo := &migrations.GitRepository{
			Path:      cfg.GitRemoteDir(g.Name),
			Branch:    rows[0].Branch(),
			RemoteURL: url,
			AuthToken: g.AuthToken,
		}
		if _, err := os.Stat(repo.Path); err == nil {
			continue
		}
		unlock := Lock(repo.Path)
		cloneErr := repo.Clone(ctx)
		unlock()
		if cloneErr != nil {
			log.Printf("reconcile: warm clone %q: %v", g.Name, cloneErr)
		}
	}

	// Expand any legacy manuscript_access grants into role rows (same
	// power-set expansion as changeset 038). Idempotent; covers grants that
	// landed AFTER 038 ran — e.g. admin-upsert during an install whose
	// manuscript rows only appear at this startup's reconcile.
	if err := db.ExpandLegacyGrants(ctx); err != nil {
		log.Printf("reconcile: expand legacy grants: %v", err)
	}
}
