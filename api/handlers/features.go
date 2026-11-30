package handlers

import (
	"fmt"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
)

// Plug-in features (settings → Plug-ins), per user, stored as user_pref
// "feature.<name>" = "1". Turning one on/off also does what the feature
// needs done: "mantras" owns a system board (061) that appears with the
// feature and goes with it.
//
//	GET /api/features                → {"mantras": bool, "mantras_board_id": n?}
//	PUT /api/features/{name} {"on"}  → the same, after the change
type FeatureHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
}

// Features: the plug-ins a user can switch on. Unknown names are 404.
var Features = map[string]bool{"mantras": true}

func featureKey(name string) string { return "feature." + name }

// FeatureOn reads one flag (absent = off).
func FeatureOn(r *http.Request, db *database.DB, username, name string) bool {
	v, err := db.GetUserPref(r.Context(), username, featureKey(name))
	return err == nil && v == "1"
}

// FeaturesOf: every flag, plus the ids the client needs (the Mantras board).
func FeaturesOf(r *http.Request, db *database.DB, username string) map[string]interface{} {
	out := map[string]interface{}{}
	for name := range Features {
		out[name] = FeatureOn(r, db, username, name)
	}
	// Read only (a GET must not write): the board was made when the
	// feature was switched on (HandleSet).
	if out["mantras"] == true {
		if id, err := db.SystemBoardID(r.Context(), username, "mantras"); err == nil && id > 0 {
			out["mantras_board_id"] = id
		}
	}
	return out
}

func (h *FeatureHandlers) session(w http.ResponseWriter, r *http.Request, csrf bool) (string, bool) {
	s, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return "", false
	}
	return s.Username, true
}

// HandleList: GET /api/features
func (h *FeatureHandlers) HandleList(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, false)
	if !ok {
		return
	}
	writeJSON(w, r, 0, FeaturesOf(r, h.DB, username))
}

// HandleSet: PUT /api/features/{name} {"on": bool}
func (h *FeatureHandlers) HandleSet(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, true)
	if !ok {
		return
	}
	name := chi.URLParam(r, "name")
	if !Features[name] {
		httperr.Write(w, http.StatusNotFound, "Unknown feature")
		return
	}
	var req struct {
		On bool `json:"on"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	value := ""
	if req.On {
		value = "1"
	}
	// The flag and what it brings (the Mantras system board) change
	// together: never a flag on with no board, or a board with the flag off.
	if err := h.DB.InTx(r.Context(), func(tx *database.DB) error {
		if err := tx.SetUserPref(r.Context(), username, featureKey(name), value); err != nil {
			return fmt.Errorf("save flag: %w", err)
		}
		if name != "mantras" {
			return nil
		}
		if req.On {
			_, err := tx.EnsureSystemBoard(r.Context(), username, "mantras")
			return err
		}
		return tx.DeleteSystemBoard(r.Context(), username, "mantras")
	}); err != nil {
		serverError(w, r, "Failed to save", err)
		return
	}
	writeJSON(w, r, 0, FeaturesOf(r, h.DB, username))
}
