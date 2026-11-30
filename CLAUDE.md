# Manuscript Studio — principles

Manuscript Studio renders a manuscript kept in git as a paginated book, and
layers suggested edits, notes, scratchpads and sketches on top of its
sentences. Go + Postgres (Liquibase) on the server; vanilla JS on the client,
with Paged.js for the book and ProseMirror for pads.

This file is the short list of rules every change must keep. Each rule names
the mistake it exists to prevent — they were all made here at least once.
Procedures (job workflow, tests, deploy, vendoring) live in `AGENTS.md` until
they move to `docs/` (MS 2.0 plan, Phase 8). If this file and the code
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
   root (`WriteSysTabs.paneRoot()`); components query inside their own
   element; panels talk to the shell through one bridge, not `window.top.*`.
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
   handlers never hold business rules. Browser: page → feature → component →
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
    sleep on a timer, never depend on order. Before refactoring a subsystem,
    measure its coverage and add characterization tests.

13. **Code explains itself; history lives in git.** Comments state invariants
    and reasons a reader cannot see in the code — no dates, no quotes, no
    changelog. A decision that outlives its commit goes in `docs/adr/`.

14. **One vocabulary.** note (never annotation), sketch and variation, pad,
    board, manuscript, migration, sentence. A legacy name survives only where
    stored data requires it, behind a named constant.

## Pointers

- `~/MS2_PLAN.md` (outside the repo, on the dev box) — the 2.0 refactor plan and checklist.
- `AGENTS.md` — job workflow, testing, deploy and the numbered notices
  (N1–N16) until they move to `docs/CONTRIBUTING.md` / `docs/OPERATIONS.md`.
- `ARCHITECTURE.md` — being rewritten; verify claims against the code.
