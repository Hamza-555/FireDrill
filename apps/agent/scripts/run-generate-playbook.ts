// Generate a playbook from a plain-English request (#5). Makes a live LLM call.
//
//   pnpm --filter @firedrill/agent generate "verify ad still detects 3s latency"
//   pnpm --filter @firedrill/agent generate "<ask>" --save   # add to library
//   pnpm --filter @firedrill/agent generate "<ask>" -o my-drill.yaml
//
// Prints the generated playbook as YAML for review. It is NOT executed:
// generation drafts, a human approves, `playbook <file> --run` executes.
import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const args = process.argv.slice(2);
const outIdx = args.findIndex((a) => a === "-o" || a === "--out");
const outPath = outIdx >= 0 ? args[outIdx + 1] : null;
const save = args.includes("--save");
// Everything that isn't a flag or the value consumed by -o. Guard the outIdx
// arithmetic: with no -o present outIdx is -1, and `outIdx + 1` would silently
// swallow the first word of the request.
const outValueIdx = outIdx >= 0 ? outIdx + 1 : -1;
const request = args
  .filter((a, i) => !a.startsWith("-") && i !== outValueIdx)
  .join(" ")
  .trim();

if (!request) {
  console.error(
    'usage: pnpm --filter @firedrill/agent generate "<what to test>" [--save] [-o file.yaml]',
  );
  process.exit(2);
}

const { stringify } = await import("yaml");
const { db } = await import("../src/lib/db");
const { previewPlaybook, formatPreview, savePlaybook } = await import(
  "../src/playbook-io"
);
const { discoveredCapabilities } = await import("../src/lib/capabilities");
const { generatePlaybook } = await import("../src/playbook-ai");

const supabase = db();
const { data: orgs, error } = await supabase.from("orgs").select("id, name");
if (error) throw error;
const org = orgs?.[0];
if (!org) throw new Error("no org found — is the seed applied?");

const caps = await discoveredCapabilities(org.id);
console.log(`Generating a playbook for "${org.name}"…\n`);

const { playbook, reasoning, warnings, usage } = await generatePlaybook(
  org.id,
  request,
  caps,
);

console.log(`reasoning: ${reasoning}\n`);
for (const w of warnings) console.warn(`! ${w}`);

const yaml = stringify(playbook);
console.log(`--- generated playbook ---\n`);
console.log(yaml);

const preview = previewPlaybook(playbook, caps);
console.log(`--- preview ---\n`);
console.log(formatPreview(playbook, preview));

if (outPath) {
  await writeFile(outPath, yaml, "utf8");
  console.log(`\nwritten to ${outPath}`);
}
if (save) {
  const id = await savePlaybook(org.id, playbook, "ai", request);
  console.log(`saved to library: ${id}`);
}

console.log(
  `\ntokens in/out: ${usage.tokens_in}/${usage.tokens_out}  cost: $${usage.cost_usd.toFixed(4)}`,
);
console.log("Review it, then run: pnpm --filter @firedrill/agent playbook <file> --run");
