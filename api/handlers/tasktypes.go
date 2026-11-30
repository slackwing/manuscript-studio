package handlers

import (
	"encoding/json"
	"net/http"
	"regexp"

	"github.com/go-chi/chi/v5"
	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
)

// Task types (031/032/033): the first task dimension. Two categories —
// TASK types (a note wearing one is a task) and NON-TASK types (plain
// categorization). No name is special: notes start untyped ('n/a', NULL).
// Each type carries a color — 'gray' means no behavior, a real note color
// means "picking this type recolors the note" — plus a manual order and a
// soft-delete flag. Managed from the settings page.
type TaskTypeHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
}

var taskTypeName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

// RequireEditor guards the task-type mutations. Task types are one table
// shared by every user, so only a user who administers at least one
// manuscript may change them. (Interim: per-user task types are the real
// fix — MS 2.0 plan, Phase 3.)
func (h *TaskTypeHandlers) RequireEditor(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		session, err := auth.GetSession(r)
		if err != nil {
			httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
			return
		}
		ok, err := h.DB.HasRoleAnywhere(r.Context(), session.Username, "admin")
		if err != nil {
			serverError(w, r, "Failed to check permissions", err)
			return
		}
		if !ok {
			httperr.Write(w, http.StatusForbidden, "Forbidden")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func validTaskTypeColor(c string) bool {
	switch c {
	case "gray", "yellow", "green", "blue", "purple", "red", "orange":
		return true
	}
	return false
}

// HandleList: GET /api/task-types — every type in the user's manual order
// (soft-deleted ones included, flagged; clients filter).
func (h *TaskTypeHandlers) HandleList(w http.ResponseWriter, r *http.Request) {
	types, err := h.DB.ListTaskTypes(r.Context())
	if err != nil {
		serverError(w, r, "Failed to list task types", err)
		return
	}
	writeJSON(w, r, 0, map[string]interface{}{"task_types": types})
}

// HandleCreate: POST /api/task-types {"names": ["write","muse",…],
// "is_task": true|false} — bulk add custom types in one category (the
// settings page has one slug field per category; is_task defaults true).
// Live names are skipped silently (idempotent); a soft-deleted name is
// revived into the requested category.
func (h *TaskTypeHandlers) HandleCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Names  []string `json:"names"`
		IsTask *bool    `json:"is_task"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Names) == 0 {
		httperr.Write(w, http.StatusBadRequest, "names required")
		return
	}
	for _, n := range body.Names {
		if !taskTypeName.MatchString(n) {
			httperr.Write(w, http.StatusBadRequest, "task type names are lowercase slugs (a-z, 0-9, -): "+n)
			return
		}
	}
	isTask := true
	if body.IsTask != nil {
		isTask = *body.IsTask
	}
	if err := h.DB.AddTaskTypes(r.Context(), body.Names, isTask); err != nil {
		serverError(w, r, "Failed to add task types", err)
		return
	}
	h.HandleList(w, r)
}

// HandleDelete: DELETE /api/task-types/{name} — soft delete. The row (and
// any note carrying the value) survives; the type just stops being offered.
func (h *TaskTypeHandlers) HandleDelete(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	ok, err := h.DB.DeleteTaskType(r.Context(), name)
	if err != nil {
		serverError(w, r, "Failed to delete task type", err)
		return
	}
	if !ok {
		httperr.Write(w, http.StatusNotFound, "Not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// HandleReorder: PUT /api/task-types/order {"names": ["material", …]} —
// rewrites the manual order (settings-page drag). The client sends every
// live name, both categories concatenated.
func (h *TaskTypeHandlers) HandleReorder(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Names []string `json:"names"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Names) == 0 {
		httperr.Write(w, http.StatusBadRequest, "names required")
		return
	}
	if err := h.DB.SetTaskTypeOrder(r.Context(), body.Names); err != nil {
		serverError(w, r, "Failed to reorder task types", err)
		return
	}
	h.HandleList(w, r)
}

// HandleSetColor: PUT /api/task-types/{name}/color {"color": "green"}.
// HandleSetScoresPoints: PUT /api/task-types/{name}/points
// {"scores_points": bool} — whether a non-task type's notes earn points (051).
func (h *TaskTypeHandlers) HandleSetScoresPoints(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	var body struct {
		ScoresPoints *bool `json:"scores_points"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ScoresPoints == nil {
		httperr.Write(w, http.StatusBadRequest, "scores_points (bool) required")
		return
	}
	ok, err := h.DB.SetTaskTypeScoresPoints(r.Context(), name, *body.ScoresPoints)
	if err != nil {
		serverError(w, r, "Failed to set points", err)
		return
	}
	if !ok {
		httperr.Write(w, http.StatusNotFound, "Not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *TaskTypeHandlers) HandleSetColor(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	var body struct {
		Color string `json:"color"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || !validTaskTypeColor(body.Color) {
		httperr.Write(w, http.StatusBadRequest, "color must be gray or a note color")
		return
	}
	ok, err := h.DB.SetTaskTypeColor(r.Context(), name, body.Color)
	if err != nil {
		serverError(w, r, "Failed to set color", err)
		return
	}
	if !ok {
		httperr.Write(w, http.StatusNotFound, "Not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
