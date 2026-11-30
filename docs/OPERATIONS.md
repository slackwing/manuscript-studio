# Operations

Production serves **https://andrewcheong.com/manuscripts/** — one Go binary
in a container on the VM, behind Apache, with Postgres outside the
container (Cloud SQL). Health: `/manuscripts/livez` (process up),
`/manuscripts/readyz` (database and repos reachable).

## Deploying

`./remote-deploy.sh` from the repo root, after the change is on `main`. It
SSHes to a key that the VM restricts (`command="…"`) to the install
one-liner — no shell, nothing else. The container is rebuilt from scratch,
so it takes several minutes; let it finish.

Then verify, every time:

1. `curl -s https://andrewcheong.com/manuscripts/readyz` →
   `{"status":"healthy",…}`.
2. The VM's checkout is your commit (see the owner's machine notes for the
   read-only shell).
3. For a change a test can't see from outside (layout, a prod-only path),
   check it in the browser on the owner's real content — ask the owner for a
   session; never echo it back.

A deploy restarts the server: `Server.Shutdown` lets migrations in flight
finish (or cancels them at its deadline; the next boot marks any it could
not record as `error`), and `Server.Start` recovers interrupted migrations
before serving, then runs the boot tasks in the background
(`api/startup.go`).

## Schema changes on prod

Liquibase runs as part of the install, so a new changeset applies on
deploy. One that rewrites data is rehearsed first on a full copy of prod
(the data, not a dump of the schema).

Before applying any pending changeset, the install snapshots the whole
database (`debug/snapshot_db.sh`: every table as gzipped CSV, one
consistent transaction) to `~/backups/ms-db-<stamp>/` on the VM, keeping
the newest five; if the snapshot fails, nothing is applied. Changesets have
no rollbacks — the snapshot is the way back: load it into a schema at the
snapshot's changeset level (its `databasechangelog`), triggers off, then
reset the sequences. It holds sessions and the owner's text: it stays on
the VM.

**Dropping or renaming a column takes two deploys.** Liquibase applies
while the OLD server is still running (it keeps serving until the new one
is healthy), so a changeset must never remove something the old code
reads. Deploy 1: the code stops reading and writing it (a NOT NULL column
gets its constraint dropped first). Deploy 2: the changeset drops it.
065 → 066, 068 and 069 → 070 (2026-11-30) are the pattern.

## Releases

The release notes live at `/release-notes` (`web/release-notes.html`, a
public page). Each release is a chapter; everything before 1.0 is the
0.x era. Every number on the page is computed by
`scripts/release-stats.js` into `web/release-notes/stats.json`:

    node scripts/release-stats.js --era 0.x --to fe017ea \
         --release <version> --from <previous release's last commit> \
         --release-to HEAD --db "<a command that runs psql -At on prod>" \
         [--reviews <dir of the release's review notes>]

Git gives the code numbers (own code only: vendor, fixtures and testdata
are left out); `--db` gives how the studio was used — a read-only pass,
counts and sums only, never a title, a name or a sentence (the page is
public). Leave `--db` / `--reviews` out to keep the last values. Run it as
the release's last commit. For a new release, add its chapter section
(and a Contents line) to the page and point the hero at it.

## Inspecting prod (read only)

- **Logs**: `docker logs --since 10m manuscript-studio-server` on the VM —
  JSON lines, one per request plus every 500 with its cause and request id.
- **SQL**: `debug/connect_db.sh` on the VM opens `psql` with the server's
  own credentials; use it to read. Writes go through the app or a changeset.
- **Users and access**: the admin API with the system token —
  `scripts/seed-user.sh` (a user plus a manuscript role),
  `debug/mint_invite.sh` (a sign-up invite). The VM's config holds the
  token and the database password: never print them (H3).

## When something is wrong

- A migration stuck in `running`: the process died mid-run; the next boot
  marks it `error`, and the commit can be synced again.
- A note or suggestion "lost" after a migration: every migration writes in
  one transaction, so a failed one leaves everything on the last good
  migration — look for its `error` row and the logged cause.
- `docs/TROUBLESHOOTING.md` has the startup and auth errors.
