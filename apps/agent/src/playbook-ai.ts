// AI Playbook Generation (#5) — plain English → a reviewable YAML playbook.
//
// "Verify checkout still detects a 3s latency spike" becomes a real Playbook:
// steps, parameters, and — the part that matters — an explicit detection
// hypothesis per step (which SigNoz alert should fire, how fast, via which
// signals). The output is a document a human reads, edits, and commits; it is
// NOT executed automatically. Generation is a drafting aid, not an autopilot.
//
// Grounded twice over: the prompt only offers (service, fault) pairs that are
// live and supported right now, and the draft is re-checked against the same
// capability map afterwards, so a hallucinated target can't reach a runner.
import {
  PlaybookDraft,
  draftToPlaybook,
  capabilityMap,
  isSupported,
  type Capabilities,
  EXPERIMENT_LIBRARY,
  type Playbook,
} from "@firedrill/shared";
import type { LLMUsage } from "@firedrill/otel";
import { structuredLLM } from "./lib/anthropic";
import { persistSpend } from "./lib/db";

export interface GeneratedPlaybook {
  playbook: Playbook;
  reasoning: string;
  warnings: string[];
  usage: LLMUsage;
}

export async function generatePlaybook(
  orgId: string,
  request: string,
  caps: Capabilities,
): Promise<GeneratedPlaybook> {
  if (!caps.containers.length) {
    throw new Error(
      "generate: service catalog is empty — run recon before generating a playbook",
    );
  }

  const capabilities = capabilityMap(caps);
  const runnable = Object.entries(capabilities).filter(([, t]) => t.length);
  if (!runnable.length) {
    throw new Error("generate: no runnable (service, fault) pairs discovered");
  }

  const { value: draft, usage } = await structuredLLM({
    stage: "playbook-generate",
    schema: PlaybookDraft,
    toolName: "submit_playbook",
    toolDescription:
      "Submit the chaos playbook that satisfies the operator's request.",
    system: SYSTEM_PROMPT,
    user: buildUserPrompt(request, runnable),
    maxTokens: 3072,
  });

  await persistSpend(orgId, "playbook-generate", usage, null, null);

  // Re-ground the draft: drop any step targeting a service that cannot take
  // that fault. The prompt constrains; this enforces.
  const warnings: string[] = [];
  const steps = draft.steps
    .map((s) => {
      const supported = s.services.filter((svc) =>
        isSupported(s.action, svc, caps),
      );
      const dropped = s.services.filter((svc) => !supported.includes(svc));
      if (dropped.length) {
        warnings.push(
          `step "${s.name}": ${s.action} is not runnable on ${dropped.join(", ")} — removed.`,
        );
      }
      return { ...s, services: supported };
    })
    .filter((s) => {
      if (s.services.length) return true;
      warnings.push(`step "${s.name}": no runnable target left — step removed.`);
      return false;
    });

  if (!steps.length) {
    throw new Error(
      `generate: every generated step targeted an unsupported service — ${warnings.join(" ")}`,
    );
  }

  return {
    playbook: draftToPlaybook({ ...draft, steps }),
    reasoning: draft.reasoning,
    warnings,
    usage,
  };
}

const SYSTEM_PROMPT = `You are FireDrill's playbook author. An SRE describes a
resilience drill in plain English; you turn it into a concrete chaos playbook.

The playbook's PURPOSE is to test observability, not just to break things. For
every step the most important fields are the detection hypothesis:
- should_alert: should a SigNoz alert fire for this fault?
- alert_name: the alert rule you would expect to fire, by name. Use an existing
  convention like "AdServiceHighLatency" / "CheckoutErrorRate". Use null only
  when you genuinely cannot name one.
- max_time_to_detect_s: the longest acceptable time-to-detect. Be strict for
  user-facing failures (60-120s), looser for background ones.
- signals: which of traces/logs/metrics should reveal this fault.

Set should_alert=false ONLY to document an accepted blind spot the operator
explicitly asked for. Otherwise true — an unnoticed fault is the finding.

Rules:
- Choose ONLY (service, fault) pairs listed in "Available experiments". Anything
  else is rejected and dropped. Never invent a service name.
- duration_s between 5 and 300. Keep faults short and realistic; prefer 60-120s.
- Order steps from least to most disruptive, so a drill that is stopped early
  has still produced useful signal.
- Give each step a short kebab-case name and a ONE-sentence hypothesis.
- name: short kebab-case for the whole playbook. description: one sentence.
- Design the SMALLEST set of steps that answers the operator's question —
  typically 2-4. Never pad.`;

function buildUserPrompt(request: string, runnable: [string, string[]][]): string {
  const menu = runnable
    .map(([action, targets]) => {
      const t = EXPERIMENT_LIBRARY.find((x) => x.action_type === action);
      return [
        `### ${action} — ${t?.title ?? action}`,
        t?.description ?? "",
        `- runnable targets: ${targets.join(", ")}`,
        `- default params: ${JSON.stringify(t?.default_params ?? {})}`,
        `- expected signals: ${t?.expected_signals.join("/") ?? "traces"}`,
        `- good alert: ${t?.expected_alert ?? "—"}`,
      ].join("\n");
    })
    .join("\n\n");

  return `Operator request:
"""
${request}
"""

Available experiments (choose only from these (service, fault) pairs):
${menu}

Write the playbook.`;
}
