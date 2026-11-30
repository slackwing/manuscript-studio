package database

import (
	"testing"
	"time"
)

// 049: points scored before the daily/other flag existed are classified by
// rebuilding the owner's board as of each event (one board function for the
// page, the live stamp and this backfill). Moved here from the e2e test,
// which reached it through GET /api/points-daily until reads stopped
// writing (2026-11-30).
func TestBackfillPointDailyFlags_RebuildsTheBoardAsOfTheEvent(t *testing.T) {
	f := newITFixture(t)
	loc := time.UTC
	taskType := f.newTaskType(t, true)
	now := time.Now().In(loc)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	yesterdayNoon := today.Add(-12 * time.Hour)

	mkTask := func(body string, created time.Time) int {
		var id int
		if err := f.pool.QueryRow(f.ctx, `
			INSERT INTO note (user_id, color, body, priority, manuscript_id, task_type, created_at)
			VALUES ($1, 'yellow', $2, 'can', $3, $4, $5) RETURNING note_id
		`, f.username, body, f.manuscriptID, taskType, created).Scan(&id); err != nil {
			t.Fatalf("insert note: %v", err)
		}
		return id
	}
	onBoard := mkTask("board task", today.Add(-72*time.Hour))
	deletedSince := mkTask("board task, deleted today", today.Add(-72*time.Hour))
	createdThatDay := mkTask("created yesterday morning", yesterdayNoon.Add(-time.Hour))
	if _, err := f.pool.Exec(f.ctx, `UPDATE note SET deleted_at = now() WHERE note_id = $1`, deletedSince); err != nil {
		t.Fatal(err)
	}
	for _, id := range []int{onBoard, deletedSince, createdThatDay} {
		if _, err := f.pool.Exec(f.ctx,
			`INSERT INTO point_event (note_id, points, scored_at) VALUES ($1, 1, $2)`, id, yesterdayNoon); err != nil {
			t.Fatal(err)
		}
	}

	daily, other, err := f.db.BackfillPointDailyFlags(f.ctx, f.username, loc)
	if err != nil {
		t.Fatal(err)
	}
	if daily != 2 || other != 1 {
		t.Errorf("classified %d daily / %d other, want 2 / 1", daily, other)
	}
	flag := func(id int) *bool {
		var v *bool
		if err := f.pool.QueryRow(f.ctx, `SELECT from_daily FROM point_event WHERE note_id = $1`, id).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	for _, c := range []struct {
		name string
		id   int
		want bool
	}{
		{"a task on that day's board → daily", onBoard, true},
		{"a task deleted since still counts for that day (as of) → daily", deletedSince, true},
		{"a task created after that day's midnight → other", createdThatDay, false},
	} {
		if v := flag(c.id); v == nil || *v != c.want {
			t.Errorf("%s: from_daily = %v", c.name, v)
		}
	}
	// Idempotent: nothing left to classify.
	if d, o, err := f.db.BackfillPointDailyFlags(f.ctx, f.username, loc); err != nil || d+o != 0 {
		t.Errorf("second pass classified %d (err %v), want 0", d+o, err)
	}
}
