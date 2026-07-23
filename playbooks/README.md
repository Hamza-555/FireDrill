# FireDrill playbooks

A playbook declares **what to attack, how, and what should notice**. It is a
plain YAML file: review it in a PR, diff it, version it, run it in CI.

Two ways to author one:

- **Web editor** — `/playbooks` in the app. A form over this exact schema, with
  the live capability map driving the dropdowns and a dry run updating beside
  it as you type. Save to the library, Run now, or Download the YAML to commit
  here. It also imports YAML, so a file and the editor round-trip.
- **This directory** — write the YAML by hand and use the CLI below.

Neither is the "real" one: the editor's preview calls the same
`expandPlaybook()` the CLI and the agent call, so both paths produce identical
runs.

```bash
# validate + preview against the live service catalog (injects nothing)
pnpm --filter @firedrill/agent playbook playbooks/ad-blind-spot-drill.yaml

# actually run it
pnpm --filter @firedrill/agent playbook playbooks/ad-blind-spot-drill.yaml --run

# save it to the org's library
pnpm --filter @firedrill/agent playbook playbooks/ad-blind-spot-drill.yaml --save

# draft one from plain English (review before running)
pnpm --filter @firedrill/agent generate "verify ad still detects a 3s latency spike" -o drill.yaml
```

The default is a **dry run**. It resolves the playbook against the services
recon actually discovered and prints the exact experiments that would run,
including anything dropped and why. A playbook that is valid YAML but matches
zero live services fails loudly instead of reporting a cheerful nothing.

## Two modes

**Explicit** — you list `spec.steps`. Expansion is deterministic: no LLM, no
variance, the same experiments every run. Use this for scheduled drills, CI, and
anything you need to be reproducible.

**AI** — you omit `spec.steps`. The planner designs the experiments, confined to
`spec.targets.services` × `spec.plan.actions`. You keep "AI designs the attack"
while bounding the blast radius.

## The field that matters

`expect` is the point of the product. Everything else describes breaking things;
`expect` states what your monitoring *should* have done about it:

```yaml
expect:
  should_alert: true
  alert_name: AdServiceHighLatency   # the SigNoz rule you expect to fire
  max_time_to_detect_s: 120          # slower than this is a finding
  signals: [traces, metrics]         # which signals should reveal it
```

If the fault lands and that alert doesn't fire, FireDrill records an
observability gap and proposes the alert that was missing — which you approve,
and it gets created in SigNoz.

Set `should_alert: false` to document an *accepted* blind spot. That is
different from an unknown one, and the report says so.

## Safety

- Only whitelisted actions, only against discovered non-infra services. A step
  targeting something unsupported is dropped at expansion, not at the runner.
- `guardrails.max_total_fault_s` and `max_experiments` are checked **before**
  anything is injected.
- Experiments always run **one at a time**. Concurrent faults make the
  observation window uninterpretable.
- Applying a fix to SigNoz always requires human approval, regardless of what a
  playbook says.
