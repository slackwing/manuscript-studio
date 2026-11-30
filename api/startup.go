package api

import (
	"context"
	"fmt"
	"log/slog"
	"sync"

	"github.com/slackwing/manuscript-studio/internal/repos"
)

// bootRun holds the background work Start launched, so Shutdown can stop it.
type bootRun struct {
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

// bootTask is one named piece of startup work; it returns a summary for
// the log ("" when there was nothing to do).
type bootTask struct {
	name string
	run  func(ctx context.Context) (string, error)
}

// Start does the boot work, in order (HTTP review F13 — it was nine loose
// goroutines on context.Background(), unordered and never stopped):
//
//  1. Now, before serving: rows a crashed process left pending/running
//     are marked 'error', so the next request for that commit can run.
//  2. In the background, in order — the reconcile creates the rows the
//     resegment reads: the repos layout move, the registry reconcile,
//     then re-segmenting manuscripts a newer segman changed.
//  3. In the background, in order, each idempotent: the data fixes.
//  4. The wordcount cron (a no-op unless enabled).
//
// Everything runs under one context that Shutdown cancels and waits on.
func (s *Server) Start(ctx context.Context) {
	if n, err := s.dbWrapper.RecoverInterruptedMigrations(ctx); err != nil {
		slog.Warn("boot: recover interrupted migrations", slog.Any("err", err))
	} else if n > 0 {
		slog.Info("boot: recovered interrupted migrations", slog.Int("count", n))
	}

	bg, cancel := context.WithCancel(context.Background())
	s.boot.cancel = cancel
	s.goBoot(bg, []bootTask{
		{"repos layout", func(context.Context) (string, error) { repos.MigrateLayout(s.config); return "", nil }},
		{"registry reconcile", func(ctx context.Context) (string, error) { repos.Reconcile(ctx, s.dbWrapper, s.config); return "", nil }},
		{"resegment", func(ctx context.Context) (string, error) { s.jobs.ResegmentStale(ctx); return "", nil }},
	})
	s.goBoot(bg, []bootTask{
		// 049: classify points scored before the daily/other flag existed.
		{"points daily flags", func(ctx context.Context) (string, error) {
			d, o, err := s.dbWrapper.BackfillPointDailyFlags(ctx, "", s.config.WordcountHistory.Location())
			return counted(d+o, fmt.Sprintf("%d daily, %d other", d, o)), err
		}},
		// 052: every note's default text (shown while its own text is blank).
		{"note defaults", func(ctx context.Context) (string, error) {
			n, err := s.dbWrapper.BackfillNoteDefaults(ctx)
			return counted(n, fmt.Sprintf("%d filled", n)), err
		}},
		// 2026-11-25: a &placeholder's old {details} become a sticky note on
		// the placeholder (PLACEHOLDER_PLAN.md v2).
		{"placeholder details", func(ctx context.Context) (string, error) {
			n, err := s.dbWrapper.BackfillPlaceholderDetailNotes(ctx)
			return counted(n, fmt.Sprintf("%d note(s) created", n)), err
		}},
		// 017: a variation's home scratchpad, for variations created before
		// homes were tracked (only rows still NULL).
		{"variation homes", func(ctx context.Context) (string, error) {
			n, err := s.dbWrapper.BackfillVariationHomes(ctx)
			return counted(n, fmt.Sprintf("%d variation(s)", n)), err
		}},
		// NOTE_PLACEMENTS_PLAN.md: the pad index re-mirrored from the live
		// pad docs (the doc is the truth).
		{"note placements", func(ctx context.Context) (string, error) {
			n, err := s.dbWrapper.ReconcileNotePlacements(ctx)
			return fmt.Sprintf("%d pads synced", n), err
		}},
	})
	s.boot.wg.Add(1)
	go func() {
		defer s.boot.wg.Done()
		s.RunWordcountCron(bg)
	}()
}

// goBoot runs tasks one after another in a background goroutine, stopping
// early when ctx is cancelled; a failure is logged and the next task runs.
func (s *Server) goBoot(ctx context.Context, tasks []bootTask) {
	s.boot.wg.Add(1)
	go func() {
		defer s.boot.wg.Done()
		for _, t := range tasks {
			if ctx.Err() != nil {
				return
			}
			summary, err := t.run(ctx)
			switch {
			case err != nil:
				slog.Warn("boot: "+t.name, slog.Any("err", err))
			case summary != "":
				slog.Info("boot: "+t.name, slog.String("result", summary))
			}
		}
	}()
}

// counted: the summary when something changed, else "".
func counted(n int, summary string) string {
	if n == 0 {
		return ""
	}
	return summary
}

// Shutdown stops the server's background work, after the HTTP server has
// stopped taking requests: migrations stop queueing and the ones in flight
// finish (or are cancelled at ctx's deadline, jobs.Migrations.Shutdown);
// then the boot tasks and the cron are cancelled and waited for.
func (s *Server) Shutdown(ctx context.Context) error {
	err := s.jobs.Shutdown(ctx)
	if s.boot.cancel != nil {
		s.boot.cancel()
	}
	// The session store's expiry sweep stops with the rest (it ran on past
	// the database pool's close).
	if s.sessionStore != nil {
		s.sessionStore.Close()
	}
	done := make(chan struct{})
	go func() { s.boot.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
		if err == nil {
			err = ctx.Err()
		}
	}
	return err
}
