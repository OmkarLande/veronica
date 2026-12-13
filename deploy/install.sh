#!/usr/bin/env bash
# Veronica installer. Run on the VPS from the repo root:  sudo ./deploy/install.sh
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n\033[1;31m▶\033[0m %s\n' "$*"; }

if ! command -v docker >/dev/null 2>&1; then
  say "Installing Docker"
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null

say "Preparing /opt/veronica/data"
mkdir -p /opt/veronica/data
chmod 700 /opt/veronica/data

if [ ! -f .env ]; then
  say "Creating deploy/.env"
  cp .env.example .env
  key=$(openssl rand -hex 32)
  sed -i "s/^VERONICA_SECRET_KEY=.*/VERONICA_SECRET_KEY=${key}/" .env
  read -rp "Admin username [admin]: " user; user=${user:-admin}
  sed -i "s/^VERONICA_ADMIN_USER=.*/VERONICA_ADMIN_USER=${user}/" .env
  read -rp "Dashboard domain (empty = SSH tunnel only): " domain
  sed -i "s/^VERONICA_DOMAIN=.*/VERONICA_DOMAIN=${domain}/" .env
  read -rp "Webhook/MCP domain (empty = none): " hooks
  sed -i "s/^VERONICA_HOOKS_DOMAIN=.*/VERONICA_HOOKS_DOMAIN=${hooks}/" .env
  chmod 600 .env
fi

say "Getting the Veronica image"
docker compose pull veronica || docker compose build veronica
image=$(docker compose config --images | grep -m1 veronica)

if ! grep -q '^VERONICA_ADMIN_PASSWORD_HASH=.' .env; then
  echo "Choose an admin password (12+ characters):"
  hash=$(docker run --rm -i "$image" hash-password)
  # hash contains $ and / — use a different sed delimiter and escape &
  esc_hash=$(printf '%s' "$hash" | sed 's/[&|]/\\&/g')
  sed -i "s|^VERONICA_ADMIN_PASSWORD_HASH=.*|VERONICA_ADMIN_PASSWORD_HASH='${esc_hash}'|" .env
  read -rp "Let's Encrypt email: " email
  sed -i "s/^VERONICA_ACME_EMAIL=.*/VERONICA_ACME_EMAIL=${email}/" .env
  echo "Back up the VERONICA_SECRET_KEY in deploy/.env somewhere safe."
fi

say "Starting Veronica"
docker compose up -d

say "Done"
grep -E '^VERONICA_(DOMAIN|HOOKS_DOMAIN)=' .env || true
echo "Dashboard: https://\$VERONICA_DOMAIN (or ssh -L 7070:localhost:7070 this-vps → http://localhost:7070)"
echo "Logs:      docker compose -f $(pwd)/docker-compose.yml logs -f veronica"
