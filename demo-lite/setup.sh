#!/usr/bin/env bash
# FireDrill — provision the target system (opentelemetry-demo) and point its
# collector at SigNoz Cloud. Idempotent; safe to re-run.
#
# Usage:  bash demo-lite/setup.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEMO_DIR="$REPO_ROOT/demo"
DEMO_REF="${DEMO_REF:-main}"

# Which prebuilt image tag to use. Two things depend on this:
#
# 1. Using ANY tag (vs none) is what makes compose DOWNLOAD the demo rather
#    than COMPILE it: every service declares both `image:` and `build:`, and
#    `docker compose up` builds from source whenever the image isn't local.
#    Building pulls Gradle/Go/npm toolchains for a dozen languages and dies on
#    any upstream hiccup (a Gradle CDN 302, in our case).
#
# 2. The tag MUST correspond to DEMO_REF above. Service images bake in their
#    config — frontend-proxy's Envoy template is inside the image, not mounted
#    — so an image built from a different commit than the checked-out repo will
#    reference env vars the repo no longer defines. Pinning images to 2.2.0
#    against a `main` checkout renders an Envoy cluster with an empty address
#    ("value length must be at least 1 characters") and frontend-proxy
#    crash-loops, taking load-generator and all traffic with it.
#
# So: `main` + `latest` are consistent. To pin for reproducibility later, move
# BOTH together (DEMO_REF=v1.2.1 with DEMO_IMAGE_VERSION=1.2.1), or record
# image digests — never pin one side alone.
DEMO_IMAGE_VERSION="${DEMO_IMAGE_VERSION:-latest}"

if [ ! -d "$DEMO_DIR/.git" ]; then
  echo "==> Cloning opentelemetry-demo ($DEMO_REF) into ./demo"
  git clone --depth 1 --branch "$DEMO_REF" \
    https://github.com/open-telemetry/opentelemetry-demo.git "$DEMO_DIR"
else
  echo "==> ./demo already present, reusing it"
fi

echo "==> Installing FireDrill collector extras"
cp "$REPO_ROOT/demo-lite/otelcol-config-extras.yml" \
   "$DEMO_DIR/src/otel-collector/otelcol-config-extras.yml"
cp "$REPO_ROOT/demo-lite/compose.override.yaml" \
   "$DEMO_DIR/compose.override.yaml"

KEY="$(tr -d '\r' < "$REPO_ROOT/.env" | grep '^SIGNOZ_INGESTION_KEY=' | cut -d= -f2- || true)"
if [ -z "$KEY" ]; then
  echo "!! SIGNOZ_INGESTION_KEY is empty in $REPO_ROOT/.env — set it first." >&2
  exit 1
fi

# Resolve the SigNoz ingest host to its IPv4 address so compose.override.yaml
# can pin it via extra_hosts. Without this, Docker Desktop on WSL2 hands the
# collector a NAT64 IPv6 (64:ff9b::/96) that the bridge can't route, and
# telemetry silently never leaves the collector. The host is the single source
# of truth in otelcol-config-extras.yml, so read it back from there.
INGEST_HOST="$(grep -oE 'ingest\.[a-z0-9]+\.signoz\.cloud' \
  "$REPO_ROOT/demo-lite/otelcol-config-extras.yml" | head -1)"
if [ -z "$INGEST_HOST" ]; then
  echo "!! Could not find the ingest host in otelcol-config-extras.yml." >&2
  exit 1
fi

resolve_ipv4() {
  # gethostbyname returns the A record only (never IPv6); falls back to a
  # busybox container if no python is on PATH.
  python  -c "import socket;print(socket.gethostbyname('$1'))" 2>/dev/null && return
  python3 -c "import socket;print(socket.gethostbyname('$1'))" 2>/dev/null && return
  docker run --rm busybox nslookup "$1" 2>/dev/null \
    | awk '/^Address/ && $NF ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ {print $NF; exit}'
}
INGEST_IP="$(resolve_ipv4 "$INGEST_HOST" | tr -d '\r')"
if [ -z "$INGEST_IP" ]; then
  echo "!! Could not resolve an IPv4 for $INGEST_HOST." >&2
  exit 1
fi
echo "==> Resolved $INGEST_HOST -> $INGEST_IP (pinning to IPv4 for the collector)"

# Append to the demo's .env, NOT .env.override. Compose only auto-loads `.env`;
# `.env.override` is read solely by the demo's Makefile, which passes
# `--env-file .env --env-file .env.override` explicitly. Writing the key to
# .env.override would leave a plain `docker compose up` with an unresolved
# variable and a collector that can't authenticate.
# Later duplicate keys win, so appending safely overrides upstream defaults.
MARKER="# --- FireDrill (managed by demo-lite/setup.sh) ---"
if grep -q "^$MARKER$" "$DEMO_DIR/.env" 2>/dev/null; then
  sed -i.bak "/^$MARKER$/,\$d" "$DEMO_DIR/.env" && rm -f "$DEMO_DIR/.env.bak"
fi
{
  echo "$MARKER"
  echo "SIGNOZ_INGESTION_KEY=$KEY"
  echo "DEMO_VERSION=$DEMO_IMAGE_VERSION"
  echo "SIGNOZ_INGEST_HOST=$INGEST_HOST"
  echo "SIGNOZ_INGEST_IP=$INGEST_IP"
} >> "$DEMO_DIR/.env"

echo "==> Wrote ingest key, image version, and ingest IPv4 pin to demo/.env"

cat <<'EOF'

==> Done. Bring the target system up WITHOUT building:

      cd demo
      docker compose pull          # fetch prebuilt images from ghcr.io
      docker compose up -d --no-build

  --no-build is the important flag. Without it, compose falls back to building
  any image it can't find locally, which is what caused the Gradle failure.

  Do NOT add `-f compose.observability.yaml`. That starts the demo's own
  Jaeger + Prometheus + Grafana + OpenSearch stack — the heaviest part of the
  demo, and redundant when SigNoz Cloud is our backend. Skipping it is what
  makes this deployment "lite".

  Verify telemetry is leaving the collector:
      docker compose logs -f otel-collector
EOF
