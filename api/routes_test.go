package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/slackwing/manuscript-studio/api/handlers"
	"github.com/slackwing/manuscript-studio/internal/perm"
)

// The route table (routes.go) is the one declaration of who may call what.
// These tests hold the server to it: every route the router serves is in
// the table, and every declared guard behaves as declared for users with
// and without the roles it asks for.

// The router serves exactly the table's routes (plus the static fallback
// and health checks outside /api).
func TestRoutes_TableIsTheRouter(t *testing.T) {
	s := newTestServer(t, testConfig(), nil)
	declared := map[string]bool{}
	shape := map[string]string{} // chi matches {params} by position, not name
	params := regexp.MustCompile(`\{[^}]*\}`)
	for _, rt := range s.apiRoutes() {
		k := rt.method + " /api" + rt.pattern
		if declared[k] {
			t.Errorf("declared twice: %s", k)
		}
		declared[k] = true
		sh := rt.method + " " + params.ReplaceAllString(rt.pattern, "{}")
		if prev, ok := shape[sh]; ok {
			t.Errorf("%s and %s are the same route to chi (the later one wins)", prev, k)
		}
		shape[sh] = k
		if rt.policy.kind == 0 {
			t.Errorf("%s has no policy", k)
		}
		if rt.policy.kind == kindManuscript && (rt.policy.from == 0 || !knownAction(rt.policy.action)) {
			t.Errorf("%s: manuscript guard needs a known action and resource, has %q from %v", k, rt.policy.action, rt.policy.from)
		}
	}
	served := map[string]bool{}
	routes := s.Router().(chi.Routes)
	if err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if strings.HasPrefix(route, "/api/") {
			served[method+" "+route] = true
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var extra, missing []string
	for k := range served {
		if !declared[k] {
			extra = append(extra, k)
		}
	}
	for k := range declared {
		if !served[k] {
			missing = append(missing, k)
		}
	}
	sort.Strings(extra)
	sort.Strings(missing)
	for _, k := range extra {
		t.Errorf("served but not in the route table: %s", k)
	}
	for _, k := range missing {
		t.Errorf("in the route table but not served: %s", k)
	}
	if len(declared) < 100 {
		t.Errorf("only %d routes declared — the table is not the router", len(declared))
	}
}

func knownAction(a string) bool {
	if a == handlers.AnyRole {
		return true
	}
	for _, x := range perm.AllActions {
		if x == a {
			return true
		}
	}
	return false
}

// fill substitutes the fixture's ids into a route pattern.
func (f *authzFixture) fill(rt route) string {
	p := "/api" + rt.pattern
	p = strings.ReplaceAll(p, "{manuscript_id}", fmt.Sprint(f.ms))
	p = strings.ReplaceAll(p, "{migration_id}", fmt.Sprint(f.mig))
	p = strings.ReplaceAll(p, "{sentence_id}", f.sids[0])
	for strings.Contains(p, "{") { // ids the guard does not read
		i := strings.Index(p, "{")
		j := strings.Index(p[i:], "}")
		p = p[:i] + "999999999" + p[i+j+1:]
	}
	if rt.policy.from == handlers.ByManuscriptQuery {
		p += fmt.Sprintf("?manuscript_id=%d", f.ms)
	}
	return p
}

// The guard's own answers — a handler's 404 for an id it cannot find reads
// differently, so a holder that gets past the guard is told apart.
func guardDenied(code int, body string) bool {
	msg := errorMessage(body)
	return (code == http.StatusNotFound && msg == "Manuscript not found") ||
		(code == http.StatusForbidden && msg == "Forbidden") ||
		code == http.StatusUnauthorized
}

// errorMessage: the "error" of a JSON error body (internal/httperr), or ""
// — a body that isn't one never reads as a guard's denial.
func errorMessage(body string) string {
	var e struct {
		Error string `json:"error"`
	}
	if json.Unmarshal([]byte(body), &e) != nil {
		return ""
	}
	return e.Error
}

// Every manuscript guard, every fixture user: no role → 404, a role
// without the action → 403, the action → past the guard. Writes are
// checked for the denials only (an allowed write would run the handler).
func TestRoutes_ManuscriptGuardsBehaveAsDeclared(t *testing.T) {
	f := newAuthzFixture(t)
	n := 0
	for _, rt := range f.srv.apiRoutes() {
		if rt.policy.kind != kindManuscript {
			continue
		}
		n++
		path := f.fill(rt)
		for user, roles := range authzRoles {
			allowed := len(roles) > 0 && (rt.policy.action == handlers.AnyRole || perm.Can(roles, rt.policy.action))
			if allowed && rt.method != http.MethodGet {
				continue
			}
			code, body := f.do(user, rt.method, path, `{}`, true)
			switch {
			case len(roles) == 0:
				if code != http.StatusNotFound || errorMessage(body) != "Manuscript not found" {
					t.Errorf("%s %s as %s (no role): %d %q, want 404 Manuscript not found", rt.method, rt.pattern, user, code, strings.TrimSpace(body))
				}
			case !allowed:
				if code != http.StatusForbidden {
					t.Errorf("%s %s as %s (lacks %s): %d %q, want 403", rt.method, rt.pattern, user, rt.policy.action, code, strings.TrimSpace(body))
				}
			default:
				if guardDenied(code, body) {
					t.Errorf("%s %s as %s (holds %s): stopped by the guard: %d %q", rt.method, rt.pattern, user, rt.policy.action, code, strings.TrimSpace(body))
				}
			}
		}
	}
	if n < 15 { // a floor against an empty table, not a count
		t.Errorf("only %d manuscript-guarded routes", n)
	}
}

// Outside the public ones, nothing answers an anonymous caller; the
// system API answers nothing without the system token; the token API
// nothing without a token.
func TestRoutes_NothingAnswersWithoutItsCredential(t *testing.T) {
	f := newAuthzFixture(t)
	for i, rt := range f.srv.apiRoutes() {
		path := f.fill(rt)
		code, body := f.do("", rt.method, path, `{}`, false)
		if rt.policy.kind == kindSystem {
			// A wrong token per request: the admin limiter buckets by the
			// Authorization header, so each call reaches the token check.
			req := httptest.NewRequest(rt.method, path, strings.NewReader(`{}`))
			req.Header.Set("Authorization", fmt.Sprintf("Bearer wrong-%d", i))
			rec := serve(f.srv, req)
			code, body = rec.Code, rec.Body.String()
		}
		var want int
		switch rt.policy.kind {
		case kindPublic, kindWebhook:
			continue
		case kindSystem:
			want = http.StatusForbidden
		default: // session, site admin, manuscript, API token
			want = http.StatusUnauthorized
		}
		if code != want {
			t.Errorf("%s %s anonymous: %d %q, want %d", rt.method, rt.pattern, code, strings.TrimSpace(body), want)
		}
	}
}
