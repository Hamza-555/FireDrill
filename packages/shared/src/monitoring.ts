// What FireDrill's two write targets currently look like, as a snapshot the
// web can read.
//
// The browser must never hold a SigNoz admin key or an n8n API key — the same
// reason it never holds the Supabase service-role key. So the agent polls both
// systems and mirrors the answer into `monitoring_state`, and the web renders
// it through the RLS-scoped client it already uses for everything else. This
// is exactly the pattern `system_capabilities` established for the runner.
//
// It is a VIEW, never an authority: 04-observe still asks SigNoz directly at
// detection time, and 06-remediate still checks live before proposing. A stale
// row here can make the page look wrong; it can never make a drill act wrong.
import { z } from "zod";

export const SigNozRuleView = z.object({
  id: z.string(),
  name: z.string(),
  /** SigNoz's own rule state: "firing" | "inactive" | "disabled" | null. */
  state: z.string().nullable(),
  disabled: z.boolean(),
  /** True when this rule is one FireDrill created (labels.firedrill). */
  ours: z.boolean().default(false),
});
export type SigNozRuleView = z.infer<typeof SigNozRuleView>;

export const N8nWorkflowView = z.object({
  id: z.string(),
  name: z.string(),
  active: z.boolean(),
  /** Status of its most recent execution: "success" | "error" | null. */
  last_status: z.string().nullable(),
  last_run_at: z.string().nullable(),
  /** Failed executions in the last 24h — for a watchdog, failures ARE alerts. */
  failures_24h: z.number().int().default(0),
  runs_24h: z.number().int().default(0),
});
export type N8nWorkflowView = z.infer<typeof N8nWorkflowView>;

export const MonitoringState = z.object({
  signoz: z.object({
    // Carried in the payload so the web can deep-link without needing the
    // origin as a build-time VITE_ variable.
    url: z.string(),
    reachable: z.boolean(),
    rules: z.array(SigNozRuleView).default([]),
    /** Alert names currently firing. */
    firing: z.array(z.string()).default([]),
  }),
  n8n: z.object({
    url: z.string(),
    /** False when N8N_API_KEY is unset — the watchdog path is simply off. */
    configured: z.boolean(),
    reachable: z.boolean(),
    workflows: z.array(N8nWorkflowView).default([]),
  }),
  // The chaos runner. Included here because "can FireDrill still break
  // anything" is a health question, and the answer is only knowable by asking
  // the runner — which the browser cannot do (no shared secret, and the runner
  // is not a public surface).
  runner: z.object({
    url: z.string(),
    reachable: z.boolean(),
    /** Compose project it resolved as the system under test. */
    project: z.string().nullable(),
    attackable: z.number().int().default(0),
    /** Present but refused, because breaking them would break the harness. */
    denied: z.array(z.string()).default([]),
  }),
  updated_at: z.string(),
});
export type MonitoringState = z.infer<typeof MonitoringState>;

export const EMPTY_MONITORING: MonitoringState = {
  signoz: { url: "", reachable: false, rules: [], firing: [] },
  n8n: { url: "", configured: false, reachable: false, workflows: [] },
  runner: { url: "", reachable: false, project: null, attackable: 0, denied: [] },
  updated_at: "",
};
