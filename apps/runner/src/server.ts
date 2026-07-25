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
import { pause } from "./actions/pause";
import { memoryPressure } from "./actions/memory-pressure";
import { networkPartition } from "./actions/network-partition";
import { resetAllChaosFlags } from "./actions/flagd";
import { getCapabilities, assertTargetAllowed } from "./lib/capabilities";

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

  // What the planner is allowed to choose from. Unauthenticated on purpose:
  // it reveals only container names the operator already knows, and requiring
  // the secret here would mean the web app could never show the catalog.
  if (req.method === "GET" && req.url === "/capabilities") {
    try {
      return json(200, { ok: true, ...(await getCapabilities()) });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return json(503, { ok: false, error: `docker unreachable: ${message}` });
    }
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

    // Enforced here, not only at planning time: the planner is an LLM and the
    // /inject endpoint is the actual trust boundary.
    assertTargetAllowed(params.target_container);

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
      case "pause":
        result = await pause(params.target_container);
        break;
      case "memory-pressure":
        result = await memoryPressure(
          params.target_container,
          params.memory_limit_pct ?? 25,
        );
        break;
      case "network-partition":
        result = await networkPartition(params.target_container);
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
// A second runner would fight the first for the port and, worse, for the flagd
// file and container state. Binding is already the mutex — this just makes the
// failure readable instead of a raw EADDRINUSE stack trace.
server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `\nAnother FireDrill runner is already running (port ${PORT} is taken).\n` +
        `Refusing to start a second one — two runners race on chaos state.\n` +
        `\`turbo run dev\` already runs the runner.\n`,
    );
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, "0.0.0.0", () => {
  // Clean slate: a previous run that was killed mid-experiment leaves its
  // flag flipped, because reverts live in this process's memory.
  const cleared = resetAllChaosFlags();
  if (cleared.length) {
    console.log(`cleared leaked chaos flag(s) from a previous run: ${cleared.join(", ")}`);
  }
  console.log(`chaos runner listening on 0.0.0.0:${PORT}`);
});

// On shutdown, revert every still-active fault before exiting.
//
// Bounded, and it always exits. Reverts touch Docker and the flagd file, and
// server.close() only fires once every keep-alive connection drains — any of
// which can hang, leaving an orphan process holding the port while the target
// system stays faulted. Give the reverts a real budget (they matter: an
// un-reverted cpu-stress quota or a stopped container does not fix itself),
// then leave regardless. A second Ctrl+C exits immediately.
let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) {
    console.log(`\n${signal} again — exiting now.`);
    process.exit(1);
  }
  shuttingDown = true;
  console.log(`\n${signal} — reverting ${activeReverts.size} active fault(s)…`);

  const timer = setTimeout(() => {
    console.warn("runner: revert timed out — exiting anyway.");
    process.exit(1);
  }, 15_000);
  timer.unref();

  await Promise.race([
    Promise.allSettled([...activeReverts.values()].map((r) => r())),
    new Promise((r) => setTimeout(r, 15_000)),
  ]).catch(() => {});

  server.close();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
