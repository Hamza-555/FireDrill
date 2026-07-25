// Playbook I/O — load, validate, preview, save, and launch playbooks.
//
// A playbook is a YAML file an SRE writes, reviews, and commits (see
// packages/shared/src/playbook.ts for the schema and playbooks/*.yaml for
// worked examples). This module is the boundary between that file and the
// pipeline: everything here is deterministic and side-effect-light so a
// playbook can be checked in CI without touching SigNoz or injecting anything.
//
// The important behaviour is `previewPlaybook`: it resolves the playbook
// against the CURRENT service catalog and reports exactly what would run,
// including what got dropped and why. "It validated but silently matched zero
// services" is the failure mode that wastes an on-call engineer's afternoon, so
// preview treats that as a hard error rather than an empty success.
import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import {
  Playbook,
  expandPlaybook,
  checkGuardrails,
  isExplicit,
  resolveTargetServices,
  capabilityMap,
  type Capabilities,
  type ExpansionResult,
} from "@firedrill/shared";
import { db } from "./lib/db";

export interface LoadedPlaybook {
  playbook: Playbook;
  /** Where it came from, for error messages and provenance. */
  source: string;
}

/** Parse + validate a playbook from a YAML/JSON string. */
export function parsePlaybook(text: string, source = "<string>"): LoadedPlaybook {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    throw new Error(`${source}: not valid YAML — ${m}`);
  }
  if (raw === null || typeof raw !== "object") {
    throw new Error(`${source}: expected a YAML mapping at the top level`);
  }

  const parsed = Playbook.safeParse(raw);
  if (!parsed.success) {
    // Field-path errors, because "invalid playbook" alone is useless when the
    // file is 60 lines long.
    const detail = parsed.error.issues
      .map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(`${source}: playbook failed validation:\n${detail}`);
  }
  return { playbook: parsed.data, source };
}

/** Load a playbook from a file path. */
export async function loadPlaybookFile(path: string): Promise<LoadedPlaybook> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    throw new Error(`cannot read playbook "${path}": ${m}`);
  }
  return parsePlaybook(text, path);
}

/** The service catalog recon persisted, as SigNoz service names. */
export async function discoveredServices(orgId: string): Promise<string[]> {
  const { data, error } = await db()
    .from("services")
    .select("signoz_service_name")
    .eq("org_id", orgId)
    .order("signoz_service_name");
  if (error) throw new Error(`playbook: load services failed: ${error.message}`);
  return (data ?? []).map((r: { signoz_service_name: string }) => r.signoz_service_name);
}

export interface PlaybookPreview {
  mode: "explicit" | "ai";
  targets: string[];
  warnings: string[];
  /** Populated for explicit playbooks; AI playbooks have no steps to expand. */
  expansion: ExpansionResult | null;
  /** Fault types with at least one runnable target, for AI-mode playbooks. */
  runnable: Record<string, string[]>;
  /** Set when the playbook cannot safely run as written. */
  blocked: string | null;
}

/**
 * Resolve a playbook against the live catalog and report what WOULD happen.
 * Injects nothing, spends nothing, writes nothing.
 */
export function previewPlaybook(
  pb: Playbook,
  caps: Capabilities,
): PlaybookPreview {
  const targets = resolveTargetServices(pb.spec.targets, caps);
  const warnings: string[] = [];

  if (!caps.containers.length) {
    warnings.push("Service catalog is empty — run recon first.");
  }
  if (!targets.length) {
    warnings.push(
      "spec.targets matched no discovered service (check names, exclude list, and that recon has run).",
    );
  }

  if (isExplicit(pb)) {
    const expansion = expandPlaybook(pb, caps);
    const blocked = checkGuardrails(pb, expansion);
    return {
      mode: "explicit",
      targets,
      warnings: [...warnings, ...expansion.warnings],
      expansion,
      runnable: {},
      blocked,
    };
  }

  // AI mode: report the box the planner will be confined to.
  const allowed = pb.spec.plan.actions;
  const full = capabilityMap(caps);
  const runnable: Record<string, string[]> = {};
  for (const [action, list] of Object.entries(full)) {
    if (allowed.length && !allowed.includes(action as never)) continue;
    const inScope = list.filter((s) => targets.includes(s));
    if (inScope.length) runnable[action] = inScope;
  }

  const blocked = Object.keys(runnable).length
    ? null
    : "no runnable (service, fault) combination — the planner would have nothing to choose from";

  return { mode: "ai", targets, warnings, expansion: null, runnable, blocked };
}

/** Render a preview as an operator-readable block. */
export function formatPreview(pb: Playbook, p: PlaybookPreview): string {
  const out: string[] = [];
  out.push(`playbook: ${pb.metadata.name}  (${p.mode} mode)`);
  if (pb.metadata.description) out.push(`  ${pb.metadata.description}`);
  out.push("");
  out.push(`target services (${p.targets.length}): ${p.targets.join(", ") || "—"}`);

  if (p.mode === "explicit" && p.expansion) {
    out.push("");
    out.push(`experiments (${p.expansion.experiments.length}):`);
    p.expansion.experiments.forEach((e, i) => {
      const d = e.expected_detection;
      out.push(`  [${i + 1}] ${e.service_name} — ${e.action_type}  (${e.step_name})`);
      out.push(`      params: ${JSON.stringify(e.params)}`);
      out.push(
        `      expect: ${d.should_alert ? `${d.expected_alert_name ?? "(any alert)"} within ${d.max_time_to_detect_s}s` : "NO alert (documented blind spot)"} via ${d.expected_signals.join("/")}`,
      );
    });
    out.push("");
    out.push(
      `total injected fault: ${p.expansion.totalFaultSeconds}s ` +
        `(guardrail ${pb.spec.guardrails.max_total_fault_s}s)`,
    );
  } else {
    out.push("");
    out.push("planner may choose from:");
    const entries = Object.entries(p.runnable);
    if (!entries.length) out.push("  — nothing");
    for (const [action, list] of entries) {
      out.push(`  ${action}: ${list.join(", ")}`);
    }
    out.push("");
    out.push(`max experiments: ${pb.spec.plan.max_experiments}`);
    if (pb.spec.plan.focus) out.push(`focus: ${pb.spec.plan.focus}`);
  }

  out.push("");
  out.push(
    `execution: sequential, cooldown ${pb.spec.execution.cooldown_s}s, ` +
      `stop_on_failure=${pb.spec.execution.stop_on_failure}`,
  );
  out.push(
    `remediation: propose=${pb.spec.remediation.propose}, ` +
      `allow=${pb.spec.remediation.allow.join("/")} (apply always needs approval)`,
  );

  if (p.warnings.length) {
    out.push("");
    out.push("warnings:");
    for (const w of p.warnings) out.push(`  ! ${w}`);
  }
  if (p.blocked) {
    out.push("");
    out.push(`BLOCKED: ${p.blocked}`);
  }
  return out.join("\n");
}

/**
 * Launch a playbook by inserting an audit_runs row. The agent server picks it
 * up over Realtime exactly like a UI click — one execution path, not two.
 */
export async function launchPlaybook(
  orgId: string,
  pb: Playbook,
  playbookId: string | null = null,
): Promise<string> {
  const { data, error } = await db()
    .from("audit_runs")
    .insert({
      org_id: orgId,
      status: "requested",
      playbook: pb,
      playbook_id: playbookId,
    })
    .select("id")
    .single<{ id: string }>();
  if (error) throw new Error(`playbook: launch failed: ${error.message}`);
  return data.id;
}

/** Upsert a playbook into the org's saved library. */
export async function savePlaybook(
  orgId: string,
  pb: Playbook,
  source: "yaml" | "ai" | "ui" = "yaml",
  prompt: string | null = null,
): Promise<string> {
  const { data, error } = await db()
    .from("playbooks")
    .upsert(
      {
        org_id: orgId,
        name: pb.metadata.name,
        description: pb.metadata.description ?? null,
        spec: pb,
        source,
        prompt,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "org_id,name" },
    )
    .select("id")
    .single<{ id: string }>();
  if (error) throw new Error(`playbook: save failed: ${error.message}`);
  return data.id;
}
