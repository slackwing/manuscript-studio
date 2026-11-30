package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Creating a manuscript is all or nothing: when the git side fails, no
// manuscript row (nor its roles) is left to block the name, and a
// directory that was already there is not removed. A normal create still
// lands the row, the roles and the repo.
func TestCreateManuscript_FailureLeavesNothingBehind(t *testing.T) {
	f := newAuthzFixture(t)
	cfg := testConfig()
	cfg.Paths.ReposDir = t.TempDir()
	srv := newTestServer(t, cfg, f.pool)
	owner := f.users["owner"]
	post := func(display string) (int, string) {
		req := httptest.NewRequest(http.MethodPost, "/api/manuscripts", strings.NewReader(fmt.Sprintf(`{"display_name":%q}`, display)))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: "session_token", Value: owner.session})
		req.Header.Set("X-CSRF-Token", owner.csrf)
		rec := serve(srv, req)
		return rec.Code, rec.Body.String()
	}
	rows := func(name string) int {
		var n int
		if err := f.pool.QueryRow(f.ctx, `SELECT count(*) FROM manuscript WHERE name = $1`, name).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	stamp := fmt.Sprint(time.Now().UnixNano() % 1e9)
	t.Cleanup(func() {
		_, _ = f.pool.Exec(f.ctx, `DELETE FROM role WHERE manuscript_id IN (SELECT manuscript_id FROM manuscript WHERE name LIKE $1)`, "txcreate-%-"+stamp)
		_, _ = f.pool.Exec(f.ctx, `DELETE FROM migration WHERE manuscript_id IN (SELECT manuscript_id FROM manuscript WHERE name LIKE $1)`, "txcreate-%-"+stamp)
		_, _ = f.pool.Exec(f.ctx, `DELETE FROM manuscript WHERE name LIKE $1`, "txcreate-%-"+stamp)
	})

	// A repo already sits where the new one would go: the git side fails.
	blocked := "txcreate-blocked-" + stamp
	dir := cfg.GitLocalDir(blocked)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("git", "init", "-q", dir).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v %s", err, out)
	}
	code, body := post(blocked)
	if code != http.StatusInternalServerError {
		t.Fatalf("create over an existing repo: %d %q, want 500", code, body)
	}
	if n := rows(blocked); n != 0 {
		t.Errorf("a failed create left %d manuscript row(s)", n)
	}
	if _, err := os.Stat(filepath.Join(dir, ".git")); err != nil {
		t.Errorf("the directory that was already there was removed: %v", err)
	}

	// A normal create.
	ok := "txcreate-ok-" + stamp
	code, body = post(ok)
	if code != http.StatusCreated {
		t.Fatalf("create: %d %q, want 201", code, body)
	}
	if n := rows(ok); n != 1 {
		t.Errorf("create left %d rows, want 1", n)
	}
	var roles int
	if err := f.pool.QueryRow(f.ctx, `SELECT count(*) FROM role r JOIN manuscript m USING (manuscript_id) WHERE m.name = $1 AND r.username = $2`, ok, owner.name).Scan(&roles); err != nil {
		t.Fatal(err)
	}
	if roles != 2 {
		t.Errorf("creator holds %d roles, want 2 (admin, author)", roles)
	}
	if _, err := os.Stat(filepath.Join(cfg.GitLocalDir(ok), ".git")); err != nil {
		t.Errorf("no repo for the new manuscript: %v", err)
	}
}
