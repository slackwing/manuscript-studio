# Manuscript Studio — Architecture

A high-level guide to how the pieces fit together. Reflects the current
codebase; when in doubt, the code wins.

---

## 1. Purpose

Manuscript Studio is a self-hosted, multi-user web application for annotating
book manuscripts stored in Git. The source of truth for the text is always a
Markdown file in a Git repository; annotations (highlights, notes, tags,
priorities, flags) are a layer on top, keyed by sentence.

The signature feature is **annotation migration**: when the manuscript is
edited and committed, annotations follow their sentences heuristically —
unchanged sentences keep their annotations, moved sentences carry them along,
and edited or deleted sentences mark their annotations as uncertain with a
confidence score.

---

## Request path and persistence (2026-11, MS 2.0)

- **Routes** — `api/routes.go` (see *Auth* below): one table, one policy per
  route, tested against the router.
- **Handlers** answer through three helpers (`api/handlers/respond.go`):
  `writeJSON` / `decodeJSON`, and `serverError`, the only way a handler
  answers 500 — it logs the cause through the request logger
  (`internal/logctx`: req_id, method, path). A DB error is never reported as
  a 404.
- **Transactions** — the store runs on a `database.Querier` (the pool or a
  transaction); `DB.InTx(ctx, fn)` gives `fn` a DB whose statements all
  commit or none do (store methods that begin their own transaction nest
  as savepoints). Multi-step writes use it: a migration's whole write phase
  (`internal/migrations/processor.go`), manuscript creation (rows + git,
  with cleanup), board notes with their tags, a feature flag with its system
  board, multi-role grants, and every sketch placement (re-place, from a
  selection, first placement — the suggestions and the canonize together).
- **Pad saves** carry the revision the editor started from (changeset 062);
  a pad written elsewhere meanwhile answers 409 instead of being overwritten.
- **Assets** — `internal/webassets` stamps every local script, module and
  stylesheet reference with a hash of the file and everything it imports;
  stamped URLs are cached immutably, HTML never. No `?v=` pins in sources.
- **Rules live in pure functions** where they can: the region placement
  planner (`sentence.RegionPlacePlan`), the selection anchors
  (`sentence.SelectionAnchors`), order keys (`internal/fractional`), the
  suggestion settle (`suggestion.Settle`).
- **Background migrations** — every path that migrates (webhook, sync, a
  local-mode commit, a new manuscript's bootstrap, a segmenter change at
  boot) queues on `internal/jobs.Migrations`, which the server owns:
  dedupe by commit, one run per checkout at a time (`repos.Lock`, shared
  with pushes and seeds), a timeout once the lock is held, and `Shutdown`
  waits for runs in flight or cancels them at its deadline.
- **Git checkouts** — `internal/repos`: a manuscript row → its
  `GitRepository` (`repos.For`), the per-checkout lock, and the startup
  reconcile of legacy layout and config manuscripts.
- **Startup** — `Server.Start` (`api/startup.go`): interrupted migrations
  recovered before serving; then, in the background and in order, repos
  layout → registry reconcile → resegment, the data fixes, and the
  wordcount cron — all under one context `Server.Shutdown` cancels.
- **The browser calls the server one way** — `WriteSysHttp`
  (`web/js/auth.js`): credentials, CSRF on writes, JSON, `ApiError`.
- **Errors have one shape** — `internal/httperr`: JSON `{"error": message,
  "code": reason?, …extras}`; `code` is what clients branch on (`stale`,
  `changed`, `unsupported-layout`), `error` is what they show.

## 2. Request topology

```
┌───────────────────┐       ┌──────────────────────┐      ┌────────────────┐
│   GitHub (push)   │─────► │  Apache / Nginx      │─────►│ manuscript-    │
└───────────────────┘       │  (TLS, proxy)        │      │ studio-server  │
                            └──────────────────────┘      │ (Go, :5001)    │
┌───────────────────┐                                     └────────┬───────┘
│    Browser        │─────►                                        │
└───────────────────┘                                               ▼
                                                           ┌────────────────┐
                                                           │   PostgreSQL   │
                                                           │  (host-managed)│
                                                           └────────────────┘
```

- **Single Go binary** serves both the API and the static web UI.
- **Apache (or nginx)** terminates TLS and proxies to `127.0.0.1:5001`. The
  app supports path-prefix hosting (`/manuscripts` under a shared domain) or
  subdomain hosting; see §5.
- **PostgreSQL runs outside Docker.** In production, GCP Cloud SQL or
  equivalent. In dev, a Postgres container on port 5433.
- **No CLI.** WriteSys had a `writesys` CLI that processed manuscripts
  directly. Manuscript Studio exposes `POST /api/admin/sync` for the same
  purpose; the GitHub webhook hits the same underlying code path.

---

## 3. Repository layout

```
api/                 HTTP router, request handlers
  handlers/          Thin adapters between HTTP and internal packages
                     (admin, annotations, auth, migrations, suggestions)
cmd/
  server/            Main server entrypoint (cmd/server/main.go)
  admin-upsert/      One-shot binary: seeds admin user from config
internal/            Shared Go code not intended for import outside this repo
  auth/              Sessions, bcrypt, CSRF, admin-token check
  config/            YAML loader
  database/          pgx pool + query methods
  migrations/        Manuscript processing: bootstrap + migrate + git ops
  models/            DB-row structs with JSON tags
  fractional/        Order keys (base-36 fractions) for notes on a sentence
  webassets/         Serves web/ with every asset URL stamped by content hash
  sentence/          Sentence tokenization, ID generation, diff/match
  segmenter/         Segmenter (vendored from the segman project — DO NOT EDIT)
liquibase/changelog/ Database schema as XML changesets
web/                 Static frontend (HTML/CSS/JS) served by the Go binary
  css/book.css       Typography + layout (single stylesheet)
  js/                Vanilla JS, no build step, no framework
    vendor/          Third-party libs vendored into the repo (whitelisted in
                     .gitignore via `!web/js/vendor/**`). Currently:
                     diff-match-patch.js (Google's reference implementation,
                     used by suggestions.js).
testdata/            Fixtures used by tests (e.g. test.manuscript)
tests/               Playwright + Node test suite
debug/               One-off scripts for the user to run against the DB
docker-compose.dev.yaml  Dev Postgres only
Dockerfile           Production server image (multi-stage)
Dockerfile.liquibase Liquibase runner image
install.sh           One-liner installer (prod default; `--dev` for local)
Makefile             Dev workflow targets
test-all.sh          Test runner with fast/slow/all/js-only modes
```

---

## 4. Data model (see liquibase/changelog/001-initial-schema.xml)

> **Notes, since 2026-11-24 (NOTE_PLACEMENTS_PLAN.md):** the `annotation`
> table described below is today's `note` (renamed 2026-07), and a note no
> longer has a home column. Where a note appears is rows in two junction
> tables: **`note_sentence`** (one row per sentence placement — position in
> that margin stack, origin sentence/migration/commit, `sentence_id_history`,
> `migration_confidence`) and **`note_scratchpad`** (one row per pad the
> note appears in, `removed_at` when its anchor left the doc; the pad doc's
> `noteRef` atoms are the source of truth and are mirrored on every save).
> A note can sit on several sentences, in several pads, or nowhere (a FREE
> note). `note.manuscript_id` is the book a note is *about* (daily board,
> pins, points), not a placement. `note_version` is CONTENT history only
> (one row per edit, for every kind of note); carry-forward lineage lives on
> the `note_sentence` row. `note.sentence_id`, `note.scratchpad_id` and
> `note.position` were dropped in changeset 057.

### Core tables

- **`user`** — `username` (PK), bcrypted `password_hash`, `role`.
- **`manuscript_access`** — many-to-many grant of which users see which
  manuscripts. Login requires both valid password AND a row here.
- **`manuscript`** — one row per tracked repo+file. `manuscript_id` is the
  stable handle the UI passes around. Since changeset 037 the row IS the
  manuscript registry (MANUSCRIPT_LIFECYCLE_PLAN Phase 0): `name` (unique
  slug), `storage` (`github` = synced clone of an external repo; `local` =
  server-owned repo under `<repos_dir>/git/local/<name>`, committed to
  directly by the Commit button), `git_repo_name` (key into config's
  `git_repos` credential registry), `git_branch`, and `git_repo_path`
  (the clone URL — renamed from `repo_path`, which never held a filesystem
  path despite the name; `local:<name>` sentinel for local rows). Config's
  legacy `manuscripts:` entries are reconciled into rows at startup;
  checkouts live under `<repos_dir>/git/remote/<git_repo_name>`.
  ⚠ `git/local/` repos exist nowhere else — back them up.
- **`migration`** — one row per (`manuscript_id`, `commit_hash`,
  `segmenter`). Captures the state of segmentation at that commit: count of
  sentences and a JSONB `sentence_id_array` listing their ordering. A
  migration can point at a `parent_migration_id` for diffing.
- **`sentence`** — one row per sentence in a given migration. Primary key is
  `sentence_id`, a deterministic 8-char hex hash of the sentence text +
  ordinal + commit hash. Immutable once written — changes create new
  sentences with new IDs, preserving history.
  - **`previous_sentence_id`** (nullable, self-FK) — set by the migration
    processor when an old→new pairing is found. This is the **lynchpin of
    cross-commit identity**: any code that asks "what was this sentence
    before?" walks this chain. Legacy data was backfilled once via
    `old/cmd/backfill-prev-sentence`.
- **`annotation`** — the user-facing layer: color, note, priority, flagged,
  position (fractional index for within-sentence ordering). Soft-deleted via
  `deleted_at`. References a `sentence_id`.
  - **`completed_at`** (nullable) — analogous to `deleted_at`. Set when the
    user clicks the green checkmark on a sticky note. Filtered out of all
    reads (along with `deleted_at`).
- **`annotation_version`** — append-only history per annotation. Every edit
  creates a new row. Also records migration lineage (which sentences this
  annotation has been on, and with what confidence).
- **`tag`** / **`annotation_tag`** — scoped tags. Tags are per-migration, so
  renaming a tag on a new commit doesn't retroactively rename old ones.
- **`suggested_change`** — at most one suggestion row per `(sentence_id,
  user_id)` (UNIQUE). Holds a user's proposed alternate text for a
  sentence. Because `sentence_id` is per-migration, the uniqueness is
  effectively "one suggestion per user per sentence per commit".
  Suggestions are copied forward on text-identical (`Confidence == 1.0`)
  pairings; fuzzy pairings leave the suggestion attached to the old
  `sentence_id` (frozen at the commit where it was made).

### Why this shape

- **Sentences are immutable** — edits create new IDs. No "versioning" of the
  sentence record itself; the migration logic tracks lineage separately. This
  avoids ambiguity about what "the current text" of a sentence is.
- **Annotations don't have versions in the main table** — `annotation` holds
  the current state; `annotation_version` holds history. Writes touch both
  in a transaction.
- **Multi-annotation per sentence is allowed** — the 14.writesys schema
  originally had a unique constraint on (sentence, user). We dropped it:
  a user can stick multiple notes on one sentence, ordered by fractional
  position.

### Schema changes going forward

Pre-release we consolidated everything into `001-initial-schema.xml`. Post-
release, never edit 001. Every change is a new changeset (002, 003, …);
Liquibase's checksum validation will fail on edits to old ones. See docs/CONTRIBUTING.md.

---

## 5. Base-path hosting

The server can be hosted two ways, switchable via one config line:

- **Subdomain** (`manuscripts.example.com`) — set `server.base_path: ""`.
- **Path prefix** (`example.com/manuscripts`) — set
  `server.base_path: "/manuscripts"`.

Mechanics when `base_path` is non-empty:

1. Middleware strips the prefix from incoming `req.URL.Path` AND chi's
   `RouteContext.RoutePath` (both — chi routes off its own context, not the
   request URL).
2. The server injects `<base href="/manuscripts/">` into every HTML response.
3. The frontend's HTML/JS use **relative** URLs (`css/book.css`, `api/login`).
   With `<base>`, relative URLs resolve correctly under the prefix. Without
   `<base>`, they resolve to the domain root.
4. Some libraries (Paged.js) fetch stylesheets directly via JS, not via
   `<link>`. For those, `renderer.js` builds an absolute URL using
   `new URL('css/book.css', document.baseURI)` so it picks up the `<base>`.

When `base_path` is empty, we skip the `<base>` injection entirely. Some
third-party libraries misbehave under a `<base href="/">` that doesn't add
any information.

---

## 6. Annotation migration algorithm

> **Since 2026-11-24:** the unit carried across a migration is the
> `note_sentence` PLACEMENT, not the note — each placement follows its own
> sentence (same matcher and confidence), placements that land on one
> sentence merge, and `note_version` is no longer written by migrations.
> See NOTE_PLACEMENTS_PLAN.md. The description below predates that.

Lives in `internal/migrations/processor.go`. Two modes:

- **Bootstrap** — first migration for a manuscript. Tokenize the file,
  generate sentence IDs, write migration + sentences. No annotations to
  carry.
- **Migrate** — subsequent commits. Get the prior migration's sentences.
  Tokenize the new commit. Compute a diff using `internal/sentence` which
  matches sentences by text similarity + position. For each old→new match
  above a confidence threshold, carry annotations forward: append a new
  `annotation_version` row with the new `sentence_id`, and update the main
  `annotation.sentence_id`. Low-confidence matches become orphan annotations
  (retained but visibly marked as needing review).

The segmenter version is baked into every migration row. If you upgrade the
segmenter, migrations from old segmenter versions remain valid (their
sentence IDs are what they are); new migrations use the new segmenter.
Old annotations migrate across the change, with confidence scores.

The processor produces a map `bestPreviousByNew` mapping each new sentence
to its best old-sentence pairing (with a confidence score). This drives
three downstream behaviors in a single pass:

1. **`previous_sentence_id`** is set on each new `sentence` row.
2. **Annotations** are carried forward on every pairing (any confidence).
3. **Suggestions** (see §6.5) are copied forward only on `Confidence == 1.0`
   pairings — text-identical sentences. Fuzzy matches deliberately leave
   the suggestion frozen on the old sentence so the user re-evaluates it.

If you write code that asks "what was this sentence before?", use
`previous_sentence_id` (in the DB) or `bestPreviousByNew` (in the processor).
Don't re-implement the matching.

---

## 6.5. Sentence-history feature

A read-side view of the `previous_sentence_id` chain.

- **Endpoint**: `GET /api/migrations/{migration_id}/history` returns up to 3
  prior text versions per sentence by walking the chain. Batched in a single
  pass — no N+1.
- **Frontend**: `web/js/history.js` renders left-margin "history bars" with
  three lanes (1 / 2 / 3 commits ago). Each lane is colored by alphanumeric
  character delta:
  - green = sentence shorter than predecessor
  - red   = sentence longer
  - blue  = same length but content changed
- **Hover** on a bar shows a popup that stacks all known versions of the
  sentence, oldest first.

The "history bar" code only runs once per render — it reads the batched
response and stamps DOM, then is idle. No live updates while editing.

---

## 6.6. Suggested-edits feature

Lets a reader propose alternate text for a sentence without touching the
underlying markdown.

- **Schema**: `suggested_change` (see §4). Unique per `(sentence_id, user_id)`.
- **Endpoints**:
  - `GET /api/migrations/{migration_id}/suggestions` — all of this user's
    suggestions for the migration.
  - `PUT /api/sentences/{sentence_id}/suggestion` — body: `{text}`. The
    server collapses identical-to-original text into a DELETE.
  - `DELETE /api/sentences/{sentence_id}/suggestion` — explicit clear.
- **Migration**: see §6 — copy-forward on `Confidence == 1.0`.
- **Frontend**: `web/js/suggestions.js`. Re-clicking the already-selected
  sentence opens a monospace modal; **Enter** saves, **Esc** cancels.
  Diffs vs the original are rendered inline inside the existing
  `<span class="sentence">` using `web/js/vendor/diff-match-patch.js`. Spans
  keep their original `data-sentence-id` attribute even when a suggestion
  introduces new sentence boundaries inside the rendered text — so
  annotations, history bars, and selection all keep working.

### Critical render-order constraint

In `web/js/renderer.js renderManuscript()` the order is:

```
wrapSentences()                       // span every sentence
WriteSysSuggestions.applyToSpans()    // inline diff overlay
smartquotes.element()                 // straight → curly quotes
```

If `smartquotes` runs before `applyToSpans`, every apostrophe in the DOM is
already curly while the suggestion text is still straight — diff-match-patch
then reports every apostrophe as a spurious change. **Do not reorder these
calls.**

---

## 6.7. Annotation completion

`annotation.completed_at` (column added 3aac761) marks an annotation as
"done" without deleting it. UI: green checkmark on each sticky note, with a
two-click confirm pattern (first click arms; second click commits). Endpoint:
`POST /api/annotations/{annotation_id}/complete`. Filtered out of all reads
just like `deleted_at`.

---

## 6.8. Push-to-PR feature

Lets a user push their suggested edits as a real branch on the manuscript's
GitHub repo so they can open a PR. Single-user, single-repo, GitHub-only.

- **Endpoints**:
  - `GET .../push-state` — returns `{branch, branch_exists, compare_url}`
    so the UI can show the right label and a working "View on GitHub" link.
  - `POST .../push-suggestions` — single mode (force-push the canonical
    branch). Server loads the user's suggestions, applies them to the
    `.manuscript` bytes at the migration's commit (via
    `internal/sentence/apply.go`), and uses git plumbing
    (`internal/migrations/git.go WriteCommitPushBranch`) to write a commit
    on `suggestions-{shortSHA}-{user}` and push to `origin`. The plumbing
    route (`hash-object` → `read-tree` → `update-index` → `write-tree` →
    `commit-tree` → `update-ref`) means the working tree and HEAD stay
    untouched — safe to run alongside the migration processor's
    pull/checkout. Stale-migration check refuses with 409 if the requested
    migration isn't the latest.
- **`.segman` opt-in**: if a sibling `<name>.segman` (sentence-per-line
  file produced by [github.com/slackwing/segman](https://github.com/slackwing/segman))
  exists at the base commit, the push regenerates it from the post-edit
  manuscript bytes (in-process via `segman.Segment`) and stages BOTH
  files in the same commit. PR diffs read sentence-by-sentence on the
  segman side, paragraph-by-paragraph on the .manuscript side. If no
  `.segman` exists at base, only the `.manuscript` is touched — we don't
  force the format on repos that don't use it. The existence probe is
  `git ls-tree --name-only baseCommit -- <path>` (cleaner than
  `cat-file -e`, which exits 128 ambiguously). Both files are staged via
  the same `WriteCommitPushBranch(files map[string][]byte)` call.
- **Frontend**: `web/js/push.js`. Single button in the top toolbar with
  "Push (N)" label; dropdown surfaces "View on GitHub" once a branch
  exists. After a successful push it re-queries `push-state` so the
  dropdown appears.
- **Webhook interaction**: when the user merges the PR on GitHub, the
  existing webhook fires → migration runs → fuzzy-paired suggestions stay
  frozen on the old `sentence_id` (correct: they were "incorporated"). The
  webhook's branch-filter (only the configured branch counts) stops push
  events for the `suggestions-*` branches from triggering migrations of
  intermediate states.

---

## 7. Frontend

- **No build step, no framework.** Vanilla JS, loaded via `<script>` tags in
  `index.html` in a specific order (see that file).
- **Notes are one widget** (`notes/note-widget.js`) mounted in four places:
  the book margin (`js/notes.js`), the pad's float and the pad's BLOCK
  (`scratchpad/pad-notes.mjs`: `noteRef` = a text run, `noteBlock` = the
  sticky note in the flow), and the landing card. Where a note appears is
  a placement row (NOTE_PLACEMENTS_PLAN.md); the pad save mirrors its
  `noteRef`/`noteBlock` ids into `note_scratchpad`. Existing notes are
  placed through one picker (`notes/note-picker.js`, fed by
  `GET /api/notes/recent`) from the pad's ↗ button and the margin's ↗ chip;
  the margin's trash detaches a multi-placed note and deletes a last one
  (NOTE_UI_PLAN.md).
- **Paged.js** (vendored, `web/js/vendor/paged.polyfill.js`; `scripts/vendor-cdn.sh`) does book-style pagination.
- **Renderer flow** (`renderer.js`):
  1. Fetch the migration's markdown, sentence list, and annotations via
     `GET /api/migrations/{id}/manuscript`.
  2. Parse markdown → HTML in a detached container.
  3. Wrap each sentence in `<span class="sentence" data-sentence-id="...">`.
     This wrapping happens **before** pagination; Paged.js duplicates the
     spans across page breaks as needed.
  4. Apply annotation highlights (`highlight-yellow` etc.) based on
     sentence ID.
  5. Hand the wrapped HTML to Paged.js for pagination.
- **Segmentation is server-side only.** The Go segman library (vendored
  to `internal/segman/segman.go`) runs during migration and produces the
  sentence rows. The browser receives the pre-segmented sentence list
  over the API and never re-segments. We don't vendor the JS segman
  here — there's no JS-side segmentation to keep parity with. See
  CLAUDE.md H4 and docs/CONTRIBUTING.md for the vendoring contract.

### JS module map

| File | Responsibility |
|------|---------------|
| `auth.js` | Session helpers, the CSRF getter and `WriteSysHttp` — the one transport every API call goes through (credentials, CSRF on writes, JSON, `ApiError`). 401 → in-place re-login lives in `session-guard.js`'s fetch hook. |
| `renderer.js` | Top-level render pipeline: load, paginate, swap trees, anchor the scroll, note bars. See render-order constraint in §6.6. |
| `render-html.js` | The fragment renderer: sentences + suggestion state + gates → the book's HTML (`WriteSysRenderHTML.renderSentencesToHTML` and its helpers). No renderer state; runs in Node (`tests/test-render-html-units.js`) and is pinned by the golden corpus (`tests/fixtures/render-*`). |
| `annotations.js` | Sticky-note CRUD, color picker, two-click complete, auto-jump to next annotated sentence. |
| `history.js` | Left-margin history bars (see §6.5). |
| `suggestions.js` | The suggestion store (per-sentence maps, counts), the re-click-to-edit modal, the history dialog, scroll restore (see §6.6). |
| `suggestion-diff.js` | The diff engine: committed + suggested text → word-diff HTML (¶/§ break glyphs, footnotes diffed apart, italics paired across inserts). Node-tested (`tests/test-diff-units.js`). |
| `rainbow-slice.js` | Vendored from github.com/slackwing/tuft. Per-sentence color stripe summarizing all annotations on it. |
| `pagedjs-config.js` | Paged.js handlers (page numbering, breaks). |
| `vendor/diff-match-patch.js` | Google's diff-match-patch (used by `suggestions.js`). |

### Selection / interaction notes

- Clicking a sentence:
  - selects it (mid-tone variant of any highlight color, no border),
  - drops the cursor straight into the first sticky note's textarea (the
    grey "uncreated" note if none exist; otherwise the first real note),
  - re-clicking the *already-selected* sentence opens the suggestion modal.
- Pagination is async + slow (~seconds). Re-renders happen on every
  suggestion save. The renderer clears `.pagedjs_pages` before re-running
  because Paged.js *appends*, not replaces.
- A down-arrow button below the gradient "uncreated" note jumps to the next
  annotated sentence. Sentence-preview clicks scroll to the source sentence.
- `.note-input` textareas use the **Caveat** font (Google Fonts), 18px —
  handwriting style.

---

## 8. Spacing & color invariants

Hard-coded design values tested by `tests/spacing-invariants-test.js`.
Defined as CSS variables in `web/css/book.css`:

| Variable | Value | Meaning |
|----------|-------|---------|
| `--page-gap` | 2em (32px) | Vertical gap between pages |
| `--horizontal-gap` | 32px | Page edge → annotation margin |
| `--annotation-top` | 150px | Viewport top → annotations |
| `--annotation-width` | 272px | Fixed width of annotation column |

### Colors

Six highlight colors, each with four variants (highlight, sticky-note
background, sticky-note border, accent). Full definitions in
`web/css/book.css` under `:root { --highlight-*, --sticky-*, ... }`.

### Rule: never use `scale()` transforms for sizing

When making an element bigger or smaller, recalculate dimensions in px/em/rem
explicitly. `scale()` breaks positioning in nested absolute layouts
(CLAUDE.md N7).

---

## 9. Auth

- **Sessions** — cookie-based, server-side session store
  (`internal/auth/auth.go`). Bcrypt password hashes in the `user` table.
  Sessions expire after 24 hours. The session row carries identity only
  (`username`, `csrf_token`); manuscript selection is **runtime state**
  driven by the URL (`?manuscript_id=N`).
- **Landing** — login lands on the home page; manuscripts open from there
  (as tabs in the shell).
- **Who may call what: one route table** — `api/routes.go` lists every
  `/api` route with its policy (public · session · site admin ·
  `need(action, from)` · system token · webhook · API token) and the router
  is built from it; `api/routes_test.go` holds every route to its policy.
  A manuscript guard (`handlers.Need`) resolves the manuscript from
  `{manuscript_id}`, `?manuscript_id=`, `{migration_id}` or `{sentence_id}`,
  answers 404 when the caller holds no role on it (no existence leak) and
  403 when a role lacks the action (`internal/perm/roles.json`), then hands
  the id to the handler (`handlers.ManuscriptID`). Checks that depend on the
  body (the role being granted, a manuscript named in the JSON) stay in the
  handler, and its row says so.
- **CSRF** — per-session token, required on every non-GET session route by
  `auth.RequireCSRF` (middleware, not per handler).
- **Admin (system) token** — for server-to-server operations (`/api/admin/*`):
  `auth.RequireSystemToken`, `Authorization: Bearer <system_token>`. The
  GitHub webhook authenticates by signature instead.
- **Personal API tokens** (`internal/auth/apitoken.go`, table `api_token`,
  changeset 053) — let another service act as ONE user on the token-only
  `/api/v1` routes, limited to the token's scopes (`points:read` for
  `/api/v1/points-daily`). `mst_` + 32 random bytes; only the SHA-256 is
  stored, looked up by hash; revoked/expired rows stay but never match.
  `auth.TokenMiddleware(store, scope)` admits a request (401 bad token,
  403 missing scope) and `auth.Username(r)` gives the acting user from a
  session OR a token, so one handler can serve both routes. Minted, listed
  and revoked via `/api/admin/api-tokens` (system token).
- **Timing-safe login** — login always runs bcrypt, even for unknown users
  (dummy hash), so response time doesn't leak whether a username exists.
- **Generic error messages** — failed login always says "Invalid
  credentials".

---

## 10. Testing model

See docs/CONTRIBUTING.md for the rules; the short version:

- **Go unit tests** — `go test ./...`. Cover `internal/sentence` and
  `internal/fractional`. No DB required.
- **Playwright UI integration** — `node tests/ui-integration.js`. Runs
  against a live server backed by real Postgres. Gatekeeper.
- **Feature tests** — `tests/test-*.js` and `tests/*-test.js`. Individual
  Node scripts. All are run by `test-all.sh` and **must be classified** as
  fast or slow in the two arrays at the top of that script (see §10.1).
- All tests use `manuscript_id=1` (`test-manuscripts`). Cleanup is done by
  `cleanupTestAnnotations()` in `test-utils.js`, which wipes annotation
  tables and re-triggers bootstrap via the admin API. **Note**:
  `suggested_change` rows FK to `sentence`, so if your test creates
  suggestions, delete them BEFORE calling `cleanupTestAnnotations` or the
  cascading sentence delete will be blocked by the FK.
- Playwright must run headless.

### 10.1. Fast / slow / all split

`test-all.sh` takes a mode arg:

| Command | What it runs | Wall time |
|---------|--------------|-----------|
| `./test-all.sh fast` (or `make test-fast`) | Go unit + FAST_TESTS subset | ~2.5 min |
| `./test-all.sh slow` (or `make test-slow`) | Go unit + SLOW_TESTS subset | ~7 min |
| `./test-all.sh all` (or `make test`) | Everything | ~10 min |
| `./test-all.sh js-only` | All JS tests, skip Go (server must be up) | varies |

**Threshold**: ≤15 s wall time = `fast`, otherwise `slow`. Two explicit
arrays (`FAST_TESTS`, `SLOW_TESTS`) at the top of `test-all.sh` enumerate
every test file by basename. A sanity check at the start of the script
**refuses to run** if any `tests/*.js` (other than `test-utils.js`) is
unclassified — so when you add a new test file, classify it.

## Where you are (2026-11-25)

Clicking a sentence remembers it three ways (`renderer.rememberPosition`):
`#at=<sentence_id>` on the book page's URL, `localStorage ms_at:<manuscript>`
(the tabbed shell reloads a panel from its own URL, so the panel hash
alone would not survive a refresh there), and the shell's hash
`#tab=m<id>&at=<sentence_id>` (`WriteSysTabs.rememberAt`; the shell rides
it into the panel's src on load and forwards it to a live panel). On load
`restoreScrollFromURL` (suggestions.js) takes `?scroll_to=` first (the
post-edit stamp, old links), then `#at=`, then the memory; a
`#note-sentence=` deep link owns the scroll instead.

## Boards (2026-11-25)

A board is a saved view of the viewer's notes (BOARDS_PLAN.md): `board`
(059) holds a name and `manuscript_ids` (empty = all); its rules are
`daily_rule` rows with `board_id` set (NULL = the daily-task rules). The
shared rules editor (`web/notes/rules-editor.js`) renders both — the
settings page binds it to `api/daily-rules` with the manuscript picker
off; a board page (`home.html?view=board&board_id=N`, a landing VIEW that
opens as tab type `board`) binds it to `api/boards/{id}/rules` with the
picker on. `ListBoardNotes` + `ApplyBoardRules` (no rules → all; any rule
matches, per-rule cap) then `SortBoardNotes` (`board.sort`: recent = last-touched then newest-updated; manuscript = sentence-placed first in text order) feed the page and the landing's note counts.

## Note modal (2026-11-25)

Every note card outside the book and the pads (landing, daily, boards)
opens `web/notes/note-modal.js`: the editable widget plus a placement card
per sentence/pad (NOTE_UI_PLAN.md §7). Hover hints reuse
`WriteSysScratchRender` so a sentence renders through the real pipeline.
