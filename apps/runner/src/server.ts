// Chaos runner — the ONLY component that touches the target containers.
//
// Trust model: agent-only, authed by a shared secret header. It fails CLOSED —
// if RUNNER_SHARED_SECRET is unset the server refuses to start, so a
// misconfigured runner can never accept unauthenticated chaos requests.
//
// Every fault is time-boxed and auto-reverts: cpu-stress restores the prior CPU
// quota after duration_s, and any still-active fault is reverted on shutdown.
// A fault can never outlive its window, even if the agent disappears.
import "./lib/loadenv";
import { createServer, type IncomingMessage } from "node:http";
import { initOtel } from "@firedrill/otel";
import { RunnerRequest, ActionParams } from "@firedrill/shared";
import { killRestart } from "./actions/kill-restart";
import { cpuStress } from "./actions/cpu-stress";
import { latency } from "./actions/latency";
import { errors } from "./actions/errors";

initOtel("firedrill-runner");

const PORT = Number(process.env.RUNNER_PORT ?? 4100);
const SECRET = process.env.RUNNER_SHARED_SECRET;
if (!SECRET) {
  console.error("RUNNER_SHARED_SECRET is not set — refusing to start.");
  process.exit(1);
}

// Faults with a pending auto-revert, so shutdown can undo them all.
const activeReverts = new Map<string, () => Promise<void>>();

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 64_000) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (req.method === "GET" && req.url === "/health") {
    return json(200, { ok: true, activeFaults: activeReverts.size });
  }

  if (req.method !== "POST" || req.url !== "/inject") {
    return json(404, { ok: false, error: "not found" });
  }

  // Constant work regardless of correctness; a mismatch is still a hard refuse.
  if (req.headers["x-firedrill-secret"] !== SECRET) {
    return json(401, { ok: false, error: "unauthorized" });
  }

  try {
    const raw = JSON.parse(await readBody(req));
    const request = RunnerRequest.parse(raw);
    const params = ActionParams.parse(request.params);
    const startedAt = new Date().toISOString();

    let result;
    switch (request.action_type) {
      case "kill-restart":
        result = await killRestart(params.target_container);
        break;
      case "cpu-stress":
        result = await cpuStress(
          params.target_container,
          params.cpu_load_pct ?? 90,
        );
        break;
      case "errors":
        // flagd edit is synchronous; wrap so the dispatch stays uniform.
        result = errors(params.target_container, params.error_rate ?? 0.5);
        break;
      case "latency":
        result = latency(params.target_container, params.latency_ms ?? 5000);
        break;
      default:
        return json(400, {
          ok: false,
          error: `unknown action ${request.action_type}`,
        });
    }

    // Schedule the auto-revert (cpu-stress, flagd); kill-restart has none.
    if (result.revert) {
      const key = `${request.experiment_id}:${result.target}`;
      const revert = result.revert;
      activeReverts.set(key, revert);
      setTimeout(
        () => {
          activeReverts.delete(key);
          revert().catch((e) =>
            console.error(`auto-revert failed for ${key}:`, e),
          );
        },
        params.duration_s * 1000,
      ).unref();
    }

    return json(200, {
      ok: true,
      action_type: request.action_type,
      target_container: result.target,
      started_at: startedAt,
      detail: result.detail,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("inject failed:", message);
    return json(400, { ok: false, error: message });
  }
});

// Bind IPv4 explicitly. Binding the default (IPv6 ::) leaves Node's fetch —
// which resolves localhost to 127.0.0.1 first on Windows — unable to connect.
server.listen(PORT, "0.0.0.0", () => {
  console.log(`chaos runner listening on 0.0.0.0:${PORT}`);
});

// On shutdown, revert every still-active fault before exiting.
async function shutdown() {
  console.log(`reverting ${activeReverts.size} active fault(s) before exit…`);
  await Promise.allSettled([...activeReverts.values()].map((r) => r()));
  server.close(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
