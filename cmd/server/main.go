package main

import (
	"context"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/slackwing/manuscript-studio/api"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("Failed to load configuration: %v", err)
	}

	// JSON in production (log aggregators); text in dev (readable). Stdlib
	// `log` is routed through slog so existing log.Printf calls keep working.
	var handler slog.Handler
	if cfg.Server.Env == "production" {
		handler = slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo})
	} else {
		handler = slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelDebug})
	}
	slog.SetDefault(slog.New(handler))
	log.SetFlags(0)
	log.SetOutput(slogWriter{})

	ctx := context.Background()
	db, err := database.Connect(ctx, cfg.Database)
	if err != nil {
		log.Fatalf("Failed to connect to database: %v", err)
	}
	defer db.Close()

	// Mark pending/running migrations from a crashed prior process as 'error'
	// so the next request can proceed and operators can see what happened.
	{
		dbWrapper := &database.DB{Pool: db}
		recovered, err := dbWrapper.RecoverInterruptedMigrations(ctx)
		if err != nil {
			log.Printf("warning: failed to recover interrupted migrations: %v", err)
		} else if recovered > 0 {
			log.Printf("recovered %d interrupted migration(s) at startup", recovered)
		}
	}

	server := api.NewServer(cfg, db)

	// A deploy that changed the vendored segman version must re-segment: the
	// segmenter string is part of every sentence ID, so until a new migration
	// runs the app would keep serving the old segmentation. Async — the
	// migration itself runs in its own goroutine and must not block startup.
	go server.ResegmentOnSegmenterChange(context.Background())

	// 049: classify points scored before the daily/other flag existed.
	go server.BackfillPointDailyFlags(context.Background())

	// 052: every note's default text (shown while its own text is blank).
	go server.BackfillNoteDefaults(context.Background())

	// 2026-11-25: a &placeholder's old {details} arg becomes a sticky note on
	// the placeholder (PLACEHOLDER_PLAN.md v2). Idempotent.
	go server.BackfillPlaceholderDetailNotes(context.Background())

	// Optional wordcount-history cron (no-op unless enabled in config).
	go server.RunWordcountCron(context.Background())

	// One-time backfill: variation.scratchpad_id (added in migration 017) is empty
	// for variations created before homes were tracked. Populate each variation's
	// home from the scratchpad doc that places its widget. Idempotent — only
	// touches variations whose scratchpad_id is still NULL.
	go func() {
		dbw := &database.DB{Pool: db}
		if n, err := dbw.BackfillVariationHomes(context.Background()); err != nil {
			log.Printf("variation-home backfill: %v", err)
		} else if n > 0 {
			log.Printf("backfilled home scratchpad for %d variation(es)", n)
		}
	}()

	// Note placements (NOTE_PLACEMENTS_PLAN.md): the pad index re-mirrored
	// from the live pad docs (the doc is the truth). Idempotent.
	go func() {
		dbw := &database.DB{Pool: db}
		pads, err := dbw.ReconcileNotePlacements(context.Background())
		if err != nil {
			log.Printf("note placements reconcile: %v", err)
			return
		}
		log.Printf("note placements reconcile: %d pads synced", pads)
	}()

	httpServer := &http.Server{
		Addr:         fmt.Sprintf("%s:%d", cfg.Server.Host, cfg.Server.Port),
		Handler:      server.Router(),
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 15 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	go func() {
		log.Printf("Starting Manuscript Studio server on %s", httpServer.Addr)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("Failed to start server: %v", err)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit

	log.Println("Shutting down server...")

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	if err := httpServer.Shutdown(ctx); err != nil {
		log.Printf("warning: HTTP shutdown: %v", err)
	}
	// Migrations in flight finish (or are cancelled at the deadline and
	// marked 'error') before the process exits — they used to die mid-run.
	if err := server.Shutdown(ctx); err != nil {
		log.Printf("warning: migrations cancelled at shutdown: %v", err)
	}

	log.Println("Server shutdown complete")
}

// slogWriter adapts the io.Writer used by stdlib `log` into slog records.
// stdlib log carries no level, so level-based alerting in production would
// otherwise never see a log.Fatalf; map the conventional message prefixes
// to matching levels and default the rest to INFO.
type slogWriter struct{}

func (slogWriter) Write(p []byte) (int, error) {
	msg := string(p)
	if n := len(msg); n > 0 && msg[n-1] == '\n' {
		msg = msg[:n-1]
	}
	lower := strings.ToLower(msg)
	switch {
	case strings.HasPrefix(lower, "error") || strings.HasPrefix(lower, "failed") ||
		strings.HasPrefix(lower, "fatal") || strings.HasPrefix(lower, "server forced to shutdown"):
		slog.Error(msg)
	case strings.HasPrefix(lower, "warning") || strings.HasPrefix(lower, "warn"):
		slog.Warn(msg)
	default:
		slog.Info(msg)
	}
	return len(p), nil
}
