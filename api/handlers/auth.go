package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/perm"
	"github.com/slackwing/manuscript-studio/internal/ratelimit"
)

type AuthHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
	IsProduction bool
	Config       *config.Config
	// Failures throttles wrong-password attempts per account and per client
	// address (nil = unthrottled; NewServer always sets it).
	Failures *ratelimit.Failures
}

// LoginFailures is the production throttle for /api/login: eight wrong
// passwords in a burst per account and per client address, then one a
// minute. Successful logins spend nothing.
func LoginFailures() *ratelimit.Failures { return ratelimit.NewFailures(8, time.Minute) }

// loginKeys: the throttle keys for one attempt — the account (any address)
// and the client address (any account).
func loginKeys(r *http.Request, username string) []string {
	return []string{"user:" + strings.ToLower(username), "addr:" + ratelimit.HostOnly(r.RemoteAddr)}
}

// tooManyAttempts answers 429 with Retry-After.
func tooManyAttempts(w http.ResponseWriter, wait time.Duration) {
	secs := int(wait.Seconds()) + 1
	w.Header().Set("Retry-After", strconv.Itoa(secs))
	http.Error(w, fmt.Sprintf("Too many failed attempts. Try again in %d seconds.", secs), http.StatusTooManyRequests)
}

type LoginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// ManuscriptOption pairs the friendly name with its DB-keyed id so the
// frontend can both display and route to a manuscript.
type ManuscriptOption struct {
	Name         string    `json:"name"`
	DisplayName  string    `json:"display_name"`
	ManuscriptID int       `json:"manuscript_id"`
	CreatedAt    time.Time `json:"created_at"`
	// v3 (PERMISSIONS_PLAN.md): the caller's roles on this manuscript and
	// the effective action set — the frontend's ONE gating source.
	Roles   []string `json:"roles"`
	Actions []string `json:"actions"`
	Storage string   `json:"storage"`
}

// displayNameFor prefers the manuscript row's display_name; empty falls back
// to a prettified config slug ("the-wildfire" → "The Wildfire").
func displayNameFor(stored, slug string) string {
	if stored != "" {
		return stored
	}
	words := strings.Split(slug, "-")
	for i, w := range words {
		if w == "" {
			continue
		}
		words[i] = strings.ToUpper(w[:1]) + w[1:]
	}
	return strings.Join(words, " ")
}

type LoginResponse struct {
	Username           string             `json:"username"`
	CSRFToken          string             `json:"csrf_token"`
	LastManuscriptName string             `json:"last_manuscript_name,omitempty"`
	Manuscripts        []ManuscriptOption `json:"manuscripts"`
}

// Real bcrypt hash at production cost factor. Used so VerifyPassword does
// equal work whether or not the user exists, defeating timing-based enumeration.
const dummyPasswordHash = "$2a$10$natLQrpv.hhOkSBcdpI/nOAIicjCeF4/0bGMQywZsEOiNgiSgDnP."

// HandleLogin authenticates a user and creates a session. Timing-safe: bcrypt
// always runs (real hash or dummy) before any branching, and every failure
// mode returns the same status and body.
func (h *AuthHandlers) HandleLogin(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	var req LoginRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request body", http.StatusBadRequest)
		return
	}

	if req.Username == "" || req.Password == "" {
		http.Error(w, "Missing required fields", http.StatusBadRequest)
		return
	}
	keys := loginKeys(r, req.Username)
	if h.Failures != nil {
		if blocked, wait := h.Failures.Blocked(keys...); blocked {
			tooManyAttempts(w, wait)
			return
		}
	}

	user, err := h.DB.GetUserByUsername(ctx, req.Username)
	if err != nil {
		log.Printf("Database error during login: %v", err)
		http.Error(w, "Invalid credentials", http.StatusUnauthorized)
		return
	}

	hashToCompare := dummyPasswordHash
	if user != nil {
		hashToCompare = user.PasswordHash
	}
	passwordValid := auth.VerifyPassword(req.Password, hashToCompare)
	if user == nil || !passwordValid {
		if h.Failures != nil {
			h.Failures.Fail(keys...)
		}
		http.Error(w, "Invalid credentials", http.StatusUnauthorized)
		return
	}

	token, err := h.SessionStore.Create(req.Username)
	if err != nil {
		http.Error(w, "Failed to create session", http.StatusInternalServerError)
		return
	}

	session, ok := h.SessionStore.Get(token)
	if !ok {
		http.Error(w, "Failed to create session", http.StatusInternalServerError)
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     "session_token",
		Value:    token,
		Path:     "/",
		MaxAge:   86400, // 24h
		HttpOnly: true,
		Secure:   h.IsProduction,
		SameSite: http.SameSiteStrictMode,
	})

	// Pre-compute the picker payload so the client can land on the right
	// manuscript without a follow-up round trip.
	options, err := h.userManuscriptOptions(ctx, user.Username)
	if err != nil {
		log.Printf("Error loading user manuscripts: %v", err)
		options = nil
	}
	last, err := h.DB.GetLastManuscriptName(ctx, user.Username)
	if err != nil {
		log.Printf("Error loading last manuscript: %v", err)
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(LoginResponse{
		Username:           user.Username,
		CSRFToken:          session.CSRFToken,
		LastManuscriptName: last,
		Manuscripts:        options,
	})
}

// userManuscriptOptions resolves the user's access-list (names) into picker
// entries (name + manuscript_id). Entries without a DB row (config exists but
// the manuscript hasn't been bootstrapped yet) are skipped — the picker only
// shows manuscripts the user can actually open right now.
func (h *AuthHandlers) userManuscriptOptions(ctx context.Context, username string) ([]ManuscriptOption, error) {
	return userManuscriptOptions(ctx, h.DB, h.Config, username)
}

// userManuscriptOptions is shared with the home page handler (HOME_PLAN.md).
// v3: visibility = role rows; each option carries the user's roles and the
// effective action set so the frontend gates every affordance from ONE
// place (perm/roles.json is the authority; this is its projection).
func userManuscriptOptions(ctx context.Context, db *database.DB, _ *config.Config, username string) ([]ManuscriptOption, error) {
	grants, err := db.GetManuscriptRolesForUser(ctx, username)
	if err != nil {
		return nil, err
	}
	out := make([]ManuscriptOption, 0, len(grants))
	for _, g := range grants {
		m, err := db.GetManuscriptByID(ctx, g.ManuscriptID)
		if err != nil || m == nil {
			continue // role row referencing a deleted manuscript — skip
		}
		out = append(out, ManuscriptOption{
			Name:         m.Name,
			DisplayName:  displayNameFor(m.DisplayName, m.Name),
			ManuscriptID: m.ManuscriptID,
			CreatedAt:    m.CreatedAt,
			Roles:        g.Roles,
			Actions:      perm.ActionList(g.Roles),
			Storage:      m.Storage,
		})
	}
	return out, nil
}

func (h *AuthHandlers) HandleLogout(w http.ResponseWriter, r *http.Request) {
	cookie, err := r.Cookie("session_token")
	if err == nil {
		h.SessionStore.Delete(cookie.Value)
	}

	http.SetCookie(w, &http.Cookie{
		Name:     "session_token",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   h.IsProduction,
	})

	w.WriteHeader(http.StatusNoContent)
}

func (h *AuthHandlers) HandleGetSession(w http.ResponseWriter, r *http.Request) {
	cookie, err := r.Cookie("session_token")
	if err != nil {
		http.Error(w, "Not logged in", http.StatusUnauthorized)
		return
	}

	session, valid := h.SessionStore.Get(cookie.Value)
	if !valid {
		http.Error(w, "Invalid session", http.StatusUnauthorized)
		return
	}

	ctx := r.Context()
	options, err := h.userManuscriptOptions(ctx, session.Username)
	if err != nil {
		http.Error(w, "Failed to get manuscript access", http.StatusInternalServerError)
		return
	}

	last, err := h.DB.GetLastManuscriptName(ctx, session.Username)
	if err != nil {
		// Non-fatal: just leave it empty so the client picks first-accessible.
		last = ""
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"username":               session.Username,
		"csrf_token":             session.CSRFToken,
		"accessible_manuscripts": options,
		"last_manuscript_name":   last,
	})
}

// HandleSetLastManuscript records the user's most recently opened manuscript.
// Idempotent; silently ignores manuscripts the user can't access.
func (h *AuthHandlers) HandleSetLastManuscript(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	session, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	csrfToken := r.Header.Get("X-CSRF-Token")
	if !auth.ValidateCSRFToken(r, h.SessionStore, csrfToken) {
		http.Error(w, "Invalid CSRF token", http.StatusForbidden)
		return
	}

	var req struct {
		ManuscriptName string `json:"manuscript_name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "Invalid request body", http.StatusBadRequest)
		return
	}
	if req.ManuscriptName == "" {
		http.Error(w, "manuscript_name required", http.StatusBadRequest)
		return
	}

	// v3: access = any role row (resolve the name to its manuscript row).
	m, err := h.DB.GetManuscriptByName(ctx, req.ManuscriptName)
	if err != nil || m == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	hasAccess, err := h.DB.HasAnyRole(ctx, session.Username, m.ManuscriptID)
	if err != nil {
		http.Error(w, "Failed to check access", http.StatusInternalServerError)
		return
	}
	if !hasAccess {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	if err := h.DB.SetLastManuscriptName(ctx, session.Username, req.ManuscriptName); err != nil {
		http.Error(w, "Failed to record last manuscript", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
