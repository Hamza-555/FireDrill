// Side-effect module: load the repo-root .env before anything reads process.env.
// Imported FIRST in server.ts so env is populated before initOtel / the
// RUNNER_SHARED_SECRET fail-closed check evaluate. Mirrors
// apps/agent/src/lib/loadenv.ts — the scripts/ runners load dotenv themselves.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";

config({ path: fileURLToPath(new URL("../../../../.env", import.meta.url)) });
