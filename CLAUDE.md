# FireDrill

Chaos engineering that audits your monitoring, not just your services.

FireDrill injects a fault into a service and then measures two separate things:
what the fault did to the system, and whether the observability stack noticed.
A fault that caused visible damage with no alert is an observability gap, and it
is recorded as one. For each gap the agent proposes the alert, dashboard or
out-of-band watchdog that was missing, and after a human approves, creates it in
SigNoz or n8n.

The claim being tested is not "does the system survive." It is "if the system
had not survived, would anyone have known."

## What a run produces

- An experiment row with a live event timeline.
- Findings, each classified `resilience_gap` (the system handled the fault
  badly) or `observability_gap` (nobody would have known).
- Remediations in `pending` state, waiting on human approval.
- Two scores per service, resilience and observability, tracked separately
  because a service can be fault-tolerant and completely unmonitored.
- A Markdown report at a public `/r/<slug>` URL.

## Tech stack

- Monorepo: pnpm workspaces + Turborepo. TypeScript everywhere.
- Web: React + Vite + TS, Tailwind + shadcn/ui, TanStack Query + Router.
- Data plane: Supabase. Postgres + RLS (multi-tenant), Auth, and Realtime for
  the live experiment timeline.
- Agent: Node service, Anthropic SDK + MCP client against the SigNoz MCP server.
- Runner: Node + dockerode. Whitelisted chaos actions, demo-app containers only.
- Target system: `opentelemetry-demo-lite` via docker-compose.
- Telemetry: `@opentelemetry/sdk-node`, GenAI semconv on every LLM call.

## Repo map

```
packages/shared    zod schemas, the SINGLE source of truth for DB rows, API
                   payloads and LLM structured output. Change here first,
                   always. Also agents.ts (the five-agent roster) and
                   library.ts (the experiment catalog the planner picks from).
packages/otel      sdk.ts (per-service bootstrap), genai.ts (withLLMSpan)
packages/signoz    ALL SigNoz access: mcp-client, query-builder, topology,
                   alerts (read+write), dashboards (write), self-dashboard
                   (the board the agent builds about its own GenAI spans)
packages/n8n       ALL n8n access. The SECOND write target: a dead-man's switch
                   that watches SigNoz from outside it, because no SigNoz rule
                   can detect SigNoz's own ingestion stopping
apps/web           frontend (features/ = one folder per module)
apps/agent         pipeline 01-recon to 06-remediate, orchestrate.ts, report.ts,
                   score.ts, cost.ts
apps/runner        chaos executor. 7 whitelisted actions in two families:
                   app-level via flagd (latency, errors) and container-level via
                   Docker (kill-restart, cpu-stress, pause, memory-pressure,
                   network-partition). Serves GET /capabilities.
supabase/          migrations 0001-0018 + seed
scripts/           pnpm db:migrate (ledger + --baseline), pnpm db:seed
playbooks/         committed YAML drills, incl. telemetry-blackout
```

## The five agents

Recon, Planner, Chaos, Audit and Remediation are declared once in
`packages/shared/src/agents.ts`. The agent stamps those ids onto event rows and
GenAI spans, and the web renders them.

Two of them call no LLM, deliberately. Recon derives a graph from traces and
Chaos executes a whitelisted action. Neither is a judgment call, and neither
gets more correct by asking a model. Do not "upgrade" them to reasoning agents.

## Data model (migrations 0001-0018)

- `orgs`, `org_members(role: admin|operator|viewer)`, `profiles`, `org_invites`.
  RLS on org_id on EVERY table.
- `services(org_id, name, signoz_service_name, resilience_score,
  observability_score, emits_telemetry)`
- `topology_edges(org_id, from_service, to_service)` from recon.
- `experiments(org_id, service_id, hypothesis, action_type, params jsonb,
  expected_detection jsonb, status, started_at, ended_at)`
- `experiment_events(experiment_id, type, actor, body jsonb, created_at)`, the
  live timeline. type: planned|injected|impact_observed|alert_fired|
  alert_missed|audit|remediation_proposed|approval|remediation_applied|completed.
- `findings(experiment_id, kind: resilience_gap|observability_gap, severity,
  title, explanation_md, evidence jsonb, service_name)`
- `remediations(finding_id, action_type: create_alert|create_dashboard|
  create_watchdog|config_suggestion, payload jsonb, approval_state, approved_by,
  applied_at, result jsonb)`
- `audit_runs(org_id, service_id, status, stage, experiment_id, report_slug)`,
  one row per drill, whatever started it.
- `playbooks(org_id, name, spec jsonb, source: yaml|ai|ui, prompt)`
- `schedules(org_id, name, playbook jsonb, interval_minutes, next_run_at,
  enabled, last_run_at, last_skip_reason)`
- `system_capabilities(org_id, payload)` and `monitoring_state(org_id, payload)`,
  both caches of live state, never authoritative.
- `reports(org_id, content_md, share_slug, generated_at)`
- `ai_spend(experiment_id, tokens_in, tokens_out, cost_usd)`

`experiment_events` is the heart. The agent writes to it as it works (service-role
key), the web subscribes via Supabase Realtime. Every module reads or writes it.

Realtime is an accelerator, never the source of truth. Anything that must happen
also has a polling path, because a dropped subscription must not strand work.

## Agent pipeline contracts

Each stage is a pure-ish function: it takes typed input, writes events and rows,
and returns typed output for the next stage. LLM calls ALWAYS use structured
output validated by zod schemas from `packages/shared`.

1. **01-recon**. Traces to service dependency graph, persist services + edges.
2. **02-plan**. LLM designs experiments from topology. Output includes
   `expected_detection`: which alert SHOULD fire, and the maximum acceptable
   time to detect.
3. **03-execute**. Dispatch to the runner (shared-secret auth). Never bypass the
   whitelist.
4. **04-observe**. Poll the 3 typed queries plus alert-firing status across a
   fixed observation window. Record impact and detection facts. No LLM judgment
   here, facts only.
5. **05-audit**. LLM turns those facts into findings, with a plain-English
   explanation and evidence links.
6. **06-remediate**. Propose fix rows (`approval_state=pending`). On approval,
   execute via the SigNoz or n8n write APIs, confirm, log the result.

## Hard rules (do not violate)

- **GenAI semconv from the FIRST LLM call.** No raw `anthropic.messages.create()`
  anywhere, always `withLLMSpan()` from `packages/otel/src/genai.ts`.
  Retrofitting is misery. Refuse to write an LLM call outside the wrapper.
- **Query Builder timebox.** Exactly THREE typed queries in
  `packages/signoz/src/query-builder.ts`: one trace, one log, one metric. The
  agent composes those three. Do NOT build a general query abstraction. If a
  stage "needs" a fourth query shape, flag it and ask. The default answer is no.
- **Chaos safety.** The runner executes only whitelisted actions, only against
  demo-app containers (compose-project label check), only with a valid shared
  secret. It additionally refuses the harness itself (flagd, load-generator,
  telemetry-docs), because breaking those breaks either fault injection or the
  traffic being measured. Writes to SigNoz happen only after human approval.
- **Capability is derived, never declared.** No hardcoded list of which services
  support which fault. The runner computes it live from Docker plus the demo's
  flag file (`GET /capabilities`), and the library declares only a `TargetRule`
  (any_container / flagged / named) to resolve against. Every such list that was
  ever hardcoded drifted from reality and produced experiments that planned
  cleanly and then failed at injection. If you catch yourself typing a service
  name into an array, stop.
- **RLS everywhere.** Every table has org_id and a policy. The agent uses the
  service-role key. The web never does.
- **casting.yaml stays real.** Any SigNoz install change goes through Foundry
  and gets committed the same day.
- **Never propose a fix that cannot work.** A rule that reads as coverage and
  can never fire is worse than an admitted gap, because someone stops looking.
  Measured, so it is not re-litigated: SigNoz threshold rules evaluate over
  data, and when volume reaches ZERO the query returns no series at all, not a
  low value. A `span_count < N` rule sat inactive through a 3.5-minute total
  collector outage, with and without `alertOnAbsent`, and the collector's own
  `otelcol_receiver_accepted_spans` metric has matching gaps because it ships
  through the collector that died. So no below-threshold rule can detect
  something going silent. Alert on the CALLERS' errors, which produce data. For
  a full telemetry blackout the only honest remediation is `create_watchdog`,
  an n8n workflow polling SigNoz from outside the pipeline, falling back to a
  `config_suggestion` describing that dead-man's switch when n8n is unconfigured.
- **The audit cites only measured numbers.** Template `observed_reality` text is
  history from other runs and is labelled as such in the prompt. It leaked once:
  an auditor reported another experiment's caller errors as this run's results,
  identically across two runs, because two templates shared an `action_type` and
  the wrong one resolved. Use `templateForTarget`, not `templateFor`, wherever
  the target is known.
- **Zero findings is a valid result.** The auditor has a floor as well as a
  ceiling. A drill where the system coped and the alert fired on time produces
  no findings, and must not be talked into producing a low-severity one.
- **Trust no measurement that is physically impossible.** Killing a container
  mid-request yields span durations of hundreds of years. `query-builder.ts`
  flags those past `MAX_PLAUSIBLE_P99_MS` rather than clamping them, and a
  flagged value means no latency measurement exists for that window, not a slow
  one.

## Working in this repo

- **Schemas first.** A change to a DB row, an API payload or an LLM output shape
  starts in `packages/shared`. Everything downstream is derived from it.
- **File output labelling.** When generating files, explicitly label each one
  NEW (create fresh) or REPLACE (overwrite existing).
- **Migrations are append-only.** Add `NNNN_name.sql`, never edit a committed
  one. `pnpm db:migrate` keeps a ledger.
- **One path for every action.** A drill started from the UI, a playbook or a
  schedule must converge on the same code. Divergent paths are where a feature
  works in the demo and not in reality.
