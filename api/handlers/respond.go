package handlers

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/slackwing/manuscript-studio/internal/httperr"
	"github.com/slackwing/manuscript-studio/internal/logctx"
	"github.com/slackwing/manuscript-studio/internal/problem"
)

// serverError answers 500 and logs why, through the request's logger (its
// req_id, method and path ride along). Every 500 goes through here: a 500
// nobody logged is how the silent-save bugs hid (CLAUDE.md principle 7).
func serverError(w http.ResponseWriter, r *http.Request, msg string, err error) {
	logctx.LoggerFrom(r.Context()).Error(msg, "err", err)
	httperr.Write(w, http.StatusInternalServerError, msg)
}

// serviceError answers a service's error: a problem (the caller's
// mistake) with its status and message, anything else as a logged 500.
func serviceError(w http.ResponseWriter, r *http.Request, msg string, err error) {
	if p, ok := problem.As(err); ok {
		httperr.Write(w, problemStatus[p.Kind], p.Msg)
		return
	}
	serverError(w, r, msg, err)
}

var problemStatus = map[problem.Kind]int{
	problem.Invalid:  http.StatusBadRequest,
	problem.NotFound: http.StatusNotFound,
	problem.Conflict: http.StatusConflict,
}

// serverErrorCtx is serverError for helpers that hold the request's context
// rather than the request.
func serverErrorCtx(ctx context.Context, w http.ResponseWriter, msg string, err error) {
	logctx.LoggerFrom(ctx).Error(msg, "err", err)
	httperr.Write(w, http.StatusInternalServerError, msg)
}

// writeJSON answers v as JSON with status (0 means 200). A failure to
// encode, once the header is out, can only be logged.
func writeJSON(w http.ResponseWriter, r *http.Request, status int, v any) {
	writeJSONCtx(r.Context(), w, status, v)
}

// writeJSONCtx is writeJSON for helpers that hold the request's context.
func writeJSONCtx(ctx context.Context, w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	if status != 0 {
		w.WriteHeader(status)
	}
	if err := json.NewEncoder(w).Encode(v); err != nil {
		logctx.LoggerFrom(ctx).Error("encode response", "err", err)
	}
}

// decodeJSON reads the request body into v. On failure it answers 400
// "Invalid request body" and returns false; callers return at once.
func decodeJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid request body")
		return false
	}
	return true
}
