// Score every service for the first org from its audited experiments.
//
//   pnpm --filter @firedrill/agent score
//
// Deterministic (no LLM). Backfills services.resilience_score /
// observability_score so the report scorecards fill in. Prints the results.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { db } = await import("../src/lib/db");
const { scoreServices } = await import("../src/score");

const supabase = db();
const { data: orgs, error } = await supabase.from("orgs").select("id, name");
if (error) throw error;
const org = orgs?.[0];
if (!org) throw new Error("no org found — is the seed applied?");

const scores = await scoreServices(org.id);

console.log(`\n=== scored ${scores.length} service(s) for "${org.name}"\n`);
for (const s of scores) {
  const res = s.resilience_score == null ? "  —" : `${s.resilience_score}`.padStart(3);
  const obs = s.observability_score == null ? "  —" : `${s.observability_score}`.padStart(3);
  const tag = s.tested
    ? `res ${res}/100  obs ${obs}/100  (${s.resilience_gaps} res gap, ${s.observability_gaps} obs gap)`
    : "not yet tested";
  console.log(`  ${s.name.padEnd(24)} ${tag}`);
}
