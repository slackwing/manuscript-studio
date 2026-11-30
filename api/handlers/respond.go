package handlers

import (
	"context"
	"net/http"

	"github.com/slackwing/manuscript-studio/internal/logctx"
)

// serverError answers 500 and logs why, through the request's logger (its
// req_id, method and path ride along). Every 500 goes through here: a 500
// nobody logged is how the silent-save bugs hid (CLAUDE.md principle 7).
func serverError(w http.ResponseWriter, r *http.Request, msg string, err error) {
	logctx.LoggerFrom(r.Context()).Error(msg, "err", err)
	http.Error(w, msg, http.StatusInternalServerError)
}

// serverErrorCtx is serverError for helpers that hold the request's context
// rather than the request.
func serverErrorCtx(ctx context.Context, w http.ResponseWriter, msg string, err error) {
	logctx.LoggerFrom(ctx).Error(msg, "err", err)
	http.Error(w, msg, http.StatusInternalServerError)
}
