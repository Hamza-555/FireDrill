# FireDrill — AI Red Team for Your Infrastructure

Hackathon: WeMakeDevs × SigNoz "Agents of SigNoz" — Track 01 (AI & Agent Observability).
Build window: 5 days starting July 20, 2026. Solo developer + Claude Code.

## The pitch

Everyone builds AI that helps you *during* an incident. FireDrill attacks your
system *before* incidents surprise you: an AI agent learns your architecture from
traces, designs and runs safe chaos experiments, then **audits your observability
itself** — did an alert fire? how long did detection take? which failures were
invisible? It scores resilience AND monitoring coverage, then auto-creates the
missing alerts and dashboards in SigNoz (with human approval).

Demo line: "It attacked our system 14 times last night, found two blind spots in
our alerting, and fixed them in SigNoz itself."

## Judging alignment (never lose sight of this)

1. Preference goes to depth of SigNoz feature usage: traces, metrics, logs,
   dashboards, alerts, Query Builder, MCP server — we exercise ALL, including the
   **write path** (creating alerts/dashboards), which competitors won't.
2. The agent itself emits GenAI semconv telemetry into SigNoz (self-observability).
3. `casting.yaml` + `casting.yaml.lock` committed and reproducible (hard requirement).
4. AI-assistant usage must be declared in the submission README.

## Tech stack

- Monorepo: pnpm workspaces + Turborepo. TypeScript everywhere.
- Web: React + Vite + TS, Tailwind + shadcn/ui, TanStack Query + Router.
- Data plane: Supabase — Postgres + RLS (multi-tenant), Auth, **Realtime**
  (live experiment timeline is the demo centerpiece).
- Agent: Node service, Anthropic SDK + MCP client → SigNoz MCP server.
- Runner: Node + dockerode; whitelisted chaos actions against demo-app containers only.
- Target system: `opentelemetry-demo-lite` via docker-compose.
- Telemetry: `@opentelemetry/sdk-node`; GenAI semconv on every LLM call.

## Repo map

```
packages/shared    zod schemas — SINGLE source of truth for DB rows, API payloads,
                   and LLM structured outputs. Change here first, always.
packages/otel      sdk.ts (per-service bootstrap), genai.ts (withLLMSpan wrapper)
packages/signoz    ALL SigNoz access: mcp-client, query-builder, topology,
                   alerts (read+write), dashboards (write), self-dashboard
                   (the board the agent builds about its own GenAI spans)
packages/n8n       ALL n8n access. The SECOND write target: a dead-man's switch
                   that watches SigNoz from outside it, because no SigNoz rule
                   can detect SigNoz's own ingestion stopping
apps/web           SaaS frontend (features/ = one folder per module)
apps/agent         red-team pipeline 01-recon → 06-remediate, report.ts, cost.ts
apps/runner        chaos executor. 7 whitelisted actions in two families:
                   app-level via flagd (latency, errors) and container-level via
                   Docker (kill-restart, cpu-stress, pause, memory-pressure,
                   network-partition). Serves GET /capabilities.
supabase/          migrations 0001–0013 + seed
scripts/           pnpm db:migrate (ledger + --baseline), pnpm db:seed
playbooks/         committed YAML drills, incl. telemetry-blackout (flagship)
```

The five agents (Recon / Planner / Chaos / Audit / Remediation) are declared
once in `packages/shared/agents.ts`: the agent stamps those ids onto event rows
and GenAI spans, the web renders them. Two of them call no LLM, deliberately —
recon derives a graph from traces and chaos executes a whitelisted action, and
neither is a judgment call. Do not "upgrade" them to reasoning agents.

## Data model (migrations 0001–0013)

- `orgs`, `org_members(role: admin|operator|viewer)` — RLS on org_id on EVERY table.
- `services(org_id, name, signoz_service_name, resilience_score, observability_score)`
- `topology_edges(org_id, from_service, to_service)` — from recon.
- `experiments(org_id, service_id, hypothesis, action_type, params jsonb,
   expected_detection jsonb, status, started_at, ended_at)`
- `experiment_events(experiment_id, type, actor, body jsonb, created_at)` —
  the live timeline. type: planned|injected|impact_observed|alert_fired|
  alert_missed|audit|remediation_proposed|approval|remediation_applied|completed.
- `findings(experiment_id, kind: resilience_gap|observability_gap, severity,
   title, explanation_md, evidence jsonb)`
- `remediations(finding_id, action_type: create_alert|create_dashboard|
   config_suggestion, payload jsonb, approval_state, approved_by, applied_at, result jsonb)`
- `reports(org_id, content_md, share_slug, generated_at)`
- `ai_spend(experiment_id, tokens_in, tokens_out, cost_usd)`

`experiment_events` is the heart. Agent writes to it as it works (service-role
key); web subscribes via Supabase Realtime. Every module reads/writes this table.

## Agent pipeline contracts

Each stage is a pure-ish function: takes typed input, writes events + rows,
returns typed output for the next stage. LLM calls ALWAYS use structured output
validated by zod schemas from `packages/shared`.

1. **01-recon** — traces → service dependency graph → persist services + edges.
2. **02-plan** — LLM designs experiments from topology. Output includes
   `expected_detection` (which alert SHOULD fire, max acceptable time-to-detect).
3. **03-execute** — dispatch to runner (shared-secret auth). Never bypass whitelist.
4. **04-observe** — poll the 3 typed queries + alert-firing status during a fixed
   observation window. Record impact + detection facts (no LLM judgment here —
   facts only).
5. **05-audit** — LLM turns facts into findings: resilience_gap /
   observability_gap, with plain-English explanation and evidence links.
6. **06-remediate** — propose fix rows (approval_state=pending). On approval
   (Realtime subscription), execute via signoz write APIs, confirm, log result.

## Hard rules (do not violate)

- **GenAI semconv from the FIRST LLM call.** No raw `anthropic.messages.create()`
  anywhere — always `withLLMSpan()` from `packages/otel/genai.ts`. Retrofitting
  is misery; refuse to write an LLM call outside the wrapper.
- **Query Builder timebox.** Exactly THREE typed queries in
  `packages/signoz/query-builder.ts`: one trace, one log, one metric. The agent
  composes these three. Do NOT build a general query abstraction. If a stage
  "needs" a fourth query shape, flag it and ask — default answer is no.
- **Chaos safety.** Runner executes only whitelisted actions, only against
  demo-app containers (compose-project label check), only with valid shared
  secret. It additionally refuses the harness itself (flagd, load-generator,
  telemetry-docs) — breaking those breaks fault injection or the traffic we
  measure. Remediation writes to SigNoz happen only after human approval.
- **Capability is derived, never declared.** No hardcoded list of which services
  support which fault. The runner computes it live from Docker + the demo's flag
  file (`GET /capabilities`); the library declares only a `TargetRule`
  (any_container / flagged / named) and resolves against that. Every such list
  we ever hardcoded drifted from reality and produced experiments that planned
  cleanly and then failed at injection. If you catch yourself typing a service
  name into an array, stop.
- **RLS everywhere.** Every table has org_id + policy. Agent uses service-role
  key; web never does.
- **casting.yaml stays real.** Any SigNoz install change goes through Foundry
  and gets committed same day.
- **Migration/refactor file output**: when generating files, explicitly label
  each as NEW (create fresh) or REPLACE (overwrite existing).
- **Never propose a fix that cannot work.** A rule that reads as coverage and
  can never fire is worse than an admitted gap, because someone stops looking.
  Measured, so it is not re-litigated: SigNoz threshold rules evaluate over
  data, and when volume reaches ZERO the query returns no series at all — not a
  low value. A `span_count < N` rule sat inactive through a 3.5-minute total
  collector outage, with and without `alertOnAbsent`, and the collector's own
  `otelcol_receiver_accepted_spans` metric has matching gaps because it ships
  through the collector that died. So: no below-threshold rule can detect
  something going silent. Alert on the CALLERS' errors, which produce data; for
  a full telemetry blackout the only honest remediation is a config_suggestion
  describing an out-of-band dead-man's switch.
- **The audit cites only measured numbers.** Template `observed_reality` text
  is history from other runs and is labelled as such in the prompt. It leaked
  once — an auditor reported another experiment's caller errors as this run's
  results, identically across two runs, because two templates shared an
  action_type and the wrong one resolved. Use `templateForTarget`, not
  `templateFor`, wherever the target is known.

## 5-day phase plan

**Phase 1 (Day 1) — Foundation.** Foundry install + real casting.yaml committed.
demo-lite up in docker-compose. Migrations 0001–0003 + seed. Web shell: auth,
org switcher, all routes stubbed. `packages/otel` + `packages/signoz` skeletons
with the 3 typed queries WORKING against live SigNoz (this is the risk item —
front-load it).

**Phase 2 (Day 2) — Spine part 1.** Recon (topology from traces) + plan (LLM
experiment design) + execute (runner with 2 actions: latency, errors). Live
timeline rendering via Realtime. GenAI semconv wrapper in use.

**Phase 3 (Day 3) — Spine part 2.** Observe + audit + remediate: full loop —
experiment runs, detection audited, finding produced, alert-creation proposed,
approved in UI, alert appears in SigNoz. **Go/no-go checkpoint tonight: if the
loop is shaky, Day 4 wings get cut — never the spine.**

**Phase 4 (Day 4) — Wings.** Cut order if behind (cut from the bottom):
1. Resilience scorecards on service catalog
2. Shareable public resilience report (share_slug route, no auth)
3. AI spend dashboard (sum ai_spend, budget alert)
4. Scheduled/recurring experiment runs ("attacked 14 times last night")
5. Second pair of chaos actions (kill-restart, cpu-stress)

**Phase 5 (Day 5) — Polish + theater.** UI pass (judging criterion: UX). Rehearse
demo: recon → plan → live experiment → alert MISSED → finding → approve fix →
alert created in SigNoz → re-run experiment → alert FIRES → report + cost shown.
Record backup video. README: architecture diagram, setup, AI-usage declaration.

## Scope discipline

The failure mode is not speed — it is one module quietly eating six hours because
it "could be better." Every wing has a hard timebox. When a timebox expires,
ship what exists and move on. When in doubt: does this make the Day 5 demo
better? If no, skip it.
