// Manual trigger for stage 01-recon against live SigNoz + Supabase.
//
//   pnpm --filter @firedrill/agent recon
//
// Uses the first org in the DB (single-tenant in practice for the demo).
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { db } = await import("../src/lib/db");
const { runRecon } = await import("../src/pipeline/01-recon");

const supabase = db();

const { data: orgs, error } = await supabase.from("orgs").select("id, name");
if (error) throw error;
const org = orgs?.[0];
if (!org) throw new Error("no org found — is the seed applied?");

// Window in minutes (default 30). Pass a wider window when the target app has
// been idle, e.g. `recon 1440` for the last 24h.
const windowMin = Number(process.argv[2]) || 30;
const { graph, stats, mcpServices } = await runRecon(org.id, windowMin);

console.log(`\n=== recon for org "${org.name}" (${org.id})`);
console.log(`services (${graph.services.length}):  ▶ = entry point`);
for (const s of graph.services) {
  const st = stats.find((x) => x.service === s.name);
  console.log(
    `  ${s.is_entry_point ? "▶" : " "} ${s.name.padEnd(18)} reqs=${String(st?.requestCount ?? 0).padStart(5)}  errRate=${((st?.errorRate ?? 0) * 100).toFixed(1)}%  p99=${(st?.p99LatencyMs ?? 0).toFixed(0)}ms`,
  );
}
console.log(`edges (${graph.edges.length}):`);
for (const e of graph.edges) console.log(`  ${e.from_service} -> ${e.to_service}`);
console.log(
  `\nMCP cross-check (signoz_list_services via SigNoz MCP server): ${mcpServices.length} services` +
    (mcpServices.length ? ` — ${mcpServices.join(", ")}` : " (none in window)"),
);

const { data: svcRows } = await supabase
  .from("services")
  .select("signoz_service_name")
  .eq("org_id", org.id);
const { data: edgeRows } = await supabase
  .from("topology_edges")
  .select("from_service")
  .eq("org_id", org.id);
console.log(`\nDB after persist: ${svcRows?.length} service rows, ${edgeRows?.length} edge rows`);
