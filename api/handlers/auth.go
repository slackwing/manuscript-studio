package handlers

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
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
	httperr.Write(w, http.StatusTooManyRequests, fmt.Sprintf("Too many failed attempts. Try again in %d seconds.", secs))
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
// to a prettified config slug ("the-argument" → "The Argument").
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
	Username    string             `json:"username"`
	CSRFToken   string             `json:"csrf_token"`
	Manuscripts []ManuscriptOption `json:"manuscripts"`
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
	if !decodeJSON(w, r, &req) {
		return
	}

	if req.Username == "" || req.Password == "" {
		httperr.Write(w, http.StatusBadRequest, "Missing required fields")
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
		httperr.Write(w, http.StatusUnauthorized, "Invalid credentials")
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
		httperr.Write(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}

	token, err := h.SessionStore.Create(req.Username)
	if err != nil {
		serverError(w, r, "Failed to create session", err)
		return
	}

	session, ok := h.SessionStore.Get(token)
	if !ok {
		serverError(w, r, "Failed to create session", errors.New("new session not readable"))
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

	writeJSON(w, r, 0, LoginResponse{
		Username:    user.Username,
		CSRFToken:   session.CSRFToken,
		Manuscripts: options,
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
		httperr.Write(w, http.StatusUnauthorized, "Not logged in")
		return
	}

	session, valid := h.SessionStore.Get(cookie.Value)
	if !valid {
		httperr.Write(w, http.StatusUnauthorized, "Invalid session")
		return
	}

	ctx := r.Context()
	options, err := h.userManuscriptOptions(ctx, session.Username)
	if err != nil {
		serverError(w, r, "Failed to get manuscript access", err)
		return
	}

	// A site admin may change what every user shares (the task types); the
	// settings page hides those controls from everyone else.
	siteAdmin, err := h.DB.IsSiteAdmin(ctx, session.Username)
	if err != nil {
		serverError(w, r, "Failed to check site admin", err)
		return
	}
	writeJSON(w, r, 0, map[string]interface{}{
		"username":               session.Username,
		"csrf_token":             session.CSRFToken,
		"accessible_manuscripts": options,
		"site_admin":             siteAdmin,
	})
}
