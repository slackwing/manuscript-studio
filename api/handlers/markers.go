package handlers

import (
	"log"
	"net/http"
	"regexp"

	"github.com/go-chi/chi/v5"
	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
)

// Marker symbols (settings "Markers" section): per-user slug → shape map
// so &marker#weird can wear a triangle instead of the default diamond.
// The shape catalog is the frontend's (web/js/marker-symbols.js); keys
// are validated here so the renderer never sees an unknown shape.
type MarkerHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
}

var markerSlugRe = regexp.MustCompile(`^[a-z0-9-]{1,64}$`)

// markerSymbols mirrors web/js/marker-symbols.js SHAPES — keep in
// lockstep. 'default' = the ※ reference mark, the universal default
// (a new row starts there; ATTENTION_PLAN.md §3).
var markerSymbols = map[string]bool{
	"default": true,
	"diamond": true, "triangle-down": true, "triangle-up": true,
	"circle": true, "square": true,
	"spade": true, "heart": true, "club": true,
}

// HandleList: GET /api/marker-symbols →
// {"markers": {slug: {"symbol": "...", "attention": n}}, "display": bool}.
// display defaults OFF — a new user's markers stay invisible until they
// opt in (settings "Markers" toggle).
func (h *MarkerHandlers) HandleList(w http.ResponseWriter, r *http.Request) {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	markers, err := h.DB.ListMarkerSymbols(r.Context(), session.Username)
	if err != nil {
		serverError(w, r, "Failed to list marker symbols", err)
		return
	}
	display, err := h.DB.GetUserPref(r.Context(), session.Username, "marker_display")
	if err != nil {
		log.Printf("markers: display pref: %v", err)
	}
	writeJSON(w, r, 0, map[string]interface{}{
		"markers": markers, "display": display == "on",
	})
}

// HandleSetDisplay: PUT /api/marker-display {"on": bool}.
func (h *MarkerHandlers) HandleSetDisplay(w http.ResponseWriter, r *http.Request) {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	var body struct {
		On bool `json:"on"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	val := "" // unset = off (the default)
	if body.On {
		val = "on"
	}
	if err := h.DB.SetUserPref(r.Context(), session.Username, "marker_display", val); err != nil {
		serverError(w, r, "Failed to save", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleSet: PUT /api/marker-symbols/{slug} — PARTIAL update:
// {"symbol"?: "...", "attention"?: n}. Omitted fields keep their value; a
// fresh row starts at 'default' (※) / 0. Attention clamps to a sane
// authorial range (−99..99 — an impulse, not a scoreboard).
func (h *MarkerHandlers) HandleSet(w http.ResponseWriter, r *http.Request) {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	slug := chi.URLParam(r, "slug")
	if !markerSlugRe.MatchString(slug) {
		httperr.Write(w, http.StatusBadRequest, "Bad slug")
		return
	}
	var body struct {
		Symbol    *string `json:"symbol"`
		Attention *int    `json:"attention"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Symbol != nil && !markerSymbols[*body.Symbol] {
		httperr.Write(w, http.StatusBadRequest, "Bad symbol")
		return
	}
	if body.Attention != nil && (*body.Attention < -99 || *body.Attention > 99) {
		httperr.Write(w, http.StatusBadRequest, "Bad attention")
		return
	}
	if err := h.DB.UpsertMarkerSymbol(r.Context(), session.Username, slug, body.Symbol, body.Attention); err != nil {
		serverError(w, r, "Failed to save marker symbol", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleDelete: DELETE /api/marker-symbols/{slug} — back to the diamond.
func (h *MarkerHandlers) HandleDelete(w http.ResponseWriter, r *http.Request) {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	slug := chi.URLParam(r, "slug")
	if !markerSlugRe.MatchString(slug) {
		httperr.Write(w, http.StatusBadRequest, "Bad slug")
		return
	}
	if _, err := h.DB.DeleteMarkerSymbol(r.Context(), session.Username, slug); err != nil {
		serverError(w, r, "Failed to delete marker symbol", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
