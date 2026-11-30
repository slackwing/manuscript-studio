package auth

import (
	"crypto/subtle"
	"github.com/slackwing/manuscript-studio/internal/httperr"
	"net/http"
)

// SystemTokenOK reports whether the request carries the configured system
// token ("Authorization: Bearer <token>"). An unset token admits nobody.
func SystemTokenOK(r *http.Request, token string) bool {
	if token == "" {
		return false
	}
	expected := "Bearer " + token
	return subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte(expected)) == 1
}

// RequireSystemToken guards the system (admin) API: anything without the
// system token gets 403.
func RequireSystemToken(token string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !SystemTokenOK(r, token) {
				httperr.Write(w, http.StatusForbidden, "Forbidden")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
