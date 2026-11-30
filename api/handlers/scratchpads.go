package handlers

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
	"github.com/slackwing/manuscript-studio/internal/models"
	"github.com/slackwing/manuscript-studio/internal/perm"
)

// Scratchpads (SCRATCHPAD_PLAN.md): DB-only, USER-owned working material —
// not manuscript-scoped. Every route requires the session user to own the
// scratchpad; mutations require the CSRF token.
type ScratchpadHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
	Config       *config.Config
}

// maxScratchpadDocBytes caps an autosave payload; maxScratchpadImageBytes
// caps one uploaded image (plan §4).
const (
	maxScratchpadDocBytes   = 4 << 20  // 4MB of PM JSON is an enormous scratchpad
	maxScratchpadImageBytes = 10 << 20 // 10MB
)

var allowedImageTypes = map[string]bool{
	"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true,
}

func (h *ScratchpadHandlers) requireSession(w http.ResponseWriter, r *http.Request) (*auth.Session, bool) {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return nil, false
	}
	return session, true
}

// requireOwnedScratchpad loads the scratchpad and verifies ownership.
// Missing and not-owned are both 404 (don't leak existence).
func (h *ScratchpadHandlers) requireOwnedScratchpad(w http.ResponseWriter, r *http.Request, username string) (*models.Scratchpad, bool) {
	id, err := strconv.Atoi(chi.URLParam(r, "scratchpad_id"))
	if err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid scratchpad_id")
		return nil, false
	}
	s, err := h.DB.GetScratchpad(r.Context(), id)
	if err != nil {
		serverError(w, r, "Failed to load scratchpad", err)
		return nil, false
	}
	if s == nil || s.UserID != username {
		httperr.Write(w, http.StatusNotFound, "Not found")
		return nil, false
	}
	return s, true
}

func (h *ScratchpadHandlers) HandleList(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	pads, err := h.DB.ListScratchpads(r.Context(), session.Username)
	if err != nil {
		serverError(w, r, "Failed to list scratchpads", err)
		return
	}
	if pads == nil {
		pads = []models.Scratchpad{}
	}
	writeJSON(w, r, 0, map[string]interface{}{"scratchpads": pads})
}

func (h *ScratchpadHandlers) HandleCreate(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	var req struct {
		Title string `json:"title"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req) // empty body → Untitled
	s, err := h.DB.CreateScratchpad(r.Context(), session.Username, req.Title)
	if err != nil {
		serverError(w, r, "Failed to create scratchpad", err)
		return
	}
	writeJSON(w, r, http.StatusCreated, s)
}

func (h *ScratchpadHandlers) HandleGet(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	s, ok := h.requireOwnedScratchpad(w, r, session.Username)
	if !ok {
		return
	}
	h.fillLinkedManuscriptName(r, s)
	writeJSON(w, r, 0, map[string]interface{}{"scratchpad": s})
}

// fillLinkedManuscriptName resolves the pad's linked-manuscript label from
// config at response time (single source of truth; no stored name to drift).
func (h *ScratchpadHandlers) fillLinkedManuscriptName(r *http.Request, s *models.Scratchpad) {
	if s == nil || s.LinkedManuscriptID == nil {
		return
	}
	s.LinkedManuscriptName = manuscriptDisplayName(r.Context(), h.DB, h.Config, *s.LinkedManuscriptID)
}

// HandleLinkScratchpad sets (manuscript_id != 0) or clears (0) a scratchpad's
// manuscript default. New notes/sketches created in the pad afterward inherit
// it (live default, not retroactive). Mirrors the note/sketch linkers: owns
// the pad + has access to the target manuscript.
func (h *ScratchpadHandlers) HandleLinkScratchpad(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	s, ok := h.requireOwnedScratchpad(w, r, session.Username)
	if !ok {
		return
	}
	var req struct {
		ManuscriptID int `json:"manuscript_id"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}

	var manuscriptID *int
	if req.ManuscriptID != 0 {
		if !requireAction(w, r, h.DB, req.ManuscriptID, perm.SeeManuscript) {
			return
		}
		mid := req.ManuscriptID
		manuscriptID = &mid
	}

	if err := h.DB.LinkScratchpad(r.Context(), s.ScratchpadID, manuscriptID); err != nil {
		serverError(w, r, "Failed to link scratchpad", err)
		return
	}

	name := ""
	if manuscriptID != nil {
		name = manuscriptDisplayName(r.Context(), h.DB, h.Config, *manuscriptID)
	}
	writeJSON(w, r, 0, map[string]interface{}{
		"linked_manuscript_id":   req.ManuscriptID,
		"linked_manuscript_name": name,
	})
}

func (h *ScratchpadHandlers) HandleUpdate(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	s, ok := h.requireOwnedScratchpad(w, r, session.Username)
	if !ok {
		return
	}
	var req struct {
		Title string          `json:"title"`
		Doc   json.RawMessage `json:"doc"`
		// The revision the editor loaded or last saved; absent = write
		// regardless (an old client).
		BaseRevision *int `json:"base_revision"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, maxScratchpadDocBytes)).Decode(&req); err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid request body")
		return
	}
	if len(req.Doc) == 0 {
		httperr.Write(w, http.StatusBadRequest, "doc is required")
		return
	}
	// The doc must at least be valid JSON with a doc type; PM enforces the
	// real schema client-side, and the block extractor re-parses on save.
	var probe struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(req.Doc, &probe); err != nil || probe.Type != "doc" {
		httperr.Write(w, http.StatusBadRequest, "doc must be a ProseMirror doc")
		return
	}
	title := req.Title
	if title == "" {
		title = s.Title
	}
	revision, err := h.DB.UpdateScratchpad(r.Context(), s.ScratchpadID, title, req.Doc, req.BaseRevision)
	if errors.Is(err, database.ErrScratchpadChanged) {
		// Another editor (or the server) wrote this pad since this one
		// loaded it: never overwrite that silently.
		httperr.WriteCode(w, http.StatusConflict, "changed", "This pad changed elsewhere — reload it.", map[string]any{"revision": s.Revision})
		return
	}
	if err != nil {
		serverError(w, r, "Failed to save scratchpad", err)
		return
	}
	// The doc is the truth for which notes sit in this pad; mirror it into
	// note_scratchpad (NOTE_PLACEMENTS_PLAN.md). Best-effort: the save has
	// landed, and the boot reconcile repairs any miss — a placement index
	// hiccup must never fail an autosave.
	if err := h.DB.SyncScratchpadPlacements(r.Context(), s.ScratchpadID, req.Doc); err != nil {
		log.Printf("scratchpad %d: note placements sync: %v", s.ScratchpadID, err)
	}
	writeJSON(w, r, 0, map[string]int{"revision": revision})
}

func (h *ScratchpadHandlers) HandleDelete(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	s, ok := h.requireOwnedScratchpad(w, r, session.Username)
	if !ok {
		return
	}
	if err := h.DB.SoftDeleteScratchpad(r.Context(), s.ScratchpadID); err != nil {
		serverError(w, r, "Failed to delete scratchpad", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleOpened stamps landing-page recency (modal open, fire-and-forget).
func (h *ScratchpadHandlers) HandleOpened(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	s, ok := h.requireOwnedScratchpad(w, r, session.Username)
	if !ok {
		return
	}
	if err := h.DB.TouchScratchpadOpened(r.Context(), s.ScratchpadID); err != nil {
		serverError(w, r, "Failed to stamp", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *ScratchpadHandlers) HandleUploadImage(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	if err := r.ParseMultipartForm(maxScratchpadImageBytes); err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid multipart form")
		return
	}
	file, header, err := r.FormFile("image")
	if err != nil {
		httperr.Write(w, http.StatusBadRequest, "image file is required")
		return
	}
	defer file.Close()
	contentType := header.Header.Get("Content-Type")
	if !allowedImageTypes[contentType] {
		httperr.Write(w, http.StatusBadRequest, "Unsupported image type (png/jpeg/gif/webp)")
		return
	}
	data, err := io.ReadAll(io.LimitReader(file, maxScratchpadImageBytes+1))
	if err != nil || len(data) == 0 {
		httperr.Write(w, http.StatusBadRequest, "Failed to read image")
		return
	}
	if len(data) > maxScratchpadImageBytes {
		httperr.Write(w, http.StatusRequestEntityTooLarge, "Image too large (10MB max)")
		return
	}
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		serverError(w, r, "Failed to generate id", err)
		return
	}
	imageID := hex.EncodeToString(buf)
	if err := h.DB.CreateScratchpadImage(r.Context(), session.Username, imageID, contentType, data); err != nil {
		serverError(w, r, "Failed to store image", err)
		return
	}
	writeJSON(w, r, http.StatusCreated, map[string]string{"image_id": imageID})
}

// HandleGetImage serves image bytes to their owner. Immutable content →
// aggressive private caching.
func (h *ScratchpadHandlers) HandleGetImage(w http.ResponseWriter, r *http.Request) {
	session, ok := h.requireSession(w, r)
	if !ok {
		return
	}
	imageID := chi.URLParam(r, "image_id")
	userID, contentType, data, err := h.DB.GetScratchpadImage(r.Context(), imageID)
	if err != nil {
		serverError(w, r, "Failed to load image", err)
		return
	}
	if userID == "" || userID != session.Username {
		httperr.Write(w, http.StatusNotFound, "Not found")
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	w.Write(data)
}
