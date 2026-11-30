package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The request log must capture bodies (that's its whole point — recovering
// typed text after a failed save), never a credential on ANY route, note
// binary uploads without dumping bytes, and hand handlers an intact body.
func TestPayloadLogMiddleware(t *testing.T) {
	dir := t.TempDir()
	var handlerSaw string
	h := payloadLogMiddleware(dir)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		handlerSaw = string(b)
	}))

	do := func(method, path, ct, body string) {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if ct != "" {
			req.Header.Set("Content-Type", ct)
		}
		h.ServeHTTP(httptest.NewRecorder(), req)
	}

	do("PUT", "/api/notes/7", "application/json", `{"body":"typed words that must survive"}`)
	do("POST", "/api/login", "application/json", `{"username":"u","password":"hunter2"}`)
	do("GET", "/api/sketches?q=needle", "", "")
	do("POST", "/api/scratchpads/1/images", "image/png", "\x89PNG-binary-bytes")

	if handlerSaw != "\x89PNG-binary-bytes" {
		t.Errorf("handler must receive the body untouched, got %q", handlerSaw)
	}

	name := filepath.Join(dir, time.Now().UTC().Format("2006-01-02")+".jsonl")
	data, err := os.ReadFile(name)
	if err != nil {
		t.Fatalf("log file missing: %v", err)
	}
	log := string(data)
	if !strings.Contains(log, "typed words that must survive") {
		t.Errorf("JSON body not captured verbatim:\n%s", log)
	}
	if strings.Contains(log, "hunter2") {
		t.Errorf("login credentials leaked into the log:\n%s", log)
	}
	if !strings.Contains(log, `"username":"u"`) {
		t.Errorf("the non-secret login field should still be logged:\n%s", log)
	}
	if !strings.Contains(log, `"/api/login"`) {
		t.Errorf("login request line should still be logged:\n%s", log)
	}
	if !strings.Contains(log, `"query":"q=needle"`) {
		t.Errorf("GET with query string not logged:\n%s", log)
	}
	if strings.Contains(log, "PNG-binary-bytes") {
		t.Errorf("binary bytes must not be dumped:\n%s", log)
	}
	if !strings.Contains(log, `"content_type":"image/png"`) {
		t.Errorf("binary upload should log its content type:\n%s", log)
	}
	if lines := strings.Count(log, "\n"); lines != 4 {
		t.Errorf("want 4 entries (one per request), got %d:\n%s", lines, log)
	}
}

// Credentials are redacted by FIELD NAME on every route and at any depth —
// signup and admin user-creation bodies once reached the log verbatim
// because only the /api/login path was special-cased.
func TestPayloadLogRedactsSecretsEverywhere(t *testing.T) {
	dir := t.TempDir()
	var handlerSaw []string
	h := payloadLogMiddleware(dir)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		handlerSaw = append(handlerSaw, string(b))
	}))
	do := func(method, path, ct, body string) {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if ct != "" {
			req.Header.Set("Content-Type", ct)
		}
		h.ServeHTTP(httptest.NewRecorder(), req)
	}
	signup := `{"username":"newbie","password":"s3cr3t-signup","email":"n@example.com","invite_code":"INV-12345"}`
	do("POST", "/api/signup", "application/json", signup)
	do("POST", "/api/admin/users", "application/json", `{"username":"made","password":"s3cr3t-admin"}`)
	do("POST", "/api/anything", "application/json", `{"outer":{"new_password":"s3cr3t-nested","list":[{"api_token":"mst_s3cr3t"}]},"count":12345678901234567890}`)
	do("POST", "/api/login", "application/x-www-form-urlencoded", "username=u&password=s3cr3t-form")
	do("POST", "/api/notes", "application/json", `{"body": "truncated json with password s3cr3t-broken`)
	do("GET", "/login.html?invite=INV-QUERY&next=home", "", "")

	if handlerSaw[0] != signup {
		t.Errorf("the handler must still receive the real body, got %q", handlerSaw[0])
	}
	name := filepath.Join(dir, time.Now().UTC().Format("2006-01-02")+".jsonl")
	data, err := os.ReadFile(name)
	if err != nil {
		t.Fatalf("log file missing: %v", err)
	}
	log := string(data)
	for _, secret := range []string{"s3cr3t-signup", "INV-12345", "s3cr3t-admin", "s3cr3t-nested", "mst_s3cr3t", "s3cr3t-form", "s3cr3t-broken", "INV-QUERY"} {
		if strings.Contains(log, secret) {
			t.Errorf("secret %q leaked into the log:\n%s", secret, log)
		}
	}
	for _, kept := range []string{`"username":"newbie"`, `"email":"n@example.com"`, `"username":"made"`, `12345678901234567890`, `next=home`} {
		if !strings.Contains(log, kept) {
			t.Errorf("non-secret %q should still be logged:\n%s", kept, log)
		}
	}
	if info, err := os.Stat(name); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("log file must be owner-only (0600), got %v (%v)", info.Mode().Perm(), err)
	}
	if info, err := os.Stat(dir); err != nil || info.Mode().Perm() != 0o700 {
		t.Errorf("log directory must be owner-only (0700), got %v (%v)", info.Mode().Perm(), err)
	}
}

func TestSecretField(t *testing.T) {
	for _, name := range []string{"password", "Password", "new_password", "invite_code", "csrf_token", "auth_token", "token", "client_secret", "Authorization"} {
		if !secretField(name) {
			t.Errorf("%q must count as a secret field", name)
		}
	}
	for _, name := range []string{"username", "body", "email", "text", "note_id", "color"} {
		if secretField(name) {
			t.Errorf("%q must not count as a secret field", name)
		}
	}
}
