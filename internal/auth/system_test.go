package auth

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSystemTokenOK_RejectsEmpty(t *testing.T) {
	token := ""
	r := httptest.NewRequest(http.MethodGet, "/api/admin/status", nil)
	if SystemTokenOK(r, token) {
		t.Fatal("expected reject when system token is empty")
	}
	r.Header.Set("Authorization", "")
	if SystemTokenOK(r, token) {
		t.Fatal("expected reject when system token is empty (with empty header)")
	}
	r.Header.Set("Authorization", "Bearer ")
	if SystemTokenOK(r, token) {
		t.Fatal("expected reject when system token is empty (with Bearer-only header)")
	}
}

func TestSystemTokenOK_AcceptsExactMatch(t *testing.T) {
	token := "the-token"
	r := httptest.NewRequest(http.MethodGet, "/api/admin/status", nil)
	r.Header.Set("Authorization", "Bearer the-token")
	if !SystemTokenOK(r, token) {
		t.Fatal("expected accept on exact match")
	}
}

func TestSystemTokenOK_RejectsMismatch(t *testing.T) {
	token := "the-token"
	cases := []string{"", "the-token", "Bearer wrong-token", "Bearer", "bearer the-token"}
	for _, hdr := range cases {
		r := httptest.NewRequest(http.MethodGet, "/api/admin/status", nil)
		if hdr != "" {
			r.Header.Set("Authorization", hdr)
		}
		if SystemTokenOK(r, token) {
			t.Errorf("expected reject for header %q", hdr)
		}
	}
}

// An empty webhook secret must not reduce validation to a no-op.

// The middleware answers 403 without the token and passes it through with it.
func TestRequireSystemToken(t *testing.T) {
	h := RequireSystemToken("tok")(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	for hdr, want := range map[string]int{"": http.StatusForbidden, "Bearer nope": http.StatusForbidden, "Bearer tok": http.StatusNoContent} {
		r := httptest.NewRequest(http.MethodPost, "/api/admin/sync", nil)
		if hdr != "" {
			r.Header.Set("Authorization", hdr)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code != want {
			t.Errorf("Authorization %q: %d, want %d", hdr, rec.Code, want)
		}
	}
}
