<p align="center"><img src="web/static/logo.svg" width="96" alt="Veronica"></p>
<h1 align="center">VERONICA</h1>
<p align="center"><b>Drop in. Suit up. Ship.</b><br>A self-hosted control panel that deploys your apps, services and databases onto your own servers.</p>

<p align="center">
  <a href="https://veronica.ogom.in">Website</a> ·
  <a href="#quick-start-fresh-vps">Quick start</a> ·
  <a href="https://github.com/OmkarLande/veronica/pkgs/container/veronica">GHCR</a> ·
  <a href="https://hub.docker.com/r/creativeog/veronica">Docker Hub</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>
<p align="center">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-c8102e">
  <img alt="Go" src="https://img.shields.io/badge/go-stdlib%20only-6fe7ff">
  <img alt="Docker" src="https://img.shields.io/docker/pulls/creativeog/veronica?color=f2b134">
</p>

<p align="center">
  <img src="web/static/screenshots/overview-dark.webp" alt="Veronica dashboard" width="860">
</p>

---

Veronica is one Go binary with an embedded dashboard, a small alternative to Jenkins + Coolify for a VPS or two. Point it at a GitHub repo and it **tests → builds → deploys → routes** your app with automatic HTTPS. It also launches databases and tools in one click, backs them up to S3, and lets AI agents drive all of it over MCP.

## Features

| | |
| --- | --- |
| **CI/CD** | GitHub webhook (HMAC-verified) or "Deploy now" → clone → tests in a throwaway container → `docker build` → new container → switch traffic → remove old one |
| **Pipelines as code** | `veronica.yml` with custom stages, numbered builds, a Stage View and per-stage logs |
| **Crash protection + rollback** | If the new container dies, the old one keeps serving. One click back to a previous image or commit |
| **Multi-server** | Manage other machines over SSH (pinned host keys); deploy `git pull + docker compose` projects there |
| **One-click services** | PostgreSQL, MySQL, Redis, MongoDB, ClickHouse, Qdrant, MinIO, n8n, Grafana, Metabase, Uptime Kuma, Gatus, Beszel, ntfy, Mailpit, PocketBase, code-server, and more |
| **Domains + HTTPS** | Caddy, configured through its admin API. Certificates are automatic |
| **SQL workbench** | Postgres/MySQL schema browser and query editor, read-only by default |
| **Backups** | Manual and scheduled dumps, gzip, upload to any S3-compatible bucket, retention |
| **Storage browser** | Browse, edit, upload and share files in S3-compatible buckets |
| **Health + alerts** | Probes projects, servers and databases; alerts to Discord, Telegram, email or a webhook |
| **Vercel / Render** | See and control deployments, and migrate a Vercel project onto your VPS |
| **MCP server** | `/mcp` with OAuth 2.1 so Claude and other agents can deploy, read logs and query databases |
| **Audit log** | Every action, user and IP |

## Quick start (fresh VPS)

Requirements: a Linux server with ports 80/443 free. Docker is installed for you if missing.

```bash
git clone https://github.com/OmkarLande/veronica.git /opt/veronica/src
cd /opt/veronica/src
sudo ./deploy/install.sh
```

The installer creates `deploy/.env`, generates `VERONICA_SECRET_KEY`, asks for your username, password, domains and Let's Encrypt email, pulls the image and starts the stack.

- **With domains:** point both DNS records at the server first, then open `https://<VERONICA_DOMAIN>`.
- **Without a domain:** `ssh -L 7070:localhost:7070 your-server` and open http://localhost:7070.

> Back up `VERONICA_SECRET_KEY`. Without it, stored tokens and env vars can't be decrypted.

### Docker images

```
ghcr.io/omkarlande/veronica:<version>
docker.io/creativeog/veronica:<version>
```

Both are multi-arch (`linux/amd64`, `linux/arm64`). Set `VERONICA_IMAGE` in `deploy/.env` to pin a version.

### Update

```bash
cd /opt/veronica/src/deploy
git pull && docker compose pull && docker compose up -d
```

To build from source instead of pulling: `docker compose up -d --build`.

### Configuration

All settings live in `deploy/.env` (see [`deploy/.env.example`](deploy/.env.example)):

| Variable | Purpose |
| --- | --- |
| `VERONICA_ADMIN_USER` / `VERONICA_ADMIN_PASSWORD_HASH` | Login. Hash with `docker run --rm -i ghcr.io/omkarlande/veronica hash-password` |
| `VERONICA_SECRET_KEY` | Session signing + secret encryption (`openssl rand -hex 32`) |
| `VERONICA_DOMAIN` | Dashboard domain (empty = localhost/SSH tunnel only) |
| `VERONICA_HOOKS_DOMAIN` | Public domain that only serves webhooks, `/mcp` and OAuth |
| `VERONICA_ACME_EMAIL` | Let's Encrypt contact |
| `VERONICA_IMAGE` | Image to run (default `ghcr.io/omkarlande/veronica:latest`) |
| `VERONICA_MAX_BUILDS` | How many builds may run at once (default 2). Builds of the same project always run one after another |
| `TZ` | Timezone for backup schedules (default UTC) |

Everything else (S3, Vercel, Render, GitHub token, notification channels, servers) is set in the dashboard under **Settings**. A project can have its own notification channels, added on its page: its alerts then go only to those, not the global ones. It can also switch events on or off and set its own message template; anything it leaves on default follows Settings.

### Two-factor login

After the first sign-in Veronica asks you to scan a QR code with an authenticator app and to save ten recovery codes. From then on signing in, and connecting Claude, needs the password and a code. Connections you made earlier keep working.

Lost the phone and the recovery codes? On the server, run:

```bash
cd /opt/veronica/src/deploy
docker compose exec veronica veronica reset-2fa
```

This signs out every session and lets you set it up again with the password.

## Architecture

```
                 :80/:443
 Internet ──────► Caddy ──────────────► your apps / services        (network: veronica)
                    │  ▲
     admin API      │  │ dashboard
  172.30.250.2:2019 ▼  │
               ┌──────────┐  DOCKER_HOST   ┌────────────────────┐
               │ Veronica │ ─────────────► │ docker-socket-proxy│──► /var/run/docker.sock (ro)
               └──────────┘                └────────────────────┘
                         (network: veronica_ctl, never attached to apps)
```

## Security model

- **Login:** single admin, PBKDF2-SHA256 password hash (600k iterations), signed `HttpOnly` + `SameSite=Strict` session cookie, lockout after 5 failed attempts per 15 min, and a custom-header CSRF check on every write.
- **Secrets at rest:** git tokens, webhook secrets, env vars and account credentials are encrypted with AES-256-GCM, keyed from `VERONICA_SECRET_KEY`.
- **Docker access:** through `docker-socket-proxy`, which blocks exec, swarm, secrets, plugins and system endpoints. Be honest with yourself here: anything that can create containers can effectively get root on the host. The real protection is keeping the dashboard private.
- **Control plane isolation:** the Caddy admin API and the socket proxy live on `veronica_ctl`. App containers are never attached to it.
- **Two domains:** the hooks domain proxies only `/hooks/*`, `/mcp`, `/healthz` and OAuth endpoints and returns 404 for everything else, so you can lock the dashboard behind Tailscale or an IP allowlist without breaking auto-deploys.
- **Content-Security-Policy:** strict (`script-src 'self'`), no inline scripts.

Found a vulnerability? Please open a private security advisory on GitHub instead of a public issue.

## Deploying a project

1. **Projects → New project.** Repo URL, branch, the port your app listens on, a domain, and optionally a test image and command (e.g. `golang:1.24` + `go test ./...`).
2. For a private repo, add a fine-grained GitHub token with read-only **Contents** access (per project, or globally in Settings).
3. **Webhook** → paste the URL and secret into the repo's *Settings → Webhooks* (content type `application/json`, push events). A redelivery within 24 hours returns the first deployment instead of building again. API clients get the same for deploys and rollbacks by sending an `Idempotency-Key` header.
4. Push to the branch and watch the live log.

The repo needs a `Dockerfile`, or pick a preset (`nextjs`, `static`, `node`) and Veronica writes one. Veronica passes `PORT=<port>`. Apps reach services by container name on the `veronica` network, e.g. `postgres://app:PASS@vero-svc-pg:5432/app`.

Each deploy starts a fresh container, so files an app writes are lost. To keep a folder, set **Folder to keep across deploys** to its path in the container, e.g. `/data`. It becomes a Docker volume, `vero-<name>-<id>-data`, shared with `on: app` stages. During a deploy the old and the new container use it at the same time for a few seconds, so don't keep a database there that only one process may open (SQLite is fine unless it holds an exclusive lock). If the app doesn't run as root, create the folder in the Dockerfile and `chown` it to that user. The volume stays on its server: deleting the project doesn't remove it, and moving the project to another server starts with an empty one.

**Locked-down container** (under *Build, tests and health check*) runs the app and its `on: app` stages with a read-only file system, except the kept folder and a 16 MB `/tmp`. They also get no Linux capabilities, can't gain new privileges, and are limited to 512 MB of memory and 15 MB of logs. An app that starts as root to change file owners or to open a port below 1024 won't work this way.

## Pipeline as code (`veronica.yml`)

Put `veronica.yml` (or `.yaml` / `.json`) at the repo root. Without it, Veronica runs `Checkout → Test (if set) → Build → Deploy → Health`.

```yaml
env: { NODE_ENV: production }        # extra env for stages (and compose interpolation)
secrets: [NPM_TOKEN]                   # project env vars passed to veronica/test stages, masked in logs
test: { image: node:22, command: npm test }
dockerfile: Dockerfile
port: 3000
stages:
  - name: Lint                         # on: veronica (default) = throwaway container, repo at /src
    image: node:22
    run: npm ci && npm run lint
    timeout: 5m
  - test                               # built-in
  - build                              # built-in
  - name: Migrate
    on: app                            # one-off container of the NEW image
    run: npm run migrate
  - deploy                             # built-in: Deploy + Health
  - name: Smoke test
    image: curlimages/curl
    run: curl -fsS https://api.example.com/health
```

- Leave `deploy` (and `build`) out for a CI-only pipeline, e.g. a library that tests and publishes itself: the run is `Checkout` plus your stages, with no image, container or health check. The project needs no Dockerfile, port or domain.

```yaml
secrets: [NPM_TOKEN]
test: { image: node:22, command: npm ci && npm test }
stages:
  - test
  - name: Publish
    image: node:22
    run: npm config set //registry.npmjs.org/:_authToken "$NPM_TOKEN" && npm publish
```

- `secrets` only passes the listed names. Anyone who can push to the branch can read them from a stage, so use narrowly scoped tokens.
- `on: server` runs a host shell in the app directory (compose projects only) and must be enabled per project ("Allow host steps").
- Compose deploys restore the previous commit automatically if anything fails after Checkout.
- **Build with parameters:** branch, exact commit and extra env, from the dashboard or MCP `deploy_project`.

## Connect an AI agent (MCP)

Add `https://<VERONICA_HOOKS_DOMAIN>/mcp` as a custom connector in Claude (or any MCP client with OAuth). You sign in on the dashboard and choose read-only or read + changes. Every tool call is audited under your name and the client you used.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for dev setup, project rules and a code map.

## License

[MIT](LICENSE). Veronica is an independent project and is not affiliated with any film studio or comic publisher.
