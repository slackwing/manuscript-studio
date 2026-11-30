package api

import (
	"bytes"
	"context"
	"html"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/slackwing/manuscript-studio/api/handlers"
	"github.com/slackwing/manuscript-studio/internal/auth"
	"github.com/slackwing/manuscript-studio/internal/config"
	"github.com/slackwing/manuscript-studio/internal/database"
	"github.com/slackwing/manuscript-studio/internal/jobs"
	"github.com/slackwing/manuscript-studio/internal/logctx"
	"github.com/slackwing/manuscript-studio/internal/migrations"
	"github.com/slackwing/manuscript-studio/internal/ratelimit"
	"github.com/slackwing/manuscript-studio/internal/repos"
	"github.com/slackwing/manuscript-studio/internal/webassets"
)

type Server struct {
	config             *config.Config
	assets             *webassets.Assets // web/, with stamped asset URLs
	db                 *pgxpool.Pool
	dbWrapper          *database.DB
	jobs               *jobs.Migrations // the background migrations every path queues on
	router             chi.Router
	sessionStore       *auth.SessionStore
	apiTokens          *auth.APITokenStore
	authHandlers       *handlers.AuthHandlers
	migrationHandlers  *handlers.MigrationHandlers
	noteHandlers       *handlers.NoteHandlers
	suggestionHandlers *handlers.SuggestionHandlers
	scratchpadHandlers *handlers.ScratchpadHandlers
	variationHandlers  *handlers.VariationHandlers
	taskTypeHandlers   *handlers.TaskTypeHandlers
	markerHandlers     *handlers.MarkerHandlers
	noteActionHandlers *handlers.NoteActionHandlers
	dailyRuleHandlers  *handlers.DailyRuleHandlers
	boardHandlers      *handlers.BoardHandlers
	featureHandlers    *handlers.FeatureHandlers
	homeHandlers       *handlers.HomeHandlers
	adminHandlers      *handlers.AdminHandlers
	signupHandlers     *handlers.SignupHandlers

	manuscriptCreateHandlers *handlers.ManuscriptCreateHandlers
	roleHandlers             *handlers.RoleHandlers
}

func NewServer(cfg *config.Config, db *pgxpool.Pool) *Server {
	dbWrapper := &database.DB{Pool: db}
	sessionStore := auth.NewSessionStore(db)
	apiTokens := auth.NewAPITokenStore(db)
	migrationJobs := jobs.NewMigrations(dbWrapper, cfg, migrations.NewProcessor(db))

	s := &Server{
		assets:       &webassets.Assets{Root: "web"},
		jobs:         migrationJobs,
		config:       cfg,
		db:           db,
		dbWrapper:    dbWrapper,
		sessionStore: sessionStore,
		apiTokens:    apiTokens,
		signupHandlers: &handlers.SignupHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
			Config:       cfg,
			IsProduction: cfg.Server.Env == "production",
			Failures:     ratelimit.NewFailures(5, time.Minute),
		},
		authHandlers: &handlers.AuthHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
			IsProduction: cfg.Server.Env == "production",
			Config:       cfg,
			Failures:     handlers.LoginFailures(),
		},
		migrationHandlers: &handlers.MigrationHandlers{
			DB:     dbWrapper,
			Config: cfg,
		},
		noteHandlers: &handlers.NoteHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
			Config:       cfg,
		},
		suggestionHandlers: &handlers.SuggestionHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
			Config:       cfg,
		},
		scratchpadHandlers: &handlers.ScratchpadHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
			Config:       cfg,
		},
		variationHandlers: &handlers.VariationHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
			Config:       cfg,
		},
		taskTypeHandlers: &handlers.TaskTypeHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
		},
		markerHandlers: &handlers.MarkerHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
		},
		noteActionHandlers: &handlers.NoteActionHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
			Config:       cfg,
		},
		dailyRuleHandlers: &handlers.DailyRuleHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
		},
		boardHandlers: &handlers.BoardHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
			Config:       cfg,
		},
		featureHandlers: &handlers.FeatureHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
		},
		homeHandlers: &handlers.HomeHandlers{
			DB:           dbWrapper,
			SessionStore: sessionStore,
			Config:       cfg,
		},
		adminHandlers: &handlers.AdminHandlers{
			DB:        dbWrapper,
			Config:    cfg,
			Jobs:      migrationJobs,
			APITokens: apiTokens,
		},
	}
	// Every path that migrates — webhook, sync, a local-mode commit, a new
	// manuscript's bootstrap, a segmenter change at boot — queues on the one
	// runner the server owns.
	s.suggestionHandlers.Jobs = migrationJobs
	s.manuscriptCreateHandlers = &handlers.ManuscriptCreateHandlers{
		DB:           dbWrapper,
		SessionStore: sessionStore,
		Config:       cfg,
		Jobs:         migrationJobs,
	}
	s.roleHandlers = &handlers.RoleHandlers{
		DB:           dbWrapper,
		SessionStore: sessionStore,
		Config:       cfg,
	}
	s.setupRouter()
	return s
}

func (s *Server) Router() http.Handler {
	return s.router
}

// Shutdown stops queueing migrations and waits for the ones in flight,
// cancelling them when ctx ends first (jobs.Migrations.Shutdown). Call it
// after the HTTP server has stopped taking requests.
func (s *Server) Shutdown(ctx context.Context) error {
	return s.jobs.Shutdown(ctx)
}

// ResegmentOnSegmenterChange re-migrates manuscripts whose latest migration
// was produced by an older segmenter. Run once at startup, after the DB is
// reachable. Since 037 it is preceded by the registry reconciliation: the
// repos-dir layout migration (flat → git/remote|local) and the upsert of
// legacy config manuscripts into the manuscript table — both idempotent.
func (s *Server) ResegmentOnSegmenterChange(ctx context.Context) {
	repos.MigrateLayout(s.config)
	repos.Reconcile(ctx, s.dbWrapper, s.config)
	s.jobs.ResegmentStale(ctx)
}

// BackfillPointDailyFlags (049) classifies every point event scored before
// the daily/other flag existed — once, in the background, at startup.
func (s *Server) BackfillPointDailyFlags(ctx context.Context) {
	d, o, err := s.dbWrapper.BackfillPointDailyFlags(ctx, "", s.config.WordcountHistory.Location())
	if err != nil {
		log.Printf("points backfill: %v", err)
		return
	}
	if d+o > 0 {
		log.Printf("points backfill: %d daily, %d other", d, o)
	}
}

// BackfillNoteDefaults (052) gives every note still without one its
// default text — once, in the background, at startup.
func (s *Server) BackfillNoteDefaults(ctx context.Context) {
	n, err := s.dbWrapper.BackfillNoteDefaults(ctx)
	if err != nil {
		log.Printf("note defaults backfill: %v", err)
		return
	}
	if n > 0 {
		log.Printf("note defaults backfill: %d filled", n)
	}
}

// BackfillPlaceholderDetailNotes: the old &placeholder {details} become
// sticky notes on their placeholder (PLACEHOLDER_PLAN.md v2, 2026-11-25).
func (s *Server) BackfillPlaceholderDetailNotes(ctx context.Context) {
	n, err := s.dbWrapper.BackfillPlaceholderDetailNotes(ctx)
	if err != nil {
		log.Printf("placeholder details backfill: %v", err)
		return
	}
	if n > 0 {
		log.Printf("placeholder details backfill: %d note(s) created", n)
	}
}

// RunWordcountCron drives the optional wordcount-history feature: one run
// at startup (covers downtime — the day's row appears as soon as the server
// is back), then on the CLOCK every configured interval — 15 minutes runs
// at :00/:15/:30/:45, not at restart-time offsets (2026-10-24). Rows are
// keyed by day in the configured timezone, so intra-day runs overwrite
// today's row in place. No-op unless wordcount_history.enabled.
func (s *Server) RunWordcountCron(ctx context.Context) {
	if !s.config.WordcountHistory.Enabled {
		return
	}
	interval := time.Duration(s.config.WordcountHistory.IntervalMinutes) * time.Minute
	loc := s.config.WordcountHistory.Location()
	run := func() {
		rows, err := s.dbWrapper.ComputeWordcountHistory(ctx, loc)
		if err != nil {
			log.Printf("wordcount cron failed: %v", err)
			return
		}
		log.Printf("wordcount cron: computed %d manuscript(s)", len(rows))
	}
	run()
	for {
		timer := time.NewTimer(time.Until(NextAlignedTick(time.Now(), interval)))
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			run()
		}
	}
}

// NextAlignedTick: the first clock boundary of `interval` strictly after
// now — 10:07 → 10:15 for 15 minutes, 10:15 → 10:30. Boundaries are
// counted from the Unix epoch, so any interval dividing an hour lands on
// the same minutes in every whole-hour timezone (New York included).
func NextAlignedTick(now time.Time, interval time.Duration) time.Time {
	return now.Truncate(interval).Add(interval)
}

func (s *Server) setupRouter() {
	r := chi.NewRouter()

	// Order matters: RequestID generates the id used by everything after;
	// logctx attaches a per-request slog.Logger available via logctx.LoggerFrom.
	r.Use(middleware.RequestID)
	r.Use(realIP) // forwarded headers only from our own proxy (clientip.go)
	r.Use(logctx.Middleware)
	r.Use(middleware.Logger)
	r.Use(middleware.Recoverer)

	// Cap request bodies so a runaway upload can't OOM the process. Two
	// routes legitimately carry more than the 1MiB default: scratchpad
	// image uploads (10MB files) and scratchpad doc autosaves (4MB JSON).
	// This runs before base-path stripping, so match by suffix/segment.
	const maxRequestBody = 1 << 20 // 1 MiB
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			limit := int64(maxRequestBody)
			if req.Method == http.MethodPost && strings.HasSuffix(req.URL.Path, "/api/scratchpad-images") {
				limit = 11 << 20
			} else if req.Method == http.MethodPut && strings.Contains(req.URL.Path, "/api/scratchpads/") {
				limit = 5 << 20
			}
			req.Body = http.MaxBytesReader(w, req.Body, limit)
			next.ServeHTTP(w, req)
		})
	})

	// HSTS is prod-only; dev runs over plain http://localhost.
	if s.config.Server.Env == "production" {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
				next.ServeHTTP(w, req)
			})
		})
	}

	// Strip base_path so internal routes stay root-relative. Must rewrite both
	// req.URL.Path and chi's RoutePath, and handle the exact-match case.
	basePath := s.config.Server.BasePath
	if basePath != "" {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				p := req.URL.Path
				if p == basePath || strings.HasPrefix(p, basePath+"/") {
					stripped := strings.TrimPrefix(p, basePath)
					if stripped == "" {
						stripped = "/"
					}
					req.URL.Path = stripped
					if rctx := chi.RouteContext(req.Context()); rctx != nil {
						rctx.RoutePath = stripped
					}
				}
				next.ServeHTTP(w, req)
			})
		})
	}

	// Durable request log (payload_log.go): every request, bodies included,
	// into the host-mounted logs dir — placed AFTER the base-path strip so
	// logged paths are root-relative.
	if dir := resolvePayloadLogDir(); dir != "" {
		r.Use(payloadLogMiddleware(dir))
	}

	// /health: legacy alias for /readyz.
	r.Get("/livez", s.livezHandler)
	r.Get("/readyz", s.readyzHandler)
	r.Get("/health", s.readyzHandler)

	r.Route("/api", func(r chi.Router) {
		// Admin endpoints rate-limit per Authorization header, or per remote IP
		// for the webhook (which authenticates by signature rather than token).
		rlCfg := ratelimit.DefaultConfig()
		if v := s.config.RateLimits.AdminPerTokenRPM; v > 0 {
			rlCfg.PerKeyRequestsPerMinute = v
		}
		if v := s.config.RateLimits.AdminPerTokenBurst; v > 0 {
			rlCfg.PerKeyBurst = v
		}
		adminLimiter := ratelimit.New(rlCfg)
		adminKey := func(r *http.Request) string {
			if h := r.Header.Get("Authorization"); h != "" {
				return ratelimit.HashAuthHeader(h)
			}
			// Port stripped: with the raw "ip:port" every connection would
			// get its own fresh bucket.
			return ratelimit.HostOnly(r.RemoteAddr)
		}

		// Every /api route, with its guard: api/routes.go.
		s.mountAPI(r, adminLimiter.Middleware(adminKey))
	})

	// Static files, last. When base_path is set, inject <base href> so relative
	// URLs resolve under the prefix; skip when empty because an unnecessary
	// <base href="/"> breaks 3rd-party libs like Paged.js.
	r.Get("/*", func(w http.ResponseWriter, req *http.Request) {
		path := req.URL.Path
		// http.ServeFile rejects ".." segments itself, but the ReadFile
		// branch below has no such guard — filepath.Join would happily
		// resolve "/../x.html" above the web root. Reject here so both
		// branches are covered, and root-clean the path before joining as
		// defense-in-depth.
		if containsDotDot(path) {
			http.Error(w, "invalid URL path", http.StatusBadRequest)
			return
		}
		if path == "/" {
			path = "/index.html"
		}
		filePath := filepath.Join("web", filepath.Clean("/"+path))

		// Cache policy (field lesson: 'no-cache' HTML without validators let
		// Firefox serve stale bundles on a normal reload):
		//  - HTML: no-store — every load sees the current asset URLs.
		//  - ?v= assets: immutable for a year. The server stamps every local
		//    reference with a hash of the file and all it imports
		//    (internal/webassets), so the URL changes whenever the content
		//    — or anything below it — does. ES modules included.
		//  - everything else: no-cache (revalidate).
		if strings.HasSuffix(path, ".html") {
			w.Header().Set("Cache-Control", "no-store")
		} else if req.URL.Query().Get("v") != "" {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		if webassets.Rewritable(path) {
			rel := strings.TrimPrefix(filepath.ToSlash(filepath.Clean("/"+path)), "/")
			data, etag, err := s.assets.Read(rel)
			if err != nil {
				http.NotFound(w, req)
				return
			}
			if strings.HasSuffix(path, ".html") && basePath != "" {
				// Defense-in-depth: Config.Validate() already restricts
				// base_path to URL-safe chars, but escape anyway.
				baseHref := html.EscapeString(basePath + "/")
				data = bytes.Replace(data, []byte("<head>"), []byte("<head>\n  <base href=\""+baseHref+"\">"), 1)
			}
			if ct := contentTypes[filepath.Ext(path)]; ct != "" {
				w.Header().Set("Content-Type", ct)
			}
			w.Header().Set("ETag", `"`+etag+`"`)
			http.ServeContent(w, req, path, time.Time{}, bytes.NewReader(data))
			return
		}
		http.ServeFile(w, req, filePath)
	})

	s.router = r
}

// contentTypes for the files webassets rewrites (served from memory, so
// ServeContent cannot sniff them as a file server would).
var contentTypes = map[string]string{
	".html": "text/html; charset=utf-8",
	".js":   "text/javascript; charset=utf-8",
	".mjs":  "text/javascript; charset=utf-8",
	".css":  "text/css; charset=utf-8",
}

// containsDotDot reports whether any slash-separated segment of the URL
// path is "..". Mirrors the unexported guard inside http.ServeFile.
func containsDotDot(p string) bool {
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

// Liveness probe: process is up. Does not probe downstreams.
func (s *Server) livezHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Write([]byte(`{"status":"alive"}`))
}

// Readiness probe: 200 if DB pings and all manuscript repos are statable;
// degraded if a repo is missing (first sync will create it); 503 on DB error.
func (s *Server) readyzHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")

	if err := s.db.Ping(r.Context()); err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		w.Write([]byte(`{"status":"unhealthy","database":"disconnected"}`))
		return
	}

	for _, g := range s.config.GitRepos {
		path := s.config.GitRemoteDir(g.Name)
		if _, err := os.Stat(path); err != nil {
			w.WriteHeader(http.StatusOK)
			w.Write([]byte(`{"status":"degraded","database":"connected","repos":"some manuscript repos not yet cloned"}`))
			return
		}
	}

	w.Write([]byte(`{"status":"healthy","database":"connected","repos":"ok"}`))
}
