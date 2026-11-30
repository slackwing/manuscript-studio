package manuscript

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/problem"
)

const defaultTestDBURL = "postgres://postgres:postgres@localhost:5433/manuscript_studio_dev?sslmode=disable"

// env: the dev DB (skips when unreachable), a throwaway repos dir, a fresh
// user; every manuscript a test names is removed afterwards.
type env struct {
	db   *database.DB
	cfg  *config.Config
	user string
	tag  string
}

func setup(t *testing.T) *env {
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
	tag := fmt.Sprintf("mc%d", time.Now().UnixNano())
	user := "u-" + tag
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO "user" (username, password_hash, role) VALUES ($1, '$2a$10$dummy', 'author')`, user); err != nil {
		t.Fatalf("user: %v", err)
	}
	t.Cleanup(func() {
		bg := context.Background()
		_, _ = pool.Exec(bg, `DELETE FROM role WHERE username = $1`, user)
		_, _ = pool.Exec(bg, `DELETE FROM manuscript WHERE name LIKE $1`, tag+"%")
		if _, err := pool.Exec(bg, `DELETE FROM "user" WHERE username = $1`, user); err != nil {
			t.Errorf("cleanup user: %v", err)
		}
		pool.Close()
	})
	return &env{
		db:   &database.DB{Pool: pool},
		cfg:  &config.Config{Paths: config.PathsConfig{ReposDir: t.TempDir()}},
		user: user,
		tag:  tag,
	}
}

func (e *env) count(t *testing.T, name string) int {
	t.Helper()
	var n int
	if err := e.db.Pool.QueryRow(context.Background(), `SELECT count(*) FROM manuscript WHERE name = $1`, name).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func kind(err error) problem.Kind {
	if p, ok := problem.As(err); ok {
		return p.Kind
	}
	return 0
}

func TestCreate_RowsRolesRepoAndSeedCommit(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	goal := 80000
	bday := time.Date(2026, 3, 15, 0, 0, 0, 0, time.UTC)
	row, sha, err := Create(ctx, e.db, e.cfg, New{
		DisplayName: "  The {Long} Way  ", Name: e.tag + "-way", Birthday: &bday, WordGoal: &goal, Creator: e.user,
	})
	if err != nil {
		t.Fatal(err)
	}
	if row.Name != e.tag+"-way" || row.FilePath != FilePath {
		t.Errorf("row = %+v", row)
	}
	if row.WordGoal != goal || row.Birthday == nil {
		t.Errorf("meta not set: goal %v birthday %v", row.WordGoal, row.Birthday)
	}
	roles, err := e.db.GetRolesForUser(ctx, e.user, row.ManuscriptID)
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(roles)
	if strings.Join(roles, ",") != "admin,author" {
		t.Errorf("creator roles = %v, want admin,author", roles)
	}
	dir := e.cfg.GitLocalDir(row.Name)
	out, err := exec.Command("git", "-C", dir, "show", sha+":"+FilePath).Output()
	if err != nil {
		t.Fatalf("git show %s: %v", sha, err)
	}
	if string(out) != "&title{The (Long) Way}\n\n&meta{chapter-align}{center}\n" {
		t.Errorf("seed file = %q", out)
	}
}

func TestCreate_NameDerivedFromTheDisplayName(t *testing.T) {
	e := setup(t)
	row, _, err := Create(context.Background(), e.db, e.cfg, New{DisplayName: strings.ToUpper(e.tag) + " — Second Draft!", Creator: e.user})
	if err != nil {
		t.Fatal(err)
	}
	if row.Name != e.tag+"-second-draft" {
		t.Errorf("name = %q", row.Name)
	}
}

func TestCreate_RefusesInvalidInputBeforeWriting(t *testing.T) {
	e := setup(t)
	zero := 0
	cases := map[string]New{
		"no display name":     {DisplayName: "   ", Name: e.tag + "-x"},
		"github storage":      {DisplayName: "X", Name: e.tag + "-x", Storage: "github"},
		"path in the name":    {DisplayName: "X", Name: "../" + e.tag},
		"nothing to slugify":  {DisplayName: "—!—"},
		"a word goal below 1": {DisplayName: "X", Name: e.tag + "-x", WordGoal: &zero},
	}
	for what, in := range cases {
		in.Creator = e.user
		if _, _, err := Create(context.Background(), e.db, e.cfg, in); kind(err) != problem.Invalid {
			t.Errorf("%s: err = %v, want Invalid", what, err)
		}
	}
	if n := e.count(t, e.tag+"-x"); n != 0 {
		t.Errorf("an invalid request wrote %d rows", n)
	}
}

func TestCreate_ATakenNameIsAConflict(t *testing.T) {
	e := setup(t)
	in := New{DisplayName: "Twice", Name: e.tag + "-twice", Creator: e.user}
	if _, _, err := Create(context.Background(), e.db, e.cfg, in); err != nil {
		t.Fatal(err)
	}
	_, _, err := Create(context.Background(), e.db, e.cfg, in)
	if kind(err) != problem.Conflict || !strings.Contains(err.Error(), e.tag+"-twice") {
		t.Errorf("err = %v, want a Conflict naming it", err)
	}
}

// A failure in the git half rolls the rows back, and a path that was
// already there is left alone.
func TestCreate_AGitFailureLeavesNoRowsAndKeepsWhatWasThere(t *testing.T) {
	e := setup(t)
	name := e.tag + "-blocked"
	path := e.cfg.GitLocalDir(name)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("not a directory"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, _, err := Create(context.Background(), e.db, e.cfg, New{DisplayName: "Blocked", Name: name, Creator: e.user})
	if err == nil || kind(err) != 0 {
		t.Fatalf("err = %v, want a failure (not a problem)", err)
	}
	if n := e.count(t, name); n != 0 {
		t.Errorf("%d manuscript rows survived the failure", n)
	}
	if b, err := os.ReadFile(path); err != nil || string(b) != "not a directory" {
		t.Errorf("the pre-existing path was touched: %q %v", b, err)
	}
}

func TestSlugify(t *testing.T) {
	for in, want := range map[string]string{
		"The Argument": "the-argument", "  A--B  ": "a-b", "Ünïcode Title": "n-code-title", "!!!": "",
	} {
		if got := Slugify(in); got != want {
			t.Errorf("Slugify(%q) = %q, want %q", in, got, want)
		}
	}
}
