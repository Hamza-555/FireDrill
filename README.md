# FireDrill — an AI red team for your infrastructure

**WeMakeDevs × SigNoz "Agents of SigNoz" — Track 01: AI & Agent Observability**

Everyone builds AI that helps you *during* an incident. FireDrill attacks your
system *before* incidents surprise you: an AI agent learns your architecture from
traces, designs and runs safe chaos experiments, then **audits your observability
itself** — did an alert fire? how long did detection take? which failures were
invisible? It scores resilience and monitoring coverage, then auto-creates the
missing alerts and dashboards in SigNoz (with human approval).

> "It attacked our system 14 times last night, found two blind spots in our
> alerting, and fixed them in SigNoz itself."

## How it uses SigNoz (deeply)

- **Traces, logs, metrics** via the Query Builder v5 (`/api/v5/query_range`).
- **Dependency graph** from the service map.
- **Alerts — read + write.** The agent creates the missing alert rule.
- **Dashboards — write.** The agent stands up the dashboard that would have made
  a failure visible.
- **MCP.** The agent also consumes SigNoz's **MCP server** (deployed by Foundry)
  as an additive access path — recon cross-checks its service catalog via the
  `signoz_list_services` tool.
- **Self-observability.** Every LLM call emits OpenTelemetry **GenAI semconv**
  spans into SigNoz, so the agent's own reasoning (tokens, cost, latency) is
  observable in the same backend it audits.

## Architecture

```
Traces ─▶ 01 recon ─▶ 02 plan (LLM) ─▶ 03 execute (runner) ─▶ 04 observe
                                                                   │
     report ◀─ 06 remediate (LLM + SigNoz write) ◀─ 05 audit (LLM) ┘
```

- **Monorepo:** pnpm workspaces + Turborepo, TypeScript throughout.
- `packages/shared` — zod schemas (single source of truth).
- `packages/otel` — OTel bootstrap + GenAI semconv wrapper.
- `packages/signoz` — all SigNoz access: 3 typed queries, alerts/dashboards
  write, and the **MCP client**.
- `apps/agent` — the pipeline (01→06), report, cost.
- `apps/runner` — whitelisted chaos executor (latency, errors, kill-restart, cpu-stress).
- `apps/web` — React SaaS UI (live experiment timeline via Supabase Realtime,
  findings, approvals, AI spend, shareable reports).
- Data plane: Supabase (Postgres + RLS + Realtime).

## Setup

### 1. SigNoz — self-hosted via Foundry (required)

The project runs against a **self-hosted SigNoz** installed with **Foundry**,
which also deploys the SigNoz MCP server. See
[signoz.io/docs/install/docker](https://signoz.io/docs/install/docker/).

```bash
# Installs SigNoz + the MCP server from the committed manifest.
foundryctl cast -f casting.yaml
```

`casting.yaml` and `casting.yaml.lock` are committed for reproducibility. After
casting: SigNoz UI/API on `http://localhost:8080`, OTLP ingest on `:4317/:4318`
(no key), and the MCP server on `http://localhost:8000/mcp`. Create an API key
under **Settings → Service Accounts → Keys**.

### 2. Environment

Copy `.env.example` to `.env` and fill in the values (Supabase, Anthropic, and
the local SigNoz `SIGNOZ_API_KEY`). The SigNoz/OTLP/MCP defaults already point
at a local self-hosted install.

### 3. Target system + app

```bash
pnpm install
# Bring up the opentelemetry-demo target (ships telemetry to local SigNoz):
#   see demo-lite/ (compose.override.yaml + otelcol-config-extras.yml)
pnpm --filter @firedrill/web dev        # UI on :5173
pnpm --filter @firedrill/agent start    # approval watcher
# Pipeline stages are driven on demand, e.g.:
pnpm --filter @firedrill/agent recon
pnpm --filter @firedrill/agent mcp      # prove the SigNoz MCP round-trip
```

## AI assistant usage (declaration)

This project was built by a solo developer working with **Claude Code**
(Anthropic's agentic CLI), model **Claude Opus 4.8**. Claude Code was used
throughout for: designing and implementing the agent pipeline, the SigNoz REST
and MCP integrations, the runner, the web UI, and the Supabase schema; live
debugging against SigNoz; and writing documentation. All AI-generated code was
reviewed by the developer. The agent's *runtime* LLM calls (experiment planning,
audit, remediation proposals) use the **Anthropic API** (Claude Sonnet 5),
instrumented with OpenTelemetry GenAI semantic conventions.
