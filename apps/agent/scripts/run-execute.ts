// Manual trigger for stage 03-execute. INJECTS REAL CHAOS into the target
// system (kills / throttles a container). No LLM cost.
//
//   pnpm --filter @firedrill/agent execute <experimentId>
//
// With no id, picks the most recent `planned` experiment. Requires the runner
// running (pnpm --filter @firedrill/runner dev) and RUNNER_SHARED_SECRET set.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { db } = await import("../src/lib/db");
const { runExecute } = await import("../src/pipeline/03-execute");

const supabase = db();

let experimentId = process.argv[2];
if (!experimentId) {
  const { data, error } = await supabase
    .from("experiments")
    .select("id, action_type, status, created_at")
    .eq("status", "planned")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  if (!data?.length) throw new Error("no planned experiments — run plan first");
  experimentId = data[0].id;
  console.log(`Using most recent planned experiment: ${experimentId} (${data[0].action_type})`);
}

const response = await runExecute(experimentId);
console.log("\n=== injected:");
console.log(`  action:    ${response.action_type}`);
console.log(`  container: ${response.target_container}`);
console.log(`  at:        ${response.started_at}`);
console.log(`  detail:    ${response.detail ?? ""}`);
