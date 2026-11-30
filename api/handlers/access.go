package handlers

import (
	"context"
	"net/http"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
	"github.com/slackwing/manuscript-studio/internal/perm"
)

// requireManuscriptAccess admits ANY role row on the manuscript — only for
// surfaces that are not the book's content (see anyRole); the book needs
// requireAction(…, perm.SeeManuscript). It writes the HTTP error and returns
// false on deny; callers `return` immediately on false.
//
//	if !requireManuscriptAccess(w, r, h.DB, h.Config, manuscriptID) { return }
func requireManuscriptAccess(w http.ResponseWriter, r *http.Request,
	db *database.DB, cfg *config.Config, manuscriptID int,
) bool {
	return requireAction(w, r, db, manuscriptID, anyRole)
}

// anyRole, passed as the action, admits any role row on the manuscript —
// for surfaces that are not the book itself (a pointer's daily tasks, the
// manuscript's name and settings, recency stamps).
const anyRole = ""

// requireAction gates a per-manuscript endpoint on a v3 action
// (internal/perm). A user with no role at all gets the same 404 as a
// missing manuscript; a user with roles but without the action gets 403.
// The book's content (text, history, suggestions, notes on sentences) needs
// perm.SeeManuscript — a role row alone is not enough (a pointer-only user
// holds award-points and nothing else).
func requireAction(w http.ResponseWriter, r *http.Request,
	db *database.DB, manuscriptID int, action string,
) bool {
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return false
	}
	roles, err := db.GetRolesForUser(r.Context(), session.Username, manuscriptID)
	if err != nil {
		serverError(w, r, "Failed to check permissions", err)
		return false
	}
	if len(roles) == 0 {
		httperr.Write(w, http.StatusNotFound, "Manuscript not found")
		return false
	}
	if action != anyRole && !perm.Can(roles, action) {
		httperr.Write(w, http.StatusForbidden, "Forbidden")
		return false
	}
	return true
}

// requireActionForMigration is requireAction starting from a migration id;
// it returns the migration's manuscript.
func requireActionForMigration(w http.ResponseWriter, r *http.Request,
	db *database.DB, migrationID int, action string,
) (manuscriptID int, ok bool) {
	migration, err := db.GetMigrationByID(r.Context(), migrationID)
	if err != nil {
		serverError(w, r, "Failed to load migration", err)
		return 0, false
	}
	if migration == nil {
		httperr.Write(w, http.StatusNotFound, "Migration not found")
		return 0, false
	}
	if !requireAction(w, r, db, migration.ManuscriptID, action) {
		return 0, false
	}
	return migration.ManuscriptID, true
}

// requireActionForSentence is requireAction starting from a sentence id
// (sentences belong to migrations belong to manuscripts).
func requireActionForSentence(w http.ResponseWriter, r *http.Request,
	db *database.DB, sentenceID string, action string,
) bool {
	migrationID, err := db.GetMigrationIDForSentence(r.Context(), sentenceID)
	if err != nil {
		serverError(w, r, "Failed to load sentence", err)
		return false
	}
	if migrationID == 0 {
		httperr.Write(w, http.StatusNotFound, "Sentence not found")
		return false
	}
	_, ok := requireActionForMigration(w, r, db, migrationID, action)
	return ok
}

// manuscriptsWithAction lists the manuscripts on which username holds action
// — for queries that span manuscripts (the recent-notes feed). Policy stays
// here, in Go; the SQL only filters by the ids it is given.
func manuscriptsWithAction(ctx context.Context, db *database.DB, username, action string) ([]int, error) {
	byManuscript, err := db.ListRolesByManuscript(ctx, username)
	if err != nil {
		return nil, err
	}
	ids := []int{}
	for id, roles := range byManuscript {
		if perm.Can(roles, action) {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

// userHasAction is the non-writing variant for branching (e.g. "include
// others' rows only when the caller can see them").
func userHasAction(ctx context.Context, db *database.DB, username string, manuscriptID int, action string) (bool, error) {
	roles, err := db.GetRolesForUser(ctx, username, manuscriptID)
	if err != nil {
		return false, err
	}
	return perm.Can(roles, action), nil
}
