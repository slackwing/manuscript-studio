# Manuscript Studio — Architecture

How the pieces fit, as built. The rules every change keeps are
[`CLAUDE.md`](CLAUDE.md); each feature's design in full is under
[`docs/specs/`](docs/specs/). When this file and the code disagree, the code
wins — fix this file in the same change.

## 1. What it is

A self-hosted, multi-user studio for a book kept in git. The manuscript file
in a repository is the truth (M1); the studio renders it as a paginated book
and layers on top, keyed by sentence: notes, suggested edits and their
review, scratchpads with sketches and variations that can be placed into the
book, boards and a daily task board, points, word-count history.

Each commit of the manuscript becomes a **migration**: the file is segmented
into sentences (on the server only — M3), and everything attached to the old
sentences is carried to their successors.

## 2. Topology

```
GitHub (push) ──webhook──►  Apache (TLS, /manuscripts)  ──►  manuscript-studio-server
Browser ─────────────────►                                   (one Go binary, :5001)
                                                               │        │
                                       repos dir (git checkouts)        PostgreSQL
                                       git/remote/<repo>, git/local/<m> (outside the container)
```

- One Go binary serves the API (`/api`) and the static web UI (`web/`).
- Path-prefix or subdomain hosting, one config line (§9).
- Postgres runs outside the container (Cloud SQL in prod; :5433 in dev).
  Schema: Liquibase changesets (`liquibase/changelog/`, H1).
- Manuscripts are **github** (the server keeps a checkout of an external repo
  and mirrors its branch) or **local** (a repo the server owns and commits to
  itself — it exists nowhere else; back it up).

## 3. The model

| Concept | Where | Notes |
|---|---|---|
| manuscript | `manuscript` | the registry (name, storage, repo, branch, file); config's legacy entries reconciled in at boot |
| migration | `migration` | one per (manuscript, commit, segmenter); `sentence_id_array` is the order |
| sentence | `sentence` | immutable; id = first three words + 8 hex of sha256(text, ordinal, commit, segmenter); `previous_sentence_id` is its lineage (M2) |
| note | `note`, `note_version` | a thing of its own (M5); content history in `note_version` |
| note placement | `note_sentence`, `note_scratchpad` | where a note appears; a pad's doc is the truth for its rows (mirrored on save) |
| suggestion | `suggested_change` | one per (sentence, user); `review_status`; `stale` when its sentence changed under it |
| review history | `suggestion_review_event` | append-only verdicts, including `unaccepted` by a migration |
| tag | `tag`, `note_tag` | per user |
| scratchpad | `scratchpad` | a ProseMirror doc (JSON) + `revision` |
| sketch / variation | `sketch`, `variation` | a sketch groups lettered variations; one can be *placed* into the book as suggestions |
| board | `board`, `daily_rule` | a saved view of notes by rules; `system` boards belong to a plug-in |
| role | `role`, `internal/perm/roles.json` | permission = role × action (M6) |
| points, task types | `point_event`, `task_type` | daily board, points grid |

Soft-deleted rows (`deleted_at`), append-only histories (M7). Full schema:
the changesets.

## 4. Server

### Packages

```
cmd/server            main: config, logging, DB, Server.Start, serve, Server.Shutdown
api                   the route table (routes.go), router and middleware, static
                      assets, startup (startup.go)
api/handlers          HTTP ↔ types: decode, call the store / runner, respond
internal/database     the store — SQL only, on a Querier (pool or transaction)
internal/migrations   the processor (bootstrap / migrate / settle), GitRepository
internal/sentence     segmentation glue, ids, the matcher, commands, outline,
                      reconstruct (push), pure planners
internal/suggestion   the settle and push rules (pure)
internal/manuscript   creation: rows, roles, repo and seed commit, all or nothing
internal/problem      a service's "caller's mistake" errors (Invalid/NotFound/Conflict)
internal/jobs         the migration runner
internal/repos        a manuscript's checkout: resolve, lock, startup reconcile
internal/auth         sessions, CSRF, system token, personal API tokens
internal/perm         roles.json → actions
internal/httperr      the one error shape
internal/webassets    serves web/ with content-hashed asset URLs
internal/fractional   order keys
internal/logctx, ratelimit, config, models, scratchpad (pad-doc parsing)
internal/segman       the segmenter (vendored — H4)
```

### A request

1. **Route table** (`api/routes.go`): every `/api` route with its policy —
   `public`, `session(checks)`, `siteAdmin`, `need(action, from)`, `system`,
   `webhook`, `apiToken(scope)`. The router is built from it;
   `api/routes_test.go` holds every route to its policy (CLAUDE.md 4).
   `need` resolves the manuscript from the path, the query, a migration or a
   sentence and answers 404 for no role, 403 for a role without the action.
   CSRF on every non-GET session route is middleware.
2. **Handler**: `decodeJSON` → the store / runner → `writeJSON`; errors through
   `internal/httperr` (`{"error", "code"?, …}`), every 500 through
   `serverError`, logged with the request id (`internal/logctx`).
3. **Store**: `internal/database`, methods on `*DB` over a `Querier`.
   `DB.InTx(ctx, fn)` makes a multi-step write all-or-nothing (nested begins
   become savepoints) — a migration's write phase, manuscript creation,
   sketch placement, board notes with tags, flag + system board, role grants.
4. **Logs**: one JSON line per request; a durable payload log (credentials
   redacted by field name) for recovering lost writes.

A GET never writes.

### Migrations

Every path that migrates — the GitHub webhook, `POST /api/admin/sync`, a
local-mode commit, a new manuscript's bootstrap, a segmenter change at boot —
calls `jobs.Migrations.Enqueue`. The runner dedupes by literal commit,
serializes runs per checkout (`repos.Lock`, shared with pushes and seeds),
bounds each run by a timeout once it holds the lock, and on `Shutdown` lets
runs finish or cancels them at its deadline.

A run (`internal/migrations`):

1. **Prepare** the checkout: fetch the branch and reset to it (the checkout
   mirrors the remote, force-pushes included); read the file at the commit.
2. **Segment** (`segman`) and diff against the parent migration
   (`sentence.ComputeSentenceDiff` → matches with a confidence; ties go to the
   nearest sentence; deterministic).
3. **Plan** one move per old sentence: matched → its successor; unmatched →
   the next matched one's (confidence 0, "stale"); nothing matched → the new
   first sentence. An emptied file is refused.
4. **Write, in one transaction**: the sentences (with `previous_sentence_id`),
   note placements carried (fallback-placed notes tagged `stale`),
   suggestions carried on every pairing (a changed sentence's arrive stale),
   then **settle** (`suggestion.Settle`): a fully reviewed group whose
   accepted edit is now in the text is retired; a stale, unapplied acceptance
   is reset and logged. A failure leaves everything on the last good
   migration.

### Push

`POST …/push-suggestions` applies the accepted suggestions to the file at the
migration's commit (`sentence.Reconstruct`) and writes a commit with git
plumbing on `suggestions-<sha>-<user>` (the checkout's HEAD and tree are never
touched), pushed to origin; a sibling `<name>.segman` is regenerated in the
same commit when the repo keeps one. Local mode commits to the branch and
migrates in the same request. Pushed rows are stamped with the commit, so the
migration that brings it in retires them by provenance, not by text.

### Startup and shutdown

`Server.Start` (`api/startup.go`) recovers migrations a crashed process left
running, then — in the background, in order, under one cancellable context —
the repos layout move, the registry reconcile and re-segmenting what a newer
segman changed; the idempotent data fixes; the word-count cron.
`Server.Shutdown` stops the runner (finish or cancel) and the boot work.

## 5. Client

No build step, no framework: classic scripts and ES modules served from
`web/`, every reference stamped with a content hash by `internal/webassets`
(immutable caching; HTML never cached). Vendored libraries (Paged.js,
smartquotes, diff-match-patch, ProseMirror, mammoth, turndown, tuft) are
pinned by scripts with provenance stamps (H4).

### The shell

`home.html` is the shell: the landing view and a strip of **tabs**
(`js/tabs.mjs`, an ES module: its parts in `js/tabs/` — layout-store, classify, strip, divider, drag) — a manuscript, a pad, a board, settings, the cheatsheet —
each a panel iframe, with split panes. Same-origin links are tab moves
(`route()`). A page-covering overlay mounts at `WriteSysShell.paneRoot()` so it
covers its pane, never the whole window (N16). A panel reaches the shell only
through `WriteSysShell` (`js/shell.js`, loaded first on every page): route,
rename, close, openPad, rememberAt, paneRoot, the shell's globals — each
with a standalone fallback.

Page scripts run deferred, in document order (CLAUDE.md 15); a file becomes
an ES module where it stands — so far the note component, the tab shell and
the landing (`notes/note-widget.mjs`, `js/tabs.mjs`, `js/home.mjs`), each a
small entry over its parts. Classic scripts reach them as `window.WriteSys*`.

### The kernel

- `js/auth.js` — `WriteSysHttp`, the one transport (credentials, CSRF on
  writes, JSON, `ApiError` with `.status` / `.data`) — CLAUDE.md 4; and the
  page's session: each page's boot calls `startSession()`, everything else
  awaits `whenSession()` (no polling).
- `js/session-guard.js` — under `fetch`: a 401 dims the page and asks to log
  in again in place (unsaved work survives; `ms:session-restored` tells every
  view to refetch); a CSRF 403 resyncs the token.
- `js/text-markers.js` (escaper, § ¶), `js/icons.js`, `js/actions.js`
  (what the viewer may do here), `js/chrome.js` (the header).

### The book (`index.html`)

- `renderer.js` loads the migration and paginates: HTML is built off-screen,
  handed to Paged.js, the new page tree swapped in for the old one with the
  reader's place held; `pagedjs-config.js` runs the post-pagination passes
  (scaling, attention, folios, footnote numbers, hover, note bars, history
  bars) on the new tree only.
- `render-html.js` — sentences + suggestion state + visibility gates → the
  book's HTML (fragments share their sentence's id — M4; commands render
  structurally). Pure enough to run in Node; pinned by a golden corpus.
- `suggestion-diff.js` — the word-diff engine; `suggestions.js` — the
  suggestion store (rows, counts, writes); `suggestion-modal.js` — the edit
  modal and the review history dialog; `position-restore.js` — where-you-were
  on load; `edit-pane.js` — the shared autosaver.
- Alongside: `outline.js`, `stats.js` (word counts, the attention envelope —
  `attention.js`), `footnotes.js`, `history.js` (history bars), `push.js`,
  `range-delete.js`, `copy-selection.js`, `import-scratchpad.js` /
  `import-docx.js`, `people.js`, `layer-toggles.js`, `marker-symbols.js`.
- smartquotes runs after the diff, on assembled HTML (N9).

### Notes

One component, `notes/note-widget.mjs` (N15) — the first ES module among the
page scripts, its parts modules beside it (`note-model` → `note-controls` /
`note-chips` → `note-tags` → `note-element` → `note-controller`, plus
`note-uncreated` and `note-criteria`); classic scripts reach it as
`window.WriteSysNoteWidget`. `buildNoteElement` is the
element; `createNoteController(note, hooks)` is its one behaviour on every
surface (optimistic colour/dims put back on refusal, a "not saved" mark that
survives re-renders, a note leaves a surface only once the server agrees);
`mountLiveNote` binds it for the modal, the grid tiles and the mantras veil.
Surfaces add hooks: the book margin (`js/notes.js`, cache + note bars +
remove-from-this-sentence), the pads (`scratchpad/pad-notes.mjs`, cache row +
ref views + doc-driven delete). `notes/note-api.js` is the client for
`/api/notes`; `note-modal.js`, `note-picker.js`, `rules-editor.js` (boards and
the daily rules) complete the set.

### The landing (`js/home.mjs` + `js/home/`: cards, points, notes, board, views)

Manuscripts, pads, boards, the points grid, All notes, the daily board — and a
board page (`home.html?view=board&board_id=N`, opened as a `board` tab):
`ListBoardNotes` → `ApplyBoardRules` → `SortBoardNotes` on the server.

### Pads (`scratchpad/`)

A ProseMirror editor (`editor-core.mjs`, `schema.mjs`) in a modal; saves
carry the revision they started from (409 when written elsewhere — the text
is kept as a draft). Notes live in the doc as refs or blocks
(`pad-notes.mjs`); sketches are widgets (`sketch-view.mjs`) whose variations
are placed into the book in one server transaction
(`POST /api/variations/{id}/place`, planned by `sentence.RegionPlacePlan`).
`scratch-render.js` renders book text in a shadow root through the real
pipeline.

### Where you were

Clicking a sentence remembers it three ways (`renderer.rememberPosition`):
`#at=<sentence_id>` on the book's URL, `localStorage ms_at:<manuscript>`, and
the shell's `#tab=m<id>&at=…`. On load `restoreScrollFromURL` takes
`?scroll_to=` first, then `#at=`, then the memory; a `#note-sentence=` deep
link owns the scroll instead.

## 6. Auth

- **Sessions** — cookie (`session_token`), server-side store, 24 h sliding;
  bcrypt passwords; login always runs bcrypt (no username timing) and says
  "Invalid credentials". The session carries identity and its CSRF token;
  which manuscript is in view is the URL's business.
- **Roles** — `role` rows per (user, manuscript); `roles.json` maps roles to
  actions; the route table enforces them (§4).
- **System token** — `/api/admin/*` (`Authorization: Bearer`), rate-limited.
  The webhook authenticates by GitHub's signature.
- **Personal API tokens** — `mst_…`, only the SHA-256 stored, scoped
  (`points:read` for `/api/v1/points-daily`); minted via the admin API.
- **Sign-up** — by invite code (`/api/signup`).

## 7. Layout invariants

The page is centred between two mirror gutters — outline left, notes right —
each 32 px from the page and 300 px wide, positioned in one place
(`notes.js positionGutters`); the breakpoint (1240 px) is derived from them
(N13). The sticky note is 232 px wide and grows downward (N15). No `scale()`
for sizing (N7). Six note colours, each with highlight, note, border and
accent shades (`:root` in `css/book/01-tokens.css`).

Stylesheets: `css/book.css` is an ordered list of `@import`s of
`css/book/NN-*.css` partials, one concern each — the order is the cascade.
A component's rules live with it (`notes/note-widget.css`); Paged.js
paginates by `css/paged.css` alone (the page box, breaks, footnote float).

## 8. Tests

- **Go** — `go test ./...`: units everywhere; store, processor and runner
  tests against the dev database (they skip when it is unreachable).
- **Node, no browser** — pure modules in a `vm` (`test-*-units.js`, the
  golden render corpus) and source scans (one transport, one CSRF reader).
- **Browser** — Playwright e2e against a live server, 4 parallel workers each
  with its own fixture manuscript and user.
- `./test-all.sh` runs them all; `scripts/css-snapshot.js` proves a CSS
  change invisible. How to write and run them: `docs/CONTRIBUTING.md`.

## 9. Base-path hosting

`server.base_path: ""` (subdomain) or `"/manuscripts"` (path prefix). With a
prefix, middleware strips it from both `req.URL.Path` and chi's
`RouteContext.RoutePath`, the server injects `<base href="/manuscripts/">`
into every HTML response, and the client uses relative URLs throughout;
libraries that fetch by script (Paged.js) get `new URL('css/paged.css',
document.baseURI)`. With no prefix there is no `<base>` at all.
