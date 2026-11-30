package api

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/models"
)

// Authorization is enforced on the server for every route (CLAUDE.md H6):
// the UI hiding a control is not a permission check. These tests drive the
// real router against the dev database with users holding different roles
// on a manuscript of their own.

var authzCounter int64

type authzUser struct {
	name, session, csrf string
}

type authzFixture struct {
	t       *testing.T
	pool    *pgxpool.Pool
	db      *database.DB
	srv     *Server
	ctx     context.Context
	ms      int // manuscript the roles are on
	mig     int // its done migration
	sids    []string
	otherMs int // a manuscript nobody here has a role on
	otherMg int // its migration
	users   map[string]authzUser
}

// roles per fixture user: owner holds the single-user power set.
var authzRoles = map[string][]string{
	"owner":    {"admin", "author", "editor", "pointer"},
	"beta":     {"beta-reader"},
	"reader":   {"reader"},
	"pointer":  {"pointer"},
	"stranger": nil,
}

func newAuthzFixture(t *testing.T) *authzFixture {
	t.Helper()
	pool := connectServerTestDB(t)
	f := &authzFixture{t: t, pool: pool, db: &database.DB{Pool: pool}, ctx: context.Background(), users: map[string]authzUser{}}
	n := atomic.AddInt64(&authzCounter, 1)
	stamp := fmt.Sprintf("%d-%d", time.Now().UnixNano()%1e11, n)

	mkMs := func(tag string) (int, int, []string) {
		m, err := f.db.CreateManuscript(f.ctx, "test://authz/"+tag+"-"+stamp, "m.manuscript")
		if err != nil {
			t.Fatalf("CreateManuscript: %v", err)
		}
		commit := fmt.Sprintf("%040d", time.Now().UnixNano())
		migID, err := f.db.CreatePendingMigration(f.ctx, m.ManuscriptID, commit, "segman-authz")
		if err != nil {
			t.Fatalf("CreatePendingMigration: %v", err)
		}
		texts := []string{"The first sentence.", "The second sentence."}
		sents := make([]models.Sentence, len(texts))
		ids := make([]string, len(texts))
		for i, txt := range texts {
			ids[i] = fmt.Sprintf("authz-%s-%s-%d", tag, stamp, i)
			sents[i] = models.Sentence{SentenceID: ids[i], MigrationID: migID, CommitHash: commit, Text: txt, Ordinal: i}
		}
		if err := f.db.CreateSentences(f.ctx, sents); err != nil {
			t.Fatalf("CreateSentences: %v", err)
		}
		if err := f.db.MarkMigrationDone(f.ctx, &models.Migration{MigrationID: migID, CommitHash: commit, BranchName: "main", SentenceCount: len(ids), SentenceIDArray: ids}); err != nil {
			t.Fatalf("MarkMigrationDone: %v", err)
		}
		return m.ManuscriptID, migID, ids
	}
	f.ms, f.mig, f.sids = mkMs("main")
	f.otherMs, f.otherMg, _ = mkMs("other")

	for key, roles := range authzRoles {
		u := authzUser{name: fmt.Sprintf("az-%s-%s", key, stamp)}
		if len(u.name) > 50 {
			u.name = u.name[:50]
		}
		u.session = "az-session-" + u.name
		u.csrf = "az-csrf-" + u.name
		if _, err := pool.Exec(f.ctx, `INSERT INTO "user" (username, password_hash, role) VALUES ($1, '$2a$10$dummy', 'author')`, u.name); err != nil {
			t.Fatalf("insert user: %v", err)
		}
		if _, err := pool.Exec(f.ctx, `INSERT INTO session (id, username, csrf_token, created_at, expires_at, last_activity_at)
			VALUES ($1, $2, $3, NOW(), NOW() + interval '1 hour', NOW())`, u.session, u.name, u.csrf); err != nil {
			t.Fatalf("insert session: %v", err)
		}
		for _, role := range roles {
			if err := f.db.GrantRole(f.ctx, u.name, f.ms, role); err != nil {
				t.Fatalf("GrantRole %s %s: %v", u.name, role, err)
			}
		}
		f.users[key] = u
	}
	f.srv = newTestServer(t, testConfig(), pool)

	t.Cleanup(func() {
		names := []string{}
		for _, u := range f.users {
			names = append(names, u.name)
		}
		for _, sql := range []string{
			`DELETE FROM suggested_change WHERE user_id = ANY($1)`,
			`DELETE FROM point_event WHERE note_id IN (SELECT note_id FROM note WHERE user_id = ANY($1))`,
			`DELETE FROM note WHERE user_id = ANY($1)`,
			`UPDATE sketch SET canon_variation_id = NULL, placed_from_variation_id = NULL WHERE user_id = ANY($1)`,
			`DELETE FROM variation_revision WHERE variation_id IN (SELECT variation_id FROM variation WHERE sketch_id IN (SELECT sketch_id FROM sketch WHERE user_id = ANY($1)))`,
			`DELETE FROM variation WHERE sketch_id IN (SELECT sketch_id FROM sketch WHERE user_id = ANY($1))`,
			`DELETE FROM sketch WHERE user_id = ANY($1)`,
			`DELETE FROM scratchpad_revision WHERE scratchpad_id IN (SELECT scratchpad_id FROM scratchpad WHERE user_id = ANY($1))`,
			`DELETE FROM scratchpad WHERE user_id = ANY($1)`,
			`DELETE FROM marker_symbol WHERE user_id = ANY($1)`,
			`DELETE FROM user_pref WHERE user_id = ANY($1)`,
			`DELETE FROM note_touch WHERE username = ANY($1)`,
			`DELETE FROM role WHERE username = ANY($1)`,
			`DELETE FROM session WHERE username = ANY($1)`,
			`DELETE FROM manuscript_opened WHERE user_id = ANY($1)`,
		} {
			if _, err := pool.Exec(f.ctx, sql, names); err != nil {
				t.Errorf("cleanup %q: %v", sql[:40], err)
			}
		}
		for _, m := range []int{f.ms, f.otherMs} {
			if _, err := pool.Exec(f.ctx, `DELETE FROM manuscript WHERE manuscript_id = $1`, m); err != nil {
				t.Errorf("cleanup manuscript: %v", err)
			}
		}
		if _, err := pool.Exec(f.ctx, `DELETE FROM "user" WHERE username = ANY($1)`, names); err != nil {
			t.Errorf("cleanup users: %v", err)
		}
		pool.Close()
	})
	return f
}

// do sends a request as user key ("" = anonymous). csrf adds the header.
func (f *authzFixture) do(user, method, path, body string, csrf bool) (int, string) {
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, path, rd)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if u, ok := f.users[user]; ok {
		req.AddCookie(&http.Cookie{Name: "session_token", Value: u.session})
		if csrf {
			req.Header.Set("X-CSRF-Token", u.csrf)
		}
	}
	rec := serve(f.srv, req)
	return rec.Code, rec.Body.String()
}

// The book's content is behind see-manuscript, statistics behind
// see-statistics (the outline is built in the browser from the text). A pointer-only user
// (award-points only) reads none of it; a user with no role gets 404.
func TestAuthz_BookReadsNeedTheirAction(t *testing.T) {
	f := newAuthzFixture(t)
	mig, ms, sid := f.mig, f.ms, f.sids[0]
	cases := []struct {
		name, method, path, body string
		want                     map[string]int
	}{
		{"manuscript text", "GET", fmt.Sprintf("/api/migrations/%d/manuscript", mig), "",
			map[string]int{"owner": 200, "reader": 200, "beta": 200, "pointer": 403, "stranger": 404}},
		{"sentence history", "GET", fmt.Sprintf("/api/migrations/%d/history", mig), "",
			map[string]int{"owner": 200, "reader": 200, "pointer": 403, "stranger": 404}},
		{"suggestions", "GET", fmt.Sprintf("/api/migrations/%d/suggestions", mig), "",
			map[string]int{"owner": 200, "reader": 200, "pointer": 403, "stranger": 404}},
		{"wordcount history", "GET", fmt.Sprintf("/api/manuscripts/%d/wordcount-history", ms), "",
			map[string]int{"owner": 200, "beta": 403, "reader": 403, "pointer": 403, "stranger": 404}},
		{"current sentence", "GET", "/api/sentences/" + sid + "/current", "",
			map[string]int{"owner": 200, "reader": 200, "pointer": 403, "stranger": 404}},
		{"notes on a sentence", "GET", "/api/notes/sentence/" + sid, "",
			map[string]int{"owner": 200, "reader": 200, "pointer": 403, "stranger": 404}},
		{"people", "GET", fmt.Sprintf("/api/manuscripts/%d/people", ms), "",
			map[string]int{"owner": 200, "reader": 200, "pointer": 403, "stranger": 404}},
		{"suggest an edit", "PUT", "/api/sentences/" + sid + "/suggestion", `{"text":"An edit."}`,
			map[string]int{"pointer": 403, "stranger": 404}},
		{"note on a sentence", "POST", "/api/notes", fmt.Sprintf(`{"sentence_id":%q,"color":"yellow","body":"x"}`, sid),
			map[string]int{"pointer": 403, "stranger": 404}},
		// A pointer's own daily tasks need only a role on the manuscript.
		{"daily tasks", "GET", fmt.Sprintf("/api/daily-tasks?manuscript_id=%d", ms), "",
			map[string]int{"owner": 200, "pointer": 200, "stranger": 404}},
	}
	for _, c := range cases {
		for user, want := range c.want {
			got, body := f.do(user, c.method, c.path, c.body, true)
			if got != want {
				t.Errorf("%s as %s: %s %s → %d %q, want %d", c.name, user, c.method, c.path, got, strings.TrimSpace(body), want)
			}
		}
	}
}

// Every mutating route behind a session refuses a request without the CSRF
// header — enforced by middleware, so a new route cannot forget it. Walks
// the router; exempt: login/signup (no session yet), /v1 (API tokens) and
// /admin (system token), which do not use the session cookie.
func TestAuthz_EveryMutatingSessionRouteNeedsCSRF(t *testing.T) {
	f := newAuthzFixture(t)
	routes, ok := f.srv.router.(chi.Routes)
	if !ok {
		t.Fatalf("router is not walkable")
	}
	checked := 0
	err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions {
			return nil
		}
		if !strings.HasPrefix(route, "/api/") || route == "/api/login" || route == "/api/signup" ||
			strings.HasPrefix(route, "/api/v1/") || strings.HasPrefix(route, "/api/admin/") {
			return nil
		}
		path := route
		for strings.Contains(path, "{") {
			i := strings.Index(path, "{")
			j := strings.Index(path[i:], "}")
			path = path[:i] + "1" + path[i+j+1:]
		}
		got, body := f.do("owner", method, path, `{}`, false)
		if got != http.StatusForbidden {
			t.Errorf("%s %s without CSRF → %d %q, want 403", method, route, got, strings.TrimSpace(body))
		}
		checked++
		return nil
	})
	if err != nil {
		t.Fatalf("walk: %v", err)
	}
	if checked < 50 {
		t.Errorf("walked only %d mutating session routes; the walk is not seeing the router", checked)
	}
}

// Task types are shared by every user: only a manuscript admin may change
// them (until they become per-user). The guard runs before the body is read.
// Task types are shared by every user: a SITE admin changes them
// (user.site_admin, 063) — administering a manuscript is not enough.
func TestAuthz_TaskTypeChangesNeedASiteAdmin(t *testing.T) {
	f := newAuthzFixture(t)
	routes := []struct{ method, path string }{
		{"POST", "/api/task-types"},
		{"PUT", "/api/task-types/order"},
		{"PUT", "/api/task-types/zz-authz/color"},
		{"PUT", "/api/task-types/zz-authz/points"},
		{"DELETE", "/api/task-types/zz-authz"},
	}
	for _, c := range routes {
		for _, user := range []string{"reader", "owner"} { // owner: a manuscript admin, not a site admin
			if got, body := f.do(user, c.method, c.path, `{bad json`, true); got != http.StatusForbidden {
				t.Errorf("%s %s %s → %d %q, want 403", user, c.method, c.path, got, strings.TrimSpace(body))
			}
		}
	}
	if _, err := f.db.Pool.Exec(f.ctx, `UPDATE "user" SET site_admin = true WHERE username = $1`, f.users["owner"].name); err != nil {
		t.Fatal(err)
	}
	for _, c := range routes {
		if got, body := f.do("owner", c.method, c.path, `{bad json`, true); got == http.StatusForbidden || got == http.StatusUnauthorized {
			t.Errorf("site admin %s %s → %d %q, want past the guard", c.method, c.path, got, strings.TrimSpace(body))
		}
	}
}

// The recent-notes feed (the ↗ picker) shows another user's note only to
// those who hold see-others-notes on its manuscript.
func TestAuthz_RecentNotesRespectSeeOthersNotes(t *testing.T) {
	f := newAuthzFixture(t)
	marker := fmt.Sprintf("owner-secret-note-%d", time.Now().UnixNano())
	body := marker
	note := &models.Note{SentenceID: f.sids[0], UserID: f.users["owner"].name, Color: "yellow", Body: &body, Priority: "none", Impact: "n/a"}
	if err := f.db.CreateNote(f.ctx, note, &models.NoteVersion{}); err != nil {
		t.Fatalf("CreateNote: %v", err)
	}
	for user, want := range map[string]bool{"owner": true, "beta": true, "reader": false, "pointer": false, "stranger": false} {
		code, out := f.do(user, "GET", "/api/notes/recent?q="+marker, "", true)
		if code != http.StatusOK {
			t.Errorf("%s GET /notes/recent → %d", user, code)
			continue
		}
		if got := strings.Contains(out, marker); got != want {
			t.Errorf("%s sees the owner's note in /notes/recent: %v, want %v", user, got, want)
		}
	}
}

// A sketch can only be homed in the caller's own scratchpad.
func TestAuthz_SketchNeedsYourOwnScratchpad(t *testing.T) {
	f := newAuthzFixture(t)
	pad, err := f.db.CreateScratchpad(f.ctx, f.users["owner"].name, "authz pad")
	if err != nil {
		t.Fatalf("CreateScratchpad: %v", err)
	}
	body := fmt.Sprintf(`{"mode":"new","scratchpad_id":%d}`, pad.ScratchpadID)
	if got, out := f.do("stranger", "POST", "/api/sketches", body, true); got != http.StatusNotFound {
		t.Errorf("another user's pad → %d %q, want 404", got, strings.TrimSpace(out))
	}
	if got, out := f.do("owner", "POST", "/api/sketches", body, true); got/100 != 2 {
		t.Errorf("own pad → %d %q, want 2xx", got, strings.TrimSpace(out))
	}
}

// push-state names a migration of the manuscript in its path; a migration of
// another manuscript is not found.
func TestAuthz_PushStateMigrationMustBelongToManuscript(t *testing.T) {
	f := newAuthzFixture(t)
	path := fmt.Sprintf("/api/manuscripts/%d/migrations/%d/push-state", f.ms, f.otherMg)
	if got, out := f.do("owner", "GET", path, "", true); got != http.StatusNotFound {
		t.Errorf("foreign migration → %d %q, want 404", got, strings.TrimSpace(out))
	}
}

// Failed logins are throttled per account: after the budget is spent, even
// the right password is refused with 429 until it refills.
func TestAuthz_LoginFailuresAreThrottled(t *testing.T) {
	f := newAuthzFixture(t)
	user := f.users["reader"].name
	attempt := func(pw string) int {
		req := httptest.NewRequest("POST", "/api/login", strings.NewReader(fmt.Sprintf(`{"username":%q,"password":%q}`, user, pw)))
		req.Header.Set("Content-Type", "application/json")
		return serve(f.srv, req).Code
	}
	saw429 := false
	for i := 0; i < 15; i++ {
		if attempt("wrong-password") == http.StatusTooManyRequests {
			saw429 = true
			break
		}
	}
	if !saw429 {
		t.Fatalf("15 failed logins for one account were never throttled")
	}
	if got := attempt("wrong-password"); got != http.StatusTooManyRequests {
		t.Errorf("after throttling → %d, want 429", got)
	}
}

// "Not yours" never reveals that a thing exists (M6): a note the caller
// cannot see answers 404, like a manuscript without a role — ids are
// sequential, so a 403 told a stranger which ids were taken. 403 is for a
// note the caller can see (see-others-notes on its manuscript) but may not
// change. A free note is seen by its owner alone.
func TestAuthz_NotYoursIsNotFound(t *testing.T) {
	f := newAuthzFixture(t)
	owner := f.users["owner"].name
	body := "placed"
	placed := &models.Note{SentenceID: f.sids[0], UserID: owner, Color: "yellow", Body: &body, Priority: "none", Impact: "n/a"}
	if err := f.db.CreateNote(f.ctx, placed, &models.NoteVersion{}); err != nil {
		t.Fatalf("CreateNote: %v", err)
	}
	freeBody := "free"
	free := &models.Note{UserID: owner, Color: "yellow", Body: &freeBody, Priority: "none", Impact: "n/a"}
	if err := f.db.CreateFreeNote(f.ctx, free); err != nil {
		t.Fatalf("CreateFreeNote: %v", err)
	}
	cases := []struct {
		user, method, path, body string
		want                     int
	}{
		// an action route (manage-others-notes): beta sees the note, may not change it
		{"beta", "PUT", fmt.Sprintf("/api/notes/%d", placed.NoteID), `{"color":"green"}`, http.StatusForbidden},
		{"reader", "PUT", fmt.Sprintf("/api/notes/%d", placed.NoteID), `{"color":"green"}`, http.StatusNotFound},
		{"stranger", "PUT", fmt.Sprintf("/api/notes/%d", placed.NoteID), `{"color":"green"}`, http.StatusNotFound},
		{"beta", "PUT", fmt.Sprintf("/api/notes/%d", free.NoteID), `{"color":"green"}`, http.StatusNotFound},
		{"stranger", "POST", fmt.Sprintf("/api/notes/%d/complete", free.NoteID), ``, http.StatusNotFound},
		// an owner-only route
		{"beta", "DELETE", fmt.Sprintf("/api/notes/%d", placed.NoteID), ``, http.StatusForbidden},
		{"reader", "DELETE", fmt.Sprintf("/api/notes/%d", placed.NoteID), ``, http.StatusNotFound},
		{"stranger", "DELETE", fmt.Sprintf("/api/notes/%d", free.NoteID), ``, http.StatusNotFound},
		// a board over a manuscript the caller holds no role on
		{"owner", "POST", "/api/boards", fmt.Sprintf(`{"name":"B","manuscript_ids":[%d]}`, f.otherMs), http.StatusNotFound},
	}
	for _, c := range cases {
		code, out := f.do(c.user, c.method, c.path, c.body, true)
		if code != c.want {
			t.Errorf("%s %s %s → %d %s, want %d", c.user, c.method, c.path, code, strings.TrimSpace(out), c.want)
		}
	}
	if code, _ := f.do("owner", "PUT", fmt.Sprintf("/api/notes/%d", free.NoteID), `{"color":"green"}`, true); code != http.StatusOK {
		t.Errorf("the owner's own change → %d, want 200", code)
	}
}
