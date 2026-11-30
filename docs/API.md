# API

Every endpoint is under `/api` (`<base_path>/api` when `server.base_path` is
set). The list of routes — each with the policy that guards it — is one
table, [`api/routes.go`](../api/routes.go); the router is built from it and
`api/routes_test.go` holds every route to its declared policy, so the table
is always the truth. This page is the shape around it.

## Who may call what

| Policy in the table | Caller |
|---------------------|--------|
| `public()` | anyone (login, sign-up) |
| `session(checks)` | a logged-in user; the handler scopes data to them and `checks` names anything further it verifies |
| `siteAdmin()` | a session whose user is a site admin (`user.site_admin`, changeset 063) — administering a manuscript is not enough |
| `need(action, from)` | a session holding `action` (`internal/perm/roles.json`) on the manuscript reached through `from` (the query, a migration, a sentence, …) — checked before the handler runs |
| `system()` | `Authorization: Bearer <system token>` (the admin API; rate-limited per token) |
| `webhook()` | GitHub, by its signature |
| `apiToken(scope)` | a personal API token (`mst_…`) with that scope, on `/api/v1` |

A session is the `session_token` cookie from `POST /api/login`. Every
state-changing request with a session also sends `X-CSRF-Token` (the token
`/api/login` and `/api/session` return). A manuscript the caller holds no
role on answers **404**, never a hint that it exists (M6).

## Requests and responses

Bodies are JSON both ways. A success is `200` with a JSON body (or `204`,
or `201` for a creation).

Every error is JSON in one shape (`internal/httperr`):

```json
{ "error": "This sentence is gone from the updated manuscript — please refresh.",
  "code": "stale", "latest_id": 412, "sentence_id": "…" }
```

`error` is words a person can read; `code`, when present, is what a client
branches on, and the code documents any extra fields. The codes in use:

| Code | Status | Meaning |
|------|--------|---------|
| `stale` | 409 | the write targets a migration that is no longer the latest (`latest_id`, `requested_id` or `sentence_id` say which) |
| `changed` | 409 | a pad was saved elsewhere since this editor loaded it (`revision` is the current one) |
| `unsupported-layout` | 409 | a sketch region the server's planner does not place; the client plans it |

A `500` carries a generic message; its cause is in the server log with the
request id.

In the browser every call goes through `WriteSysHttp` (`web/js/auth.js`),
which sends the credentials and the CSRF header and turns an error into an
`ApiError` (`.status`, `.data`, `.message` = the body's `error`). A `401`
anywhere raises the in-place re-login (`web/js/session-guard.js`).
