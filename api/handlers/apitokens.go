package handlers

// Admin endpoints for personal API tokens (README "API tokens"), gated by
// the system token like the rest of /api/admin:
//
//	POST   /api/admin/api-tokens            {username, name, scopes, expires_at?}
//	GET    /api/admin/api-tokens?username=  (no secrets)
//	DELETE /api/admin/api-tokens/{token_id} (revoke)

import (
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/httperr"
)

type mintedAPIToken struct {
	auth.APIToken
	Token string `json:"token"` // the secret — in this response only
}

// HandleCreateAPIToken mints a token. The response carries the token
// itself; nothing else ever will.
func (h *AdminHandlers) HandleCreateAPIToken(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Username  string     `json:"username"`
		Name      string     `json:"name"`
		Scopes    []string   `json:"scopes"`
		ExpiresAt *time.Time `json:"expires_at"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Username == "" || req.Name == "" {
		httperr.Write(w, http.StatusBadRequest, "username and name are required")
		return
	}
	if len(req.Name) > 100 {
		httperr.Write(w, http.StatusBadRequest, "name is at most 100 characters")
		return
	}
	if len(req.Scopes) == 0 {
		httperr.Write(w, http.StatusBadRequest, "scopes are required")
		return
	}
	for _, s := range req.Scopes {
		if !auth.KnownScopes[s] {
			httperr.Write(w, http.StatusBadRequest, "unknown scope "+s)
			return
		}
	}
	if req.ExpiresAt != nil && !req.ExpiresAt.After(time.Now()) {
		httperr.Write(w, http.StatusBadRequest, "expires_at must be in the future")
		return
	}

	t, token, err := h.APITokens.Create(r.Context(), req.Username, req.Name, req.Scopes, req.ExpiresAt)
	if errors.Is(err, auth.ErrUnknownUser) {
		httperr.Write(w, http.StatusNotFound, "User not found")
		return
	}
	if err != nil {
		serverError(w, r, "Failed to create token", err)
		return
	}
	log.Printf("api-tokens: minted %s (%q, %v) for %s", t.Prefix, t.Name, t.Scopes, t.Username)
	writeJSON(w, r, http.StatusCreated, mintedAPIToken{APIToken: *t, Token: token})
}

// HandleListAPITokens lists tokens (a user's, with ?username=), without
// their secrets.
func (h *AdminHandlers) HandleListAPITokens(w http.ResponseWriter, r *http.Request) {
	tokens, err := h.APITokens.List(r.Context(), r.URL.Query().Get("username"))
	if err != nil {
		serverError(w, r, "Failed to list tokens", err)
		return
	}
	writeJSON(w, r, 0, map[string]interface{}{"tokens": tokens})
}

// HandleRevokeAPIToken stops a token working (the row stays, for the audit).
func (h *AdminHandlers) HandleRevokeAPIToken(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "token_id"))
	if err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid token_id")
		return
	}
	ok, err := h.APITokens.Revoke(r.Context(), id)
	if err != nil {
		serverError(w, r, "Failed to revoke token", err)
		return
	}
	if !ok {
		httperr.Write(w, http.StatusNotFound, "No such live token")
		return
	}
	log.Printf("api-tokens: revoked token %d", id)
	w.WriteHeader(http.StatusNoContent)
}
