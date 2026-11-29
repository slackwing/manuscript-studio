package handlers

import (
	"encoding/json"
	"log"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/database"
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
	if out["mantras"] == true {
		if b, err := db.EnsureSystemBoard(r.Context(), username, "mantras"); err == nil && b != nil {
			out["mantras_board_id"] = b.BoardID
		}
	}
	return out
}

func (h *FeatureHandlers) session(w http.ResponseWriter, r *http.Request, csrf bool) (string, bool) {
	s, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return "", false
	}
	if csrf && !auth.ValidateCSRFToken(r, h.SessionStore, r.Header.Get("X-CSRF-Token")) {
		http.Error(w, "Invalid CSRF token", http.StatusForbidden)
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
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(FeaturesOf(r, h.DB, username))
}

// HandleSet: PUT /api/features/{name} {"on": bool}
func (h *FeatureHandlers) HandleSet(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, true)
	if !ok {
		return
	}
	name := chi.URLParam(r, "name")
	if !Features[name] {
		http.Error(w, "Unknown feature", http.StatusNotFound)
		return
	}
	var req struct {
		On bool `json:"on"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid body", http.StatusBadRequest)
		return
	}
	value := ""
	if req.On {
		value = "1"
	}
	if err := h.DB.SetUserPref(r.Context(), username, featureKey(name), value); err != nil {
		log.Printf("features: set %s for %s: %v", name, username, err)
		http.Error(w, "Failed to save", http.StatusInternalServerError)
		return
	}
	if name == "mantras" {
		var err error
		if req.On {
			_, err = h.DB.EnsureSystemBoard(r.Context(), username, "mantras")
		} else {
			err = h.DB.DeleteSystemBoard(r.Context(), username, "mantras")
		}
		if err != nil {
			log.Printf("features: mantras board for %s: %v", username, err)
			http.Error(w, "Failed to update the Mantras board", http.StatusInternalServerError)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(FeaturesOf(r, h.DB, username))
}
