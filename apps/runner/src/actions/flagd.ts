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
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ActionResult } from "./types";

function flagFilePath(): string {
  if (process.env.FLAGD_CONFIG_PATH) return process.env.FLAGD_CONFIG_PATH;
  // apps/runner/src/actions/flagd.ts -> repo root is four levels up.
  return fileURLToPath(
    new URL("../../../../demo/src/flagd/demo.flagd.json", import.meta.url),
  );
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
  writeFileSync(path, JSON.stringify(json, null, 2) + "\n");

  return {
    target: flag,
    detail: `flag ${flag}: ${previous} -> ${variant}`,
    revert: async () => {
      const j = JSON.parse(readFileSync(path, "utf8"));
      if (j.flags?.[flag]) {
        j.flags[flag].defaultVariant = previous;
        writeFileSync(path, JSON.stringify(j, null, 2) + "\n");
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
  return setFlagVariant(spec.flag, variant);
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
