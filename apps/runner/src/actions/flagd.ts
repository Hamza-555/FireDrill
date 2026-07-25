// flagd-based fault injection — the mechanism behind the `errors` and `latency`
// actions.
//
// The OpenTelemetry demo ships feature flags that induce real failures
// (adFailure, paymentFailure, imageSlowLoad, …). flagd runs with
// `--uri file:./etc/flagd/demo.flagd.json` and hot-reloads when that file
// changes, so we inject a fault by flipping a flag's defaultVariant and revert
// by restoring it. Verified live: flipping adFailure raises the service's error
// rate in SigNoz within a reload cycle.
//
// This is safer and more realistic than external fault injection — the failures
// are the demo's own, exactly what its authors intended for chaos testing.
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ActionResult } from "./types";

function flagFilePath(): string {
  if (process.env.FLAGD_CONFIG_PATH) return process.env.FLAGD_CONFIG_PATH;
  // apps/runner/src/actions/flagd.ts -> repo root is four levels up.
  return fileURLToPath(
    new URL("../../../../demo/src/flagd/demo.flagd.json", import.meta.url),
  );
}

// ── Crash-durable restore ─────────────────────────────────────────
//
// Reverts live in this process's memory (a setTimeout), so a runner that dies
// mid-experiment cannot run them. For defaultVariant that is recoverable — boot
// resets every known chaos flag to "off". Targeting rules are NOT: they are the
// demo's own config, and a lost one is silent, permanent damage to the target
// system that no reset could reconstruct.
//
// So before touching a targeting rule we write the original to a sidecar. Boot
// replays it. The file is the record; process memory is only the fast path.
function restoreFilePath(): string {
  return `${flagFilePath()}.firedrill-restore.json`;
}

type SavedEntry = { defaultVariant?: unknown; targeting?: unknown };

function readSaved(): Record<string, SavedEntry> {
  const p = restoreFilePath();
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return {};
  }
}

function writeSaved(saved: Record<string, SavedEntry>): void {
  const p = restoreFilePath();
  if (!Object.keys(saved).length) {
    if (existsSync(p)) unlinkSync(p);
    return;
  }
  writeFileSync(p, JSON.stringify(saved, null, 2) + "\n");
}

// Flip a flag to `variant`, returning a revert that restores the prior value.
export function setFlagVariant(flag: string, variant: string): ActionResult {
  const path = flagFilePath();
  const json = JSON.parse(readFileSync(path, "utf8"));
  const entry = json.flags?.[flag];
  if (!entry) throw new Error(`flag "${flag}" not found in ${path}`);
  if (!(variant in (entry.variants ?? {}))) {
    throw new Error(`flag "${flag}" has no variant "${variant}"`);
  }

  const previous = entry.defaultVariant;
  entry.defaultVariant = variant;

  // A targeting rule OVERRIDES defaultVariant in flagd, so setting the default
  // on a flag that has one is a silent no-op. Observed live: productCatalogFailure
  // ships targeting that returns "off" down BOTH branches
  //   if product_id == "OLJCESPC7Z" then "off" else "off"
  // so the fault injected cleanly, reported success, and changed nothing — the
  // measured impact was 0 error spans out of 368 requests. Suspend the rule for
  // the duration and restore it verbatim, so the variant we set is the variant
  // that applies. Only one demo flag has targeting today, but this is handled
  // generally: a demo update adding one elsewhere must not quietly disarm us.
  const previousTargeting = entry.targeting;
  const hadTargeting =
    previousTargeting && Object.keys(previousTargeting).length > 0;

  if (hadTargeting) {
    // Record before mutating, so a crash between here and revert is recoverable.
    const saved = readSaved();
    saved[flag] = { defaultVariant: previous, targeting: previousTargeting };
    writeSaved(saved);
    delete entry.targeting;
  }

  writeFileSync(path, JSON.stringify(json, null, 2) + "\n");

  return {
    target: flag,
    detail:
      `flag ${flag}: ${previous} -> ${variant}` +
      (hadTargeting ? " (targeting rule suspended for the window)" : ""),
    revert: async () => {
      const j = JSON.parse(readFileSync(path, "utf8"));
      if (j.flags?.[flag]) {
        j.flags[flag].defaultVariant = previous;
        if (hadTargeting) j.flags[flag].targeting = previousTargeting;
        writeFileSync(path, JSON.stringify(j, null, 2) + "\n");
      }
      if (hadTargeting) {
        const saved = readSaved();
        delete saved[flag];
        writeSaved(saved);
      }
    },
  };
}

// ── Service -> flag mappings ──────────────────────────────────────
// Only services with a corresponding demo flag can take these faults; the
// runner refuses others with a clear message.

interface ErrorFlag {
  flag: string;
  percent: boolean; // percentage variants vs. a plain on/off flag
}

const ERROR_FLAGS: Record<string, ErrorFlag> = {
  ad: { flag: "adFailure", percent: false },
  cart: { flag: "cartFailure", percent: true },
  payment: { flag: "paymentFailure", percent: true },
  recommendation: { flag: "recommendationCacheFailure", percent: false },
  "product-catalog": { flag: "productCatalogFailure", percent: false },
};

// imageSlowLoad drives the frontend; intlShippingSlowdown drives shipping.
const LATENCY_FLAGS: Record<string, string> = {
  frontend: "imageSlowLoad",
  "frontend-web": "imageSlowLoad",
  "image-provider": "imageSlowLoad",
  shipping: "intlShippingSlowdown",
};

const PERCENT_VARIANTS: Array<[number, string]> = [
  [0.1, "10%"],
  [0.25, "25%"],
  [0.5, "50%"],
  [0.75, "75%"],
  [0.9, "90%"],
  [1, "100%"],
];

function nearestPercentVariant(rate: number): string {
  let best = PERCENT_VARIANTS[0];
  for (const v of PERCENT_VARIANTS) {
    if (Math.abs(v[0] - rate) < Math.abs(best[0] - rate)) best = v;
  }
  return best[1];
}

export function injectErrors(target: string, errorRate = 0.5): ActionResult {
  const spec = ERROR_FLAGS[target];
  if (!spec) {
    throw new Error(
      `no error-injection flag for "${target}" (supported: ${Object.keys(ERROR_FLAGS).join(", ")})`,
    );
  }
  const variant = spec.percent ? nearestPercentVariant(errorRate) : "on";
  const result = setFlagVariant(spec.flag, variant);

  // Say so when the requested rate is not what gets applied. Boolean flags have
  // no rate at all — adFailure is on/off and yields roughly 4% of requests, not
  // whatever was asked for. Silently dropping the parameter let the planner
  // write "injecting a 50% error rate" hypotheses that the audit then judged
  // against, producing confident nonsense about a fault that never happened at
  // that magnitude.
  if (!spec.percent) {
    result.detail += ` (on/off flag — requested rate ${Math.round(errorRate * 100)}% does not apply)`;
  }
  return result;
}

// ── Capability reporting ──────────────────────────────────────────
// Which services can take a flag-based fault RIGHT NOW. Derived from the flag
// file itself rather than a second hardcoded list, so a flag the demo removes
// (or adds) is reflected without anyone remembering to update a catalog.
export function flagCapabilities(): {
  errors: string[];
  latency: string[];
  flagsPresent: string[];
} {
  let present = new Set<string>();
  try {
    const json = JSON.parse(readFileSync(flagFilePath(), "utf8"));
    present = new Set(Object.keys(json.flags ?? {}));
  } catch (err) {
    console.error("flagCapabilities: cannot read flag file:", err);
    return { errors: [], latency: [], flagsPresent: [] };
  }
  return {
    errors: Object.entries(ERROR_FLAGS)
      .filter(([, spec]) => present.has(spec.flag))
      .map(([service]) => service),
    latency: Object.entries(LATENCY_FLAGS)
      .filter(([, flag]) => present.has(flag))
      .map(([service]) => service),
    flagsPresent: [...present].sort(),
  };
}

// Clear every chaos flag we know how to set.
//
// Reverts are scheduled in-process with setTimeout, so if the runner dies mid
// experiment — crash, Ctrl+C, a restart to pick up new code — the revert dies
// with it and the flag stays flipped. That is silent and expensive: it leaves
// the target system permanently faulted, poisons the baseline of every later
// experiment (a fault already on reads as "no change"), and can hold an alert
// firing forever. Observed live: imageSlowLoad stuck at 5sec and adFailure
// stuck on, both survivors of an earlier restart.
//
// Called at boot, before serving. Safe by construction: it only ever writes
// "off", and only to flags in our own maps.
export function resetAllChaosFlags(): string[] {
  const flags = [
    ...new Set([
      ...Object.values(ERROR_FLAGS).map((f) => f.flag),
      ...Object.values(LATENCY_FLAGS),
    ]),
  ];
  const cleared: string[] = [];

  // First, replay any targeting rule a dead run left suspended. This must come
  // before the defaultVariant sweep: the sidecar holds the flag's ORIGINAL
  // default too, and restoring the rule is what actually re-arms the demo's own
  // behaviour. Unlike a flipped variant, a lost targeting rule is unrecoverable
  // by any amount of resetting — the sidecar is the only copy.
  const saved = readSaved();
  for (const [flag, entry] of Object.entries(saved)) {
    try {
      const path = flagFilePath();
      const json = JSON.parse(readFileSync(path, "utf8"));
      const live = json.flags?.[flag];
      if (!live) continue;
      if (entry.targeting !== undefined) live.targeting = entry.targeting;
      if (entry.defaultVariant !== undefined) {
        live.defaultVariant = entry.defaultVariant;
      }
      writeFileSync(path, JSON.stringify(json, null, 2) + "\n");
      cleared.push(`${flag} (targeting rule restored)`);
    } catch (err) {
      console.error(`resetAllChaosFlags: restoring ${flag} failed:`, err);
    }
  }
  writeSaved({});

  for (const flag of flags) {
    try {
      const path = flagFilePath();
      const json = JSON.parse(readFileSync(path, "utf8"));
      const entry = json.flags?.[flag];
      if (!entry || entry.defaultVariant === "off") continue;
      cleared.push(`${flag} (was ${entry.defaultVariant})`);
      entry.defaultVariant = "off";
      writeFileSync(path, JSON.stringify(json, null, 2) + "\n");
    } catch (err) {
      console.error(`resetAllChaosFlags: ${flag} failed:`, err);
    }
  }
  return cleared;
}

export function injectLatency(target: string, latencyMs = 5000): ActionResult {
  const flag = LATENCY_FLAGS[target];
  if (!flag) {
    throw new Error(
      `no latency-injection flag for "${target}" (supported: ${Object.keys(LATENCY_FLAGS).join(", ")})`,
    );
  }
  // Both latency flags offer 5sec / 10sec variants.
  const variant = latencyMs >= 7500 ? "10sec" : "5sec";
  return setFlagVariant(flag, variant);
}
