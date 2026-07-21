// Generate a shareable resilience report for the first org.
//
//   pnpm --filter @firedrill/agent report
//
// Deterministic (no LLM). Prints the public share URL to open at /r/<slug>.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { db } = await import("../src/lib/db");
const { generateReport } = await import("../src/report");

const supabase = db();
const { data: orgs, error } = await supabase.from("orgs").select("id, name");
if (error) throw error;
const org = orgs?.[0];
if (!org) throw new Error("no org found — is the seed applied?");

const { id, slug, content_md } = await generateReport(org.id);

console.log(`\n=== report generated for "${org.name}"`);
console.log(`report id: ${id}`);
console.log(`share slug: ${slug}`);
console.log(`public URL: /r/${slug}  (web app, no auth)`);
console.log(`\n--- content_md (${content_md.length} chars) ---\n`);
console.log(content_md);
