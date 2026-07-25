// Create the agent's own observability dashboard in SigNoz.
//
//   pnpm --filter @firedrill/agent self-dashboard
//
// Idempotent: run it twice and you get the same board back, not two of them.
//
// This is the self-observability claim made checkable. FireDrill's LLM calls
// carry OpenTelemetry GenAI semconv attributes, ship to SigNoz like any other
// service's telemetry, and this stands up the dashboard that reads them —
// through the same write path the Remediation Agent uses on your monitoring.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const { createSelfObservabilityDashboard } = await import("@firedrill/signoz");

const board = await createSelfObservabilityDashboard();

console.log(
  board.alreadyExisted
    ? `\nAlready exists — "${board.title}"`
    : `\nCreated "${board.title}"`,
);
console.log(`  ${board.url}\n`);

if (!board.alreadyExisted) {
  console.log(
    "Panels are empty until the agent has made some LLM calls. Run an audit\n" +
      "(or `pnpm --filter @firedrill/agent plan`) and refresh.\n",
  );
}
