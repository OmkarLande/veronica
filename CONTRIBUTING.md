# Contributing to Veronica

Thanks for helping. Issues and pull requests are welcome; for anything large, open an issue first so we can agree on the approach.

## Dev setup

```bash
# UI (React + Vite) → web/static, which the Go binary embeds
cd web/ui && npm ci && npm run build && cd ../..

go run ./cmd/veronica gen-key            # → VERONICA_SECRET_KEY
go run ./cmd/veronica hash-password      # → VERONICA_ADMIN_PASSWORD_HASH
VERONICA_DATA=$PWD/data VERONICA_SECURE_COOKIE=false VERONICA_ALLOW_HTTP_REPOS=true \
VERONICA_SECRET_KEY=... VERONICA_ADMIN_PASSWORD_HASH='...' \
go run ./cmd/veronica                    # http://localhost:7070
```

For UI work, `npm run dev` in `web/ui` proxies `/api` to `:7070`.

Before opening a PR:

```bash
gofmt -w . && go vet ./... && go test ./... && go build ./...
cd web/ui && npm run typecheck
```

## Rules

- **Go standard library only.** No third-party Go modules without discussion first.
- **Strict CSP.** No inline scripts, no inline `onclick`. Scripts stay `'self'`.
- Every state-changing API call sits behind `requireAuth`, needs the `X-Veronica: 1` header, and writes to the audit log via `s.record(...)`.
- Never log or return secrets except where intended (webhook reveal, one-time service passwords). Mask git tokens in pipeline logs.
- Validate all user input that reaches docker/git args (names, branches, images, paths) with the regexes in `internal/server/server.go`. Remote shell values are validated **and** single-quoted.
- The data dir must be the same absolute path on host and container (`docker -v` uses host paths).
- The `veronica_ctl` network (172.30.250.0/24) is control plane only. Never attach app containers to it.
- Builds use the classic builder (`DOCKER_BUILDKIT=0`): buildx needs `exec`, which the socket proxy blocks on purpose. Don't enable `EXEC` on the proxy.
- New MCP tools call the internal API via `s.call(...)` so validation and audit stay shared. Write tools need scope `veronica:write`.
- **Buttons.** One primary button per screen. Up to two quiet secondary buttons next to it, the rest go in a `MoreMenu`, with the destructive one last after a separator. The same rule holds for table rows and cards.
- **Panels.** Forms with more than about four fields, logs, tables and other large data open in a `SidePanel`. Dialogs are for confirmations and short questions.
- Commit messages: short imperative subject, plus a body explaining why.

## Code map

| Path | What it does |
| --- | --- |
| `cmd/veronica` | Entrypoint: `serve`, `hash-password`, `gen-key`, `version` |
| `internal/server` | HTTP API, auth, webhooks, Caddy route assembly, MCP endpoint + tools, OAuth HTTP, storage browser, accounts, health monitor |
| `internal/pipeline` | Stage engine: queue, image/compose runners, `veronica.yml` parser (stdlib YAML subset), Dockerfile presets. New stage kinds must call `rc.begin`/`rc.end` |
| `internal/templates` | One-click services: `catalog/<id>/{meta.json,compose.yml}` (embedded) |
| `internal/caddy` | Always POSTs the full config to Caddy `/load`; must keep `admin.listen` |
| `internal/store` | Single JSON state file; secrets AES-GCM encrypted via `internal/secure` |
| `internal/dockerx` | Shells out to the docker CLI. Every call goes through `dockerx.Command/Run/Stream` so `WithHost` can target a remote server |
| `internal/servers` | Multi-server over SSH with pinned host keys and ControlMaster |
| `internal/dbx` | DB queries/schema via a locked-down Node agent container (`internal/dbx/agent`) |
| `internal/backups`, `internal/s3` | Scheduled dumps, gzip, S3 upload (minimal SigV4 client), retention |
| `internal/vercel`, `internal/render` | Vercel and Render REST clients |
| `internal/oauth` | OAuth 2.1 authorization server for MCP clients (DCR, PKCE S256, refresh rotation) |
| `internal/notify` | Discord, webhook, Telegram and email alerts |
| `web/ui` | Dashboard (React + TypeScript + Vite + Tailwind) |
| `web/editor` | CodeMirror build → committed `web/static/vendor/editor.js` |
| `deploy/` | Compose stack (Veronica + socket proxy + Caddy), Caddyfile, installer |

## Releasing (maintainers)

```bash
docker login ghcr.io && docker login
./scripts/release.sh 0.6.0     # multi-arch build, pushes :0.6.0 and :latest to GHCR + Docker Hub
```
