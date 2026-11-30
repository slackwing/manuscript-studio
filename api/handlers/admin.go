package handlers

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"time"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
	"github.com/slackwing/manuscript-studio/internal/migrations"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/perm"
)

// MigrationQueue starts a migration in the background (jobs.Migrations):
// database.ErrMigrationInProgress when the same one is already queued.
type MigrationQueue interface {
	Enqueue(ctx context.Context, m *models.Manuscript, commitHash string) (int, error)
}

type AdminHandlers struct {
	DB        *database.DB
	Config    *config.Config
	Jobs      MigrationQueue
	APITokens *auth.APITokenStore
}

type GitHubWebhookPayload struct {
	Ref        string `json:"ref"` // refs/heads/main
	Repository struct {
		Name     string `json:"name"`
		FullName string `json:"full_name"`
		CloneURL string `json:"clone_url"`
	} `json:"repository"`
	Commits []struct {
		ID       string   `json:"id"`
		Message  string   `json:"message"`
		Added    []string `json:"added"`
		Modified []string `json:"modified"`
		Removed  []string `json:"removed"`
	} `json:"commits"`
	HeadCommit struct {
		ID string `json:"id"`
	} `json:"head_commit"`
}

// modifiedPaths collects every path some commit Modified or Added. Removed
// paths deliberately don't count — deleting the manuscript file must not
// trigger a migration of its absence.
func (p *GitHubWebhookPayload) modifiedPaths() map[string]bool {
	modified := make(map[string]bool)
	for _, commit := range p.Commits {
		for _, file := range commit.Modified {
			modified[file] = true
		}
		for _, file := range commit.Added {
			modified[file] = true
		}
	}
	return modified
}

// HandleWebhook processes GitHub push webhook events.
func (h *AdminHandlers) HandleWebhook(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		httperr.Write(w, http.StatusBadRequest, "Failed to read request body")
		return
	}

	// Log IP and whether a signature header was sent so a misconfigured webhook
	// is distinguishable from an attacker probing the endpoint.
	signature := r.Header.Get("X-Hub-Signature-256")
	if !h.validateGitHubSignature(body, signature, h.Config.Auth.WebhookSecret) {
		log.Printf("webhook signature rejected: ip=%s sig_present=%t body_len=%d",
			r.RemoteAddr, signature != "", len(body))
		httperr.Write(w, http.StatusForbidden, "Invalid signature")
		return
	}

	var payload GitHubWebhookPayload
	if err := json.Unmarshal(body, &payload); err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid request body")
		return
	}

	repo := matchGitRepoForWebhook(h.Config.GitRepos, payload.Repository.FullName, payload.Repository.CloneURL)
	if repo == nil {
		log.Printf("Webhook received for unknown repository: full_name=%s clone_url=%s",
			payload.Repository.FullName, payload.Repository.CloneURL)
		w.WriteHeader(http.StatusOK)
		w.Write([]byte(`{"status":"ignored","reason":"repository not configured"}`))
		return
	}

	// The ref validator "must run at every API boundary" (git.go) — the
	// signature check gates who can call us, not what a compromised or
	// misconfigured sender puts in head_commit.id.
	if err := migrations.ValidateCommitRef(payload.HeadCommit.ID); err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid head_commit id: "+err.Error())
		return
	}

	// One repo can back several manuscripts (registry-to-DB, Phase 0): fan
	// out over the DB rows bound to it.
	rows, err := h.DB.GetManuscriptsByGitRepoName(r.Context(), repo.Name)
	if err != nil {
		serverError(w, r, "failed to look up manuscripts", err)
		return
	}
	if len(rows) == 0 {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte(`{"status":"ignored","reason":"no manuscripts bound to repository"}`))
		return
	}

	started := []map[string]interface{}{}
	for _, m := range webhookTargets(rows, payload.Ref, payload.modifiedPaths()) {
		// Webhook carries a real SHA, so dedupe on (manuscript_id,
		// commit_hash, segmenter) is safe here.
		migrationID, err := h.Jobs.Enqueue(r.Context(), m, payload.HeadCommit.ID)
		if errors.Is(err, database.ErrMigrationInProgress) {
			started = append(started, map[string]interface{}{"manuscript": m.Name, "status": "duplicate"})
			continue
		}
		if err != nil {
			log.Printf("webhook: enqueue %q: %v", m.Name, err)
			started = append(started, map[string]interface{}{"manuscript": m.Name, "status": "error"})
			continue
		}
		started = append(started, map[string]interface{}{"manuscript": m.Name, "status": "accepted", "migration_id": migrationID})
	}

	if len(started) == 0 {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte(`{"status":"ignored","reason":"no tracked manuscript modified on tracked branch"}`))
		return
	}
	writeJSON(w, r, http.StatusAccepted, map[string]interface{}{
		"status":     "accepted",
		"started_at": time.Now().UTC(),
		"migrations": started,
	})
}

// HandleSync manually triggers a sync for a manuscript.
func (h *AdminHandlers) HandleSync(w http.ResponseWriter, r *http.Request) {

	var req struct {
		ManuscriptName string `json:"manuscript_name"`
		CommitHash     string `json:"commit_hash,omitempty"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}

	m, err := h.DB.GetManuscriptByName(r.Context(), req.ManuscriptName)
	if err != nil {
		serverError(w, r, "failed to look up manuscript", err)
		return
	}
	if m == nil {
		httperr.Write(w, http.StatusNotFound, "Manuscript not found")
		return
	}

	commitHash := req.CommitHash
	if commitHash == "" {
		commitHash = "HEAD"
	}

	if err := migrations.ValidateCommitRef(commitHash); err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid commit_hash: "+err.Error())
		return
	}

	h.startMigration(r.Context(), w, m, commitHash)
}

// HandleStatus returns migrations currently at status='pending' or 'running'.
// An empty list means nothing is in progress.
func (h *AdminHandlers) HandleStatus(w http.ResponseWriter, r *http.Request) {

	active, err := h.DB.GetActiveMigrations(r.Context())
	if err != nil {
		serverError(w, r, "failed to query migrations", err)
		return
	}

	overall := "idle"
	if len(active) > 0 {
		overall = "in_progress"
	}

	writeJSON(w, r, 0, map[string]interface{}{
		"status":                 overall,
		"migrations_in_progress": len(active),
		"active":                 active,
	})
}

// HandleCreateUser upserts a user. Body: {"username","password","role?"}. Requires system token.
func (h *AdminHandlers) HandleCreateUser(w http.ResponseWriter, r *http.Request) {

	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
		Role     string `json:"role,omitempty"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Username == "" || req.Password == "" {
		httperr.Write(w, http.StatusBadRequest, "username and password are required")
		return
	}
	if err := auth.ValidateUsername(req.Username); err != nil {
		httperr.Write(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := auth.ValidatePassword(req.Password); err != nil {
		httperr.Write(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Role == "" {
		req.Role = "author"
	}

	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		serverError(w, r, "Failed to hash password", err)
		return
	}

	query := `
		INSERT INTO "user" (username, password_hash, role)
		VALUES ($1, $2, $3)
		ON CONFLICT (username) DO UPDATE
		    SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role
	`
	if _, err := h.DB.Pool.Exec(r.Context(), query, req.Username, hash, req.Role); err != nil {
		serverError(w, r, "Failed to create user", err)
		return
	}

	writeJSON(w, r, http.StatusCreated, map[string]string{
		"username": req.Username,
		"role":     req.Role,
	})
}

// HandleCreateGrant grants a user roles on a manuscript (idempotent).
// Body: {"username","manuscript_name","roles":["editor",…]?}. When roles
// is omitted the legacy power set (admin+author+editor+pointer) is
// granted — matching the 038 data migration, so ops/tests that predate v3
// keep full capability. Requires system token.
func (h *AdminHandlers) HandleCreateGrant(w http.ResponseWriter, r *http.Request) {

	var req struct {
		Username       string   `json:"username"`
		ManuscriptName string   `json:"manuscript_name"`
		Roles          []string `json:"roles"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.Username == "" || req.ManuscriptName == "" {
		httperr.Write(w, http.StatusBadRequest, "username and manuscript_name are required")
		return
	}
	if len(req.Roles) == 0 {
		req.Roles = []string{"admin", "author", "editor", "pointer"}
	}
	for _, role := range req.Roles {
		if !perm.ValidRole(role) {
			httperr.Write(w, http.StatusBadRequest, "unknown role "+role)
			return
		}
	}

	m, err := h.DB.GetManuscriptByName(r.Context(), req.ManuscriptName)
	if err != nil {
		serverError(w, r, "Failed to load manuscript", err)
		return
	}
	if m == nil {
		httperr.Write(w, http.StatusNotFound, "Manuscript not found")
		return
	}
	// All the roles or none: a half-granted user is a state nobody asked for.
	if err := h.DB.InTx(r.Context(), func(tx *database.DB) error {
		for _, role := range req.Roles {
			if err := tx.GrantRole(r.Context(), req.Username, m.ManuscriptID, role); err != nil {
				return fmt.Errorf("grant %s: %w", role, err)
			}
		}
		return nil
	}); err != nil {
		serverError(w, r, "Failed to grant access", err)
		return
	}

	writeJSON(w, r, http.StatusCreated, map[string]interface{}{
		"username":        req.Username,
		"manuscript_name": req.ManuscriptName,
		"roles":           req.Roles,
	})
}

// webhookTargets filters a repo's manuscripts to the ones a push actually
// affects: the pushed ref must be the manuscript's tracked branch (pushes to
// non-canonical branches — e.g. suggestions-* PR branches — must be ignored
// or the server would migrate every PR branch as if it were main), and some
// commit must have touched the manuscript file.
func webhookTargets(rows []*models.Manuscript, ref string, modified map[string]bool) []*models.Manuscript {
	var out []*models.Manuscript
	for _, m := range rows {
		if ref != "refs/heads/"+m.Branch() {
			continue
		}
		if !modified[m.FilePath] {
			continue
		}
		out = append(out, m)
	}
	return out
}

// matchGitRepoForWebhook picks the registry entry for a webhook payload:
// first by slug == full_name (the canonical "owner/repo" GitHub always
// sends), then as a fallback by literal url == clone_url for slug-less
// configs. Returns nil if none match.
func matchGitRepoForWebhook(repos []config.GitRepoConfig, fullName, cloneURL string) *config.GitRepoConfig {
	for i, g := range repos {
		if g.Slug != "" && g.Slug == fullName {
			return &repos[i]
		}
		if g.Slug == "" && g.URL != "" && g.URL == cloneURL {
			return &repos[i]
		}
	}
	return nil
}

func (h *AdminHandlers) validateGitHubSignature(payload []byte, signature string, secret string) bool {
	if signature == "" || secret == "" {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(payload)
	expectedSig := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(signature), []byte(expectedSig))
}

// startMigration: sync prelude that upserts the manuscript row, inserts a
// pending migration keyed by (manuscript_id, commit_hash, segmenter), and
// launches the goroutine. Responds 202 with {migration_id, started_at}, 409
// if an identical migration is pending/running/done, or 5xx on setup errors.
//
// Dedup is by literal commitHash, so two concurrent "HEAD" requests collide
// (second gets 409). That's intentional — it prevents accidental double-enqueue.
// For dedupe by resolved SHA, callers must pass an explicit hash.
func (h *AdminHandlers) startMigration(ctx context.Context, w http.ResponseWriter, m *models.Manuscript, commitHash string) {
	migrationID, err := h.Jobs.Enqueue(ctx, m, commitHash)
	if err != nil {
		if errors.Is(err, database.ErrMigrationInProgress) {
			httperr.Write(w, http.StatusConflict, "migration for this commit is already pending or completed")
			return
		}
		serverErrorCtx(ctx, w, "failed to start migration", err)
		return
	}

	writeJSONCtx(ctx, w, http.StatusAccepted, map[string]interface{}{
		"status":       "accepted",
		"migration_id": migrationID,
		"started_at":   time.Now().UTC(),
	})
}

// HandleWordcountCompute forces a wordcount-history run right now (the same
// computation as the in-process cron). Works even with the feature disabled
// — useful for tests and one-off refreshes; only serving switches on the
// config flag.
func (h *AdminHandlers) HandleWordcountCompute(w http.ResponseWriter, r *http.Request) {
	rows, err := h.DB.ComputeWordcountHistory(r.Context(), h.Config.WordcountHistory.Location())
	if err != nil {
		serverError(w, r, "Wordcount compute failed: "+err.Error(), err)
		return
	}
	writeJSON(w, r, 0, struct {
		Rows []database.WordcountRow `json:"rows"`
	}{rows})
}
