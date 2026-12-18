package handlers

import (
	"net/http"

	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/httperr"
	"github.com/slackwing/manuscript-studio/internal/perm"
	"github.com/slackwing/manuscript-studio/internal/search"
)

// SearchHandlers: the search page's one call (internal/search).
type SearchHandlers struct {
	DB     *database.DB
	Config *config.Config
}

type searchNote struct {
	Note  homeNote `json:"note"`
	Start int      `json:"start"` // the occurrence in note.body, UTF-16
	End   int      `json:"end"`
}

// HandleSearch: GET /api/search?q= — the caller's notes, pads and sketches,
// and the manuscripts they may see.
func (h *SearchHandlers) HandleSearch(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	session, err := auth.GetSession(r)
	if err != nil {
		httperr.Write(w, http.StatusUnauthorized, "Unauthorized")
		return
	}
	options, err := userManuscriptOptions(ctx, h.DB, h.Config, session.Username)
	if err != nil {
		serverError(w, r, "Failed to list manuscripts", err)
		return
	}
	names := make(map[int]string, len(options))
	var books []search.Manuscript
	for _, o := range options {
		names[o.ManuscriptID] = o.DisplayName
		if perm.Can(o.Roles, perm.SeeManuscript) {
			books = append(books, search.Manuscript{ID: o.ManuscriptID, Title: o.DisplayName})
		}
	}
	res, err := search.Run(ctx, h.DB, search.Input{Username: session.Username, Query: r.URL.Query().Get("q"), Manuscripts: books})
	if err != nil {
		serviceError(w, r, "Search failed", err)
		return
	}
	nameOf := func(id *int) string {
		if id == nil {
			return ""
		}
		return names[*id]
	}
	notes := make([]searchNote, len(res.Notes))
	for i, n := range res.Notes {
		notes[i] = searchNote{Note: homeNoteOf(n.Note, nameOf), Start: n.Start, End: n.End}
	}
	cards := res.Cards
	if cards == nil {
		cards = []search.Card{}
	}
	writeJSON(w, r, 0, map[string]interface{}{
		"query":     res.Query,
		"notes":     notes,
		"cards":     cards,
		"truncated": res.Truncated,
	})
}
