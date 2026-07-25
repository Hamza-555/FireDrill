// Validate, preview, save, and launch a YAML playbook.
//
//   pnpm --filter @firedrill/agent playbook playbooks/checkout-drill.yaml
//   pnpm --filter @firedrill/agent playbook <file> --run     # launch it
//   pnpm --filter @firedrill/agent playbook <file> --save    # add to library
//
// Default is DRY RUN: it validates the file, resolves it against the live
// service catalog, and prints exactly what would happen — injecting nothing.
// You have to ask for --run. A playbook that is valid YAML but matches zero
// live services exits non-zero rather than reporting a cheerful nothing.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * `pnpm --filter` runs with cwd set to the package directory, so a path typed
 * relative to the repo root ("playbooks/x.yaml") would not resolve. Try the
 * directory the user actually typed the command in (pnpm exports INIT_CWD),
 * then cwd, then the repo root — so the documented command works from anywhere.
 */
function resolvePlaybookPath(p: string): string {
  if (isAbsolute(p)) return p;
  const candidates = [
    process.env.INIT_CWD ? resolve(process.env.INIT_CWD, p) : null,
    resolve(process.cwd(), p),
    resolve(REPO_ROOT, p),
  ].filter((c): c is string => c !== null);
  return candidates.find((c) => existsSync(c)) ?? candidates[0];
}

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const file = args.find((a) => !a.startsWith("--"));

if (!file) {
  console.error(
    "usage: pnpm --filter @firedrill/agent playbook <file.yaml> [--run] [--save]",
  );
  process.exit(2);
}

const { db } = await import("../src/lib/db");
const {
  loadPlaybookFile,
  previewPlaybook,
  formatPreview,
  launchPlaybook,
  savePlaybook,
} = await import("../src/playbook-io");
const { discoveredCapabilities } = await import("../src/lib/capabilities");

const supabase = db();
const { data: orgs, error } = await supabase.from("orgs").select("id, name");
if (error) throw error;
const org = orgs?.[0];
if (!org) throw new Error("no org found — is the seed applied?");

const { playbook } = await loadPlaybookFile(resolvePlaybookPath(file));
const caps = await discoveredCapabilities(org.id);
const preview = previewPlaybook(playbook, caps);

console.log(`\n${formatPreview(playbook, preview)}\n`);

if (preview.blocked) {
  console.error(`refusing to run: ${preview.blocked}`);
  process.exit(1);
}

if (flags.has("--save")) {
  const id = await savePlaybook(org.id, playbook, "yaml");
  console.log(`saved to library: ${id}`);
}

if (flags.has("--run")) {
  const runId = await launchPlaybook(org.id, playbook);
  console.log(`launched audit run ${runId} — the agent server picks it up now.`);
  console.log("(the agent must be running: pnpm --filter @firedrill/agent start)");
} else {
  console.log("dry run — pass --run to execute, --save to add to the library.");
}
