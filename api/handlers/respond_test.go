package handlers

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/slackwing/manuscript-studio/internal/logctx"
)

func TestServerError_LogsThroughTheRequestLogger(t *testing.T) {
	var buf bytes.Buffer
	l := slog.New(slog.NewTextHandler(&buf, nil)).With("req_id", "rq-1")
	r := httptest.NewRequest(http.MethodGet, "/api/x", nil)
	r = r.WithContext(logctx.WithLogger(r.Context(), l))
	rec := httptest.NewRecorder()
	serverError(rec, r, "Failed to load thing", errors.New("connection reset"))
	var body map[string]any
	if rec.Code != http.StatusInternalServerError || json.Unmarshal(rec.Body.Bytes(), &body) != nil || body["error"] != "Failed to load thing" {
		t.Errorf("response %d %q, want 500 {\"error\": \"Failed to load thing\"}", rec.Code, rec.Body.String())
	}
	out := buf.String()
	for _, want := range []string{"Failed to load thing", "connection reset", "rq-1", "level=ERROR"} {
		if !strings.Contains(out, want) {
			t.Errorf("log %q lacks %q", out, want)
		}
	}
	if strings.Contains(rec.Body.String(), "connection reset") {
		t.Error("the cause leaked to the client")
	}
}

// Every 500 in the handlers goes through serverError, so every one is
// logged (CLAUDE.md principle 7).
func TestHandlers_No500WithoutServerError(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") || f == "respond.go" {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for i, line := range strings.Split(string(src), "\n") {
			if strings.Contains(line, "http.StatusInternalServerError") && !strings.HasPrefix(strings.TrimSpace(line), "//") {
				t.Errorf("%s:%d answers 500 directly; use serverError: %s", f, i+1, strings.TrimSpace(line))
			}
		}
	}
}
