// Side-effect module: load the repo-root .env before anything reads process.env.
// Imported FIRST in long-running entrypoints (server.ts) so env is populated
// before @firedrill/otel / db() evaluate. The scripts/ runners load dotenv
// themselves; this is the equivalent for `pnpm --filter @firedrill/agent start`.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../../.env", import.meta.url)) });
