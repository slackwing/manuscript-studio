# Development Guide

## Prerequisites

- Go 1.23+
- Docker (for Postgres in dev, full container build for prod-fidelity testing)
- Node + Playwright (for the test suite — `npm install` in repo root)
- `psql` (for the test helpers and `debug/connect_db.sh`)

## Two dev modes

Both live in the `Makefile`.

**Fast iteration** — native Go server, Postgres in Docker:
```bash
make dev          # terminal 1 — Postgres up, native binary up
make test         # terminal 2 — the full suite (Go + Playwright)
```

**Production-fidelity** — exercises the full install path (Docker image build + container):
```bash
make dev-install
make test-install
```

## Defaults

- Dev config: `~/.config/manuscript-studio-dev/`
- Dev DB: `localhost:5433` (deliberately non-default to coexist with prod Postgres)
- Dev server: `http://127.0.0.1:5001/`
- Admin user: `admin` / `admin`
- Test user: `test` / `test`
- Test manuscript: `test-manuscripts` (each parallel test worker gets its own — `docs/CONTRIBUTING.md`)

`config.dev.yaml` is committed and works out of the box. Its weak credentials are intentional and would be rejected by `Validate()` if you ever pointed it at `env: production`.

## TLS in production

The server speaks plain HTTP and expects to be terminated by a reverse proxy (Apache/Nginx). It sets `Strict-Transport-Security` only when `server.env == "production"`. In dev mode session cookies are sent without `Secure` so localhost works without HTTPS — production sets `Secure`.

## Useful commands

```bash
docker logs -f manuscript-studio-dev-server   # tail server logs
debug/connect_db.sh                           # psql into the dev DB
debug/nuke_database.sh                        # wipe + recreate the dev DB schema
curl http://127.0.0.1:5001/livez              # liveness probe
curl http://127.0.0.1:5001/readyz             # readiness probe (checks DB + repos)
```

## One-off CLI tools

### Retired backfills

The one-shot tools `backfill-prev-sentence` and `backfill-raw-text` ran during the deploys that landed schemas 005 and 006/007; they are deleted (git history has them).

Schema changes, tests and vendoring: [CONTRIBUTING.md](CONTRIBUTING.md).
