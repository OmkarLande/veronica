# ---- ui ----
# Builds web/ui (React + Vite) into web/static, which the Go binary embeds.
# The ui and build stages run on the build machine's own arch (no emulation);
# Go cross-compiles for the target, so only the runtime stage is per-arch.
FROM --platform=$BUILDPLATFORM node:22-alpine AS ui
WORKDIR /src/web/ui
COPY web/ui/package.json web/ui/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ui/ ./
COPY web/static/ ../static/
RUN npm run build

# ---- build ----
FROM --platform=$BUILDPLATFORM golang:1.24-alpine AS build
ARG TARGETOS TARGETARCH
WORKDIR /src
COPY go.mod ./
COPY . .
COPY --from=ui /src/web/static ./web/static
ARG VERSION=dev
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" -o /out/veronica ./cmd/veronica

# ---- runtime ----
# docker:cli ships the docker CLI with the compose and buildx plugins.
FROM docker:29-cli
RUN apk add --no-cache git ca-certificates tzdata openssh-client tini \
 && mkdir -p /root/.ssh && chmod 700 /root/.ssh \
 && ln -sf /opt/veronica/data/ssh/config /root/.ssh/config
# ^ the docker CLI's own `ssh` calls (DOCKER_HOST=ssh://vero-<id>) read this
#   config, which Veronica writes with pinned host keys for each server.
COPY --from=build /out/veronica /usr/local/bin/veronica
ENV VERONICA_ADDR=:7070
EXPOSE 7070
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:7070/healthz || exit 1
# tini as PID 1 reaps orphans: ssh ControlMaster processes daemonize, get re-parented
# to PID 1 and, with Veronica there, piled up as zombies until the container hit pids.max.
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/veronica"]
CMD ["serve"]
