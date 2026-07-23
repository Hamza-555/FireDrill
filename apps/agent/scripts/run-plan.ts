// Manual trigger for stage 02-plan. Makes a live LLM call — costs tokens.
//
//   pnpm --filter @firedrill/agent plan
//
// Requires ANTHROPIC_API_KEY in the repo-root .env and a populated service
// catalog (run recon first).
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { db } = await import("../src/lib/db");
const { runPlan } = await import("../src/pipeline/02-plan");

const supabase = db();

const { data: orgs, error } = await supabase.from("orgs").select("id, name");
if (error) throw error;
const org = orgs?.[0];
if (!org) throw new Error("no org found — is the seed applied?");

console.log(`Planning experiments for "${org.name}"…\n`);
const { plan, experimentIds, usage } = await runPlan(org.id, { windowMinutes: 30 });

console.log(`reasoning: ${plan.reasoning}\n`);
console.log(`=== ${plan.experiments.length} experiments designed:`);
plan.experiments.forEach((e, i) => {
  const d = e.expected_detection;
  console.log(`\n[${i + 1}] ${e.service_name} — ${e.action_type}`);
  console.log(`    hypothesis: ${e.hypothesis}`);
  console.log(`    params: ${JSON.stringify(e.params)}`);
  console.log(
    `    expect alert: ${d.should_alert ? (d.expected_alert_name ?? "(unnamed)") : "NO"} within ${d.max_time_to_detect_s}s via ${d.expected_signals.join("/")}`,
  );
  console.log(`    blast radius: ${e.blast_radius}`);
});

console.log(`\n=== persisted ${experimentIds.length} experiments (status=planned)`);
console.log(
  `=== tokens in/out: ${usage.tokens_in}/${usage.tokens_out}  cost: $${usage.cost_usd.toFixed(4)}`,
);
