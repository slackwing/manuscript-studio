package jobs

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/migrations"
	"github.com/slackwing/manuscript-studio/internal/models"
)

const defaultTestDBURL = "postgres://postgres:postgres@localhost:5433/manuscript_studio_dev?sslmode=disable"

// fixture: a runner over the dev DB with a throwaway local-storage
// manuscript; the work function is the test's.
func fixture(t *testing.T, work func(ctx context.Context, m Migration) error) (*Migrations, *models.Manuscript) {
	t.Helper()
	url := os.Getenv("MANUSCRIPT_STUDIO_TEST_DB_URL")
	if url == "" {
		url = defaultTestDBURL
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, url)
	if err == nil {
		err = pool.Ping(ctx)
	}
	if err != nil {
		t.Skipf("test DB unreachable: %v", err)
	}
	db := &database.DB{Pool: pool}
	row, err := db.CreateManuscript(context.Background(), fmt.Sprintf("test://jobs/%d", time.Now().UnixNano()), "m.manuscript")
	if err != nil {
		t.Fatalf("CreateManuscript: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM migration WHERE manuscript_id = $1`, row.ManuscriptID)
		_, _ = pool.Exec(bg, `DELETE FROM manuscript WHERE manuscript_id = $1`, row.ManuscriptID)
		pool.Close()
	})
	cfg := &config.Config{Paths: config.PathsConfig{ReposDir: t.TempDir()}}
	r := NewMigrations(db, cfg, migrations.NewProcessor(pool))
	r.work = func(ctx context.Context, _ *slog.Logger, m Migration, _ *migrations.GitRepository) error {
		return work(ctx, m)
	}
	m := &models.Manuscript{ManuscriptID: row.ManuscriptID, Name: fmt.Sprintf("jobs-%d", row.ManuscriptID), Storage: models.StorageLocal}
	return r, m
}

// status reads the row itself (GetMigrationByID returns done rows only).
func status(t *testing.T, r *Migrations, id int) string {
	t.Helper()
	var s string
	if err := r.DB.Pool.QueryRow(context.Background(),
		`SELECT status FROM migration WHERE migration_id = $1`, id).Scan(&s); err != nil {
		t.Fatalf("migration %d: %v", id, err)
	}
	return s
}

func TestEnqueue_SameCommitTwiceIsInProgress(t *testing.T) {
	release := make(chan struct{})
	r, m := fixture(t, func(ctx context.Context, _ Migration) error { <-release; return nil })
	defer func() { close(release); _ = r.Shutdown(context.Background()) }()
	if _, err := r.Enqueue(context.Background(), m, "c1"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Enqueue(context.Background(), m, "c1"); !errors.Is(err, database.ErrMigrationInProgress) {
		t.Fatalf("second enqueue of the same commit: %v, want ErrMigrationInProgress", err)
	}
}

func TestRuns_OneAtATimePerCheckout(t *testing.T) {
	var running, peak int32
	r, m := fixture(t, func(ctx context.Context, _ Migration) error {
		n := atomic.AddInt32(&running, 1)
		for {
			p := atomic.LoadInt32(&peak)
			if n <= p || atomic.CompareAndSwapInt32(&peak, p, n) {
				break
			}
		}
		time.Sleep(30 * time.Millisecond)
		atomic.AddInt32(&running, -1)
		return nil
	})
	for i := 0; i < 4; i++ {
		if _, err := r.Enqueue(context.Background(), m, fmt.Sprintf("c%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if err := r.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if peak != 1 {
		t.Errorf("%d migrations ran at once on one checkout, want 1", peak)
	}
}

func TestShutdown_WaitsForRunsInFlight(t *testing.T) {
	var finished atomic.Bool
	r, m := fixture(t, func(ctx context.Context, _ Migration) error {
		time.Sleep(150 * time.Millisecond)
		finished.Store(true)
		return nil
	})
	if _, err := r.Enqueue(context.Background(), m, "c1"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := r.Shutdown(ctx); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}
	if !finished.Load() {
		t.Error("Shutdown returned before the run finished")
	}
}

func TestShutdown_CancelsAtItsDeadline(t *testing.T) {
	var sawCancel atomic.Bool
	started := make(chan struct{})
	r, m := fixture(t, func(ctx context.Context, _ Migration) error {
		close(started)
		<-ctx.Done()
		sawCancel.Store(true)
		return ctx.Err()
	})
	id, err := r.Enqueue(context.Background(), m, "c1")
	if err != nil {
		t.Fatal(err)
	}
	<-started
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if err := r.Shutdown(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Shutdown = %v, want DeadlineExceeded", err)
	}
	if !sawCancel.Load() {
		t.Error("the run was not cancelled")
	}
	if s := status(t, r, id); s != "error" {
		t.Errorf("cancelled run left status %q, want error", s)
	}
}

func TestEnqueue_AfterShutdownIsRefused(t *testing.T) {
	r, m := fixture(t, func(ctx context.Context, _ Migration) error { return nil })
	if err := r.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Enqueue(context.Background(), m, "late"); !errors.Is(err, ErrShuttingDown) {
		t.Fatalf("enqueue after shutdown: %v, want ErrShuttingDown", err)
	}
	var n int
	if err := r.DB.Pool.QueryRow(context.Background(),
		`SELECT count(*) FROM migration WHERE manuscript_id = $1`, m.ManuscriptID).Scan(&n); err != nil || n != 0 {
		t.Errorf("%d migration rows (err %v) after a refused enqueue, want 0", n, err)
	}
}

func TestRun_FailureMarksTheRow(t *testing.T) {
	var wg sync.WaitGroup
	wg.Add(1)
	r, m := fixture(t, func(ctx context.Context, _ Migration) error { defer wg.Done(); return errors.New("git prep: boom") })
	id, err := r.Enqueue(context.Background(), m, "c1")
	if err != nil {
		t.Fatal(err)
	}
	if err := r.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()
	if s := status(t, r, id); s != "error" {
		t.Errorf("failed run left status %q, want error", s)
	}
}
