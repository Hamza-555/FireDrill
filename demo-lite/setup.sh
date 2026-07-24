#!/usr/bin/env bash
# FireDrill — provision the target system (opentelemetry-demo) and point its
# collector at the SELF-HOSTED SigNoz installed by Foundry. Idempotent; safe to
# re-run.
#
# Usage:  bash demo-lite/setup.sh
#
# The demo's collector ships OTLP to the host's SigNoz ingester on
# host.docker.internal:4317 (see compose.override.yaml + otelcol-config-extras.yml).
# Self-hosted needs no ingestion key and no IPv4 NAT64 pin — the host-gateway
# mapping in the override resolves host.docker.internal from inside the demo net.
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

# Where the demo collector ships telemetry. Self-hosted default reaches the
# host's SigNoz ingester; override to a Cloud ingest host:443 if ever needed.
SIGNOZ_OTLP_ENDPOINT="${SIGNOZ_OTLP_ENDPOINT:-host.docker.internal:4317}"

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

# Append our managed vars to the demo's .env. Compose only auto-loads `.env`
# (not `.env.override`, which the demo's Makefile passes explicitly). Later
# duplicate keys win, so appending safely overrides upstream defaults. Remove
# any prior FireDrill block first (everything from the first marker to EOF) so
# re-runs stay clean. Use awk with a \r?$ anchor rather than `sed /^marker$/`:
# git-bash on Windows writes CRLF, and the trailing \r makes `$` never match,
# which silently accumulates duplicate blocks.
MARKER="# --- FireDrill (managed by demo-lite/setup.sh) ---"
if [ -f "$DEMO_DIR/.env" ]; then
  awk '/^# --- FireDrill \(managed by demo-lite\/setup\.sh\) ---\r?$/{exit} {print}' \
    "$DEMO_DIR/.env" > "$DEMO_DIR/.env.tmp" && mv "$DEMO_DIR/.env.tmp" "$DEMO_DIR/.env"
fi
{
  echo "$MARKER"
  echo "DEMO_VERSION=$DEMO_IMAGE_VERSION"
  echo "SIGNOZ_OTLP_ENDPOINT=$SIGNOZ_OTLP_ENDPOINT"
} >> "$DEMO_DIR/.env"

# SigNoz owns host :8080 on self-hosted, so move the demo storefront to :8081
# (http://localhost:8081). This MUST be an in-place edit of the upstream
# definition, not an append: .env interpolation is positional, and the demo
# derives FRONTEND_PROXY_ADDR=frontend-proxy:${ENVOY_PORT} and then
# K6_TARGET_URL=http://${FRONTEND_PROXY_ADDR} from it. Appending
# ENVOY_PORT=8081 at EOF moves only the listener — every client keeps dialing
# 8080, which takes the whole storefront down (load-generator gets connection
# refused, so checkout/cart/payment/currency emit no telemetry at all and
# recon finds a fraction of the system). Idempotent: re-runs match nothing.
sed -i 's/^ENVOY_PORT=8080/ENVOY_PORT=8081/' "$DEMO_DIR/.env"

echo "==> Wrote image version + OTLP endpoint ($SIGNOZ_OTLP_ENDPOINT) + ENVOY_PORT=8081 to demo/.env"

cat <<'EOF'

==> Done. Bring the target system up WITHOUT building:

      cd demo
      docker compose pull          # fetch prebuilt images from ghcr.io
      docker compose up -d --no-build

  --no-build is the important flag. Without it, compose falls back to building
  any image it can't find locally, which is what caused the Gradle failure.

  Do NOT add `-f compose.observability.yaml`. That starts the demo's own
  Jaeger + Prometheus + Grafana + OpenSearch stack — the heaviest part of the
  demo, and redundant when SigNoz is our backend. Skipping it is what makes
  this deployment "lite".

  Verify telemetry is leaving the collector for host.docker.internal:4317:
      docker compose logs -f otel-collector

  Then in SigNoz (http://localhost:8080) the demo services should appear under
  Services within a minute or two.
EOF
