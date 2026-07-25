// Run supabase/seed.sql — demo org, placeholder services, one sample
// experiment with a timeline, so the UI is not empty before the agent's first
// run.
//
//   pnpm db:seed
//
// Sign up in the web app first: the seed attaches the earliest auth user as
// admin of the demo org. It is guarded, so running it twice is a no-op.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { connect, fail } from "./lib/pg.mjs";

const SEED = fileURLToPath(new URL("../supabase/seed.sql", import.meta.url));

async function main(): Promise<void> {
  const client = await connect();
  // seed.sql raises NOTICE to say what it did (or that it skipped); surface it
  // rather than exiting silently and leaving the operator guessing.
  client.on("notice", (n) => console.log(n.message));
  try {
    await client.query(readFileSync(SEED, "utf8"));
    console.log("Seed complete.");
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
