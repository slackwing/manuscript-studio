# Agent Instructions

For AI coding agents (Claude Code, Cursor, etc.) working on this repo.

**Read `CLAUDE.md` first** — the principles and hard rules every change must
keep. This file holds procedures and the numbered notices; it is being
reorganized into `docs/` (MS 2.0, Phase 8).

---

## 0. Standard job workflow

Start every job from a **synced master** (`git fetch origin` first — never
build on a stale base; parallel jobs land on main constantly) and do the work
in a **fresh worktree** under `.claude/worktrees/`, one per job; remove it
after merging.

Then loop:

1. **Develop.**
2. **Basic functionality check** — run a local server and the most-relevant
   tests against it. To avoid touching the user's `make dev` on 5001, run a
   second server from your worktree: build, start with
   `MANUSCRIPT_STUDIO_CONFIG_FILE` pointing at a copy of the dev config with
   `port: 5002`, then run tests with `MS_TEST_PORT=5002`.
3. **Commit and push.** Bump the `?v=` cache-buster in `web/index.html`
   for every JS/CSS file you changed (prod browsers cache aggressively) —
   in EVERY html page that loads it. The scratchpad ES modules version
   their imports too: bumping one (e.g. `pad-notes.mjs?v=`) changes each
   importer's text, so bump those, up the chain to `scratchpad-modal.js`
   in the html pages; one module, one `?v=` everywhere it's imported.
   `tests/test-editor-core-units.js` pins `EDITOR_CORE_V` to match.
4. **Deploy** — `./remote-deploy.sh`, always (owner's standing rule,
   2026-09-10). Then confirm `/manuscripts/readyz` is 200 and the served
   `?v=` matches what you bumped.
5. **Tell the user** — in the session AND via Telegram.
6. **Run the full suite** (`./test-all.sh`).
7. Any issues → fix and go back to step 2.

---

## 🚨 CRITICAL NOTICES — READ FIRST 🚨

### N1 — Never modify schema outside Liquibase

No `ALTER TABLE` / `CREATE TABLE` in Go code, no manual `psql` schema
changes. All schema changes go through a new changeset under
`liquibase/changelog/` (see §3).

Violation = failed task.

### N2 — Every change needs a test

No exceptions. See §4. If you fix a bug, first write a test that
reproduces it, then fix.

Violation = failed task.

### N3 — Update `install.sh` → bump `SCRIPT_VERSION`

The script is distributed via `curl | bash` and GitHub's CDN caches it for
several minutes. The version string printed at the top of each run lets the
user confirm they got the edit, not a cached copy.

Format: `YYYY-MM-DD.N`. If today's date is used, increment `.N`; if newer
date, reset `.N` to `1`. Bump on every change, even trivial ones.

### N4 — The owner's manuscript never enters this repo

The repository is public. The owner's private manuscript — its title, its
names, its sentences — must not appear in `testdata/`, `tests/`, configs,
comments or docs. Tests use synthetic text: `testdata/manuscripts/test.manuscript`
is synthetic (word-for-word scrambled, structure kept) and test strings are
invented. When a bug report quotes the book, reproduce it with invented text.

Tests use the worker-scoped fixture values from `tests/test-utils.js`.

### N5 — Playwright must run headless

Every `chromium.launch(...)` call: `{ headless: true }`. Tests run under
`make test` and need to work without a display.

### N6 — Don't create `debug-*.js` / `one-off-*.js` test files

Use existing test files, or add a properly-named `test-<feature>.js`. No
throwaway scripts.

### N7 — Don't use CSS `scale()` for sizing

When making an element bigger or smaller on hover/focus/state change,
recalculate explicit dimensions in px/em/rem. `scale()` breaks positioning in
nested absolute layouts — especially with floating sticky-note / annotation
margin elements.

```css
/* ❌ DON'T */
.circle:hover { transform: scale(1.2); }

/* ✅ DO */
.circle { width: 22px; height: 22px; }
.circle:hover { width: 26px; height: 26px; } /* 22 × 1.18 */
```

### N8 — Vendored libraries — DO NOT EDIT

These files are vendored from external repos. NEVER edit them here —
re-vendor instead via the script.

| File | Source | Vendor script |
|------|--------|---------------|
| `internal/segman/segman.go` | github.com/slackwing/segman (tag pinned in script) | `scripts/vendor-segman.sh` |
| `web/js/rainbow-slice.js` | github.com/slackwing/tuft (`lib/js`) | `scripts/vendor-tuft.sh` |
| `web/vendor/tuft/grid-of-squares.{js,css}` | github.com/slackwing/tuft (`lib/ui`) — the landing page's points grid | `scripts/vendor-tuft.sh` |

Provenance stamps live next to the vendored files
(`internal/segman/UPSTREAM`, `web/js/TUFT_UPSTREAM`,
`web/vendor/tuft/TUFT_UPSTREAM`). PR review can read them to see "what
got vendored when, from what ref/sha."

Segmentation is **server-side only**. The Go segman library produces
sentence rows during migration; the browser receives pre-segmented
sentences over the API. We do NOT vendor the JS segman — there's no
JS-side segmentation to keep parity with.

`internal/segman/segman.go` exports `const Version = "X.Y.Z"`; the
manuscript-studio side reads it as `var SegmenterVersion = "segman-" +
segman.Version` in `internal/migrations/processor.go`. Re-vendoring
against a new segman tag automatically updates the version stamped
onto new migration rows — no hand-edit required.

**Vendor-drift trap (READ THIS):** bumping segman's version tag and
re-vendoring it here are TWO separate steps. Tagging segman does NOTHING
for this app until you run `scripts/vendor-segman.sh --ref=vX.Y.Z` and
commit `internal/segman/`. This actually bit prod: segman was tagged 1.1.x
but never re-vendored, so `main` (and every deploy) shipped the old
vendored 1.0.0 for months. `internal/segman/vendor_test.go` now guards
this: it fails if `UPSTREAM`'s ref disagrees with the vendored code's
`Version` (always), and if the vendored ref isn't segman's latest tag
(when `~/src/segman` is reachable; set `SEGMAN_DIR` to point elsewhere).
So: bump segman → re-vendor here → `go test ./internal/segman/` → commit
→ THEN deploy.

### N9 — smartquotes runs LAST in the render pipeline

Suggestions render inline via `renderSentencesToHTML` (fragment model —
SUGGESTION_RENDER_PLAN.md); the word-diff against the committed text runs on
RAW straight-quote text, and `smartquotes` runs on the assembled HTML
afterwards. If smartquotes ever runs before the diff, the DOM has curly
apostrophes while the suggestion text has straight ones, and diff-match-patch
reports every apostrophe as a spurious diff. Don't reorder.

### N10 — Classify every new tests/*.js file

`test-all.sh` has three arrays at the top (`FAST_TESTS`, `SLOW_TESTS`,
`SERIAL_TESTS`). When you add `tests/test-foo.js`, add `test-foo` (basename,
no `.js`) to whichever is appropriate. The script's sanity check refuses to
run if anything is unclassified. Threshold: ≤15 s wall time = `fast`,
otherwise `slow`. `SERIAL_TESTS` run one at a time after the parallel pool
drains — a LAST RESORT for tests that can't survive the 4-worker pool
(focus contention in the shared Chromium, order-sensitive fixtures);
prefer fixing the test's isolation, and NEVER hardcode `manuscript_id=1`
or user `'test'` (use test-utils' worker-scoped values).

### N11 — Suggestions FK to sentences in tests

`suggested_change.sentence_id` FKs to `sentence`. If your test creates
suggestions, **delete them before calling `cleanupTestAnnotations()`** or
the FK will block the cascading sentence delete and the test that follows
yours will run on dirty data.

### N12 — Responsive @media blocks go at the END of book.css

`web/css/book.css` is not organized by component, so the base
`#controls` / `#manuscript-chrome` / `#outline-margin` / `.pagedjs_*` rules
live LOW in the file (~line 2600+). A `@media (max-width: …)` override has the
SAME specificity as the base rule, so CSS breaks the tie by **source order** —
a media block placed above the base rules it targets silently loses. Put new
responsive blocks at the very bottom of the file (this already bit the mobile
layout once: the info chrome kept its desktop width and overlapped the
outline). When touching responsive CSS, **verify with a real screenshot at
both widths** — reasoning about cascade order blind is how this slipped
through. See `tests/`-adjacent Playwright screenshotting, or intercept
book.css against a deployed manuscript.

### N13 — The gutter layout is a symmetric, page-anchored design

The book page is centered; the **outline** (left) and **sticky notes** (right)
live in two mirror-image gutters, each `--horizontal-gap` (32px) from the page
edge, each a `--gutter-band-width` (300px) band. Both left/right offsets are
computed in ONE place — `annotations.js initAnnotationMargin → positionGutters`
— from `SPACING` (PAGE_WIDTH/HORIZONTAL_GAP/GUTTER_BAND). Don't hardcode a
competing `left`/`right` in CSS; the CSS only sets width + look.

The desktop↔mobile **breakpoint is DERIVED, not arbitrary**: desktop only when
the page + both bands + both gaps fit → `2×(300+32)+576 = 1240px` (the @media is
`max-width: 1239px`). The rule is literally "if the outline band can't fit
beside the page, go to the mobile second-bar." If you change the band width or
gap, update: `:root` vars in book.css, `SPACING`/`DESKTOP_MIN_WIDTH` in
annotations.js, the `@media` value, and the smallest case in
`spacing-invariants-test.js` (its horizontal-gap invariant only holds ≥
breakpoint). `tests/test-responsive-layout.js` asserts the mirror + breakpoint.

### N14 — Never log or echo secrets (tokens, passwords)

Personal API tokens (`mst_…`), the system token, session ids and passwords
never go to logs, error messages or test output. Log a token's `prefix`
(first 12 chars) or id instead — `api/handlers/apitokens.go` shows the
pattern. A token route names its scope via `auth.TokenMiddleware(store,
scope)`; handlers that serve both cookie and token callers read the user
with `auth.Username(r)`, never `GetSession` (README "API tokens").

---

### N15 — Standard components keep their look everywhere

Andrew's single biggest irritation across this project (2026-11-25): a
standardized component used in an unstandard way, or changing appearance
in some context — usually a per-context CSS override, sometimes a quiet
reimplementation. Concretely:

- A **sticky note** is always its fixed width (`--sticky-note-width`,
  232px) and grows **vertically** when its text needs more room. Never
  widen it, shrink it, or restyle it for a modal, a card, a panel.
- A **card** is the landing's square `.card` in a `.card-grid` of fixed
  210px cells. Never flatten it, resize it, or give a context its own
  card look. A tile that stands for a manuscript or a scratchpad wears
  that kind's classes (`card-manuscript`, `card-scratchpad`).
- The same goes for chips, the criteria row, the rules editor, the
  pickers: ONE implementation, mounted wherever it is needed, with
  behaviour injected through handlers/options — never a context-local
  copy, never `.some-context .component { … }` overrides of size or
  typography.

If a context truly needs a variant, add a named option to the component
and its stylesheet, with the reason, so every context can use it. A new
container (an overlay, a tiling) may add LAYOUT between components —
where they sit, how many per row — and nothing more. Before shipping a
surface that shows an existing component, compare it side by side with
the component where it was born; if it reads differently, that is a bug.

## 1. Core principles

1. **Markdown in git is the source of truth** — annotations are a layer on top.
2. **Sentences get new IDs when edited** — no false lineage; the migration
   algorithm tracks lineage separately with confidence scores.
3. **Append-only annotation history** — never hard-delete, only soft-delete.
4. **Heuristic migration with confidence** — users review/fix low-confidence
   matches manually; we don't pretend the match is certain.
5. **Tests are a specification** — if a test fails, fix the code. If the test
   is obsolete, ask the user before deleting.

---

## 2. Quick orientation

```
api/             HTTP handlers (admin, annotations, auth, migrations, suggestions)
cmd/server/      Main server entrypoint
cmd/admin-upsert/ One-shot: seed the admin user from config
internal/        Core logic: config, database, auth, migrations, sentence,
                 segmenter (vendored — see N8), fractional, models
liquibase/       Database schema (frozen 001 + numbered changesets)
web/             Frontend (vanilla JS, no build step)
  js/vendor/     diff-match-patch.js (whitelisted in .gitignore)
tests/           Playwright + Node test suite (classified in test-all.sh)
testdata/        Fixtures (test.manuscript + init script)
debug/           User-facing debugging scripts (nuke_database.sh, connect_db.sh)
old/             Archived one-shot tools (see old/README.md)
install.sh       One-liner installer
Makefile         Dev workflow targets
test-all.sh      Test runner (fast/slow/all/js-only)
config.dev.yaml  Committed dev config (works out of the box)
ARCHITECTURE.md  How the pieces fit together
```

Full layout and design in [ARCHITECTURE.md](./ARCHITECTURE.md).

---

## 3. Database schema changes

`001-initial-schema.xml` is **FROZEN** (as of 2026-04-19). Do not edit it.

Every schema change is a new changeset:
- File: `liquibase/changelog/NNN-description.xml` (increment `NNN`).
- Wire it in: add `<include file="changelog/NNN-description.xml"/>` to
  `db.changelog-master.xml`.
- Verify locally: `make db-reset && make db-migrate`.
- Add or update tests for the new schema.

---

## 4. Testing

**2026-11-29 update.** The rounded note *card* variant is retired, and so
is showing your own note "read-only": a note in any grid (landing, board,
daily, All-notes), in the modal and in the mantras veil is THE LIVE NOTE —
`WriteSysNoteWidget.mountLiveNote(host, note, …)`: the full component,
every chip and control, bound to the note API by the one handler set
(`apiHandlers`). A grid tile is that note followed by a bare caption
(where it lives; it opens the modal). `readOnly` remains only for a note
you may not edit (someone else's in the margin; the settings audit
dialog); `lockBody` for someone else's words with live chips. A note is at
least a square (`.sticky-note` min-height = its width). Andrew, after the
read-only tiles: *"what do you not understand about SAME component … I
WANT A SINGLE VIEW, ONE PIECE OF CODE"*. The manuscript / scratchpad / board cards stay rounded squares
but are the sticky note's width now (`.card-grid` cells =
`--sticky-note-width`), so grids of cards and notes line up. The note
creator in a grid is the shared grey uncreated note
(`buildUncreatedNote`), on a board pre-filled with the board's
prescription; the "+" ghost card is for the card sections only.

### N16 — An overlay belongs to its pane, never the screen

Andrew (2026-11-29): a note card on the landing opened the note modal over
the WHOLE window, both panes of a split — "something has broken
modularity … if this was coded right, the modal should have only covered
within the pane". The rule: a page-covering overlay (a modal and its
backdrop) mounts at **`WriteSysTabs.paneRoot()`**, never `document.body`.
Inside a panel iframe that IS the body (the iframe is the pane); in the
shell, Home is the shell document itself, so `paneRoot()` is
`#ms-pane-overlay` — a layer with a panel's region (below the chrome, left
of the seam when Home is in the left pane) and `contain: layout`, which
makes a fixed, inset-0 overlay fill the layer, i.e. the pane. Anything
positioned inside it from window coordinates subtracts the host's box
(note-modal.js `hostBox`). Anchored popovers (menus, pickers) that attach
to `document.body` are unaffected and stay viewport-fixed. The one
deliberate exception is the mantras veil (MANTRAS_PLAN.md): a glance over
the WHOLE screen, so it lives in the shell alone and panels report to it.

### Workflow for any code change

1. **Before coding:** write a failing test.
2. **While coding:** run the most-relevant test file.
3. **After finishing:** all tests pass.
4. **Before committing:** `./test-all.sh`.

When you discover a bug:
1. Write a test that reproduces it → verify it fails.
2. Fix the bug → verify test passes.
3. Commit test and fix together.

### Where to put tests

| Kind | Location | Run via |
|------|----------|---------|
| Gatekeeper UI integration | `tests/ui-integration.js` | `./test-all.sh` or `node tests/ui-integration.js` |
| Smoke | `tests/smoke.js` | `node tests/smoke.js` |
| Feature (tags, trash, rainbow, etc.) | `tests/test-*.js` or `tests/*-test.js` | `node tests/<name>.js` |
| Go unit | `internal/**/*_test.go` | `go test ./...` |

### Test split (fast / slow / all)

| Command | Wall time | Use when |
|---------|-----------|----------|
| `make test-fast` | ~1 min | Inner dev loop |
| `make test-slow` | ~1.5 min | Before committing UI-heavy changes |
| `make test` | ~2 min | Before pushing |

The JS roster runs on **4 parallel workers** (override: `MS_TEST_WORKERS=N`),
each with its own fixture manuscript + user (worker 1 = `test`/
`test-manuscripts`; worker N = `testN`/`test-manuscripts-wN`, provisioned by
`tests/provision-workers.sh`), sharing ONE Chromium via `tests/pw-server.js`
(tests transparently connect through the `tests/pw-shared.js` preload).
Rules that keep it fast and parallel-safe:

- **Never hardcode** `manuscript_id=1`, user `'test'`, or fixture repo
  paths — always `TEST_URL` / `TEST_USERNAME` / `TEST_MANUSCRIPT_NAME` from
  test-utils.
- **No `waitForTimeout(>=1000)`** — wait on a condition
  (`waitForPagination`, `waitForRepagination`, `waitForSelector`,
  `waitForFunction`). test-all.sh FAILS on new offenders; grandfathered
  files live in `tests/.sleep-allowlist` (shrink it, never grow it).
- `cleanupTestAnnotations()` is now a FAST wipe (annotations/suggestions/
  tags/scratchpads only). `resetTestManuscript()` is the nuclear
  re-migration — test-all.sh runs it once per worker; only call it in a
  test if the test corrupts the migration itself.
- Login via `loginAsTestUser` is an API login; the login FORM is covered
  once by `test-login-form.js` (`loginViaForm`).

When you add a test file, **classify it** in `FAST_TESTS` or `SLOW_TESTS`
in `test-all.sh` (see N10).

### Helpers

Use `tests/test-utils.js` (all values are WORKER-scoped — see the parallel
rules above; never hardcode ids/users):
- `TEST_URL` / `TEST_MANUSCRIPT_ID` / `TEST_MANUSCRIPT_NAME` — this worker's fixture
- `TEST_USERNAME` / `TEST_PASSWORD`
- `loginAsTestUser(page)` — API login (fast path)
- `cleanupTestAnnotations()` — fast wipe of the per-user layers
- `MS_TEST_PORT` env var — point a run at a second dev server (e.g. a
  worktree build serving on 5002) instead of the main one on 5001

### When a test fails

- **Test is outdated** → update it to match current intended behavior
- **Test is irrelevant** → ask the user whether to delete it
- **Code broke something** → fix the code, NOT the test

### Backend verification without a browser

If you can't open a browser:
- Check server logs: `docker logs manuscript-studio-dev-server`
  (or the native process's stdout).
- Hit endpoints directly: `curl http://127.0.0.1:5001/api/migrations/latest?manuscript_id=1`.
- Use `debug/connect_db.sh` to run SQL against the dev DB.

---

## 5. Local dev

Two flows, both in the `Makefile`:

**Fast iteration (native Go server):**
```bash
make dev          # terminal 1 — starts Postgres + builds + runs server
make test         # terminal 2 — resets DB, seeds, runs gatekeeper tests
```

**Production-fidelity (full Docker install flow):**
```bash
make dev-install    # runs ./install.sh --dev end-to-end
make test-install   # runs tests against the containerized server
```

Namespaces and defaults:
- Dev config: `~/.config/manuscript-studio-dev/`
- Dev DB: `localhost:5433` (non-default port; won't collide)
- Dev server: `http://127.0.0.1:5001/`
- Admin user: `admin` / `admin`  •  Test user: `test` / `test`

Dev env vars the server understands:
- `MANUSCRIPT_STUDIO_CONFIG_FILE` — explicit config path (bypasses default
  search paths)
- `MANUSCRIPT_STUDIO_REPOS_DIR` — where manuscript repos are stored
  (overrides the Docker-mount default of `/repos`)

---

## 6. Key design decisions

Documented more fully in [ARCHITECTURE.md](./ARCHITECTURE.md). Highlights:

- **Single Go binary** for server + static files. No separate web server
  process.
- **PostgreSQL outside Docker** — managed by the user (GCP Cloud SQL in prod,
  docker-compose Postgres in dev). Data durability wins.
- **API-integrated migration** — the GitHub webhook and the manual
  `/api/admin/sync` call both enter through the same code path
  (`api/handlers/admin.go:processMigration`).
- **Base-path-aware** — `server.base_path` config switches between subdomain
  hosting and path-prefix hosting; middleware strips the prefix and the
  server injects `<base href>` into HTML responses.
- **Timing-safe, enumeration-safe auth** — all login failures return the
  same "Invalid credentials" message; bcrypt runs even for unknown users.

---

## 7. Recent subsystems — quick reference

These were added in 2026-04 and are easy to miss. Full detail in
ARCHITECTURE.md §6.5–§6.7.

- **Sentence history** (`previous_sentence_id` column + `history.js` +
  `GET /api/migrations/{id}/history`). The column is the **lynchpin of
  cross-commit identity** — any code that asks "what was this sentence
  before?" should walk this chain (or use `bestPreviousByNew` in the
  processor). Don't re-implement matching.
- **Suggested edits** (`suggested_change` table + `suggestions.js` +
  `PUT/DELETE /api/sentences/{id}/suggestion` + `GET /api/migrations/{id}/suggestions`).
  Re-clicking the selected sentence opens the modal. Diff is rendered
  inline using `web/js/vendor/diff-match-patch.js`. See N9 for the render
  order.
- **Annotation completion** (`completed_at` column + green checkmark UI +
  `POST /api/annotations/{id}/complete`). Filtered from reads, just like
  `deleted_at`.
- **Push-to-PR** (`web/js/push.js` split-button + `internal/sentence/apply.go`
  + `internal/migrations/git.go WriteCommitPushBranch` +
  `POST /api/manuscripts/{id}/migrations/{mid}/push-suggestions`). User
  pushes their suggestions as a `suggestions-{shortSHA}-{user}` branch on
  the manuscript repo's `origin`. Commits are written via git plumbing so
  the working tree/HEAD are untouched. If the manuscript repo maintains a
  `<name>.segman` sibling (sentence-per-line file from the segman
  pre-commit hook — see github.com/slackwing/segman), the push regenerates
  it via in-process `segman.Segment` and stages both files in the same
  commit so PR diffs read sentence-by-sentence. See ARCHITECTURE.md §6.8
  and `PUSH_FEATURE_PLAN.md`.
- **401 → login redirect** (`web/js/auth.js authenticatedFetch`) — any
  401 response sends the user to `login.html` so an expired session can't
  silently break the UI.
- **Manuscript picker + access guard** (`web/js/manuscript-chip.js`, the
  shared chip + picker component;
  `api/handlers/access.go` `requireManuscriptAccess*`). Manuscript
  is no longer baked into the session — it's URL-driven via
  `?manuscript_id=N`. Every per-manuscript endpoint (handlers in
  `migrations.go`, `suggestions.go`, `annotations.go`) calls one of the
  `requireManuscriptAccess*` helpers; they 404 on access miss to avoid
  existence leaks. Last-opened manuscript is persisted on the user row so
  the next login lands on it.
- **Confidence == 1.0** (in `internal/migrations`): the gate for
  copy-forward of suggestions on a pairing. Annotations carry forward at
  any confidence; suggestions only at exact-text match.

Schema migrations 002–006 (status, sessions, completed, prev-sentence,
suggested_change) are all live. 001 is frozen — see §3.

### Prod URL + verifying a deploy

Production is served at **https://andrewcheong.com/manuscripts/** (health:
`/manuscripts/readyz`, assets under `/manuscripts/...`). After a deploy,
confirm `/readyz` returns 200 and the served `?v=` cache-busters match the
ones you bumped.

For anything that needs an authenticated prod session (read-only inspection
of the running app), **just ask the user for a session token** — they'll
supply one on request. Never echo it back into the conversation.

### Deploying

When the user asks you to deploy, run `./remote-deploy.sh` from the repo
root. It SSHes to a pre-configured host alias whose key is locked down
on the VM via `command="..."` to run only the install one-liner — you
cannot get a shell or any other access through it. If the user hasn't
set up the SSH host alias yet, point them at the header of
`remote-deploy.sh` for the one-time setup steps. If the script's missing
or the SSH alias isn't configured, ask the user to deploy manually
rather than guessing at credentials.

Docker on the VM rebuilds from scratch on each deploy, so expect the
script to take several minutes to return. Don't assume it failed; let it
run.

### Diagnosing prod (read-only shell)

For server-side diagnostics — tailing `docker logs`, peeking at `psql`,
checking `apache2` configs/logs, etc. — use the `ws_ssh` shell alias.
It's a standard interactive ssh into the prod VM (not the locked-down
deploy key), so you have a normal shell once connected. Use it for
investigation only; for code changes, edit locally and redeploy via
`./remote-deploy.sh`. Sensitive credentials may appear in
`~/.config/manuscript-studio/config.yaml` on the VM — do not echo them
back into the conversation.

To seed/manage users on prod, call the admin API on the VM. Helper at
`scripts/seed-user.sh`. Reads the system token from the config file by
default; override with `SYSTEM_TOKEN=...`. There is no "admin" role at
the DB level — all users are `author`-role; access is gated by
`manuscript_access` grants.

---

## 8. Tone / meta

- If anything here conflicts with the code, the code wins. Propose updates
  to this file instead of diverging.
- If you're unsure, ask the user rather than guessing.
- Keep this file terse. Agents skim; walls of prose get ignored.

### Naming (2026-08-07 swap, changesets 029+030)

A **SKETCH** (table `sketch`, was "snippet") is the group; its lettered
sibling drafts are **VARIATIONS** (table `variation`, was "sketch").
LEGACY NAMES kept on purpose: the `&snippet#…` command syntax inside
manuscript text, the `"snippet"` ProseMirror node type inside stored pad
docs, the `sn-` CSS prefix, and old test FILE names. Don't "fix" them.
