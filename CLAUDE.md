# Manuscript Studio — principles

Manuscript Studio renders a manuscript kept in git as a paginated book, and
layers suggested edits, notes, scratchpads and sketches on top of its
sentences. Go + Postgres (Liquibase) on the server; vanilla JS on the client,
with Paged.js for the book and ProseMirror for pads.

This file is the short list of rules every change must keep. Each rule names
the mistake it exists to prevent — they were all made here at least once.
How to work (job workflow, tests, vendoring) is `docs/CONTRIBUTING.md`; how to
deploy and inspect prod is `docs/OPERATIONS.md`. If this file and the code
disagree, fix one of them in the same change.

## Hard rules — a violation is always wrong

- **H1 Schema changes only as a new Liquibase changeset** under
  `liquibase/changelog/`, never `ALTER` in Go or by hand. `001` is frozen.
- **H2 The owner's manuscript never enters this repo** — not as a fixture,
  example, comment or doc. The repo is public. Tests use synthetic text.
- **H3 Secrets never reach logs, errors, test output or argv.** Redaction is
  a property of the data (field names), not of a route someone must remember.
- **H4 Vendored code is never edited here.** Change upstream, re-vendor with
  the script, commit the provenance stamp.
- **H5 A behaviour change ships with a test that fails without it.** A bug
  fix starts with the failing test.
- **H6 Authorization is enforced on the server, for every route.** The UI
  hiding a control is not a permission check.

## The model

- **M1** The manuscript in git is the truth; everything else is a layer keyed
  by sentence.
- **M2** Sentences are immutable and content-addressed; lineage is
  `previous_sentence_id`. Never re-implement matching.
- **M3** Segmentation happens on the server only.
- **M4** One stored sentence renders as one or more fragments sharing its id.
  Commands (`&chapter`, `&anchor`, …) are structural, never prose.
- **M5** A note is a thing; where it appears (sentences, pads) is rows. A pad's
  document is the truth for the pad; tables derived from it are indexes.
- **M6** Permission = `internal/perm/roles.json` × role rows. Missing access
  answers 404, never a hint that the thing exists.
- **M7** User content is soft-deleted; history tables are append-only.

## How code is written here

1. **One source of truth for every rule.** A rule (how a command parses,
   what a board matches, a note's default text) is implemented once. If the
   browser needs the answer, prefer the server computing it. If both sides
   must implement it, one shared golden-vector file tests both.
   *Why:* ~25 Go↔JS twins drifted (canonicalize, outline, criteria).

2. **One implementation per UI component, one look everywhere.** A component
   owns its markup, its stylesheet and its states. A context supplies data
   and handlers and may place the component; it never restyles, resizes or
   copies it. A genuine variant is a named, documented option on the
   component. `readOnly` means "may not edit", never "looks different".
   *Why:* note cards vs notes, a 340px modal note, read-only tiles — three
   rounds of the same mistake.

3. **A view never reaches outside its root.** Overlays mount at the pane
   root (`WriteSysShell.paneRoot()` — every dialog; only the re-login guard
   and the mantras veil are window-wide by design); components query inside their own
   element; panels talk to the shell through one bridge — `WriteSysShell`
   (`web/js/shell.js`; `tests/test-one-shell-bridge.js`) — not `window.top.*`.
   *Why:* a modal covering both panes of a split.

4. **Declare guards once, enforce by construction.** Every `/api` route and
   its policy live in one table, `api/routes.go` (public · session · site
   admin · `need(action, from)` · system token · webhook · API token); the
   router is built from it and `api/routes_test.go` holds every route to its
   declared policy. A new route is a new table row — never a check inside
   the handler. A handler behind `need(...)` reads `handlers.ManuscriptID(r)`;
   checks that depend on the request body (the role being granted, the
   manuscript named in the JSON) stay in the handler and the row says so.
   The browser calls the server one way: `WriteSysHttp` (`web/js/auth.js`)
   owns credentials, the CSRF header, JSON and the error shape (`ApiError`
   with `.status` and `.data`); the session guard's fetch hook owns 401 and
   CSRF resync under it. `tests/test-one-transport.js` fails on a `fetch(`
   anywhere else. The server answers every error one way too:
   `internal/httperr` writes `{"error": <words a person can read>,
   "code": <what a client branches on>, …}`; `api/errors_shape_test.go`
   fails on an `http.Error`. A check that each call site must remember will be forgotten.
   *Why:* six hand-rolled guard styles left four routes open; thirteen CSRF
   getters, one of them reversed; seven ways to call the server, and the
   call sites that had to check `response.ok` themselves often didn't.

5. **Layers point one way.** Go: handler (HTTP ↔ types only) → service (rules,
   transactions) → store (SQL only). SQL helpers never decide policy;
   handlers never hold business rules: they decode, call, respond. A service
   says "the caller's mistake" with an `internal/problem` error (Invalid /
   NotFound / Conflict) and never imports `net/http`; `serviceError` maps
   it to a status in one place (e.g. `manuscript.Create`). Browser: page → feature → component →
   kernel (HTTP client, DOM helpers, stores); engines (pagination, editor)
   sit behind small interfaces.

6. **A multi-step write is one transaction** — or, when it spans git or the
   network, an intent row first and a reconcile on boot. Never sequence
   dependent writes in a handler or across several browser requests.
   *Why:* a migration failure can strand every note; pad placement was three
   client-side "transactions" with no rollback.

7. **Fail loudly, near the cause.** A `catch` handles the error, tells the
   user, or rethrows — never `catch {}`. Local state changes after the server
   confirms, not before. Every 500 is logged with its request id. Errors
   have one JSON shape the client can branch on.
   *Why:* a failed note save looked saved until the next reload erased it.

8. **Explicit over implicit.** Imports over script order; generated cache
   keys (the server's content hashes, `internal/webassets`) over hand-bumped
   `?v=` pins; computed lists over hand-maintained registries.
   *Why:* half of all commits bumped pins by hand, and they still drifted.

9. **State has one owner.** Data lives in a store; views render from it and
   subscribe to it. The DOM is not the record of what exists, and a write
   does not answer with "reload everything".

10. **Small, cohesive units.** One reason to change per module. Past ~400
    lines per file or ~60 per function, split by responsibility.
    *Why:* 1.9k-line `renderer.js`, 1.8k `suggestions.js`, 3.8k `book.css`.

11. **Extract at the second call site** — not the third. Every divergence
    found here started the day a feature reached its second surface.

12. **Tests are the spec and the safety net.** Pin a behaviour at the lowest
    layer that can express it: unit for pure logic, store tests for SQL,
    e2e for flows. Tests own their data, never wipe shared state, never
    sleep on a timer (wait for the response or the DOM state; the 351 old
    `waitForTimeout`s are held to a falling baseline by
    `tests/test-no-new-sleeps.js`), never depend on order. Before refactoring a subsystem,
    measure its coverage and add characterization tests.

13. **Code explains itself; history lives in git.** Comments state invariants
    and reasons a reader cannot see in the code — no dates, no quotes, no
    changelog. A decision that outlives its commit goes in `docs/adr/`.

14. **One vocabulary.** note (never annotation), sketch and variation, pad,
    board, manuscript, migration, sentence. A legacy name survives only where
    stored data requires it, behind a named constant.

15. **Page scripts run in one order: deferred.** Every `<script src>` is
    `defer` or a module, every inline script a module, so a file can become an
    ES module where it stands. Only `data-early` scripts run while the page
    parses (PagedConfig, `shell.js`, `chrome.js` — painted before anything
    else), and they come first. Start-up code waits for DOMContentLoaded
    (`readyState !== 'complete'`). `tests/test-page-scripts.js` enforces it.
    *Why:* a module runs after every classic script, so converting one file
    silently reordered it against its neighbours.

## Notices — invariants that broke something when ignored

Numbered as they were when they lived in AGENTS.md (code comments cite the numbers). N1 = H1,
N2 = H5, N4 = H2, N8 = H4, N14 = H3.

- **N3** Every change to `install.sh` bumps its `SCRIPT_VERSION`
  (`YYYY-MM-DD.N`): it is fetched through GitHub's CDN cache, and the
  printed version is how the owner knows the new copy arrived.
- **N5** Playwright runs headless — always `{ headless: true }`.
- **N6** No throwaway `debug-*.js` / `one-off-*.js` files; a real test is a
  `tests/test-<feature>.js`.
- **N7** No CSS `scale()` to size things: it breaks positioning in the
  nested absolute layouts (the note margin). Change the dimensions.
- **N9** smartquotes runs after the diff, on the assembled HTML. The diff
  compares straight-quote text; curl first and every apostrophe diffs.
- **N10** A new `tests/*.js` goes into `FAST_TESTS` (≤ 15 s) or `SLOW_TESTS`
  in `test-all.sh` — the runner refuses unclassified files. `SERIAL_TESTS` is
  a last resort; fix the test's isolation instead.
- **N11** A test that creates suggestions deletes them before
  `cleanupTestNotes()`: `suggested_change` references `sentence`, and the
  cascading delete otherwise fails and leaves dirty data for the next test.
- **N12** A responsive `@media` block goes after the base rules it overrides
  (same specificity — source order decides; across `css/book/` partials the
  `@import` order in `book.css` is the source order). Verify layout
  changes with screenshots at both widths.
- **N13** The page is centred between two mirror gutters (outline left,
  notes right), each `--horizontal-gap` (32 px) from the page and
  `--gutter-band-width` (300 px) wide, positioned in one place (`notes.js`
  `positionGutters`, from `SPACING`). The breakpoint is derived: desktop
  only when page + both bands + both gaps fit, 2 × (300 + 32) + 576 =
  1240 px (`max-width: 1239px`). Changing a width means the CSS vars,
  `SPACING`, the media query and `tests/test-responsive-layout.js` together.
- **N15** (principle 2, concretely) A sticky note is `--sticky-note-width`
  (232 px) wide, at least square, and grows downward. A note anywhere —
  margin, modal, grid tile, board, mantras veil — is the live note
  (`WriteSysNoteWidget.mountLiveNote`), and every surface's note runs one
  behaviour, `createNoteController` — a host adds hooks, never handlers; `readOnly`
  only for a note you may not edit. Cards are rounded squares the note's
  width. Chips, the criteria row, the rules editor and the pickers are one
  implementation each. A container may arrange components; it never
  restyles them. Compare a new surface side by side with the component's
  home before shipping it.
- **N16** (principle 3, concretely) A page-covering overlay mounts at
  `WriteSysShell.paneRoot()`: the body inside a panel iframe, the
  `#ms-pane-overlay` layer for Home in the shell — so a modal covers its
  pane, never both panes of a split (`tests/test-overlay-in-pane.js`).
  Anchored popovers stay viewport-fixed on `document.body`. The exceptions
  are the mantras veil and the re-login guard (the whole screen, by
  design).

## Pointers

- `docs/CONTRIBUTING.md` — the job workflow, tests, schema changes,
  vendoring, naming. `docs/DEVELOPMENT.md` — local setup.
- `docs/OPERATIONS.md` — prod, deploying, diagnosing.
- `ARCHITECTURE.md` — how the pieces fit; `docs/API.md` — the API's shape
  (the route table itself is `api/routes.go`).
- `docs/specs/` — each feature's design as built (the `*_PLAN.md` names code
  comments cite); `docs/history/` — past reviews; `docs/DEFERRED.md`,
  `docs/OPEN_QUESTIONS.md` — live lists.
- `~/MS2_PLAN.md` (outside the repo, on the dev box) — the 2.0 refactor plan.
