#!/usr/bin/env bash
# FireDrill — AI Red Team for your infrastructure (Agents of SigNoz hackathon)
# Creates the full monorepo skeleton. Run once, then drop CLAUDE.md in the repo root.
# Usage: bash scaffold.sh [project-name]   (default: firedrill)
set -euo pipefail

NAME="${1:-firedrill}"
mkdir -p "$NAME" && cd "$NAME"

# ── Directory tree ────────────────────────────────────────────────
mkdir -p \
  docs \
  supabase/migrations \
  packages/shared/src \
  packages/otel/src \
  packages/signoz/src \
  apps/web/src/{app,lib} \
  apps/web/src/features/{experiments,services,findings,reports,ai-spend,settings,public-report} \
  apps/agent/src/{pipeline,tools} \
  apps/runner/src/actions

# ── Root configs ──────────────────────────────────────────────────
cat > package.json << 'EOF'
{
  "name": "firedrill",
  "private": true,
  "scripts": {
    "dev": "turbo run dev",
    "build": "turbo run build",
    "typecheck": "turbo run typecheck"
  },
  "devDependencies": {
    "turbo": "^2.0.0",
    "typescript": "^5.5.0"
  },
  "packageManager": "pnpm@9.0.0"
}
EOF

cat > pnpm-workspace.yaml << 'EOF'
packages:
  - "apps/*"
  - "packages/*"
EOF

cat > turbo.json << 'EOF'
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "dev": { "cache": false, "persistent": true },
    "build": { "dependsOn": ["^build"], "outputs": ["dist/**"] },
    "typecheck": { "dependsOn": ["^build"] }
  }
}
EOF

cat > tsconfig.base.json << 'EOF'
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "types": ["node"]
  }
}
EOF

cat > .gitignore << 'EOF'
node_modules/
dist/
.env
.env.local
.turbo/
*.log
EOF

cat > .env.example << 'EOF'
# Supabase
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# Anthropic
ANTHROPIC_API_KEY=

# SigNoz (Foundry local install)
SIGNOZ_URL=http://localhost:8080
SIGNOZ_API_KEY=
SIGNOZ_MCP_URL=

# Runner
RUNNER_URL=http://localhost:4100
RUNNER_SHARED_SECRET=change-me

# Slack (notify-only webhook, optional)
SLACK_WEBHOOK_URL=
EOF

cat > casting.yaml << 'EOF'
# TODO Day 1: replace with real Foundry casting config (foundry init / signoz install).
# Hard submission requirement: commit casting.yaml + casting.yaml.lock, keep reproducible.
EOF

cat > docker-compose.yaml << 'EOF'
# TODO Day 1: opentelemetry-demo-lite services (the "target system") + runner + agent.
# Runner mounts /var/run/docker.sock to execute whitelisted chaos actions against demo containers.
services: {}
EOF

# ── Per-package package.json + tsconfig stubs ─────────────────────
pkg () {  # $1=dir  $2=name
cat > "$1/package.json" << EOF
{
  "name": "$2",
  "private": true,
  "type": "module",
  "main": "src/index.ts",
  "scripts": { "typecheck": "tsc --noEmit" }
}
EOF
cat > "$1/tsconfig.json" << 'EOF'
{ "extends": "../../tsconfig.base.json", "include": ["src"] }
EOF
}
pkg packages/shared "@firedrill/shared"
pkg packages/otel   "@firedrill/otel"
pkg packages/signoz "@firedrill/signoz"
pkg apps/agent      "@firedrill/agent"
pkg apps/runner     "@firedrill/runner"
# apps/web gets its package.json from Vite scaffold (see bottom)

# ── packages/shared — zod schemas (single source of truth) ────────
for f in experiment finding remediation scorecard telemetry index; do
  touch "packages/shared/src/$f.ts"; done
cat > packages/shared/src/index.ts << 'EOF'
// Re-export all schemas. Zod schemas here are the single source of truth
// for DB rows, API payloads, and LLM structured outputs.
export * from "./experiment";
export * from "./finding";
export * from "./remediation";
export * from "./scorecard";
export * from "./telemetry";
EOF

# ── packages/otel ─────────────────────────────────────────────────
cat > packages/otel/src/sdk.ts << 'EOF'
// initOtel(serviceName): NodeSDK bootstrap — OTLP exporter -> local SigNoz.
// Every app (agent, runner, web-ssr if any) calls this at startup.
EOF
cat > packages/otel/src/genai.ts << 'EOF'
// withLLMSpan(): wraps every Anthropic SDK call in a span with GenAI semconv:
// gen_ai.system, gen_ai.request.model, gen_ai.usage.input_tokens,
// gen_ai.usage.output_tokens, gen_ai.cost.usd (computed).
// RULE: no raw anthropic.messages.create() calls anywhere — always via this wrapper.
EOF

# ── packages/signoz — ALL SigNoz access lives here ────────────────
cat > packages/signoz/src/mcp-client.ts << 'EOF'
// MCP connection to SigNoz MCP server + typed tool wrappers for the agent.
EOF
cat > packages/signoz/src/query-builder.ts << 'EOF'
// Typed Query Builder payloads. TIMEBOX RULE (see CLAUDE.md):
// exactly THREE typed queries — one trace, one log, one metric.
// The agent composes these three; do NOT build a general query abstraction.
EOF
cat > packages/signoz/src/topology.ts << 'EOF'
// Recon: derive service dependency graph from trace data (service.name +
// parent/child span relationships). Output: nodes, edges, entry points.
EOF
cat > packages/signoz/src/alerts.ts << 'EOF'
// READ: list alert rules + firing history (did detection happen? time-to-detect).
// WRITE: create alert rules — this is the "agent fixes your observability" wow moment.
EOF
cat > packages/signoz/src/dashboards.ts << 'EOF'
// WRITE: create dashboards (per-experiment scoped, and gap-fix dashboards).
EOF
touch packages/signoz/src/index.ts

# ── apps/agent — the AI red team pipeline ─────────────────────────
cat > apps/agent/src/server.ts << 'EOF'
// HTTP server: experiment scheduler + Supabase Realtime subscription for
// approval state changes on remediations. Entry point of the agent service.
EOF
cat > apps/agent/src/pipeline/01-recon.ts << 'EOF'
// Learn topology from traces (packages/signoz/topology). Persist service map.
EOF
cat > apps/agent/src/pipeline/02-plan.ts << 'EOF'
// LLM designs chaos experiments from topology: hypothesis, target, blast
// radius, expected detection (which alert SHOULD fire). Structured output (zod).
EOF
cat > apps/agent/src/pipeline/03-execute.ts << 'EOF'
// Dispatch whitelisted chaos action to runner. Stream events to experiment timeline.
EOF
cat > apps/agent/src/pipeline/04-observe.ts << 'EOF'
// During/after injection: poll metrics/logs/alert-firing via the 3 typed queries.
// Record: impact observed? alert fired? time-to-detect? dashboards showed it?
EOF
cat > apps/agent/src/pipeline/05-audit.ts << 'EOF'
// Gap analysis -> findings: resilience_gap (system broke badly) and
// observability_gap (failure was invisible / slow to detect). LLM explains each.
EOF
cat > apps/agent/src/pipeline/06-remediate.ts << 'EOF'
// Propose fixes: create_alert / create_dashboard / config_suggestion.
// approval_state=pending -> human approves in web -> execute via signoz write APIs.
EOF
cat > apps/agent/src/report.ts << 'EOF'
// One-shot: generate shareable resilience report (markdown) from experiments+findings.
EOF
cat > apps/agent/src/cost.ts << 'EOF'
// Roll up gen_ai.* spans per experiment -> tokens + USD ("this audit cost $0.31").
EOF

# ── apps/runner — whitelisted chaos executor ──────────────────────
cat > apps/runner/src/server.ts << 'EOF'
// Authed endpoint (shared secret, agent-only). Validates action against whitelist.
EOF
for a in latency errors kill-restart cpu-stress; do
cat > "apps/runner/src/actions/$a.ts" << EOF
// Whitelisted chaos action: $a. Scoped to demo-app containers only.
EOF
done

# ── supabase migrations (numbered stubs) ──────────────────────────
for m in 0001_orgs_users_rbac 0002_services_topology 0003_experiments_timeline \
         0004_findings 0005_remediations 0006_reports_ai_spend; do
  touch "supabase/migrations/$m.sql"; done
touch supabase/seed.sql

# ── docs ──────────────────────────────────────────────────────────
touch docs/architecture.md docs/demo-script.md docs/day-plan.md

# ── web app (Vite scaffold) ───────────────────────────────────────
echo ""
echo "Skeleton created in ./$NAME"
echo ""
echo "Next steps:"
echo "  1. cp /path/to/CLAUDE.md ./$NAME/CLAUDE.md"
echo "  2. cd $NAME && git init && git add -A && git commit -m 'scaffold'"
echo "  3. pnpm create vite apps/web --template react-ts   # then add tailwind + shadcn"
echo "  4. pnpm install"
echo "  5. Install SigNoz via Foundry, replace casting.yaml with the real one"
echo "  6. Open Claude Code and start Phase 1 in CLAUDE.md"
