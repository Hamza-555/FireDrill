// Manual trigger for stage 05-audit. Makes a live LLM call — costs tokens.
//
//   pnpm --filter @firedrill/agent audit <experimentId>
//
// With no id, picks the most recent observing/auditing experiment. Requires
// observation facts on the timeline (run observe first).
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { db } = await import("../src/lib/db");
const { runAudit } = await import("../src/pipeline/05-audit");

const supabase = db();
let experimentId = process.argv[2];
if (!experimentId) {
  const { data, error } = await supabase
    .from("experiments")
    .select("id, status, created_at")
    .in("status", ["observing", "auditing"])
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  if (!data?.length) throw new Error("no observing/auditing experiments — run observe first");
  experimentId = data[0].id;
  console.log(`Auditing most recent experiment: ${experimentId}`);
}

const { audit, findingIds, usage } = await runAudit(experimentId);
console.log(`\nsummary: ${audit.summary}\n`);
console.log(`=== ${audit.findings.length} findings:`);
audit.findings.forEach((f, i) => {
  console.log(`\n[${i + 1}] (${f.severity}) ${f.kind} — ${f.title}`);
  console.log(`    ${f.explanation_md.split("\n")[0]}`);
});
console.log(`\n=== persisted ${findingIds.length} findings`);
console.log(`=== tokens in/out: ${usage.tokens_in}/${usage.tokens_out}  cost: $${usage.cost_usd.toFixed(4)}`);
