// Manual trigger for stage 04-observe. Reads SigNoz; no chaos, no LLM cost.
//
//   pnpm --filter @firedrill/agent observe <experimentId>
//
// With no id, picks the most recent running/observing experiment. Pass
// --nowait to read a historical window without live-polling for alerts.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { db } = await import("../src/lib/db");
const { runObserve } = await import("../src/pipeline/04-observe");

const supabase = db();
// Only real CLI args — argv[0]/[1] are node + this script path, and the script
// path ("…run-observe.ts") also has a hyphen and length > 20, which the old
// heuristic mistook for an experiment id. Match a proper UUID instead.
const args = process.argv.slice(2);
const noWait = args.includes("--nowait");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let experimentId = args.find((a) => UUID.test(a));

if (!experimentId) {
  const { data, error } = await supabase
    .from("experiments")
    .select("id, status, created_at")
    .in("status", ["running", "observing"])
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  if (!data?.length) throw new Error("no running/observing experiments — run execute first");
  experimentId = data[0].id;
  console.log(`Observing most recent experiment: ${experimentId}`);
}

const facts = await runObserve(experimentId, { noWait });

const i = facts.impact;
const d = facts.detection;
console.log(`\n=== impact (${facts.window_start} → ${facts.window_end})`);
console.log(`  error rate:  ${(i.error_rate_before * 100).toFixed(1)}% -> ${(i.error_rate_during * 100).toFixed(1)}%`);
console.log(`  p99 latency: ${i.p99_latency_ms_before.toFixed(0)}ms -> ${i.p99_latency_ms_during.toFixed(0)}ms`);
console.log(`  error logs during: ${i.error_log_count_during}`);
console.log(`=== detection`);
console.log(`  alert fired: ${d.alert_fired ? `YES (${d.alert_name}, ${d.time_to_detect_s}s)` : "NO — blind spot"}`);
console.log(`  matched expected alert: ${d.matched_expected_alert}`);
