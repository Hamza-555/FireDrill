// Manual trigger for stage 06-remediate (propose). Makes a live LLM call.
//
//   pnpm --filter @firedrill/agent remediate <experimentId>
//
// With no id, picks the most recent auditing experiment. Requires findings
// (run audit first). This only PROPOSES fixes (approval_state=pending); apply
// happens after approval, via the agent server.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { db } = await import("../src/lib/db");
const { runRemediate } = await import("../src/pipeline/06-remediate");

const supabase = db();
let experimentId = process.argv[2];
if (!experimentId) {
  const { data, error } = await supabase
    .from("experiments")
    .select("id, status, created_at")
    .eq("status", "auditing")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  if (!data?.length) throw new Error("no auditing experiments — run audit first");
  experimentId = data[0].id;
  console.log(`Proposing remediations for: ${experimentId}`);
}

const { remediations, remediationIds, usage } = await runRemediate(experimentId);
console.log(`\n=== ${remediations.remediations.length} remediations proposed:`);
remediations.remediations.forEach((r, i) => {
  console.log(`\n[${i + 1}] ${r.action_type}`);
  console.log(`    ${r.rationale}`);
  console.log(`    payload: ${JSON.stringify(r.payload)}`);
});
console.log(`\n=== persisted ${remediationIds.length} (approval_state=pending)`);
console.log(`=== tokens in/out: ${usage.tokens_in}/${usage.tokens_out}  cost: $${usage.cost_usd.toFixed(4)}`);
console.log(`\nApprove one in the web app; the agent server will apply it.`);
