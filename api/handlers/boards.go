package handlers

// Boards (059, BOARDS_PLAN.md): a user's saved views of their notes. A
// board opens as a TAB (home.html?view=board&board_id=N) and shows, above
// its notes, the same rules editor the settings page uses for daily tasks,
// plus a manuscript picker (none picked = all).

import (
	"fmt"
	"log"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
	"github.com/slackwing/manuscript-studio/internal/models"
)

type BoardHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
	Config       *config.Config
}

type boardOut struct {
	database.Board
	NoteCount int                  `json:"note_count"`
	Rules     []database.DailyRule `json:"rules"`
}

// boardSummary: a board with its rules and how many notes it shows now.
func (h *BoardHandlers) boardSummary(r *http.Request, username string, b *database.Board) boardOut {
	o := boardOut{Board: *b, Rules: []database.DailyRule{}}
	if notes, err := h.DB.BoardNotes(r.Context(), username, b); err == nil {
		o.NoteCount = len(notes)
	}
	if rules, err := h.DB.ListBoardRules(r.Context(), username, b.BoardID); err == nil && rules != nil {
		o.Rules = rules
	}
	return o
}

type boardManuscript struct {
	ManuscriptID int    `json:"manuscript_id"`
	Name         string `json:"name"`
}

// homeNoteOf renders a database row as the landing/board card payload.
func homeNoteOf(n database.HomeNote, nameOf func(int) string) homeNote {
	hn := homeNote{
		NoteID: n.NoteID, Color: n.Color, Priority: n.Priority,
		TaskType: n.TaskType, Impact: n.Impact, Blocked: n.Blocked,
		UpdatedAt: n.UpdatedAt, ManuscriptID: n.ManuscriptID, ScratchpadID: n.ScratchpadID,
		SentenceID: n.SentenceID, Tags: n.Tags, CompletedAt: n.CompletedAt, PinnedAt: n.PinnedAt,
	}
	if n.DefaultBody != nil {
		hn.DefaultBody = *n.DefaultBody
	}
	if n.Body != nil {
		hn.Body = *n.Body
	}
	manuscript := n.Context
	if n.ManuscriptID != nil {
		if name := nameOf(*n.ManuscriptID); name != "" {
			manuscript = name
			hn.ManuscriptName = name
		}
	}
	if n.SketchID != nil {
		hn.Context = joinContext(manuscript, "Sketch")
	} else {
		hn.Context = joinContext(manuscript, n.ScratchpadTitle)
	}
	return hn
}

func (h *BoardHandlers) session(w http.ResponseWriter, r *http.Request, csrf bool) (string, bool) {
	s, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return "", false
	}
	return s.Username, true
}

// own loads the viewer's board or answers 404.
func (h *BoardHandlers) own(w http.ResponseWriter, r *http.Request, username string) *database.Board {
	id, err := strconv.Atoi(chi.URLParam(r, "board_id"))
	if err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid board_id")
		return nil
	}
	b, err := h.DB.GetBoard(r.Context(), username, id)
	if err != nil {
		serverError(w, r, "Failed to load board", err)
		return nil
	}
	if b == nil {
		httperr.Write(w, http.StatusNotFound, "Not found")
		return nil
	}
	return b
}

func (h *BoardHandlers) nameOf(r *http.Request, username string) (func(int) string, []boardManuscript) {
	names := map[int]string{}
	var list []boardManuscript
	if opts, err := userManuscriptOptions(r.Context(), h.DB, h.Config, username); err == nil {
		for _, o := range opts {
			names[o.ManuscriptID] = o.DisplayName
			list = append(list, boardManuscript{ManuscriptID: o.ManuscriptID, Name: o.DisplayName})
		}
	}
	if list == nil {
		list = []boardManuscript{}
	}
	return func(id int) string { return names[id] }, list
}

// HandleList: GET /api/boards → {boards: [{…, note_count}]}
func (h *BoardHandlers) HandleList(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, false)
	if !ok {
		return
	}
	boards, err := h.DB.ListBoards(r.Context(), username)
	if err != nil {
		serverError(w, r, "Failed to list boards", err)
		return
	}
	out := make([]boardOut, 0, len(boards))
	for i := range boards {
		out = append(out, h.boardSummary(r, username, &boards[i]))
	}
	writeJSON(w, r, 0, map[string]interface{}{"boards": out})
}

type boardPatch struct {
	Name          *string `json:"name"`
	ManuscriptIDs []int   `json:"manuscript_ids"`
	Sort          *string `json:"sort"` // 060: recent | manuscript
}

// HandleCreate: POST /api/boards {name?, manuscript_ids?} → the board
func (h *BoardHandlers) HandleCreate(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, true)
	if !ok {
		return
	}
	var req boardPatch
	if r.ContentLength != 0 {
		if !decodeJSON(w, r, &req) {
			return
		}
	}
	name := "Untitled"
	if req.Name != nil && *req.Name != "" {
		name = *req.Name
	}
	if !h.manuscriptsAllowed(r, username, req.ManuscriptIDs) {
		httperr.Write(w, http.StatusNotFound, "Manuscript not found") // M6: no hint it exists
		return
	}
	b, err := h.DB.CreateBoard(r.Context(), username, name, req.ManuscriptIDs)
	if err != nil {
		serverError(w, r, "Failed to create board", err)
		return
	}
	writeJSON(w, r, http.StatusCreated, b)
}

// manuscriptsAllowed: every picked manuscript is one the viewer can access.
func (h *BoardHandlers) manuscriptsAllowed(r *http.Request, username string, ids []int) bool {
	if len(ids) == 0 {
		return true
	}
	nameOf, list := h.nameOf(r, username)
	_ = nameOf
	allowed := map[int]bool{}
	for _, m := range list {
		allowed[m.ManuscriptID] = true
	}
	for _, id := range ids {
		if !allowed[id] {
			return false
		}
	}
	return true
}

// HandleGet: GET /api/boards/{board_id} → {board, rules, notes, manuscripts}
func (h *BoardHandlers) HandleGet(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, false)
	if !ok {
		return
	}
	b := h.own(w, r, username)
	if b == nil {
		return
	}
	rules, err := h.DB.ListBoardRules(r.Context(), username, b.BoardID)
	if err != nil {
		log.Printf("boards: rules %d: %v", b.BoardID, err)
		rules = []database.DailyRule{}
	}
	rows, err := h.DB.BoardNotes(r.Context(), username, b)
	if err != nil {
		serverError(w, r, "Failed to list the board's notes", err)
		return
	}
	nameOf, manuscripts := h.nameOf(r, username)
	notes := make([]homeNote, 0, len(rows))
	for _, n := range rows {
		notes = append(notes, homeNoteOf(n, nameOf))
	}
	// prescription: what a note born on this board right now would carry
	// (Criteria.Prescribe of BoardPick) — the client previews it on the
	// board's new-note card; POST …/notes applies the same.
	pick, _ := database.BoardPick(b, rules, rows)
	writeJSON(w, r, 0, map[string]interface{}{
		"board": b, "rules": rules, "notes": notes, "manuscripts": manuscripts,
		"prescription": pick.Prescribe(),
	})
}

// HandleUpdate: PUT /api/boards/{board_id} {name?, manuscript_ids?} → the board
func (h *BoardHandlers) HandleUpdate(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, true)
	if !ok {
		return
	}
	b := h.own(w, r, username)
	if b == nil {
		return
	}
	var req boardPatch
	if !decodeJSON(w, r, &req) {
		return
	}
	// A system board (061) keeps its name and scope; only its sort is the user's.
	if b.IsSystem() && (req.Name != nil || req.ManuscriptIDs != nil) {
		httperr.Write(w, http.StatusConflict, "A system board cannot be renamed or rescoped")
		return
	}
	if req.Name != nil && *req.Name == "" {
		httperr.Write(w, http.StatusBadRequest, "A board needs a name")
		return
	}
	if !h.manuscriptsAllowed(r, username, req.ManuscriptIDs) {
		httperr.Write(w, http.StatusNotFound, "Manuscript not found") // M6: no hint it exists
		return
	}
	if req.Sort != nil && !database.BoardSorts[*req.Sort] {
		httperr.Write(w, http.StatusBadRequest, "sort must be recent or manuscript")
		return
	}
	updated, err := h.DB.UpdateBoard(r.Context(), username, b.BoardID, req.Name, req.ManuscriptIDs, req.Sort)
	if err != nil {
		serverError(w, r, "Failed to update board", err)
		return
	}
	writeJSON(w, r, 0, updated)
}

// HandleDelete: DELETE /api/boards/{board_id} (soft)
func (h *BoardHandlers) HandleDelete(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, true)
	if !ok {
		return
	}
	b := h.own(w, r, username)
	if b == nil {
		return
	}
	if b.IsSystem() {
		httperr.Write(w, http.StatusConflict, "A system board goes with its feature (settings → plug-ins)")
		return
	}
	if _, err := h.DB.DeleteBoard(r.Context(), username, b.BoardID); err != nil {
		serverError(w, r, "Failed to delete board", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleListRules: GET /api/boards/{board_id}/rules → {rules}
func (h *BoardHandlers) HandleListRules(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, false)
	if !ok {
		return
	}
	b := h.own(w, r, username)
	if b == nil {
		return
	}
	rules, err := h.DB.ListBoardRules(r.Context(), username, b.BoardID)
	if err != nil {
		serverError(w, r, "Failed to list rules", err)
		return
	}
	writeJSON(w, r, 0, map[string]interface{}{"rules": rules})
}

// HandleCreateRule: POST /api/boards/{board_id}/rules {task_type?, priority?,
// impact?, color?, blocked?, max_per_day, tags} → {rules} (the same shape
// and validation as the daily rules; max_per_day -1 = unlimited).
func (h *BoardHandlers) HandleCreateRule(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, true)
	if !ok {
		return
	}
	b := h.own(w, r, username)
	if b == nil {
		return
	}
	if b.IsSystem() {
		httperr.Write(w, http.StatusConflict, "A system board has no rules of its own")
		return
	}
	var rule database.DailyRule
	if !decodeJSON(w, r, &rule) {
		return
	}
	if rule.MaxPerDay < -1 || rule.MaxPerDay > 999 {
		httperr.Write(w, http.StatusBadRequest, "max_per_day must be -1..999")
		return
	}
	if rule.Priority != nil && !validRulePriority(*rule.Priority) {
		httperr.Write(w, http.StatusBadRequest, "invalid priority")
		return
	}
	if rule.Impact != nil && !validRuleImpact(*rule.Impact) {
		httperr.Write(w, http.StatusBadRequest, "invalid impact")
		return
	}
	if rule.Color != nil && !validRuleColor(*rule.Color) {
		httperr.Write(w, http.StatusBadRequest, "invalid color")
		return
	}
	if rule.TaskType == nil && rule.Priority == nil && rule.Impact == nil &&
		rule.Color == nil && rule.Blocked == nil && len(rule.Tags) == 0 {
		httperr.Write(w, http.StatusBadRequest, "a rule needs at least one selector")
		return
	}
	id := b.BoardID
	rule.BoardID = &id
	if err := h.DB.CreateDailyRule(r.Context(), username, rule); err != nil {
		log.Printf("boards: create rule on %d: %v", b.BoardID, err)
		httperr.Write(w, http.StatusBadRequest, "Failed to create rule (unknown task type?)")
		return
	}
	h.HandleListRules(w, r)
}

// HandleDeleteRule: DELETE /api/boards/{board_id}/rules/{rule_id}
func (h *BoardHandlers) HandleDeleteRule(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, true)
	if !ok {
		return
	}
	b := h.own(w, r, username)
	if b == nil {
		return
	}
	id, err := strconv.Atoi(chi.URLParam(r, "rule_id"))
	if err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid rule_id")
		return
	}
	okDel, err := h.DB.DeleteBoardRule(r.Context(), username, b.BoardID, id)
	if err != nil {
		serverError(w, r, "Failed to delete rule", err)
		return
	}
	if !okDel {
		httperr.Write(w, http.StatusNotFound, "Not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleCreateBoardNote: POST /api/boards/{board_id}/notes {"color"?} — a
// note BORN ON THE BOARD (2026-11-29). The server asks the board what it
// wants of a note (database.BoardPick: the first rule with quota inside the
// board's manuscript scope; a system board's fixed pick), prescribes the
// smallest patch that satisfies it (Criteria.Prescribe) and makes a free
// note that way: dims, colour, blocked, tags, manuscript stamp. Replies
// with the note id, the prescription it applied and whether the board
// shows the note now (false only when every rule is at its cap).
// 201 {note_id, prescription, shown}
func (h *BoardHandlers) HandleCreateBoardNote(w http.ResponseWriter, r *http.Request) {
	username, ok := h.session(w, r, true)
	if !ok {
		return
	}
	b := h.own(w, r, username)
	if b == nil {
		return
	}
	// The caller's text and picks (the grey card's colour / type) apply
	// where the board's prescription is silent; the prescription wins.
	var req struct {
		Color    string  `json:"color"`
		Body     *string `json:"body"`
		TaskType string  `json:"task_type"`
		Priority string  `json:"priority"`
		Impact   string  `json:"impact"`
	}
	if r.ContentLength != 0 {
		if !decodeJSON(w, r, &req) {
			return
		}
	}
	if req.Priority != "" && !validPriority(req.Priority) {
		httperr.Write(w, http.StatusBadRequest, "invalid priority")
		return
	}
	if req.Impact != "" && !validImpact(req.Impact) {
		httperr.Write(w, http.StatusBadRequest, "invalid impact")
		return
	}
	ctx := r.Context()
	rules, err := h.DB.ListBoardRules(ctx, username, b.BoardID)
	if err != nil {
		serverError(w, r, "Failed to load board", err)
		return
	}
	current, err := h.DB.BoardNotes(ctx, username, b)
	if err != nil {
		serverError(w, r, "Failed to load board", err)
		return
	}
	pick, hasRoom := database.BoardPick(b, rules, current)
	p := pick.Prescribe()

	note := &models.Note{UserID: username, Color: "yellow", Priority: "none", Impact: "n/a", Body: req.Body, TaskType: req.TaskType}
	if req.Color != "" {
		note.Color = req.Color
	}
	if req.Priority != "" {
		note.Priority = req.Priority
	}
	if req.Impact != "" {
		note.Impact = req.Impact
	}
	if p.Color != nil { // the board's ask beats the caller's default
		note.Color = *p.Color
	}
	if p.Priority != nil {
		note.Priority = *p.Priority
	}
	if p.Impact != nil {
		note.Impact = *p.Impact
	}
	if p.TaskType != nil {
		note.TaskType = *p.TaskType
	}
	if p.Blocked != nil {
		note.Blocked = *p.Blocked
	}
	if p.ManuscriptID != nil {
		if !requireManuscriptAccess(w, r, h.DB, h.Config, *p.ManuscriptID) {
			return
		}
		note.ManuscriptID = p.ManuscriptID
	}
	// The note and the tags the board asks for land together: a note that
	// failed to get its tags would not be on the board it was made for.
	if err := h.DB.InTx(ctx, func(tx *database.DB) error {
		if err := tx.CreateFreeNote(ctx, note); err != nil {
			return fmt.Errorf("create: %w", err)
		}
		for _, tag := range p.Tags {
			if err := tx.AddTagToNote(ctx, note.NoteID, tag, username); err != nil {
				return fmt.Errorf("tag %q: %w", tag, err)
			}
		}
		return nil
	}); err != nil {
		serverError(w, r, "Failed to create note", err)
		return
	}
	// Self-check through the same vocabulary the board filters with, then
	// the truth: is the newcomer on the board now? (A capped rule admits the
	// NEWEST matching notes, so a newcomer can displace an older one — the
	// pick's room estimate is advice, the re-read is the answer.)
	if hn, err := h.DB.GetHomeNoteByID(ctx, username, note.NoteID); err == nil && hn != nil && !pick.Matches(*hn) {
		log.Printf("boards: note %d born on board %d does not satisfy its own prescription %+v (room=%v)", note.NoteID, b.BoardID, p, hasRoom)
	}
	shown := false
	if after, err := h.DB.BoardNotes(ctx, username, b); err == nil {
		for _, n := range after {
			if n.NoteID == note.NoteID {
				shown = true
				break
			}
		}
	}
	writeJSON(w, r, http.StatusCreated, map[string]interface{}{"note_id": note.NoteID, "prescription": p, "shown": shown})
}
