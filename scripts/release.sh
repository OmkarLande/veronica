#!/usr/bin/env bash
# Build the multi-arch image and push it to GHCR and Docker Hub.
#   docker login ghcr.io -u <github-user>   (token with write:packages)
#   docker login -u <dockerhub-user>
#   ./scripts/release.sh 0.6.0
# Override targets with GHCR_IMAGE / DOCKERHUB_IMAGE (empty skips that registry).
set -euo pipefail
cd "$(dirname "$0")/.."

version=${1:?usage: scripts/release.sh <version, e.g. 0.6.0>}
ghcr=${GHCR_IMAGE-ghcr.io/omkarlande/veronica}
hub=${DOCKERHUB_IMAGE-creativeog/veronica}

tags=()
for img in $ghcr $hub; do tags+=(-t "$img:$version" -t "$img:latest"); done
[ ${#tags[@]} -gt 0 ] || { echo "no registry set" >&2; exit 1; }

docker buildx inspect veronica-release >/dev/null 2>&1 || docker buildx create --name veronica-release >/dev/null
docker buildx build --builder veronica-release \
  --platform linux/amd64,linux/arm64 \
  --build-arg VERSION="$version" \
  --label org.opencontainers.image.source=https://github.com/OmkarLande/veronica \
  --label org.opencontainers.image.licenses=MIT \
  "${tags[@]}" --push .
