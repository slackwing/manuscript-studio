package handlers

import (
	"log"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
)

// Daily-task rules (035): settings-managed caps on what the daily page
// shows — each rule ANDs its selectors (nil = any) and carries max_per_day.
type DailyRuleHandlers struct {
	DB           *database.DB
	SessionStore *auth.SessionStore
}

func validRulePriority(p string) bool {
	switch p {
	case "can", "would", "should", "must":
		return true
	}
	return false
}

func validRuleImpact(i string) bool {
	switch i {
	case "n/a", "sentence", "chapter", "novel", "recurring":
		return true
	}
	return false
}

func validRuleColor(c string) bool {
	switch c {
	case "yellow", "green", "blue", "purple", "red", "orange":
		return true
	}
	return false
}

// HandleList: GET /api/daily-rules
func (h *DailyRuleHandlers) HandleList(w http.ResponseWriter, r *http.Request) {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	rules, err := h.DB.ListDailyRules(r.Context(), session.Username)
	if err != nil {
		serverError(w, r, "Failed to list rules", err)
		return
	}
	writeJSON(w, r, 0, map[string]interface{}{"rules": rules})
}

// HandleCreate: POST /api/daily-rules {task_type?, priority?, impact?,
// color?, blocked?, max_per_day, tags: []}
func (h *DailyRuleHandlers) HandleCreate(w http.ResponseWriter, r *http.Request) {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	var rule database.DailyRule
	if !decodeJSON(w, r, &rule) {
		return
	}
	if rule.MaxPerDay < -1 || rule.MaxPerDay > 16 {
		httperr.Write(w, http.StatusBadRequest, "max_per_day must be -1..16")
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
	if err := h.DB.CreateDailyRule(r.Context(), session.Username, rule); err != nil {
		log.Printf("daily-rules: create: %v", err)
		httperr.Write(w, http.StatusBadRequest, "Failed to create rule (unknown task type?)")
		return
	}
	h.HandleList(w, r)
}

// HandleDelete: DELETE /api/daily-rules/{rule_id}
func (h *DailyRuleHandlers) HandleDelete(w http.ResponseWriter, r *http.Request) {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	id, err := strconv.Atoi(chi.URLParam(r, "rule_id"))
	if err != nil {
		httperr.Write(w, http.StatusBadRequest, "Invalid rule id")
		return
	}
	ok, err := h.DB.DeleteDailyRule(r.Context(), session.Username, id)
	if err != nil {
		serverError(w, r, "Failed to delete rule", err)
		return
	}
	if !ok {
		httperr.Write(w, http.StatusNotFound, "Not found")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
