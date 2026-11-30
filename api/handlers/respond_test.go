package handlers

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/slackwing/manuscript-studio/internal/logctx"
	"github.com/slackwing/manuscript-studio/internal/problem"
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

func TestServiceError_ProblemsKeepTheirStatusAndWordsFailuresAre500(t *testing.T) {
	cases := []struct {
		err  error
		code int
		msg  string
	}{
		{problem.Invalidf("display_name is required"), 400, "display_name is required"},
		{fmt.Errorf("wrapped: %w", problem.NotFoundf("Note not found")), 404, "Note not found"},
		{problem.Conflictf("a manuscript named %q already exists", "x"), 409, `a manuscript named "x" already exists`},
		{errors.New("pq: connection reset"), 500, "Failed to create manuscript"},
	}
	for _, c := range cases {
		rec := httptest.NewRecorder()
		serviceError(rec, httptest.NewRequest(http.MethodPost, "/api/manuscripts", nil), "Failed to create manuscript", c.err)
		var body map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if rec.Code != c.code || body["error"] != c.msg {
			t.Errorf("%v → %d %v, want %d %q", c.err, rec.Code, body, c.code, c.msg)
		}
	}
}
