package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/migrations"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/perm"
	"github.com/slackwing/manuscript-studio/internal/repos"
	"github.com/slackwing/manuscript-studio/internal/segman"
	"github.com/slackwing/manuscript-studio/internal/sentence"
)

// segmanSiblingPath returns the .segman counterpart for a manuscript
// path: "book.manuscript" → "book.segman", "dir/x.manuscript" → "dir/x.segman".
// Other extensions are passed through unchanged so absurd inputs don't
// silently land somewhere weird.
func segmanSiblingPath(manuscriptPath string) string {
	if strings.HasSuffix(manuscriptPath, ".manuscript") {
		return strings.TrimSuffix(manuscriptPath, ".manuscript") + ".segman"
	}
	return manuscriptPath + ".segman"
}

// Suggestions are per-user, per-sentence, scoped to a migration via sentence_id FK.
type SuggestionHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
	Config       *config.Config
	// Admin provides enqueueMigration for the local-mode commit path
	// (commit + migrate in one request — no webhook exists locally).
	Admin *AdminHandlers
}

type upsertSuggestionRequest struct {
	Text string `json:"text"`
}

func (h *SuggestionHandlers) HandleGetSuggestionsForMigration(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	migrationIDStr := chi.URLParam(r, "migration_id")
	migrationID, err := strconv.Atoi(migrationIDStr)
	if err != nil {
		http.Error(w, "Invalid migration_id", http.StatusBadRequest)
		return
	}
	manuscriptID := ManuscriptID(r) // resolved + authorized by the route guard

	session, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	// v3 multi-user view: everyone's suggestions when the caller may see
	// them; own-only otherwise (the reader experience).
	seeOthers, err := userHasAction(ctx, h.DB, session.Username, manuscriptID, perm.SeeOthersEdits)
	if err != nil {
		serverError(w, r, "Failed to check permissions", err)
		return
	}
	var suggestions []models.SuggestedChange
	if seeOthers {
		suggestions, err = h.DB.GetAllSuggestionsForMigration(ctx, migrationID)
	} else {
		suggestions, err = h.DB.GetSuggestionsForMigration(ctx, migrationID, session.Username)
	}
	if err != nil {
		serverError(w, r, "Failed to load suggestions", err)
		return
	}
	if suggestions == nil {
		suggestions = []models.SuggestedChange{}
	}

	// v3.1 (review round 2): accept/reject CHANGES the manuscript, so it is
	// author/editor territory even for one's own suggestion — readers and
	// beta-readers file suggestions and wait for review.
	canReview, err := userHasAction(ctx, h.DB, session.Username, manuscriptID, perm.ManageSuggestions)
	if err != nil {
		serverError(w, r, "Failed to check permissions", err)
		return
	}

	writeJSON(w, r, 0, map[string]interface{}{
		"suggestions": suggestions,
		"viewer":      session.Username,
		"can_review":  canReview,
	})
}

// HandleReviewSuggestion sets/clears a suggestion's verdict.
// Body: {"username","status":"accepted"|"rejected"|null}. v3.1: reviewing
// ANY suggestion — one's own included — needs manage-suggestions (author/
// editor): accepting changes the manuscript, so readers and beta-readers
// only file suggestions (PERMISSIONS_PLAN §4).
func (h *SuggestionHandlers) HandleReviewSuggestion(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	sentenceID := chi.URLParam(r, "sentence_id")
	if sentenceID == "" {
		http.Error(w, "sentence_id required", http.StatusBadRequest)
		return
	}
	session, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	var req struct {
		Username string  `json:"username"`
		Status   *string `json:"status"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Username == "" {
		http.Error(w, "username is required", http.StatusBadRequest)
		return
	}
	if req.Status != nil && *req.Status != models.ReviewAccepted && *req.Status != models.ReviewRejected {
		http.Error(w, "status must be accepted, rejected, or null", http.StatusBadRequest)
		return
	}
	target, _, ok := h.writableSentence(ctx, w, sentenceID)
	if !ok {
		return
	}
	migrationID, err := h.DB.GetMigrationIDForSentence(ctx, target)
	if err != nil || migrationID == 0 {
		http.Error(w, "Sentence not found", http.StatusNotFound)
		return
	}
	migration, err := h.DB.GetMigrationByID(ctx, migrationID)
	if err != nil {
		serverError(w, r, "Failed to load migration", err)
		return
	}
	if migration == nil {
		http.Error(w, "Migration not found", http.StatusNotFound)
		return
	}
	found, err := h.DB.SetSuggestionReview(ctx, target, req.Username, req.Status, session.Username)
	if errors.Is(err, database.ErrCompetingAccepted) {
		http.Error(w, "Another suggestion on this sentence is already accepted — reject or clear it first.", http.StatusConflict)
		return
	}
	if err != nil {
		serverError(w, r, "Failed to set review", err)
		return
	}
	if !found {
		http.Error(w, "No such suggestion", http.StatusNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleAcceptUncontested batch-accepts fresh unreviewed suggestions on
// the migration — ALWAYS uncontested-only (contested sentences take manual
// verdicts). Body: {"scope":"own"|"all"} (default own). Gated like any
// accept (manage-suggestions).
func (h *SuggestionHandlers) HandleAcceptUncontested(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	migrationID, err := strconv.Atoi(chi.URLParam(r, "migration_id"))
	if err != nil {
		http.Error(w, "Invalid migration_id", http.StatusBadRequest)
		return
	}
	mig, err := h.DB.GetMigrationByID(ctx, migrationID)
	if err != nil {
		serverError(w, r, "Failed to load migration", err)
		return
	}
	if mig == nil {
		http.Error(w, "Migration not found", http.StatusNotFound)
		return
	}
	session, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	var body struct {
		Scope string `json:"scope"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if body.Scope == "" {
		body.Scope = "own"
	}
	if body.Scope != "own" && body.Scope != "all" {
		http.Error(w, "scope must be own or all", http.StatusBadRequest)
		return
	}
	n, err := h.DB.AcceptUncontested(ctx, migrationID, session.Username, body.Scope)
	if err != nil {
		serverError(w, r, "Failed to accept", err)
		return
	}
	writeJSON(w, r, 0, map[string]int{"accepted": n})
}

// HandlePutSuggestion upserts a suggestion. Text identical to the original
// sentence is collapsed into a delete so "revert by re-saving the original"
// works without client logic.
//
// A write against a sentence of an OLDER migration (a tab loaded before a
// commit) is forwarded to its counterpart in the newest one — see
// writableSentence. Before forwarding (2026-10-19) such writes were refused
// with 409 stale, and ones landing mid-migration were silently orphaned.
func (h *SuggestionHandlers) HandlePutSuggestion(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	sentenceID := chi.URLParam(r, "sentence_id")
	if sentenceID == "" {
		http.Error(w, "sentence_id required", http.StatusBadRequest)
		return
	}

	session, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	var req upsertSuggestionRequest
	if !decodeJSON(w, r, &req) {
		return
	}

	saved, target, err := writeSuggestion(ctx, h.DB, session.Username, sentenceID, req.Text)
	var stale staleWriteError
	switch {
	case errors.Is(err, errSentenceNotFound):
		http.Error(w, "Sentence not found", http.StatusNotFound)
		return
	case errors.As(err, &stale):
		writeJSON(w, r, http.StatusConflict, stale.body())
		return
	case errors.Is(err, context.Canceled):
		return
	case err != nil:
		serverError(w, r, "Failed to save suggestion", err)
		return
	}
	h.refreshNoteDefaults(ctx, target)
	if saved == nil { // the text is the sentence's own: no suggestion
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, r, 0, saved)
}

// writeSuggestion is how a suggested edit is written — the PUT and a
// sketch's placement alike: forwarded to the newest migration, text equal
// to the sentence's own deletes the suggestion (saved == nil), a forwarded
// write keeps the old sentence as its base. target is the sentence written.
func writeSuggestion(ctx context.Context, db *database.DB, user, sentenceID, text string) (saved *models.SuggestedChange, target string, err error) {
	target, forwarded, err := resolveWritable(ctx, db, sentenceID)
	if err != nil {
		return nil, "", err
	}
	orig, err := db.GetSentenceTextsByIDs(ctx, []string{target, sentenceID})
	if err != nil {
		return nil, "", fmt.Errorf("load sentence: %w", err)
	}
	row, ok := orig[target]
	if !ok {
		return nil, "", errSentenceNotFound
	}
	if text == row.Text {
		if _, err := db.DeleteSuggestion(ctx, target, user); err != nil {
			return nil, "", fmt.Errorf("delete suggestion: %w", err)
		}
		return nil, target, nil
	}
	if forwarded {
		// Written against the OLD sentence: that's its base, and if the
		// commit changed the sentence it waits for a look before a push.
		base := orig[sentenceID].Text
		saved, err = db.UpsertForwardedSuggestion(ctx, target, user, text, base, base != row.Text)
	} else {
		saved, err = db.UpsertSuggestion(ctx, target, user, text)
	}
	if err != nil {
		return nil, "", fmt.Errorf("save suggestion: %w", err)
	}
	return saved, target, nil
}

// HandleDeleteSuggestion is idempotent: missing rows return 204 just the same.
func (h *SuggestionHandlers) HandleDeleteSuggestion(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	sentenceID := chi.URLParam(r, "sentence_id")
	if sentenceID == "" {
		http.Error(w, "sentence_id required", http.StatusBadRequest)
		return
	}

	session, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	target, _, ok := h.writableSentence(ctx, w, sentenceID)
	if !ok {
		return
	}
	if _, err := h.DB.DeleteSuggestion(ctx, target, session.Username); err != nil {
		serverError(w, r, "Failed to delete suggestion", err)
		return
	}
	h.refreshNoteDefaults(ctx, target)
	w.WriteHeader(http.StatusNoContent)
}

// refreshNoteDefaults (052): the sentence's notes show defaults from the
// sentence as each owner sees it — their suggested edit included — so a
// suggestion save/clear refreshes them. Cosmetic: logged, never fatal.
func (h *SuggestionHandlers) refreshNoteDefaults(ctx context.Context, sentenceID string) {
	if err := h.DB.RefreshSentenceNoteDefaults(ctx, []string{sentenceID}); err != nil {
		log.Printf("suggestions: note defaults for %s: %v", sentenceID, err)
	}
}

// forwardWait bounds how long a write waits out a running migration
// (they take seconds; this is a safety valve, not a schedule).
var forwardWait = 60 * time.Second

// writableSentence resolves where a suggestion write aimed at sentenceID
// lands — write-forwarding (2026-10-19):
//   - while a migration of the manuscript is pending/running, the write
//     WAITS for it: the migration copies suggestions forward mid-run, so a
//     write landing on the old migration behind that copy was orphaned;
//   - a sentence of the newest migration is itself;
//   - an older one forwards along previous_sentence_id to its counterpart
//     in the newest migration (forwarded=true).
//
// ok=false: the response is written — 409 stale when the sentence has no
// counterpart (the commit deleted it); the client's banner asks for a reload.
func (h *SuggestionHandlers) writableSentence(ctx context.Context, w http.ResponseWriter, sentenceID string) (target string, forwarded bool, ok bool) {
	target, forwarded, err := resolveWritable(ctx, h.DB, sentenceID)
	var stale staleWriteError
	switch {
	case err == nil:
		return target, forwarded, true
	case errors.Is(err, errSentenceNotFound):
		http.Error(w, "Sentence not found", http.StatusNotFound)
	case errors.As(err, &stale):
		writeJSONCtx(ctx, w, http.StatusConflict, stale.body())
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		// the client went away while the write waited out a migration
	default:
		serverErrorCtx(ctx, w, "Failed to resolve the sentence", err)
	}
	return "", false, false
}

// errSentenceNotFound: the sentence (or its migration) does not exist.
var errSentenceNotFound = errors.New("sentence not found")

// staleWriteError: the sentence has no counterpart in the newest migration
// (the commit deleted it) — the client's banner asks for a reload.
type staleWriteError struct {
	sentenceID string
	latestID   int
}

func (e staleWriteError) Error() string {
	return fmt.Sprintf("sentence %s is gone from migration %d", e.sentenceID, e.latestID)
}

func (e staleWriteError) body() map[string]interface{} {
	return map[string]interface{}{
		"error":       "stale",
		"latest_id":   e.latestID,
		"sentence_id": e.sentenceID,
		"hint":        "this sentence is gone from the updated manuscript — please refresh",
	}
}

// resolveWritable is the write-forwarding protocol without HTTP (see
// writableSentence): wait out a running migration, then the newest
// migration's counterpart of sentenceID.
func resolveWritable(ctx context.Context, db *database.DB, sentenceID string) (target string, forwarded bool, err error) {
	migrationID, err := db.GetMigrationIDForSentence(ctx, sentenceID)
	if err != nil {
		return "", false, fmt.Errorf("resolve sentence migration: %w", err)
	}
	if migrationID == 0 {
		return "", false, errSentenceNotFound
	}
	m, err := db.GetMigrationByID(ctx, migrationID)
	if err != nil {
		return "", false, fmt.Errorf("load migration: %w", err)
	}
	if m == nil {
		return "", false, errSentenceNotFound
	}
	deadline := time.Now().Add(forwardWait)
	for {
		active, err := db.HasActiveMigration(ctx, m.ManuscriptID)
		if err != nil {
			return "", false, fmt.Errorf("check migrations: %w", err)
		}
		if !active || time.Now().After(deadline) {
			break
		}
		select {
		case <-ctx.Done():
			return "", false, ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
	latest, err := db.GetLatestMigration(ctx, m.ManuscriptID)
	if err != nil {
		return "", false, fmt.Errorf("load latest migration: %w", err)
	}
	if latest == nil || latest.MigrationID == migrationID {
		return sentenceID, false, nil
	}
	to, err := db.ForwardSentenceID(ctx, sentenceID, latest.MigrationID)
	if err != nil {
		return "", false, fmt.Errorf("forward the write: %w", err)
	}
	if to == "" {
		return "", false, staleWriteError{sentenceID: sentenceID, latestID: latest.MigrationID}
	}
	return to, true, nil
}

// HandleCurrentSentence: GET /api/sentences/{sentence_id}/current — the
// sentence's counterpart in the newest migration ({"sentence_id"}), for a
// page reloaded with an old ?scroll_to=. 404 when it has none.
func (h *SuggestionHandlers) HandleCurrentSentence(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	sentenceID := chi.URLParam(r, "sentence_id")
	migrationID, err := h.DB.GetMigrationIDForSentence(ctx, sentenceID)
	if err != nil || migrationID == 0 {
		http.Error(w, "Sentence not found", http.StatusNotFound)
		return
	}
	m, err := h.DB.GetMigrationByID(ctx, migrationID)
	if err != nil {
		serverError(w, r, "Failed to load migration", err)
		return
	}
	if m == nil {
		http.Error(w, "Migration not found", http.StatusNotFound)
		return
	}
	latest, err := h.DB.GetLatestMigration(ctx, m.ManuscriptID)
	if err != nil {
		serverError(w, r, "Failed to load latest migration", err)
		return
	}
	if latest == nil {
		http.Error(w, "Manuscript has no migration yet", http.StatusNotFound)
		return
	}
	to := sentenceID
	if latest.MigrationID != migrationID {
		if to, err = h.DB.ForwardSentenceID(ctx, sentenceID, latest.MigrationID); err != nil {
			serverError(w, r, "Failed to forward", err)
			return
		}
	}
	if to == "" {
		http.Error(w, "No current counterpart", http.StatusNotFound)
		return
	}
	writeJSON(w, r, 0, map[string]string{"sentence_id": to})
}

type pushSuggestionsResponse struct {
	Branch     string                           `json:"branch"`
	CompareURL string                           `json:"compare_url"`
	CommitSHA  string                           `json:"commit_sha"`
	Applied    int                              `json:"applied"`
	Skipped    int                              `json:"skipped"`
	Results    []sentence.SuggestionApplyResult `json:"results"`
	// MigrationID is set on local-mode commits (the migration enqueued in
	// the same request); zero for github-mode pushes.
	MigrationID int `json:"migration_id,omitempty"`
}

// Branch component sanitizer: the username appears in a ref name, so anything
// outside [a-zA-Z0-9_-] becomes '-'. Empty becomes "user".
var branchSafe = regexp.MustCompile(`[^a-zA-Z0-9_-]+`)

func sanitizeBranchComponent(s string) string {
	out := branchSafe.ReplaceAllString(s, "-")
	if out == "" {
		return "user"
	}
	return out
}

// HandleGetPushState reports whether the canonical "suggestions-{shortSHA}-{user}"
// branch already exists locally — used by the UI to label the push button as
// "Push" (update) vs "Push New" (create).
func (h *SuggestionHandlers) HandleGetPushState(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	manuscriptIDStr := chi.URLParam(r, "manuscript_id")
	manuscriptID, err := strconv.Atoi(manuscriptIDStr)
	if err != nil {
		http.Error(w, "Invalid manuscript_id", http.StatusBadRequest)
		return
	}
	migrationIDStr := chi.URLParam(r, "migration_id")
	migrationID, err := strconv.Atoi(migrationIDStr)
	if err != nil {
		http.Error(w, "Invalid migration_id", http.StatusBadRequest)
		return
	}
	session, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	// The migration named in the path must be this manuscript's — the access
	// check above was for the manuscript id, not for the migration id.
	migration, err := h.DB.GetMigrationByID(ctx, migrationID)
	if err != nil || migration == nil || migration.ManuscriptID != manuscriptID {
		http.Error(w, "Migration not found", http.StatusNotFound)
		return
	}
	manuscript, err := h.DB.GetManuscriptByID(ctx, manuscriptID)
	if err != nil {
		serverError(w, r, "Failed to load manuscript", err)
		return
	}
	if manuscript == nil {
		http.Error(w, "Manuscript not found", http.StatusNotFound)
		return
	}
	gitRepo, err := repos.For(h.Config, manuscript)
	if err != nil {
		http.Error(w, "Manuscript not configured on this server", http.StatusNotImplemented)
		return
	}

	// Local mode has no PR branches: the button is always plain "Commit".
	if manuscript.Storage == models.StorageLocal {
		writeJSON(w, r, 0, map[string]interface{}{
			"storage":       models.StorageLocal,
			"branch":        manuscript.Branch(),
			"branch_exists": true,
			"compare_url":   "",
		})
		return
	}

	branch := canonicalSuggestionsBranch(migration.CommitHash, session.Username)
	// The checkout may not exist yet (fresh server, wiped repos dir) —
	// Clone is a no-op when present. Failure degrades to "no branch"
	// rather than a 500: push-state is advisory.
	if err := gitRepo.Clone(ctx); err != nil {
		log.Printf("suggestions: push-state clone %s: %v", manuscript.Name, err)
		writeJSON(w, r, 0, map[string]interface{}{
			"storage":       models.StorageGitHub,
			"branch":        branch,
			"branch_exists": false,
			"compare_url":   h.compareURLFor(manuscript, branch),
		})
		return
	}
	exists, err := gitRepo.LocalBranchExists(ctx, branch)
	if err != nil {
		serverError(w, r, "Failed to check branch", err)
		return
	}

	writeJSON(w, r, 0, map[string]interface{}{
		"storage":       models.StorageGitHub,
		"branch":        branch,
		"branch_exists": exists,
		"compare_url":   h.compareURLFor(manuscript, branch),
	})
}

// compareURLFor builds the GitHub compare link for a pushed branch; empty
// when the manuscript's registry entry has no slug (or is local).
func (h *SuggestionHandlers) compareURLFor(m *models.Manuscript, branch string) string {
	if m.Storage == models.StorageLocal {
		return ""
	}
	rc := h.Config.GetGitRepo(m.GitRepoName)
	if rc == nil || rc.Slug == "" {
		return ""
	}
	return fmt.Sprintf("https://github.com/%s/compare/%s", rc.Slug, branch)
}

// HandlePushSuggestions pushes the calling user's unmerged suggestions for the
// given manuscript as a branch on the manuscript's GitHub repo. See
// PUSH_FEATURE_PLAN.md for the contract.
func (h *SuggestionHandlers) HandlePushSuggestions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	manuscriptIDStr := chi.URLParam(r, "manuscript_id")
	manuscriptID, err := strconv.Atoi(manuscriptIDStr)
	if err != nil {
		http.Error(w, "Invalid manuscript_id", http.StatusBadRequest)
		return
	}

	migrationIDStr := chi.URLParam(r, "migration_id")
	migrationID, err := strconv.Atoi(migrationIDStr)
	if err != nil {
		http.Error(w, "Invalid migration_id", http.StatusBadRequest)
		return
	}
	// v3: the Push/Commit button is a real permission — same action for
	// github and local storage (PERMISSIONS_PLAN §2).

	session, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	// v3 (PERMISSIONS_PLAN §4): pushes land ACCEPTED suggestions only.
	// scope: "all-accepted" (default — People-order winner on per-sentence
	// conflicts) or "own-accepted". Older clients' {"action":"update"}
	// bodies parse harmlessly into the default scope.
	var pushBody struct {
		Scope string `json:"scope"`
	}
	_ = json.NewDecoder(r.Body).Decode(&pushBody)
	if pushBody.Scope == "" {
		pushBody.Scope = "all-accepted"
	}
	if pushBody.Scope != "all-accepted" && pushBody.Scope != "own-accepted" {
		http.Error(w, "scope must be all-accepted or own-accepted", http.StatusBadRequest)
		return
	}

	// Stale-migration guard: only push from the latest migration.
	latest, err := h.DB.GetLatestMigration(ctx, manuscriptID)
	if err != nil {
		serverError(w, r, "Failed to load latest migration", err)
		return
	}
	if latest == nil {
		http.Error(w, "No migrations exist for this manuscript", http.StatusNotFound)
		return
	}
	if latest.MigrationID != migrationID {
		writeJSON(w, r, http.StatusConflict, map[string]string{
			"error":        "stale",
			"latest_id":    strconv.Itoa(latest.MigrationID),
			"requested_id": strconv.Itoa(migrationID),
			"hint":         "manuscript has been updated — please refresh",
		})
		return
	}

	manuscript, err := h.DB.GetManuscriptByID(ctx, manuscriptID)
	if err != nil {
		serverError(w, r, "Failed to load manuscript", err)
		return
	}
	if manuscript == nil {
		http.Error(w, "Manuscript not found", http.StatusNotFound)
		return
	}
	gitRepo, err := repos.For(h.Config, manuscript)
	if err != nil {
		http.Error(w, "Manuscript not configured on this server", http.StatusNotImplemented)
		return
	}

	// The push applies EXACTLY the accepted set, and only on FULLY-REVIEWED
	// sentences — every suggested edit there (stale included) must carry a
	// verdict before the sentence commits (SUGGESTION_REVIEW_RULES.md).
	// Review state needs the WHOLE group, so all rows load regardless of
	// scope; scope only filters WHOSE acceptances apply. Defensive dedupe
	// for pre-v3.2 data: earliest review wins, and we log the anomaly.
	allRows, err := h.DB.GetAllSuggestionsForMigration(ctx, migrationID)
	if err != nil {
		serverError(w, r, "Failed to load suggestions", err)
		return
	}
	unreviewed := map[string]bool{}
	for _, s := range allRows {
		if s.ReviewStatus == nil {
			unreviewed[s.SentenceID] = true
		}
	}
	var suggestions []models.SuggestedChange
	seenSentence := map[string]bool{}
	for _, s := range allRows {
		if s.Stale || s.ReviewStatus == nil || *s.ReviewStatus != models.ReviewAccepted {
			continue
		}
		if unreviewed[s.SentenceID] {
			continue // still pending — the group migrates whole instead
		}
		if pushBody.Scope == "own-accepted" && s.UserID != session.Username {
			continue
		}
		if seenSentence[s.SentenceID] {
			log.Printf("suggestions: push %d: multiple accepted on %s (pre-v3.2 data?) — keeping the first", migrationID, s.SentenceID)
			continue
		}
		seenSentence[s.SentenceID] = true
		suggestions = append(suggestions, s)
	}
	if len(suggestions) == 0 {
		http.Error(w, "Nothing to push — an accepted edit pushes only once ALL suggested edits on its sentence are reviewed", http.StatusBadRequest)
		return
	}
	// Rebuild the WHOLE manuscript in canonical form from the migration's
	// sentences overlaid with this user's suggestions — the same per-sentence
	// Canonicalize the client render loop runs, so "what you see is what you
	// push". This replaces the old substring-replace (ApplySuggestions); the
	// pushed file is now canonical, so the FIRST push reformats the whole file
	// (by design — CANONICALIZE_PLAN.md).
	allSentences, err := h.DB.GetSentencesByMigration(ctx, migrationID)
	if err != nil {
		serverError(w, r, "Failed to load migration sentences", err)
		return
	}
	orderedIDs := make([]string, 0, len(allSentences))
	committedByID := make(map[string]string, len(allSentences))
	for _, s := range allSentences {
		orderedIDs = append(orderedIDs, s.SentenceID)
		committedByID[s.SentenceID] = s.Text
	}

	suggestionByID := make(map[string]string, len(suggestions))
	for _, s := range suggestions {
		suggestionByID[s.SentenceID] = s.Text
	}

	// applied = suggestions that overlay a sentence still present in the
	// migration; skipped = suggestions whose sentence vanished (defensive —
	// the stale guard above makes this rare). results mirrors the old shape.
	applied, skipped := 0, 0
	results := make([]sentence.SuggestionApplyResult, 0, len(suggestions))
	for _, s := range suggestions {
		if _, ok := committedByID[s.SentenceID]; ok {
			applied++
			results = append(results, sentence.SuggestionApplyResult{SentenceID: s.SentenceID, Applied: true})
		} else {
			skipped++
			results = append(results, sentence.SuggestionApplyResult{
				SentenceID: s.SentenceID, Applied: false,
				Reason: "sentence not present in latest migration",
			})
		}
	}
	if applied == 0 {
		http.Error(w, "No suggestions applied (none target a current sentence)", http.StatusConflict)
		return
	}

	newContent := []byte(sentence.RebuildManuscript(orderedIDs, committedByID, suggestionByID))

	files := map[string][]byte{
		manuscript.FilePath: newContent,
	}

	// Local mode: commit straight onto the tracked branch and migrate —
	// there is no origin, no PR, no .segman sibling (its only purpose is
	// sentence-granular PR diffs). See MANUSCRIPT_LIFECYCLE_PLAN §3.
	if manuscript.Storage == models.StorageLocal {
		h.commitLocalSuggestions(ctx, w, manuscript, gitRepo, latest, files, applied, skipped, results, session.Username)
		return
	}

	// The checkout may not exist yet (fresh server, wiped repos dir) —
	// Clone is a no-op when present, and the base commit is reachable from
	// origin by definition (it was migrated from there).
	if err := gitRepo.Clone(ctx); err != nil {
		serverError(w, r, "Failed to prepare repository", err)
		return
	}

	// Sentence-per-line companion file (see github.com/slackwing/segman
	// integrations/git-hook). Only stage it if the user maintains one in
	// their repo at the base commit — that's the "they opted in to this
	// format" signal. We don't presume to create it for repos that don't
	// already use it.
	segmanPath := segmanSiblingPath(manuscript.FilePath)
	hasSegman, err := gitRepo.PathExistsAtCommit(ctx, latest.CommitHash, segmanPath)
	if err != nil {
		serverError(w, r, "Failed to probe segman sibling", err)
		return
	}
	if hasSegman {
		segmented := segman.Segment(string(newContent))
		var b bytes.Buffer
		for _, s := range segmented {
			// Defensive: collapse any embedded newlines so the
			// "one sentence per line" invariant of the file format
			// holds even if a future segman revision starts emitting
			// multi-line sentences.
			b.WriteString(strings.ReplaceAll(s, "\n", " "))
			b.WriteByte('\n')
		}
		files[segmanPath] = b.Bytes()
	}

	branch := canonicalSuggestionsBranch(latest.CommitHash, session.Username)
	message := fmt.Sprintf("Apply %d suggested edit(s) from %s", applied, session.Username)
	// Synth an email so commit-tree never depends on host-side git config.
	authorEmail := fmt.Sprintf("%s@manuscript-studio.local", sanitizeBranchComponent(session.Username))
	// Always force-push: the branch is a per-(commit, user) canonical name and
	// we own it.
	commitSHA, err := gitRepo.WriteCommitPushBranch(ctx, latest.CommitHash, branch, files, message, true, session.Username, authorEmail)
	if err != nil {
		serverError(w, r, "Failed to push branch", err)
		return
	}

	stampPushedSuggestions(ctx, h.DB, results, session.Username, commitSHA)

	writeJSON(w, r, 0, pushSuggestionsResponse{
		Branch:     branch,
		CompareURL: h.compareURLFor(manuscript, branch),
		CommitSHA:  commitSHA,
		Applied:    applied,
		Skipped:    skipped,
		Results:    results,
	})
}

// commitLocalSuggestions is the local-mode tail of HandlePushSuggestions:
// commit the rebuilt manuscript onto the tracked branch, then enqueue the
// migration that would normally arrive via webhook. Holds the same lock as
// the migration goroutines so a base-vs-HEAD race can't drop a commit.
func (h *SuggestionHandlers) commitLocalSuggestions(
	ctx context.Context, w http.ResponseWriter,
	manuscript *models.Manuscript, gitRepo *migrations.GitRepository,
	latest *models.Migration, files map[string][]byte,
	applied, skipped int, results []sentence.SuggestionApplyResult, username string,
) {
	unlock := repos.Lock(gitRepo.Path)
	head, err := gitRepo.GetLatestCommitHash(ctx)
	if err != nil {
		unlock()
		serverErrorCtx(ctx, w, "Failed to read local repo", err)
		return
	}
	// The stale-migration guard already ran, but a commit whose migration
	// hasn't completed yet wouldn't trip it — compare against the actual
	// branch head so a second commit can't base on a superseded state.
	if head != latest.CommitHash {
		unlock()
		writeJSONCtx(ctx, w, http.StatusConflict, map[string]string{
			"error": "stale",
			"hint":  "a commit is still migrating — please refresh",
		})
		return
	}

	message := fmt.Sprintf("Apply %d suggested edit(s) from %s", applied, username)
	authorEmail := fmt.Sprintf("%s@manuscript-studio.local", sanitizeBranchComponent(username))
	commitSHA, err := gitRepo.WriteCommitPushBranch(ctx, latest.CommitHash, manuscript.Branch(), files, message, false, username, authorEmail)
	unlock()
	if err != nil {
		serverErrorCtx(ctx, w, "Failed to commit", err)
		return
	}

	// Stamp BEFORE enqueueing — local mode migrates immediately, and the
	// provenance must be on the rows when settle reads them.
	stampPushedSuggestions(ctx, h.DB, results, username, commitSHA)

	migrationID, err := h.Admin.enqueueMigration(ctx, manuscript, commitSHA)
	if err != nil && !errors.Is(err, database.ErrMigrationInProgress) {
		// The commit landed; the migration can be retried via sync. Surface
		// the partial state honestly.
		log.Printf("suggestions: local commit %s migrated=false: %v", manuscript.Name, err)
	}

	writeJSONCtx(ctx, w, 0, pushSuggestionsResponse{
		Branch:      manuscript.Branch(),
		CommitSHA:   commitSHA,
		Applied:     applied,
		Skipped:     skipped,
		Results:     results,
		MigrationID: migrationID,
	})
}

// stampPushedSuggestions records push provenance on every row the push
// applied (see StampSuggestionsPushed). Best-effort: a failed stamp only
// degrades the eventual settle to fuzzy matching, so log and continue.
func stampPushedSuggestions(ctx context.Context, db *database.DB, results []sentence.SuggestionApplyResult, username, commitSHA string) {
	var appliedIDs []string
	for _, r := range results {
		if r.Applied {
			appliedIDs = append(appliedIDs, r.SentenceID)
		}
	}
	if _, err := db.StampSuggestionsPushed(ctx, appliedIDs, username, commitSHA); err != nil {
		log.Printf("suggestions: stamp pushed rows (%s): %v", commitSHA, err)
	}
}

// canonicalSuggestionsBranch is the one-and-only branch name that push and
// push-state target for this (commit, user). Stable across sessions so
// View-on-GitHub always points at the right place.
func canonicalSuggestionsBranch(commitHash, username string) string {
	commitShort := commitHash
	if len(commitShort) > 7 {
		commitShort = commitShort[:7]
	}
	return fmt.Sprintf("suggestions-%s-%s", commitShort, sanitizeBranchComponent(username))
}

// HandleSuggestionHistory: GET /api/suggestion-history?limit=N — recent
// accept/reject verdicts across the caller's manuscripts (the settings
// page's suggested-edit history). Visibility mirrors the live suggestion
// rules: manuscripts where the caller holds see-others-edits show
// everyone's events; elsewhere only events the caller wrote or reviewed.
func (h *SuggestionHandlers) HandleSuggestionHistory(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	session, err := auth.GetSession(r)
	if err != nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	limit := 20
	if v, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && v > 0 && v <= 200 {
		limit = v
	}
	options, err := userManuscriptOptions(ctx, h.DB, h.Config, session.Username)
	if err != nil {
		serverError(w, r, "Failed to load manuscripts", err)
		return
	}
	names := map[int]string{}
	var seeAll, ownOnly []int
	for _, o := range options {
		names[o.ManuscriptID] = o.DisplayName
		canSee := false
		for _, a := range o.Actions {
			if a == perm.SeeOthersEdits {
				canSee = true
				break
			}
		}
		if canSee {
			seeAll = append(seeAll, o.ManuscriptID)
		} else {
			ownOnly = append(ownOnly, o.ManuscriptID)
		}
	}
	events, err := h.DB.GetSuggestionReviewEvents(ctx, seeAll, ownOnly, session.Username, limit)
	if err != nil {
		serverError(w, r, "Failed to load history", err)
		return
	}
	if events == nil {
		events = []models.SuggestionReviewEvent{}
	}
	for i := range events {
		events[i].ManuscriptName = names[events[i].ManuscriptID]
	}
	writeJSON(w, r, 0, map[string]interface{}{"events": events})
}
