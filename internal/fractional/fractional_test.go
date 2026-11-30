package fractional

import (
	"fmt"
	"math/rand"
	"sort"
	"strings"
	"testing"
)

func TestBetween(t *testing.T) {
	cases := []struct{ before, after, want string }{
		{"", "", First},
		{"a0000", "", "n"},
		{"", "a0000", "5"},
		{"a0000", "a0002", "a0001"},
		{"a0000", "a0001", "a0000i"},
		{"a0000", "a00005", "a00003"},
		{"z", "", "zi"},
		{"", "1", "0i"},
		{"a9999", "b0000", "an"},
		{"9", "a0000", "9i"}, // not "a": that is a0000's own value
	}
	for _, c := range cases {
		got, err := Between(c.before, c.after)
		if err != nil {
			t.Fatalf("Between(%q, %q): %v", c.before, c.after, err)
		}
		if got != c.want {
			t.Errorf("Between(%q, %q) = %q, want %q", c.before, c.after, got, c.want)
		}
		if got <= c.before || (c.after != "" && got >= c.after) {
			t.Errorf("Between(%q, %q) = %q is not strictly between", c.before, c.after, got)
		}
	}
}

// The reported failure: a note moved to the top, then another dropped into
// slot 2. The old scheme produced "`9999" for the top and then refused the
// midpoint ("different prefixes") — a 500 on reorder.
func TestMoveToTopThenInsertSecond(t *testing.T) {
	keys := []string{"a0000", "a0001"}
	top, err := AtIndex(keys, 0)
	if err != nil {
		t.Fatal(err)
	}
	keys = append([]string{top}, keys...)
	second, err := AtIndex(keys, 1)
	if err != nil {
		t.Fatalf("insert at 1 of %v: %v", keys, err)
	}
	if !(top < second && second < "a0000") {
		t.Errorf("keys out of order: %q %q %q", top, second, "a0000")
	}
}

func TestErrors(t *testing.T) {
	bad := [][2]string{
		{"a0001", "a0000"}, // reversed
		{"a0000", "a0000"}, // equal
		{"`9999", "a0000"}, // the old scheme's out-of-alphabet key
		{"A0000", ""},      // uppercase sorts differently under en_US
		{"", "a 1"},
		{"b", "b0000"}, // the same fraction
		{"", "0000"},   // nothing sorts below zero
	}
	for _, b := range bad {
		if k, err := Between(b[0], b[1]); err == nil {
			t.Errorf("Between(%q, %q) = %q, want an error", b[0], b[1], k)
		}
	}
	for _, i := range []int{-1, 3} {
		if _, err := AtIndex([]string{"a", "b"}, i); err == nil {
			t.Errorf("AtIndex(_, %d): want an error", i)
		}
	}
}

// Prod's keys today: "a" + four digits, assigned in sequence. Every gap,
// both ends, and inserts that pile up in one gap.
func TestProdShapedKeys(t *testing.T) {
	keys := make([]string, 0, 20)
	for i := 0; i < 20; i++ {
		keys = append(keys, fmt.Sprintf("a%04d", i))
	}
	for i := 0; i <= len(keys); i++ {
		k, err := AtIndex(keys, i)
		if err != nil {
			t.Fatalf("AtIndex(%d): %v", i, err)
		}
		if i > 0 && k <= keys[i-1] || i < len(keys) && k >= keys[i] {
			t.Errorf("AtIndex(%d) = %q is out of place", i, k)
		}
	}
	lo, hi := "a0003", "a0004"
	for n := 0; n < 50; n++ {
		k, err := Between(lo, hi)
		if err != nil {
			t.Fatal(err)
		}
		if !(lo < k && k < hi) {
			t.Fatalf("Between(%q, %q) = %q", lo, hi, k)
		}
		hi = k
	}
}

// Random inserts anywhere, many times over: the list stays strictly sorted,
// every key stays in the alphabet and (but for First) never ends in "0",
// and keys stay short.
func TestRandomInsertsStayOrdered(t *testing.T) {
	r := rand.New(rand.NewSource(20261129))
	for run := 0; run < 20; run++ {
		var keys []string
		for op := 0; op < 300; op++ {
			i := r.Intn(len(keys) + 1)
			if r.Intn(3) == 0 { // appends and prepends are the common moves
				i = []int{0, len(keys)}[r.Intn(2)]
			}
			k, err := AtIndex(keys, i)
			if err != nil {
				t.Fatalf("run %d op %d AtIndex(%d) of %d: %v", run, op, i, len(keys), err)
			}
			if k != First && strings.HasSuffix(k, "0") {
				t.Fatalf("key %q ends in 0", k)
			}
			if check(k) != nil {
				t.Fatalf("key %q outside the alphabet", k)
			}
			keys = append(keys[:i], append([]string{k}, keys[i:]...)...)
		}
		if !sort.StringsAreSorted(keys) {
			t.Fatalf("run %d: keys not sorted", run)
		}
		for i := 1; i < len(keys); i++ {
			if keys[i-1] == keys[i] {
				t.Fatalf("run %d: duplicate key %q", run, keys[i])
			}
		}
		for _, k := range keys {
			if len(k) > 80 {
				t.Fatalf("run %d: key grew to %d chars", run, len(k))
			}
		}
	}
}

func TestSpread(t *testing.T) {
	for _, n := range []int{0, 1, 2, 7, 35, 36, 37, 500, 2000} {
		keys := Spread(n)
		if len(keys) != n {
			t.Fatalf("Spread(%d): %d keys", n, len(keys))
		}
		for i, k := range keys {
			if k == "" || strings.HasSuffix(k, "0") || check(k) != nil {
				t.Fatalf("Spread(%d)[%d] = %q", n, i, k)
			}
			if i > 0 && keys[i-1] >= k {
				t.Fatalf("Spread(%d) not ascending at %d: %q, %q", n, i, keys[i-1], k)
			}
		}
		// Room between every pair, and at both ends.
		for i := 0; i <= n; i++ {
			if _, err := AtIndex(keys, i); err != nil {
				t.Fatalf("Spread(%d) leaves no room at %d: %v", n, i, err)
			}
		}
	}
}
