// Package jobs runs the server's background work. Migrations is the one
// job that is triggered by requests (webhook, sync, push in local mode,
// manuscript creation) and by boot (a segmenter change); it outlives the
// request that queued it, so it belongs to the process, not to a handler.
package jobs

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/migrations"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/repos"
)

// shutdownGrace: how long Shutdown waits for cancelled runs to unwind.
const shutdownGrace = 5 * time.Second

// ErrShuttingDown: the process is stopping; nothing new is queued.
var ErrShuttingDown = errors.New("shutting down: not starting a migration")

// Migration is one queued run.
type Migration struct {
	ID         int
	Manuscript *models.Manuscript
	Commit     string // as requested ("HEAD" or a SHA); resolved by git prep
}

// Migrations runs migrations in the background: one at a time per git
// checkout (repos.Lock), each bounded by Timeout from the moment it holds
// the lock, all under the runner's context so Shutdown can stop them.
type Migrations struct {
	DB        *database.DB
	Config    *config.Config
	Processor *migrations.Processor
	Timeout   time.Duration

	// work runs one migration holding its checkout's lock; tests replace it.
	work func(ctx context.Context, log *slog.Logger, m Migration, repo *migrations.GitRepository) error

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
	mu     sync.Mutex
	closed bool
}

// NewMigrations builds the runner; its runs stop when Shutdown says so.
func NewMigrations(db *database.DB, cfg *config.Config, p *migrations.Processor) *Migrations {
	r := &Migrations{DB: db, Config: cfg, Processor: p, Timeout: 5 * time.Minute}
	r.ctx, r.cancel = context.WithCancel(context.Background())
	r.work = r.migrate
	return r
}

// Enqueue reserves a pending migration keyed by (manuscript, commit,
// segmenter) and starts it. database.ErrMigrationInProgress when an
// identical one already exists — dedupe is by the literal commit, so two
// concurrent "HEAD" requests collide on purpose. The repo is resolved now
// so a broken registry reference fails the request, not the background run.
func (r *Migrations) Enqueue(ctx context.Context, m *models.Manuscript, commit string) (int, error) {
	if _, err := repos.For(r.Config, m); err != nil {
		return 0, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return 0, ErrShuttingDown
	}
	id, err := r.DB.CreatePendingMigration(ctx, m.ManuscriptID, commit, r.Processor.SegmenterVersion())
	if err != nil {
		if errors.Is(err, database.ErrMigrationInProgress) {
			return 0, err
		}
		return 0, fmt.Errorf("CreatePendingMigration: %w", err)
	}
	r.wg.Add(1)
	go r.run(Migration{ID: id, Manuscript: m, Commit: commit})
	return id, nil
}

// ResegmentStale re-queues each manuscript's latest commit when its
// migration was produced by a different segmenter than this binary carries:
// the segmenter is part of every sentence id, so a deploy that bumps the
// vendored segman must re-segment. Errors are logged, never fatal.
func (r *Migrations) ResegmentStale(ctx context.Context) {
	current := r.Processor.SegmenterVersion()
	rows, err := r.DB.ListManuscripts(ctx)
	if err != nil {
		slog.Warn("resegment check: list manuscripts", slog.Any("err", err))
		return
	}
	for _, m := range rows {
		latest, err := r.DB.GetLatestMigration(ctx, m.ManuscriptID)
		if err != nil {
			slog.Warn("resegment check: latest migration", slog.String("manuscript", m.Name), slog.Any("err", err))
			continue
		}
		if latest == nil || latest.Segmenter == current {
			continue
		}
		id, err := r.Enqueue(ctx, m, latest.CommitHash)
		switch {
		case errors.Is(err, database.ErrMigrationInProgress):
			slog.Info("resegment: already queued", slog.String("manuscript", m.Name), slog.String("commit", latest.CommitHash))
		case err != nil:
			slog.Warn("resegment", slog.String("manuscript", m.Name), slog.Any("err", err))
		default:
			slog.Info("resegment: re-migrating", slog.String("manuscript", m.Name),
				slog.String("from", latest.Segmenter), slog.String("to", current),
				slog.String("commit", latest.CommitHash), slog.Int("migration_id", id))
		}
	}
}

// Shutdown stops queueing and waits for the runs in flight. When ctx ends
// first, it cancels them — a cancelled run rolls back (the processor writes
// in one transaction) and is marked 'error'; the next boot's recovery
// covers any row it could not mark — then returns ctx's error.
func (r *Migrations) Shutdown(ctx context.Context) error {
	r.mu.Lock()
	r.closed = true
	r.mu.Unlock()
	done := make(chan struct{})
	go func() { r.wg.Wait(); close(done) }()
	select {
	case <-done:
		r.cancel()
		return nil
	case <-ctx.Done():
		r.cancel()
		// A git command that ignores its context must not hold the process.
		select {
		case <-done:
		case <-time.After(shutdownGrace):
		}
		return ctx.Err()
	}
}

// run is the background body: it must leave the pending row 'done' or
// 'error', whatever happens.
func (r *Migrations) run(m Migration) {
	defer r.wg.Done()
	mlog := slog.Default().With(
		slog.Int("migration_id", m.ID),
		slog.Int("manuscript_id", m.Manuscript.ManuscriptID),
		slog.String("manuscript", m.Manuscript.Name),
		slog.String("requested_commit", m.Commit),
	)
	fail := func(what string, err error) {
		mlog.Warn(what, slog.Any("err", err))
		if mErr := r.DB.MarkMigrationError(context.Background(), m.ID, err.Error()); mErr != nil {
			mlog.Warn("also failed to record error on row", slog.Any("err", mErr))
		}
	}
	repo, err := repos.For(r.Config, m.Manuscript)
	if err != nil {
		fail("git repo resolution failed", err) // config drift since Enqueue
		return
	}
	// The timeout starts once the lock is held, so a queued migration gets
	// its full budget when it actually runs.
	unlock := repos.Lock(repo.Path)
	defer unlock()
	if err := r.ctx.Err(); err != nil {
		fail("not started", ErrShuttingDown)
		return
	}
	ctx, cancel := context.WithTimeout(r.ctx, r.Timeout)
	defer cancel()
	if err := r.work(ctx, mlog, m, repo); err != nil {
		var done processorFailed
		if errors.As(err, &done) {
			mlog.Warn("processor failed", slog.Any("err", done.err)) // Run marked the row
			return
		}
		fail("migration failed", err)
	}
}

// processorFailed: Processor.Run already marked the row 'error'.
type processorFailed struct{ err error }

func (e processorFailed) Error() string { return e.err.Error() }

// migrate is the real work: git prep, push provenance, then the processor.
func (r *Migrations) migrate(ctx context.Context, mlog *slog.Logger, m Migration, repo *migrations.GitRepository) error {
	mlog.Info("migration started")
	prepared, err := repo.Prepare(ctx, m.Commit, func(format string, args ...any) {
		mlog.Warn(fmt.Sprintf(format, args...))
	})
	if err != nil {
		return fmt.Errorf("git prep: %w", err)
	}
	mlog.Info("git prep complete",
		slog.String("commit", prepared.CommitHash),
		slog.String("branch", prepared.BranchName),
		slog.Int("bytes", len(prepared.Content)),
	)

	// Push provenance: suggestions the push handler stamped with the commit
	// it wrote are applied BY CONSTRUCTION once that commit is in the
	// migrated history — verified here, the one place holding both the
	// checkout and the incoming commit, and handed to the processor's
	// settle. A squash merge discards the pushed commit's object, so
	// IsAncestor fails and settle falls back to text matching — degraded,
	// never wrong.
	var appliedPushCommits []string
	if parent, pErr := r.DB.GetLatestMigration(ctx, m.Manuscript.ManuscriptID); pErr == nil && parent != nil {
		if shas, sErr := r.DB.GetPendingPushedCommits(ctx, parent.MigrationID); sErr == nil {
			for _, sha := range shas {
				if repo.IsAncestor(ctx, sha, prepared.CommitHash) {
					appliedPushCommits = append(appliedPushCommits, sha)
				}
			}
		} else {
			mlog.Warn("pending pushed commits lookup failed (text-match settle only)", slog.Any("err", sErr))
		}
	}

	result, err := r.Processor.Run(ctx, mlog, m.ID, m.Manuscript.ManuscriptID, prepared.CommitHash, prepared.BranchName, prepared.Content, appliedPushCommits)
	if err != nil {
		return processorFailed{err}
	}
	mlog.Info("migration done", slog.String("result", result.Message))
	return nil
}
