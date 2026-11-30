package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
	"strconv"

	"github.com/go-chi/chi/v5"
	"strings"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
	"github.com/slackwing/manuscript-studio/internal/perm"
	"github.com/slackwing/manuscript-studio/internal/sentence"
)

// Variations (VARIATIONS_PLAN.md, as clarified): sketch groups + flat sibling
// variation content rows. Everything here is user-owned (sketch.user_id);
// mutations need CSRF.
type VariationHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
	Config       *config.Config
}

func (h *VariationHandlers) requireSession(w http.ResponseWriter, r *http.Request) (*auth.Session, bool) {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return nil, false
	}
	return session, true
}

// writeVariationError maps the database sentinel errors onto HTTP statuses.
func writeVariationError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, database.ErrNotOwner):
		httperr.Write(w, http.StatusNotFound, "Not found")
	case errors.Is(err, database.ErrVariationFrozen),
		errors.Is(err, database.ErrVariationSuperseded),
		errors.Is(err, database.ErrVariationCanon),
		errors.Is(err, database.ErrOrdinalCap),
		errors.Is(err, database.ErrLinkedElsewhere),
		errors.Is(err, database.ErrAlreadyCanonized),
		errors.Is(err, database.ErrSketchCanonized),
		errors.Is(err, database.ErrVariationNoLetter):
		httperr.Write(w, http.StatusConflict, err.Error())
	default:
		serverError(w, r, "Internal error", err)
	}
}

// optScratchpadID reads an optional scratchpad_id from a request body value
// (0/absent → nil, meaning "no home yet").
func optScratchpadID(v int) *int {
	if v <= 0 {
		return nil
	}
	return &v
}

// HandleCreateSketch: POST /api/sketches
// {mode:"new", scratchpad_id} → fresh group + variation A homed in that scratchpad.
// {mode:"variation", source_variation_id, scratchpad_id} → next-letter sibling variation,
// text copied from the source, homed in that scratchpad. (No lineage, no source
// freezing.)
func (h *VariationHandlers) HandleCreateSketch(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	var req struct {
		Mode              string `json:"mode"`
		SourceVariationID int    `json:"source_variation_id"`
		SketchID          string `json:"sketch_id"`
		Text              string `json:"text"`
		ManuscriptID      int    `json:"manuscript_id"`
		ScratchpadID      int    `json:"scratchpad_id"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	// A sketch is homed only in the caller's own pad; another user's pad
	// answers like a missing one.
	if req.ScratchpadID > 0 {
		pad, perr := h.DB.GetScratchpad(r.Context(), req.ScratchpadID)
		if perr != nil {
			serverError(w, r, "Failed to load scratchpad", perr)
			return
		}
		if pad == nil || pad.UserID != session.Username {
			httperr.Write(w, http.StatusNotFound, "Scratchpad not found")
			return
		}
	}
	var ctxOut *database.VariationContext
	var err error
	switch req.Mode {
	case "new", "":
		ctxOut, err = h.DB.CreateSketch(r.Context(), session.Username, optScratchpadID(req.ScratchpadID))
	case "variation", "sketch": // "sketch" kept for any in-flight old client
		if req.SourceVariationID <= 0 {
			httperr.Write(w, http.StatusBadRequest, "source_variation_id required")
			return
		}
		ctxOut, err = h.DB.CreateVariationFrom(r.Context(), session.Username, req.SourceVariationID, optScratchpadID(req.ScratchpadID))
	case "text": // next-letter variation seeded with raw text ("sketch from placed text")
		if req.SketchID == "" {
			httperr.Write(w, http.StatusBadRequest, "sketch_id required")
			return
		}
		ctxOut, err = h.DB.CreateVariationFromText(r.Context(), session.Username, req.SketchID, req.Text, optScratchpadID(req.ScratchpadID))
	default:
		httperr.Write(w, http.StatusBadRequest, "mode must be new, variation or text (from a selection: POST /api/sketches/from-selection)")
		return
	}
	if err != nil {
		writeVariationError(w, r, err)
		return
	}
	// Live default: a sketch created in a manuscript-linked scratchpad inherits
	// the manuscript, mirroring notes (Phase C). Only NEW sketches; a "variation"
	// sibling reuses an existing sketch, so it already carries the group's link.
	if req.Mode == "new" || req.Mode == "" {
		h.inheritScratchpadManuscript(r, session.Username, req.ScratchpadID, ctxOut)
	}
	writeJSON(w, r, http.StatusCreated, ctxOut)
}

// inheritScratchpadManuscript links a just-created sketch to its scratchpad's
// linked manuscript (if any), so it's browsable without hand-linking — the same
// live-default behavior notes have. Best-effort: a failure leaves the sketch
// unlinked rather than failing the create. Updates ctxOut so the response (and
// thus the just-mounted widget) shows the link immediately.
func (h *VariationHandlers) inheritScratchpadManuscript(r *http.Request, username string, scratchpadID int, ctxOut *database.VariationContext) {
	if scratchpadID <= 0 || ctxOut == nil {
		return
	}
	mid, err := h.DB.GetScratchpadLinkedManuscript(r.Context(), scratchpadID)
	if err != nil || mid == nil {
		return
	}
	name := manuscriptDisplayName(r.Context(), h.DB, h.Config, *mid)
	if err := h.DB.LinkSketch(r.Context(), username, ctxOut.Sketch.SketchID, *mid, name); err != nil {
		return
	}
	ctxOut.Sketch.LinkedManuscriptID = *mid
	ctxOut.Sketch.LinkedManuscriptName = name
}

// HandleListVariations: GET /api/variations?q=… — the Based-on picker (lettered
// variations only, most recently updated first).
func (h *VariationHandlers) HandleListVariations(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	rows, err := h.DB.ListVariationsForPicker(r.Context(), session.Username, r.URL.Query().Get("q"))
	if err != nil {
		serverError(w, r, "Failed to list variations", err)
		return
	}
	for i := range rows {
		if rows[i].LinkedManuscriptID != 0 {
			rows[i].LinkedManuscriptName = h.manuscriptDisplayName(r, rows[i].LinkedManuscriptID)
		}
	}
	writeJSON(w, r, 0, map[string]interface{}{"variations": rows})
}

// HandleListDeletedVariations: GET /api/variations/deleted?q= — soft-deleted
// variations for the Restore… picker, newest deletion first.
func (h *VariationHandlers) HandleListDeletedVariations(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	rows, err := h.DB.ListDeletedVariations(r.Context(), session.Username, r.URL.Query().Get("q"))
	if err != nil {
		serverError(w, r, "Failed to list deleted variations", err)
		return
	}
	writeJSON(w, r, 0, map[string]interface{}{"variations": rows})
}

// HandleDeleteVariation: DELETE /api/variations/{id} — soft-delete (sets deleted_at).
func (h *VariationHandlers) HandleDeleteVariation(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	id, ok := h.variationID(w, r)
	if !ok {
		return
	}
	if err := h.DB.SoftDeleteVariation(r.Context(), session.Username, id); err != nil {
		writeVariationError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleRestoreVariation: POST /api/variations/{id}/restore — clears deleted_at,
// returns the restored variation context (the widget payload).
func (h *VariationHandlers) HandleRestoreVariation(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	id, ok := h.variationID(w, r)
	if !ok {
		return
	}
	if err := h.DB.RestoreVariation(r.Context(), session.Username, id); err != nil {
		writeVariationError(w, r, err)
		return
	}
	h.writeVariationContext(w, r, session.Username, id)
}

func (h *VariationHandlers) variationID(w http.ResponseWriter, r *http.Request) (int, bool) {
	id, err := strconv.Atoi(chi.URLParam(r, "variation_id"))
	if err != nil || id <= 0 {
		httperr.Write(w, http.StatusBadRequest, "Invalid variation_id")
		return 0, false
	}
	return id, true
}

// writeVariationContext loads + emits a variation's widget payload, re-resolving the
// linked manuscript name fresh (never trust the stored sketch column, so a
// stale value self-heals and later renames propagate).
func (h *VariationHandlers) writeVariationContext(w http.ResponseWriter, r *http.Request, userID string, id int) {
	out, err := h.DB.GetVariationContext(r.Context(), userID, id)
	if err != nil {
		writeVariationError(w, r, err)
		return
	}
	if out.Sketch.LinkedManuscriptID != 0 {
		out.Sketch.LinkedManuscriptName = h.manuscriptDisplayName(r, out.Sketch.LinkedManuscriptID)
	}
	writeJSON(w, r, 0, out)
}

// HandleGetVariation: GET /api/variations/{id} — the widget payload (variation + group
// + siblings + canon snapshot).
func (h *VariationHandlers) HandleGetVariation(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	id, ok := h.variationID(w, r)
	if !ok {
		return
	}
	h.writeVariationContext(w, r, session.Username, id)
}

// HandleGetVariationHome: GET /api/variations/{id}/home — the variation's home
// scratchpad id (for "navigate to source"). {scratchpad_id: N} (0 if none).
func (h *VariationHandlers) HandleGetVariationHome(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	id, ok := h.variationID(w, r)
	if !ok {
		return
	}
	spID, err := h.DB.VariationHomeScratchpad(r.Context(), session.Username, id)
	if err != nil {
		writeVariationError(w, r, err)
		return
	}
	writeJSON(w, r, 0, map[string]int{"scratchpad_id": spID})
}

// HandleUpdateVariation: PUT /api/variations/{id} {text} — autosave. 409 while frozen.
func (h *VariationHandlers) HandleUpdateVariation(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	id, ok := h.variationID(w, r)
	if !ok {
		return
	}
	var req struct {
		Text string `json:"text"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if err := h.DB.UpdateVariationText(r.Context(), session.Username, id, req.Text); err != nil {
		writeVariationError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleSetVariationState: PUT /api/variations/{id}/state {state}. One lifecycle
// column (draft | frozen | superseded), so frozen and superseded are mutually
// exclusive — setting either cancels the other.
func (h *VariationHandlers) HandleSetVariationState(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	id, ok := h.variationID(w, r)
	if !ok {
		return
	}
	var req struct {
		State string `json:"state"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.State != "draft" && req.State != "frozen" && req.State != "superseded" {
		httperr.Write(w, http.StatusBadRequest, "state must be draft, frozen or superseded")
		return
	}
	if err := h.DB.SetVariationState(r.Context(), session.Username, id, req.State); err != nil {
		writeVariationError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleFreezeAllVariations: POST /api/sketches/{sketch_id}/freeze-all — freeze
// every lettered variation in a group (canonize's "Freeze all variations?").
func (h *VariationHandlers) HandleFreezeAllVariations(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	sketchID := chi.URLParam(r, "sketch_id")
	if err := h.DB.FreezeAllVariations(r.Context(), session.Username, sketchID); err != nil {
		writeVariationError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleLinkSketch: PUT /api/sketches/{sketch_id}/link {manuscript_id}.
func (h *VariationHandlers) HandleLinkSketch(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	sketchID := chi.URLParam(r, "sketch_id")
	var req struct {
		ManuscriptID int `json:"manuscript_id"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	name := ""
	if req.ManuscriptID != 0 {
		if !requireAction(w, r, h.DB, req.ManuscriptID, perm.SeeManuscript) {
			return
		}
		name = h.manuscriptDisplayName(r, req.ManuscriptID)
	}
	if err := h.DB.LinkSketch(r.Context(), session.Username, sketchID, req.ManuscriptID, name); err != nil {
		writeVariationError(w, r, err)
		return
	}
	writeJSON(w, r, 0, map[string]interface{}{"manuscript_id": req.ManuscriptID, "manuscript_name": name})
}

var errNoMigration = errors.New("manuscript has no migration")

// regionPlan loads the manuscript's newest sentences as user sees them
// (committed + user's suggestions) and plans placing text into sketchID's
// region (sentence.RegionPlacePlan).
func regionPlan(ctx context.Context, db *database.DB, user string, manuscriptID int, sketchID, text string) (string, []sentence.PlaceEdit, error) {
	mig, err := db.GetLatestMigration(ctx, manuscriptID)
	if err != nil {
		return "", nil, fmt.Errorf("load migration: %w", err)
	}
	if mig == nil {
		return "", nil, errNoMigration
	}
	sentences, err := db.GetSentencesByMigration(ctx, mig.MigrationID)
	if err != nil {
		return "", nil, fmt.Errorf("load sentences: %w", err)
	}
	sugs, err := db.GetSuggestionsForMigration(ctx, mig.MigrationID, user)
	if err != nil {
		return "", nil, fmt.Errorf("load suggestions: %w", err)
	}
	sugMap := make(map[string]string, len(sugs))
	for _, s := range sugs {
		sugMap[s.SentenceID] = s.Text
	}
	eff := make([]sentence.EffSentence, len(sentences))
	for i, s := range sentences {
		eff[i] = sentence.EffSentence{ID: s.SentenceID, Text: s.Text}
		if t, has := sugMap[s.SentenceID]; has {
			eff[i].Text = t
		}
	}
	status, plan := sentence.RegionPlacePlan(eff, sketchID, text)
	return status, plan, nil
}

// HandlePlaceVariation: POST /api/variations/{variation_id}/place
// {manuscript_id} — re-place a variation into its sketch's region in ONE
// transaction: the plan (from the variation's text as stored, never a copy
// the client holds), one suggestion per changed sentence, and the canonize.
// A failure anywhere leaves the book as it was (pad review F4: the client
// used to send N suggestion PUTs, then the canonize — a failure at k left k
// sentences replaced). "unsupported-layout" answers 409 with that code: the
// client plans those legacy shapes itself.
func (h *VariationHandlers) HandlePlaceVariation(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	id, ok := h.variationID(w, r)
	if !ok {
		return
	}
	var req struct {
		ManuscriptID int `json:"manuscript_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ManuscriptID <= 0 {
		httperr.Write(w, http.StatusBadRequest, "manuscript_id required")
		return
	}
	if !requireAction(w, r, h.DB, req.ManuscriptID, perm.SeeManuscript) {
		return
	}
	ctx := r.Context()
	vc, err := h.DB.GetVariationContext(ctx, session.Username, id)
	if err != nil {
		writeVariationError(w, r, err)
		return
	}
	text := strings.TrimRight(vc.Variation.Text, " \t\n")
	if strings.TrimSpace(text) == "" {
		httperr.Write(w, http.StatusBadRequest, "the variation is empty")
		return
	}
	name := h.manuscriptDisplayName(r, req.ManuscriptID)
	var out *database.VariationContext
	var edits int
	var touched []string
	status := ""
	err = h.DB.InTx(ctx, func(tx *database.DB) error {
		st, plan, err := regionPlan(ctx, tx, session.Username, req.ManuscriptID, vc.Variation.SketchID, text)
		if err != nil {
			return err
		}
		if status = st; st != "ok" {
			return nil
		}
		for _, e := range plan {
			_, target, err := writeSuggestion(ctx, tx, session.Username, e.SentenceID, e.Text)
			if err != nil {
				return fmt.Errorf("suggestion on %s: %w", e.SentenceID, err)
			}
			touched = append(touched, target)
		}
		edits = len(plan)
		out, err = tx.CanonizeVariation(ctx, session.Username, id, req.ManuscriptID, name)
		return err
	})
	var stale staleWriteError
	switch {
	case errors.Is(err, errNoMigration):
		httperr.Write(w, http.StatusNotFound, "No migration for manuscript")
		return
	case errors.As(err, &stale):
		stale.write(w)
		return
	case errors.Is(err, errSentenceNotFound):
		httperr.WriteCode(w, http.StatusConflict, "stale", "The manuscript changed — please refresh.", nil)
		return
	case err != nil:
		writeVariationError(w, r, err)
		return
	}
	if status != "ok" { // "unsupported-layout": the client plans those shapes itself
		httperr.WriteCode(w, http.StatusConflict, status, "This region's layout can't be placed in one step.", nil)
		return
	}
	// Derived, best-effort (as after any suggestion write): note defaults.
	if len(touched) > 0 {
		if err := h.DB.RefreshSentenceNoteDefaults(ctx, touched); err != nil {
			log.Printf("place variation %d: note defaults: %v", id, err)
		}
	}
	writeJSON(w, r, 0, map[string]interface{}{"status": "ok", "edits": edits, "context": out})
}

// HandleSketchHome: GET /api/sketches/{sketch_id}/home — where the GROUP
// lives (the margin sketch-glyph's navigation target).
func (h *VariationHandlers) HandleSketchHome(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	sketchID := chi.URLParam(r, "sketch_id")
	spid, ordinal, err := h.DB.SketchHome(r.Context(), session.Username, sketchID)
	if err != nil {
		writeVariationError(w, r, err)
		return
	}
	writeJSON(w, r, 0, map[string]int{"scratchpad_id": spid, "ordinal": ordinal})
}

// HandleCanonizeVariation: POST /api/variations/{id}/canonize {manuscript_id}.
func (h *VariationHandlers) HandleCanonizeVariation(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	id, ok := h.variationID(w, r)
	if !ok {
		return
	}
	var req struct {
		ManuscriptID int `json:"manuscript_id"`
		// The first placement's suggestion (the region inserted into the
		// book): written in the same transaction as the canonize, so a
		// failure leaves neither — never a placed region whose variation
		// was not canonized ("delete the suggestion by hand").
		SentenceID string  `json:"sentence_id"`
		Text       *string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ManuscriptID <= 0 {
		httperr.Write(w, http.StatusBadRequest, "manuscript_id required")
		return
	}
	if (req.SentenceID == "") != (req.Text == nil) {
		httperr.Write(w, http.StatusBadRequest, "sentence_id and text go together")
		return
	}
	if !requireAction(w, r, h.DB, req.ManuscriptID, perm.SeeManuscript) {
		return
	}
	ctx := r.Context()
	name := h.manuscriptDisplayName(r, req.ManuscriptID)
	var out *database.VariationContext
	target := ""
	err := h.DB.InTx(ctx, func(tx *database.DB) error {
		if req.SentenceID != "" {
			var err error
			if _, target, err = writeSuggestion(ctx, tx, session.Username, req.SentenceID, *req.Text); err != nil {
				return err
			}
		}
		var err error
		out, err = tx.CanonizeVariation(ctx, session.Username, id, req.ManuscriptID, name)
		return err
	})
	var stale staleWriteError
	switch {
	case errors.As(err, &stale):
		stale.write(w)
		return
	case errors.Is(err, errSentenceNotFound):
		httperr.Write(w, http.StatusNotFound, "Sentence not found")
		return
	case err != nil:
		writeVariationError(w, r, err)
		return
	}
	if target != "" {
		if err := h.DB.RefreshSentenceNoteDefaults(ctx, []string{target}); err != nil {
			log.Printf("canonize %d: note defaults: %v", id, err)
		}
	}
	writeJSON(w, r, 0, out)
}

func (h *VariationHandlers) manuscriptDisplayName(r *http.Request, manuscriptID int) string {
	return manuscriptDisplayName(r.Context(), h.DB, h.Config, manuscriptID)
}

// manuscriptDisplayName resolves a manuscript's human name the way the whole app
// does: the DB display_name if set, else the config NAME (title-cased), never
// the repo basename (a manuscript can live in a repo named for something
// else, so filepath.Base would show that repo's name). Shared by every handler
// that surfaces a manuscript label (variation link, note link, landing context).
func manuscriptDisplayName(ctx context.Context, db *database.DB, cfg *config.Config, manuscriptID int) string {
	m, err := db.GetManuscriptByID(ctx, manuscriptID)
	if err != nil || m == nil {
		return ""
	}
	if m.DisplayName != "" {
		return m.DisplayName
	}
	if m.Name != "" {
		return displayNameFor("", m.Name)
	}
	return displayNameFor("", filepath.Base(m.FilePath))
}

// HandleCreateSketchFromSelection: POST /api/sketches/from-selection
// {manuscript_id, text, first_sentence_id, last_sentence_id, scratchpad_id}
// — rework a selection of the book as a sketch, in ONE transaction: a new
// pad when scratchpad_id is 0, the sketch "placed from birth" (A = the
// original, B = a copy to edit), and the two suggestions that wrap the
// selection in its anchors. The client used to make each of those its own
// request: a failure after the sketch left a placed sketch with no anchors
// in the book (or an opener with no end), plus an orphan pad (pad review F4).
func (h *VariationHandlers) HandleCreateSketchFromSelection(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	var req struct {
		ManuscriptID int    `json:"manuscript_id"`
		Text         string `json:"text"`
		FirstID      string `json:"first_sentence_id"`
		LastID       string `json:"last_sentence_id"`
		ScratchpadID int    `json:"scratchpad_id"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if req.ManuscriptID <= 0 || strings.TrimSpace(req.Text) == "" || req.FirstID == "" || req.LastID == "" {
		httperr.Write(w, http.StatusBadRequest, "manuscript_id, text, first_sentence_id and last_sentence_id required")
		return
	}
	if !requireAction(w, r, h.DB, req.ManuscriptID, perm.SeeManuscript) {
		return
	}
	ctx := r.Context()
	if req.ScratchpadID > 0 {
		pad, err := h.DB.GetScratchpad(ctx, req.ScratchpadID)
		if err != nil {
			serverError(w, r, "Failed to load scratchpad", err)
			return
		}
		if pad == nil || pad.UserID != session.Username {
			httperr.Write(w, http.StatusNotFound, "Scratchpad not found")
			return
		}
	}
	name := h.manuscriptDisplayName(r, req.ManuscriptID)
	var out *database.VariationContext
	var touched []string
	err := h.DB.InTx(ctx, func(tx *database.DB) error {
		padID := req.ScratchpadID
		if padID == 0 {
			pad, err := tx.CreateScratchpad(ctx, session.Username, "Untitled")
			if err != nil {
				return fmt.Errorf("create pad: %w", err)
			}
			padID = pad.ScratchpadID
		}
		var err error
		if out, err = tx.CreatePlacedSketchFromSelection(ctx, session.Username, req.ManuscriptID, name, req.Text, padID); err != nil {
			return err
		}
		eff, err := tx.EffectiveTexts(ctx, session.Username, []string{req.FirstID, req.LastID})
		if err != nil {
			return err
		}
		first, okF := eff[req.FirstID]
		last, okL := eff[req.LastID]
		if !okF || !okL {
			return errSentenceNotFound
		}
		same := req.FirstID == req.LastID
		firstText, lastText := sentence.SelectionAnchors(out.Sketch.SketchID, first, last, same)
		writes := [][2]string{{req.FirstID, firstText}}
		if !same {
			writes = append(writes, [2]string{req.LastID, lastText})
		}
		for _, wr := range writes {
			_, target, err := writeSuggestion(ctx, tx, session.Username, wr[0], wr[1])
			if err != nil {
				return fmt.Errorf("anchor on %s: %w", wr[0], err)
			}
			touched = append(touched, target)
		}
		return nil
	})
	var stale staleWriteError
	switch {
	case errors.As(err, &stale):
		stale.write(w)
		return
	case errors.Is(err, errSentenceNotFound):
		httperr.Write(w, http.StatusNotFound, "Sentence not found")
		return
	case err != nil:
		writeVariationError(w, r, err)
		return
	}
	if err := h.DB.RefreshSentenceNoteDefaults(ctx, touched); err != nil {
		log.Printf("sketch from selection: note defaults: %v", err)
	}
	writeJSON(w, r, http.StatusCreated, out)
}
