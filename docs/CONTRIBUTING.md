# Contributing

Read [`CLAUDE.md`](../CLAUDE.md) first — the principles, hard rules and
notices every change keeps. This file is how to work; local setup is
[DEVELOPMENT.md](DEVELOPMENT.md), prod is [OPERATIONS.md](OPERATIONS.md).

## The job loop

Start from a synced `main` (`git fetch origin` first — parallel jobs land
constantly) in a fresh worktree, one per job, removed after it merges:

```bash
git worktree add -b job/<name> .claude/worktrees/<name> origin/main
```

1. **Test first.** A bug fix starts with a test that fails on the current
   code (H5); a refactor starts with characterization tests that pin what
   it must keep (e.g. the golden render corpus, `tests/fixtures/render-*`).
2. **Develop**, running the closest tests against a server built from the
   worktree on a second port, so the main dev server on 5001 is untouched:
   `MS_TEST_PORT=5002 node tests/test-<feature>.js`.
3. **Run the full suite** (`./test-all.sh`) before pushing.
4. **Push to `main`, deploy, verify** (`docs/OPERATIONS.md`): `readyz` is
   healthy and the VM is on your commit.
5. **Say what shipped** — what changed, what was verified, what wasn't.

There are no cache-busters to bump: the server stamps every local script,
module and stylesheet reference with a hash of the file and everything it
imports (`internal/webassets`). Write plain paths (`js/notes.js`).

## Tests

| Layer | Where | Run |
|-------|-------|-----|
| Go unit / store (dev DB) | `**/*_test.go` | `go test ./...` |
| Node, no browser (pure JS in a `vm`) | `tests/test-*-units.js`, source scans | `node tests/<name>.js` |
| Browser e2e (Playwright, headless) | `tests/test-*.js` | `MS_TEST_PORT=… node tests/<name>.js` |

Pin a behaviour at the lowest layer that can express it (CLAUDE.md
principle 12). `./test-all.sh` runs Go, then the JS roster on 4 parallel
workers (`MS_TEST_WORKERS=N` overrides) — `fast`, `slow` and `js-only`
modes run subsets. Each worker has its own fixture manuscript and user
(worker 1 = `test` / `test-manuscripts`, worker N = `testN` /
`test-manuscripts-wN`, made by `tests/provision-workers.sh`) and all share
one Chromium (`tests/pw-server.js`, joined through `tests/pw-shared.js`).

Rules that keep the suite fast, parallel and honest:

- **Classify** every new test file in `test-all.sh` (N10).
- **Never hardcode** a manuscript id, user or repo path — use
  `TEST_URL`, `TEST_MANUSCRIPT_ID`, `TEST_USERNAME` from `tests/test-utils.js`.
- **Never sleep** — wait on a condition (`waitForPagination`,
  `waitForRepagination`, `waitForSelector`, `waitForFunction` with
  `{ polling: 100 }`). `test-all.sh` fails on a new `waitForTimeout(≥1000)`;
  the grandfathered files are in `tests/.sleep-allowlist` (shrink it, never
  grow it).
- **Take a tab's frame from its iframe** (`tabFrame`, `activeBoardFrame`),
  never `page.frames().find(url)` — the frame may not have navigated yet.
- **Select pad text with `selectPadText`** — ProseMirror applies keyboard
  selections asynchronously.
- **Own your data.** `cleanupTestNotes()` is the fast wipe of the worker's
  layers; `resetTestManuscript()` re-migrates the fixture (the runner does it
  once per worker). Delete suggestions you made first (N11).
- **Inject failures, don't wait for them.** A failure-path test makes the
  server fail on purpose — `page.route` to fail a request, or a temporary
  trigger scoped to the test's own ids and dropped in `finally`.

Helpers in `tests/test-utils.js`: `loginAsTestUser` (API login; the form
is covered once via `loginViaForm`), `seedNote`, `psql`,
`waitForPagination`, `suggestEditor`, `selectPadText`, `tabFrame`.

When a test fails: if the code broke, fix the code; if the intended
behaviour changed, change the test in the same commit and say so; if the
test is obsolete, **ask the owner before deleting it**.

## Schema changes

`liquibase/changelog/001-initial-schema.xml` is frozen. Every change is a
new changeset (H1):

1. `liquibase/changelog/NNN-description.xml` (next free `NNN`), included
   from `db.changelog-master.xml`.
2. Apply it locally (`make db-reset && make db-migrate`) and add tests for
   it.
3. A change that rewrites data is rehearsed on a full copy of prod first.
4. **Expand, deploy, contract.** A changeset applies to the live database
   while the old server is still serving, and a failed deploy restores the
   old server on the NEW schema. So a changeset only adds (tables, nullable
   or defaulted columns, backfills) and the code that needs it ships with
   it; dropping or renaming what the old code reads waits for a later
   deploy, once nothing reads it (054–057 did it this way).

## Vendored code

Never edited here (H4) — change it upstream and re-vendor with the script,
which writes the provenance stamp next to the files.

| Files | Upstream | Script |
|-------|----------|--------|
| `internal/segman/segman.go` | github.com/slackwing/segman (tag pinned) | `scripts/vendor-segman.sh --ref=vX.Y.Z` |
| `web/js/rainbow-slice.js`, `web/vendor/tuft/` | github.com/slackwing/tuft | `scripts/vendor-tuft.sh` |
| `web/js/vendor/paged.polyfill.js`, `smartquotes.min.js` | npm (pinned) | `scripts/vendor-cdn.sh` |

Segmentation happens on the server only (M3). The vendored segman's
`Version` is stamped on every migration row, so re-vendoring a new tag
re-segments manuscripts at the next boot. Tagging segman does nothing here
until it is re-vendored — `internal/segman/vendor_test.go` fails when the
stamp and the code disagree, or when a newer tag exists in `~/src/segman`.

## `install.sh`

Bump `SCRIPT_VERSION` on every change (N3).

## Names

A **sketch** (table `sketch`, once "snippet") groups lettered
**variations** (table `variation`, once "sketch"). Legacy spellings kept on
purpose because stored data uses them: the `&snippet#…` command, the
`"snippet"` ProseMirror node in pad docs, the `sn-` CSS prefix, old test
file names. A **note** is never an "annotation" in new code.
