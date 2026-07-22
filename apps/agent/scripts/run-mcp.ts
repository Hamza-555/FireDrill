// Prove the SigNoz MCP integration end-to-end: connect to the hosted MCP
// server, list its tools, and discover services via the signoz_list_services
// tool — the same call recon makes.
//
//   pnpm --filter @firedrill/agent mcp
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { listSignozMcpTools, listServicesViaMcp, closeMcp } = await import(
  "@firedrill/signoz"
);

console.log("Connecting to the SigNoz MCP server…");
const tools = await listSignozMcpTools();
console.log(`\n✅ connected — ${tools.length} tools exposed. Sample:`);
console.log("  " + tools.slice(0, 10).join(", ") + " …");

console.log("\nCalling signoz_list_services via MCP…");
const services = await listServicesViaMcp("24h");
console.log(`✅ ${services.length} services discovered via MCP:`);
console.log("  " + services.join(", "));

await closeMcp();
console.log("\nMCP round-trip OK.");
