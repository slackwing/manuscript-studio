package database

import (
	"context"
	"math/rand"
	"os"
	"sort"
	"strings"
	"testing"

	"github.com/slackwing/manuscript-studio/internal/fractional"
)

// Positions are compared by Go (fractional.Between) and ordered by Postgres
// (ORDER BY position, MAX(position)). Prod's database collates en_US.UTF8;
// the two must agree on every key the indexer makes, old keys included.
func TestFractionalKeysSortTheSameInPostgres(t *testing.T) {
	pool := connectITDB(t)
	ctx := context.Background()

	r := rand.New(rand.NewSource(20261129))
	keys := []string{"a0001", "a0002", "a0010", "a9999", "b0000"}
	sort.Strings(keys)
	for op := 0; op < 400; op++ {
		i := r.Intn(len(keys) + 1)
		k, err := fractional.AtIndex(keys, i)
		if err != nil {
			t.Fatalf("AtIndex(%d): %v", i, err)
		}
		keys = append(keys[:i], append([]string{k}, keys[i:]...)...)
	}
	keys = append(keys, fractional.Spread(50)...) // relabelled lists share the column
	sort.Strings(keys)
	if !sort.StringsAreSorted(keys) {
		t.Fatal("Go order broken before the database was asked")
	}

	if p := os.Getenv("MS_DUMP_FRACTIONAL_KEYS"); p != "" {
		_ = os.WriteFile(p, []byte(strings.Join(keys, "\n")), 0o600)
	}
	for _, coll := range []string{`"default"`, `"en_US.utf8"`, `"C"`} {
		rows, err := pool.Query(ctx,
			`SELECT k FROM unnest($1::text[]) AS k ORDER BY k COLLATE `+coll, shuffled(r, keys))
		if err != nil {
			// A dev cluster in SQL_ASCII has no en_US; prod's was checked
			// with these keys by hand (2026-11-29).
			if strings.Contains(err.Error(), "42704") {
				t.Logf("collation %s not in this database — skipped", coll)
				continue
			}
			t.Fatalf("%s: %v", coll, err)
		}
		var got []string
		for rows.Next() {
			var k string
			if err := rows.Scan(&k); err != nil {
				t.Fatal(err)
			}
			got = append(got, k)
		}
		rows.Close()
		if len(got) != len(keys) {
			t.Fatalf("%s: %d rows, want %d", coll, len(got), len(keys))
		}
		for i := range keys {
			if got[i] != keys[i] {
				t.Fatalf("collation %s orders %q at %d where Go has %q", coll, got[i], i, keys[i])
			}
		}
	}
}

func shuffled(r *rand.Rand, in []string) []string {
	out := append([]string(nil), in...)
	r.Shuffle(len(out), func(i, j int) { out[i], out[j] = out[j], out[i] })
	return out
}
