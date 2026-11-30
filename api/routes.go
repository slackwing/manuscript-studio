package api

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/slackwing/manuscript-studio/api/handlers"
	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/perm"
)

// Every /api route and who may call it, in one table (CLAUDE.md principle
// 4: guards are declared once). The router is built from this table and
// routes_test.go reads the same table: a route missing from it, or a route
// whose guard does not behave as declared, fails the tests.

type policyKind int

const (
	// kindPublic: anyone (login, signup).
	kindPublic policyKind = iota + 1
	// kindSession: a logged-in user (+ CSRF on writes). The handler scopes
	// the data to that user; `checks` names any further check it makes.
	kindSession
	// kindSiteAdmin: a session whose user is an admin somewhere.
	kindSiteAdmin
	// kindManuscript: a session holding `action` on the manuscript reached
	// through `from` — resolved and checked before the handler runs.
	kindManuscript
	// kindSystem: the system token (the admin API).
	kindSystem
	// kindWebhook: GitHub's signature, checked by the handler.
	kindWebhook
	// kindAPIToken: a personal API token with `scope`.
	kindAPIToken
)

type policy struct {
	kind   policyKind
	action string            // kindManuscript
	from   handlers.Resource // kindManuscript
	scope  string            // kindAPIToken
	checks string            // kindSession: what the handler checks itself
}

func public() policy               { return policy{kind: kindPublic} }
func session(checks string) policy { return policy{kind: kindSession, checks: checks} }
func siteAdmin() policy            { return policy{kind: kindSiteAdmin} }
func system() policy               { return policy{kind: kindSystem} }
func webhook() policy              { return policy{kind: kindWebhook} }
func apiToken(scope string) policy { return policy{kind: kindAPIToken, scope: scope} }
func need(action string, from handlers.Resource) policy {
	return policy{kind: kindManuscript, action: action, from: from}
}

type route struct {
	method, pattern string
	policy          policy
	handler         http.HandlerFunc
}

// apiRoutes: every route under /api.
func (s *Server) apiRoutes() []route {
	return []route{
		{"POST", "/login", public(), s.authHandlers.HandleLogin},
		{"POST", "/signup", public(), s.signupHandlers.HandleSignup},
		{"POST", "/logout", session(""), s.authHandlers.HandleLogout},
		{"GET", "/session", session(""), s.authHandlers.HandleGetSession},
		{"POST", "/session/last-manuscript", session(""), s.authHandlers.HandleSetLastManuscript},
		{"GET", "/migrations", need(handlers.AnyRole, handlers.ByManuscriptQuery), s.migrationHandlers.HandleGetMigrations},
		{"GET", "/migrations/latest", need(handlers.AnyRole, handlers.ByManuscriptQuery), s.migrationHandlers.HandleGetLatestMigration},
		{"GET", "/migrations/{migration_id}/manuscript", need(perm.SeeManuscript, handlers.ByMigration), s.migrationHandlers.HandleGetManuscriptByMigration},
		{"GET", "/migrations/{migration_id}/history", need(perm.SeeManuscript, handlers.ByMigration), s.migrationHandlers.HandleGetSentenceHistory},
		{"GET", "/migrations/{migration_id}/suggestions", need(perm.SeeManuscript, handlers.ByMigration), s.suggestionHandlers.HandleGetSuggestionsForMigration},
		{"GET", "/migrations/{migration_id}/outline", need(perm.SeeOutline, handlers.ByMigration), s.migrationHandlers.HandleGetOutline},
		{"GET", "/manuscripts/{manuscript_id}/wordcount-history", need(perm.SeeStatistics, handlers.ByManuscript), s.migrationHandlers.HandleGetWordcountHistory},
		{"POST", "/manuscripts", session(""), s.manuscriptCreateHandlers.HandleCreateManuscript},
		{"GET", "/manuscripts/{manuscript_id}/meta", need(handlers.AnyRole, handlers.ByManuscript), s.migrationHandlers.HandleGetManuscriptMeta},
		{"PATCH", "/manuscripts/{manuscript_id}/meta", need(perm.ManageManuscript, handlers.ByManuscript), s.migrationHandlers.HandleUpdateManuscriptMeta},
		{"GET", "/roles", session(""), s.roleHandlers.HandleGetRolesJSON},
		{"GET", "/users/search", session(""), s.signupHandlers.HandleSearchUsers},
		{"GET", "/manuscripts/{manuscript_id}/people", need(perm.SeeManuscript, handlers.ByManuscript), s.roleHandlers.HandleGetPeople},
		{"POST", "/manuscripts/{manuscript_id}/roles", session("the role being granted decides the action (manage-role-*)"), s.roleHandlers.HandleGrantRole},
		{"DELETE", "/manuscripts/{manuscript_id}/roles", session("the role being revoked decides the action (manage-role-*)"), s.roleHandlers.HandleRevokeRole},
		{"PUT", "/sentences/{sentence_id}/suggestion", need(perm.SeeManuscript, handlers.BySentence), s.suggestionHandlers.HandlePutSuggestion},
		{"DELETE", "/sentences/{sentence_id}/suggestion", need(perm.SeeManuscript, handlers.BySentence), s.suggestionHandlers.HandleDeleteSuggestion},
		{"POST", "/sentences/{sentence_id}/suggestion/review", need(perm.ManageSuggestions, handlers.BySentence), s.suggestionHandlers.HandleReviewSuggestion},
		{"GET", "/sentences/{sentence_id}/current", need(perm.SeeManuscript, handlers.BySentence), s.suggestionHandlers.HandleCurrentSentence},
		{"POST", "/migrations/{migration_id}/accept-uncontested", need(perm.ManageSuggestions, handlers.ByMigration), s.suggestionHandlers.HandleAcceptUncontested},
		{"POST", "/manuscripts/{manuscript_id}/migrations/{migration_id}/push-suggestions", need(perm.CommitAndPushSuggestions, handlers.ByManuscript), s.suggestionHandlers.HandlePushSuggestions},
		{"GET", "/manuscripts/{manuscript_id}/migrations/{migration_id}/push-state", need(perm.SeeManuscript, handlers.ByManuscript), s.suggestionHandlers.HandleGetPushState},
		{"GET", "/home", session(""), s.homeHandlers.HandleHome},
		{"GET", "/daily-tasks", need(handlers.AnyRole, handlers.ByManuscriptQuery), s.homeHandlers.HandleDailyTasks},
		{"GET", "/points-daily", session(""), s.homeHandlers.HandleDailyPoints},
		{"GET", "/daily-rules", session(""), s.dailyRuleHandlers.HandleList},
		{"POST", "/daily-rules", session(""), s.dailyRuleHandlers.HandleCreate},
		{"DELETE", "/daily-rules/{rule_id}", session(""), s.dailyRuleHandlers.HandleDelete},
		{"GET", "/features", session(""), s.featureHandlers.HandleList},
		{"PUT", "/features/{name}", session(""), s.featureHandlers.HandleSet},
		{"GET", "/boards", session(""), s.boardHandlers.HandleList},
		{"POST", "/boards", session(""), s.boardHandlers.HandleCreate},
		{"GET", "/boards/{board_id}", session(""), s.boardHandlers.HandleGet},
		{"PUT", "/boards/{board_id}", session(""), s.boardHandlers.HandleUpdate},
		{"DELETE", "/boards/{board_id}", session(""), s.boardHandlers.HandleDelete},
		{"POST", "/boards/{board_id}/notes", session("owner of the board; the manuscript the board prescribes"), s.boardHandlers.HandleCreateBoardNote},
		{"GET", "/boards/{board_id}/rules", session(""), s.boardHandlers.HandleListRules},
		{"POST", "/boards/{board_id}/rules", session(""), s.boardHandlers.HandleCreateRule},
		{"DELETE", "/boards/{board_id}/rules/{rule_id}", session(""), s.boardHandlers.HandleDeleteRule},
		{"POST", "/manuscripts/{manuscript_id}/opened", need(handlers.AnyRole, handlers.ByManuscript), s.homeHandlers.HandleManuscriptOpened},
		{"GET", "/scratchpads", session(""), s.scratchpadHandlers.HandleList},
		{"POST", "/scratchpads", session(""), s.scratchpadHandlers.HandleCreate},
		{"GET", "/scratchpads/{scratchpad_id}", session(""), s.scratchpadHandlers.HandleGet},
		{"PUT", "/scratchpads/{scratchpad_id}", session(""), s.scratchpadHandlers.HandleUpdate},
		{"PUT", "/scratchpads/{scratchpad_id}/link", session("owner of the pad; see-manuscript on the manuscript in the body"), s.scratchpadHandlers.HandleLinkScratchpad},
		{"DELETE", "/scratchpads/{scratchpad_id}", session(""), s.scratchpadHandlers.HandleDelete},
		{"POST", "/scratchpads/{scratchpad_id}/opened", session(""), s.scratchpadHandlers.HandleOpened},
		{"POST", "/sketches", session("owner of the pad; see-manuscript on the manuscript in the body"), s.variationHandlers.HandleCreateSketch},
		{"PUT", "/sketches/{sketch_id}/link", session("owner of the sketch; see-manuscript on the manuscript in the body"), s.variationHandlers.HandleLinkSketch},
		{"POST", "/sketches/{sketch_id}/freeze-all", session(""), s.variationHandlers.HandleFreezeAllVariations},
		{"GET", "/sketches/{sketch_id}/home", session(""), s.variationHandlers.HandleSketchHome},
		{"POST", "/sketches/{sketch_id}/place-plan", session("owner of the sketch; see-manuscript on the manuscript in the body"), s.variationHandlers.HandlePlacePlan},
		{"GET", "/variations", session(""), s.variationHandlers.HandleListVariations},
		{"GET", "/variations/deleted", session(""), s.variationHandlers.HandleListDeletedVariations},
		{"GET", "/variations/{variation_id}", session(""), s.variationHandlers.HandleGetVariation},
		{"GET", "/variations/{variation_id}/home", session(""), s.variationHandlers.HandleGetVariationHome},
		{"PUT", "/variations/{variation_id}", session(""), s.variationHandlers.HandleUpdateVariation},
		{"DELETE", "/variations/{variation_id}", session(""), s.variationHandlers.HandleDeleteVariation},
		{"POST", "/variations/{variation_id}/restore", session(""), s.variationHandlers.HandleRestoreVariation},
		{"PUT", "/variations/{variation_id}/state", session(""), s.variationHandlers.HandleSetVariationState},
		{"POST", "/variations/{variation_id}/canonize", session("owner of the variation; see-manuscript on the manuscript in the body"), s.variationHandlers.HandleCanonizeVariation},
		{"POST", "/scratchpad-images", session(""), s.scratchpadHandlers.HandleUploadImage},
		{"GET", "/scratchpad-images/{image_id}", session(""), s.scratchpadHandlers.HandleGetImage},
		{"GET", "/notes/recent", session(""), s.homeHandlers.HandleRecentNotes},
		{"GET", "/notes/id/{note_id}", session(""), s.noteHandlers.HandleGetNoteByID},
		{"GET", "/notes/sentence/{sentence_id}", need(perm.SeeManuscript, handlers.BySentence), s.noteHandlers.HandleGetNotesBySentence},
		{"POST", "/notes", session("manuscript / sentence named in the body"), s.noteHandlers.HandleCreateNote},
		{"PUT", "/notes/{note_id}", session(""), s.noteHandlers.HandleUpdateNote},
		{"PUT", "/notes/{note_id}/reorder", session(""), s.noteHandlers.HandleReorderNote},
		{"PUT", "/notes/{note_id}/manuscript", session("owner of the note; the manuscript named in the body"), s.noteHandlers.HandleLinkNoteManuscript},
		{"DELETE", "/notes/{note_id}", session(""), s.noteHandlers.HandleDeleteNote},
		{"POST", "/notes/{note_id}/complete", session(""), s.noteHandlers.HandleCompleteNote},
		{"POST", "/notes/{note_id}/hide", session(""), s.noteHandlers.HandleHideNote},
		{"POST", "/notes/{note_id}/unhide", session(""), s.noteHandlers.HandleUnhideNote},
		{"POST", "/notes/{note_id}/pin", session(""), s.noteHandlers.HandlePinNote},
		{"POST", "/notes/{note_id}/unpin", session(""), s.noteHandlers.HandleUnpinNote},
		{"POST", "/notes/{note_id}/points", session("award-points on the note's manuscript"), s.noteHandlers.HandleScoreNotePoints},
		{"POST", "/notes/{note_id}/touch", session(""), s.noteHandlers.HandleTouchNote},
		{"GET", "/notes/{note_id}/placements", session(""), s.noteHandlers.HandleGetNotePlacements},
		{"PUT", "/notes/{note_id}/sentences/{sentence_id}", need(perm.SeeManuscript, handlers.BySentence), s.noteHandlers.HandleAttachSentence},
		{"DELETE", "/notes/{note_id}/sentences/{sentence_id}", session(""), s.noteHandlers.HandleDetachSentence},
		{"GET", "/task-types", session(""), s.taskTypeHandlers.HandleList},
		{"POST", "/task-types", siteAdmin(), s.taskTypeHandlers.HandleCreate},
		{"PUT", "/task-types/order", siteAdmin(), s.taskTypeHandlers.HandleReorder},
		{"PUT", "/task-types/{name}/color", siteAdmin(), s.taskTypeHandlers.HandleSetColor},
		{"PUT", "/task-types/{name}/points", siteAdmin(), s.taskTypeHandlers.HandleSetScoresPoints},
		{"DELETE", "/task-types/{name}", siteAdmin(), s.taskTypeHandlers.HandleDelete},
		{"GET", "/marker-symbols", session(""), s.markerHandlers.HandleList},
		{"PUT", "/marker-symbols/{slug}", session(""), s.markerHandlers.HandleSet},
		{"DELETE", "/marker-symbols/{slug}", session(""), s.markerHandlers.HandleDelete},
		{"PUT", "/marker-display", session(""), s.markerHandlers.HandleSetDisplay},
		{"GET", "/note-actions", session(""), s.noteActionHandlers.HandleList},
		{"PUT", "/note-actions/date", session(""), s.noteActionHandlers.HandleSetDate},
		{"DELETE", "/point-events/{event_id}", session(""), s.noteActionHandlers.HandleUnaward},
		{"PUT", "/point-events/{event_id}", session(""), s.noteActionHandlers.HandleEditPoints},
		{"POST", "/notes/{note_id}/restore", session(""), s.noteActionHandlers.HandleRestore},
		{"POST", "/notes/{note_id}/uncomplete", session(""), s.noteActionHandlers.HandleUncomplete},
		{"GET", "/notes/{note_id}", session(""), s.noteActionHandlers.HandleGetNote},
		{"GET", "/suggestion-history", session(""), s.suggestionHandlers.HandleSuggestionHistory},
		{"GET", "/tag-counts", session(""), s.noteHandlers.HandleTagCounts},
		{"GET", "/notes/{note_id}/tags", session(""), s.noteHandlers.HandleGetTagsForNote},
		{"POST", "/notes/{note_id}/tags", session(""), s.noteHandlers.HandleAddTagToNote},
		{"DELETE", "/notes/{note_id}/tags/{tag_id}", session(""), s.noteHandlers.HandleRemoveTagFromNote},
		{"GET", "/v1/points-daily", apiToken(auth.ScopePointsRead), s.homeHandlers.HandleDailyPoints},
		{"POST", "/admin/webhook", webhook(), s.adminHandlers.HandleWebhook},
		{"POST", "/admin/sync", system(), s.adminHandlers.HandleSync},
		{"GET", "/admin/status", system(), s.adminHandlers.HandleStatus},
		{"POST", "/admin/users", system(), s.adminHandlers.HandleCreateUser},
		{"POST", "/admin/invites", system(), s.signupHandlers.HandleMintInvite},
		{"POST", "/admin/grants", system(), s.adminHandlers.HandleCreateGrant},
		{"POST", "/admin/wordcount-compute", system(), s.adminHandlers.HandleWordcountCompute},
		{"POST", "/admin/api-tokens", system(), s.adminHandlers.HandleCreateAPIToken},
		{"GET", "/admin/api-tokens", system(), s.adminHandlers.HandleListAPITokens},
		{"DELETE", "/admin/api-tokens/{token_id}", system(), s.adminHandlers.HandleRevokeAPIToken},
	}
}

// mountAPI registers apiRoutes on r (mounted at /api), each behind the
// middleware its policy names.
func (s *Server) mountAPI(r chi.Router, limited func(http.Handler) http.Handler) {
	db := &database.DB{Pool: s.db}
	sessionMW := []func(http.Handler) http.Handler{auth.Middleware(s.sessionStore), auth.RequireCSRF}
	for _, rt := range s.apiRoutes() {
		var mws []func(http.Handler) http.Handler
		switch rt.policy.kind {
		case kindPublic:
		case kindSession:
			mws = sessionMW
		case kindSiteAdmin:
			mws = append(append(mws, sessionMW...), s.taskTypeHandlers.RequireEditor)
		case kindManuscript:
			mws = append(append(mws, sessionMW...), handlers.Need(db, rt.policy.action, rt.policy.from))
		case kindSystem:
			mws = append(mws, limited, auth.RequireSystemToken(s.config.Auth.SystemToken))
		case kindWebhook:
			mws = append(mws, limited)
		case kindAPIToken:
			mws = append(mws, limited, auth.TokenMiddleware(s.apiTokens, rt.policy.scope))
		default:
			panic("route " + rt.method + " " + rt.pattern + ": no policy")
		}
		r.With(mws...).MethodFunc(rt.method, rt.pattern, rt.handler)
	}
}
