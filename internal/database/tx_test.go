package database

import (
	"context"
	"errors"
	"testing"
)

// InTx: everything fn wrote commits together, or none of it does — and a
// store method that opens its own transaction inside nests (a savepoint).
func TestInTx_AllOrNothing(t *testing.T) {
	f := newITFixture(t)
	ctx := context.Background()
	count := func() int {
		var n int
		if err := f.pool.QueryRow(ctx, `SELECT count(*) FROM user_pref WHERE user_id = $1`, f.username).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before := count()

	boom := errors.New("boom")
	err := f.db.InTx(ctx, func(tx *DB) error {
		if err := tx.SetUserPref(ctx, f.username, "tx.a", "1"); err != nil {
			return err
		}
		if err := tx.SetUserPref(ctx, f.username, "tx.b", "1"); err != nil {
			return err
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("InTx returned %v, want fn's error", err)
	}
	if got := count(); got != before {
		t.Fatalf("a failed InTx left %d rows behind", got-before)
	}

	if err := f.db.InTx(ctx, func(tx *DB) error {
		if err := tx.SetUserPref(ctx, f.username, "tx.a", "1"); err != nil {
			return err
		}
		// A store method that begins its own transaction nests.
		inner, err := tx.Pool.Begin(ctx)
		if err != nil {
			return err
		}
		if _, err := inner.Exec(ctx, `INSERT INTO user_pref (user_id, key, value) VALUES ($1, 'tx.b', '1')`, f.username); err != nil {
			return err
		}
		return inner.Commit(ctx)
	}); err != nil {
		t.Fatalf("InTx: %v", err)
	}
	if got := count(); got != before+2 {
		t.Fatalf("a committed InTx wrote %d rows, want 2", got-before)
	}
	_, _ = f.pool.Exec(ctx, `DELETE FROM user_pref WHERE user_id = $1 AND key LIKE 'tx.%'`, f.username)
}
