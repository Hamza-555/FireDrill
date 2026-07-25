<div align="center">

<img src="apps/web/public/logo.png" alt="FireDrill" width="360">

**Chaos engineering that audits your monitoring, not just your services.**

WeMakeDevs × SigNoz "Agents of SigNoz", Track 01: AI & Agent Observability

</div>

---

FireDrill injects faults into your services and then checks whether your
observability noticed.

It learns the service dependency graph from traces in SigNoz, designs experiments
against it, injects a time-boxed fault, and measures two things: what the fault
did to the system, and whether an alert fired and how quickly. A fault that
caused visible damage with no alert is recorded as an observability gap. For each
gap it proposes the alert, dashboard, or out-of-band watchdog that was missing,
and after a human approves, creates it in SigNoz or n8n.

Each run produces:

* An experiment record with a live event timeline (planned, injected, impact
  observed, alert fired or missed, audited, proposed).
* Findings, each classified as `resilience_gap` (the system handled the fault
  badly) or `observability_gap` (nobody would have known).
* Remediations in `pending` state, waiting on human approval.
* Two scores per service, resilience and observability, tracked separately.
* A shareable Markdown report at a public `/r/<slug>` URL.

## Contents

* [Pipeline](#pipeline)
* [SigNoz integration](#signoz-integration)
* [Threshold alerts and absent data](#threshold-alerts-and-absent-data)
* [Architecture](#architecture)
* [Prerequisites](#prerequisites)
* [Setup](#setup)
* [Running a drill](#running-a-drill)
* [Playbooks](#playbooks)
* [Scheduled runs](#scheduled-runs)
* [Roles and access](#roles-and-access)
* [Chaos safety](#chaos-safety)
* [CLI reference](#cli-reference)
* [Configuration](#configuration)
* [Ports](#ports)
* [Troubleshooting](#troubleshooting)
* [AI assistant usage](#ai-assistant-usage)

## Pipeline

```
   01 Recon  ──▶  02 Plan  ──▶  03 Execute  ──▶  04 Observe
   traces to      LLM designs    whitelisted      facts only:
   dependency     experiments    fault, time-     impact, plus
   graph          and what       boxed, auto-     whether an alert
                  should detect  reverting        fired and how fast
      ▲           them                                │
      │                                               ▼
   report  ◀──  06 Remediate  ◀──────────────  05 Audit
   + scores     propose fix, human approves,    LLM turns facts into
                write to SigNoz or n8n          findings
```

Each stage is a typed function: it takes structured input, writes event rows, and
returns structured output for the next stage. Every LLM call uses structured
output validated by zod schemas from `packages/shared`.

Five agents are declared once in `packages/shared/src/agents.ts`. The agent
stamps their ids onto event rows and GenAI spans, and the web app renders them.

| Agent | Stage | Uses an LLM |
|---|---|---|
| Recon | 01 | No |
| Planner | 02 | Yes |
| Chaos | 03 | No |
| Auditor | 04 and 05 | Yes, in 05 only. Stage 04 records facts. |
| Remediation | 06 | Yes |

Recon and Chaos call no LLM. Deriving a dependency graph from traces and
executing one whitelisted action are deterministic operations.

## SigNoz integration

| Surface | Use |
|---|---|
| Query Builder v5 | Three typed queries, one trace, one log, one metric, in `packages/signoz/src/query-builder.ts`. Every stage composes those three. |
| Traces | Recon builds the dependency graph. Observe measures request count, error rate, and p99 latency. |
| Logs | Observe measures error log volume during the fault window. |
| Metrics | Observe measures span volume before and during, and how many services are still reporting. |
| Alerts, read | Which rules exist, which fired, and the firing timestamp, which gives time to detect. |
| Alerts, write | Remediation creates the missing rule through the alerts API after approval. |
| Dashboards, write | Remediation creates the dashboard that would have made the failure visible. |
| MCP server | Deployed by Foundry through `spec.mcp.spec.enabled` in `casting.yaml`. Recon cross-checks its trace-derived service list against the `signoz_list_services` tool. |
| Self-observability | Every LLM call emits OpenTelemetry GenAI semconv spans into SigNoz. The agent builds a dashboard of its own spans, six panels grouped by `firedrill.agent`. |

`casting.yaml` and `casting.yaml.lock` are committed, so the SigNoz install is
reproducible.

## Threshold alerts and absent data

A threshold rule cannot detect a signal stopping. This was measured during
development and it determines how remediation behaves.

**Test.** The OpenTelemetry collector was stopped for 3.5 minutes while the
application kept serving traffic normally.

**Result.** A `span_count < N` rule stayed inactive for the entire outage, both
with and without SigNoz's "alert on absent data" option.

**Cause.** When ingestion stops the query returns no series at all rather than a
low value, so a threshold comparison has nothing to evaluate. The collector's own
`otelcol_receiver_accepted_spans` metric has matching gaps, because it exports
through the collector that stopped.

**Effect on the product.** For a telemetry blackout, stage 06 is not permitted to
propose `create_alert`. A rule that reads as coverage and can never fire is worse
than a recorded gap. It proposes `create_watchdog` instead, which writes an n8n
workflow that polls SigNoz on its own schedule from outside the telemetry
pipeline. If n8n is not configured, it falls back to `config_suggestion`
describing the dead man's switch in prose.

This is the reason n8n is a dependency. It is the second write target, and the
only place a watchdog can run and still be running when the pipeline it watches
has failed.

## Architecture

```
                        ┌──────────────────────────────┐
   Supabase Realtime ───│  apps/web   React + Vite     │  live timeline,
        ▲   │           │  RLS scoped, anon key only   │  approvals, reports
        │   ▼                        │
   ┌────────────────┐                │ audit_runs row
   │   Postgres     │                ▼
   │   + RLS        │◀───── ┌──────────────────────┐  ─ OTLP GenAI spans ─▶ ┌────────┐
   │   (Supabase)   │       │  apps/agent          │                        │        │
   └────────────────┘       │  01 to 06 pipeline   │  ─ query, alerts ────▶ │ SigNoz │
                            └──────────────────────┘  ─ dashboards ───────▶ │        │
                               │              │                             └────────┘
                               │              └─ watchdog ──▶  n8n  ─ polls ─┘
                               ▼                                (out of band)
                     ┌──────────────────────────┐
                     │  apps/runner             │ ─ Docker, flagd ─▶  target system
                     │  7 whitelisted faults    │                    (opentelemetry-demo)
                     └──────────────────────────┘
```

### Repo map

```
packages/shared     zod schemas, the single source of truth for DB rows, API
                    payloads and LLM structured output. Also agents.ts (the five
                    agent roster) and library.ts (the experiment library).
packages/otel       sdk.ts (per-service bootstrap), genai.ts (withLLMSpan)
packages/signoz     all SigNoz access: mcp-client, query-builder, topology,
                    alerts (read and write), dashboards, self-dashboard
packages/n8n        all n8n access: the out-of-band watchdog
apps/web            React + Vite + Tailwind. features/ is one folder per module
apps/agent          pipeline 01-recon to 06-remediate, orchestrate, score,
                    report, cost, scheduler, monitoring mirror
apps/runner         chaos executor, 7 whitelisted actions, GET /capabilities
supabase/           migrations 0001 to 0016, plus seed
scripts/            pnpm db:migrate, pnpm db:seed
playbooks/          committed YAML drills, including telemetry-blackout
demo-lite/          provisions the target system and points it at SigNoz
```

Stack: pnpm workspaces and Turborepo, TypeScript throughout. React 18, TanStack
Query and Router, Tailwind v4. Supabase for Postgres, RLS, Auth and Realtime.
Anthropic SDK, dockerode, OpenTelemetry.

## Prerequisites

| Requirement | Notes |
|---|---|
| Node.js | 20 or newer |
| pnpm | 9, via `corepack enable` |
| Docker | with Compose v2, and headroom for about 15 containers |
| foundryctl | SigNoz's installer, see [signoz.io/docs](https://signoz.io/docs/install/docker/) |
| A Supabase project | free tier is enough |
| An Anthropic API key | the only LLM credential in the system |
| n8n | optional, needed only for watchdog remediation |

## Setup

### 1. Install SigNoz with the MCP server

```bash
foundryctl cast -f casting.yaml
```

The committed `casting.yaml` enables the MCP server, so this installs both SigNoz
and the MCP endpoint the agent uses.

Afterwards: UI and API on `http://localhost:8080`, OTLP ingest on `:4317` and
`:4318` with no key required for self-hosted, MCP on `http://localhost:8000/mcp`.

Create an API key in SigNoz under **Settings > Service Accounts > Keys**. It must
have the **Admin** role. Creating alert rules and dashboards is a write, and a
viewer or editor key returns a 403 whose message reads like a bad URL.

### 2. Install dependencies

```bash
pnpm install
```

### 3. Configure

```bash
cp .env.example .env
```

One `.env` at the repo root serves the whole monorepo. Required values are the
Supabase URL and keys, `SUPABASE_DB_URL`, `ANTHROPIC_API_KEY` and
`SIGNOZ_API_KEY`. The SigNoz, OTLP and MCP settings already default to a local
self-hosted install. Change `RUNNER_SHARED_SECRET` from `change-me`.
[Configuration](#configuration) lists what each variable does.

### 4. Create the database schema

```bash
pnpm db:migrate
```

This applies `supabase/migrations/*.sql` in order, once each, tracked in a
`public.schema_migrations` ledger. Use `pnpm db:migrate --dry-run` to see the
plan without writing anything. The seed comes later, in step 7, because it needs
an account to exist.

### 5. Bring up the target system

```bash
bash demo-lite/setup.sh
```

This clones `opentelemetry-demo` into `./demo`, which is gitignored rather than
vendored, installs the collector config that ships telemetry to your SigNoz, and
moves the storefront to `:8081` because SigNoz uses `:8080`. Then:

```bash
cd demo && docker compose pull && docker compose up -d --no-build
```

`--no-build` is required. Without it, Compose builds a dozen language toolchains
from source when it cannot find an image locally.

Wait a minute or two, then confirm the demo services appear under Services in
SigNoz. Nothing downstream works until they do.

### 6. Start FireDrill

```bash
pnpm dev
```

Turborepo starts the web app on `:5173`, the agent on `:4200` and the runner on
`:4100`.

The agent holds a single-instance lock on its port. Running
`pnpm --filter @firedrill/agent start` alongside `pnpm dev` makes the second
process exit with an explanation rather than double-processing every audit.

### 7. Create an account

Open `http://localhost:5173` and choose Create account. A new account belongs to
no organization, so the first screen offers to create one. The creator becomes
its admin.

Invite others from Settings. No email is sent. An admin pre-authorises an address
and a role, and the invite is claimed the next time that person loads the app.
This works whether they already had an account or create one afterwards.

Optionally load demo data so the UI is not empty before the first run. It
attaches your account as admin of a demo org and is guarded, so running it twice
does nothing:

```bash
pnpm db:seed
```

### 8. Optional: n8n for watchdog remediation

```bash
docker run -d --name n8n -p 5678:5678 -v n8n_data:/home/node/.n8n --add-host host.docker.internal:host-gateway docker.n8n.io/n8nio/n8n
```

Open `http://localhost:5678`, go to **Settings > n8n API > Create an API key**,
and set it as `N8N_API_KEY` in `.env`.

Leaving it unset is supported. The watchdog remediation is then not offered and
stage 06 falls back to `config_suggestion`.

## Running a drill

1. **Run audit**, on the Overview or Experiments page. Choose a service and an
   action, or leave it to the planner. This runs recon, then plan, then for each
   planned experiment: execute, observe, audit, propose. One experiment at a
   time.
2. **The timeline.** The experiment detail page subscribes to `experiment_events`
   over Supabase Realtime and renders rows as the agent writes them.
3. **The finding.** Each finding is a `resilience_gap` or an
   `observability_gap`, with a plain-English explanation and evidence. The audit
   prompt permits only numbers present in the measured facts.
4. **Approval.** Proposals are written with `approval_state = pending`. When an
   operator approves one, the agent, which is subscribed to that table, applies
   it and records the result.
5. **Re-run the experiment.** With the alert now in place, the timeline shows
   `alert_fired` instead of `alert_missed` and the observability score changes.

Experiments run sequentially. Two concurrent faults make the observation window
uninterpretable, because a latency spike cannot be attributed to one of two
simultaneous injections.

The telemetry blackout drill is the one that exercises the n8n path:

```bash
pnpm --filter @firedrill/agent playbook playbooks/telemetry-blackout.yaml --run
```

It stops the collector for two minutes while every service keeps serving traffic.
No SigNoz rule fires, for the reason described in
[Threshold alerts and absent data](#threshold-alerts-and-absent-data), and the
proposed fix is a watchdog rather than an alert.

## Playbooks

A playbook declares what to attack, how, and what should notice. It is a YAML
file, so it can be reviewed in a pull request, diffed, versioned, and run in CI.

```yaml
expect:
  should_alert: true
  alert_name: AdServiceHighLatency   # the SigNoz rule expected to fire
  max_time_to_detect_s: 120          # slower than this is a finding
  signals: [traces, metrics]
```

`expect` states what monitoring should have done about the fault. Setting
`should_alert: false` documents an accepted blind spot, which the report
distinguishes from an unknown one.

Two modes:

* **Explicit.** You list `spec.steps`. Expansion is deterministic, with no LLM
  and no variance, giving the same experiments every run. Use this for scheduled
  drills and CI.
* **AI.** You omit `spec.steps`. The planner designs the experiments, confined to
  `spec.targets.services` and `spec.plan.actions`.

Author them in the web editor at `/playbooks` or by hand in `playbooks/`. Both
call the same `expandPlaybook()`, so they produce identical runs. The CLI
defaults to a dry run that resolves the playbook against the services recon
discovered and prints exactly what would run, including anything dropped and why.
See [`playbooks/README.md`](playbooks/README.md).

## Scheduled runs

`/schedules` in the web app pairs a playbook with an interval and runs it
unattended.

Recurrence is anchored to the previous due time rather than to the current time,
so a slow run does not push subsequent runs later. Firing is a compare-and-set on
`next_run_at`, so a restart mid-tick cannot double-fire. A schedule that comes due
while a drill is already running records why it skipped instead of stacking
faults.

## Roles and access

Every table carries `org_id` and an RLS policy. Roles are enforced in Postgres,
so changing a role changes what that person can do, not only what they see.

| Role | Permissions |
|---|---|
| admin | Everything an operator can do, plus managing org membership |
| operator | Launch audits, author playbooks, schedule drills, approve fixes into SigNoz and n8n |
| viewer | Read experiments, findings and reports. Cannot launch chaos or approve a fix |

The web app holds only the anon key. The service-role key belongs to the agent
and never reaches the browser.

The last admin of an org cannot be demoted or removed, since that would leave
nobody able to manage membership.

## Chaos safety

* The runner is the only component that touches target containers. It is
  agent-only, authenticated with a shared secret, and fails closed: if
  `RUNNER_SHARED_SECRET` is unset it refuses to start.
* Seven whitelisted actions in two families. App-level through flagd: `latency`,
  `errors`. Container-level through Docker: `kill-restart`, `cpu-stress`,
  `pause`, `memory-pressure`, `network-partition`.
* Only containers in the target Compose project, identified by label.
* Three containers are refused because they are the test harness rather than the
  system under test: `flagd`, because freezing it means a flag-based revert
  writes the file but never takes effect; `load-generator`, because stopping it
  makes every service read as "no impact" for the wrong reason; and
  `telemetry-docs`, a static sidecar with no dependents. `otel-collector` is
  deliberately not on that list, since taking it down is the experiment this
  product exists to run.
* Every fault is time-boxed and reverts automatically. `cpu-stress` restores the
  previous CPU quota, and any active fault is reverted on runner shutdown, so a
  fault cannot outlive its window even if the agent stops.
* Capability is derived, not declared. There is no hardcoded list of which
  services support which fault. The runner computes it from running containers
  and the flag file and serves it at `GET /capabilities`. Pointing FireDrill at a
  different stack therefore discovers what is attackable there.
* Writes to SigNoz and n8n require human approval, regardless of what a playbook
  requests.
* `guardrails.max_total_fault_s` and `max_experiments` are checked before
  anything is injected.

## CLI reference

Each stage can be driven on its own, which is useful for debugging one link
without re-running the rest.

```bash
pnpm --filter @firedrill/agent <script>
```

| Script | Action |
|---|---|
| `recon` | Traces to dependency graph, persists services and edges. Optional window in minutes, for example `recon 1440`. |
| `plan` | LLM designs experiments from the topology, including expected detection. |
| `execute` | Dispatches the next planned experiment to the runner. |
| `observe` | Polls the three typed queries and alert status across the observation window. |
| `audit` | Turns observed facts into findings. |
| `remediate` | Proposes fixes with `approval_state = pending`. |
| `score` | Recomputes resilience and observability scores. |
| `report` | Generates a report and prints the public `/r/<slug>` URL. |
| `playbook <file>` | Validates and dry-runs a playbook. `--run` executes it, `--save` stores it. |
| `generate "<goal>"` | Drafts a playbook from plain English. `-o drill.yaml` writes it out. |
| `self-dashboard` | Creates or refreshes the agent's GenAI dashboard in SigNoz. |
| `mcp` | Verifies the SigNoz MCP round trip. |

Database commands:

| Command | Action |
|---|---|
| `pnpm db:migrate` | Applies everything not yet applied. |
| `pnpm db:migrate --dry-run` | Lists what would run and writes nothing. |
| `pnpm db:migrate --baseline` | Records all migrations as applied without running them, for a database that already has the schema. |
| `pnpm db:seed` | Demo org, placeholder services, and one sample timeline. Guarded, so a second run does nothing. |

## Configuration

All configuration is in one `.env` at the repo root. `.env.example` is the
annotated version.

| Variable | Required | Notes |
|---|---|---|
| `SUPABASE_URL` | yes | |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Bypasses RLS. Used by the agent, never sent to the browser. |
| `SUPABASE_DB_URL` | yes | Direct Postgres, used only by `db:migrate` and `db:seed`, since PostgREST cannot run DDL. |
| `VITE_SUPABASE_URL` | yes | |
| `VITE_SUPABASE_ANON_KEY` | yes | Public by design. RLS is what protects the data. |
| `ANTHROPIC_API_KEY` | yes | Reaches one call site, wrapped in GenAI tracing. |
| `SIGNOZ_URL` | no | Defaults to `http://localhost:8080`. |
| `SIGNOZ_API_KEY` | yes | Must be Admin role. |
| `SIGNOZ_MCP_URL` | no | Defaults to `http://localhost:8000/mcp`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | no | Where FireDrill's own telemetry is sent. |
| `SIGNOZ_INGESTION_KEY` | no | SigNoz Cloud only. Leave empty for self-hosted. |
| `RUNNER_URL`, `RUNNER_SHARED_SECRET` | yes | Change the secret from `change-me`. |
| `N8N_URL`, `N8N_API_KEY` | no | Unset means no watchdog remediation. |
| `N8N_SIGNOZ_URL` | no | Where SigNoz is reachable from inside the n8n container. Derived automatically, set only for an unusual topology. |
| `RUNNER_COMPOSE_PROJECT` | no | Which Compose project is the system under test. Auto-detected, set only when several are running. |
| `FLAGD_CONFIG_PATH` | no | The target's flagd flag file. Without flagd, `latency` and `errors` drop out of the capability set. |
| `FIREDRILL_MODEL` | no | Defaults to `claude-sonnet-5`. |
| `AGENT_PORT`, `RUNNER_PORT` | no | Default to 4200 and 4100. |

## Ports

| Port | Service |
|---|---|
| 5173 | FireDrill web app |
| 4200 | FireDrill agent, health endpoint and single-instance lock |
| 4100 | Chaos runner |
| 8080 | SigNoz UI and API |
| 8000 | SigNoz MCP server |
| 4317, 4318 | OTLP ingest, gRPC and HTTP |
| 8081 | Demo storefront, moved off 8080 which SigNoz uses |
| 5678 | n8n |

## Troubleshooting

**No services appear in SigNoz after starting the demo.** Check the collector is
exporting with `cd demo && docker compose logs -f otel-collector`. It ships to
`host.docker.internal:4317`, which on Linux requires the host-gateway mapping in
the override file.

**Recon finds nothing, or far fewer services than expected.** The demo's load
generator produces all the traffic. If the storefront is not reachable on `:8081`
most services emit nothing. If the app has been idle, widen the window with
`pnpm --filter @firedrill/agent recon 1440`.

**Creating an alert returns 403.** The SigNoz API key is not an Admin key. The
error message resembles a bad URL but is a permissions problem.

**`db:migrate` fails on `create table orgs`.** The database already has the
schema but no ledger. Run `pnpm db:migrate --baseline` once, then migrate
normally.

**"Another FireDrill agent is already running."** `pnpm dev` starts one. Free the
port with `npx kill-port 4200`, or set `AGENT_PORT` to run a second deliberately.

**The runner refuses to identify the target project.** More than one candidate
Compose project is running. It lists them rather than guessing. Set
`RUNNER_COMPOSE_PROJECT`.

**The watchdog reports healthy during a real blackout.** `N8N_SIGNOZ_URL`
resolves to something inside the n8n container rather than to SigNoz. Check the
URL in the workflow's HTTP node.

## AI assistant usage

This project was built by a solo developer working with Claude Code, Anthropic's
agentic CLI, using Claude Opus 4.8 and Claude Fable 5.
All AI-generated code was reviewed by the developer.

The application's own runtime LLM calls, meaning experiment planning, audit and
remediation proposals, use the Anthropic API. The default model is
`claude-sonnet-5`, configurable through `FIREDRILL_MODEL`. There is one call
site, `apps/agent/src/lib/anthropic.ts`, and every call passes through
`withLLMSpan()` in `packages/otel/src/genai.ts`, which emits OpenTelemetry GenAI
semantic convention spans into SigNoz. Those attributes are vendor-neutral by
specification, so the self-observability dashboard continues to work across a
model or provider change.
