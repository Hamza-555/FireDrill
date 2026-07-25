// Docker access + the chaos-safety allowlist.
//
// SAFETY (CLAUDE.md hard rule): the runner may only act on containers that
// belong to the target-system compose project. resolveDemoContainer refuses
// anything without label com.docker.compose.project=<target project>, so the
// runner physically cannot kill FireDrill's own services, SigNoz, other
// projects, or system containers — regardless of what it's asked to do.
//
// Which project that is gets RESOLVED here, once, and everything else asks.
// It used to be a `?? "demo"` default duplicated in two files — a name you get
// only because the demo happens to sit in a directory called `demo/`. Clone the
// repo anywhere else and Compose names the project after that directory
// instead; the runner then matched zero containers and reported, cheerfully,
// that nothing was breakable, which is a hard failure to diagnose from the
// outside. Worse, two copies of a safety boundary can drift apart.
import Docker from "dockerode";
import { containerFor } from "@firedrill/shared";

export const PROJECT_LABEL = "com.docker.compose.project";
export const SERVICE_LABEL = "com.docker.compose.service";

// Never a target: these are the observing/automation plane, not the system
// under test. SigNoz is the observer — attacking it takes down the thing doing
// the measuring. n8n runs the out-of-band watchdog, so breaking it would
// disable the one detector that survives a telemetry blackout. FireDrill's own
// services are, obviously, not to be attacked by FireDrill.
const OBSERVER = /signoz|n8n|firedrill/i;

const CONFIGURED_PROJECT = process.env.RUNNER_COMPOSE_PROJECT;

let docker: Docker | null = null;

export function getDocker(): Docker {
  if (docker) return docker;
  // dockerode picks the Windows named pipe or the unix socket automatically;
  // DOCKER_HOST overrides both when set.
  docker = new Docker();
  return docker;
}

export interface ContainerInfo {
  Id?: string;
  Labels?: Record<string, string>;
  Names?: string[];
}

export function serviceNameOf(c: ContainerInfo): string {
  return c.Labels?.[SERVICE_LABEL] ?? (c.Names?.[0] ?? "").replace(/^\//, "");
}

export function groupByProject(
  list: ContainerInfo[],
): Map<string, ContainerInfo[]> {
  const byProject = new Map<string, ContainerInfo[]>();
  for (const c of list) {
    const project = c.Labels?.[PROJECT_LABEL];
    if (!project) continue; // not compose-managed; never a target
    const bucket = byProject.get(project);
    if (bucket) bucket.push(c);
    else byProject.set(project, [c]);
  }
  return byProject;
}

// Announce the auto-detected project once, not on every capability poll.
let announced = "";

/**
 * The Compose project that IS the system under test.
 *
 * Honours RUNNER_COMPOSE_PROJECT when set; otherwise detects it, which is what
 * lets a fresh clone work with no configuration. Throws rather than guessing
 * when the answer is ambiguous — choosing wrong here means injecting a fault
 * into something nobody asked us to touch.
 */
export function resolveTargetProject(
  byProject: Map<string, ContainerInfo[]>,
): string {
  const running = [...byProject.keys()].sort();

  if (CONFIGURED_PROJECT) {
    if (byProject.has(CONFIGURED_PROJECT)) return CONFIGURED_PROJECT;
    throw new Error(
      `RUNNER_COMPOSE_PROJECT="${CONFIGURED_PROJECT}" matches no running ` +
        `containers. Running Compose projects: ${running.join(", ") || "(none)"}. ` +
        `Start the target system, or set RUNNER_COMPOSE_PROJECT to one of those.`,
    );
  }

  const candidates = running.filter((p) => !OBSERVER.test(p));
  if (candidates.length === 1) {
    if (announced !== candidates[0]) {
      announced = candidates[0];
      console.log(
        `runner: target system is Compose project "${candidates[0]}" (auto-detected)`,
      );
    }
    return candidates[0];
  }
  if (!candidates.length) {
    throw new Error(
      `No target system is running. Compose projects found: ` +
        `${running.join(", ") || "(none)"} — SigNoz's own stack is excluded, ` +
        `since it is the observer, not the system under test. Bring the demo up first.`,
    );
  }
  throw new Error(
    `Several Compose projects are running (${candidates.join(", ")}) and it is ` +
      `not safe to guess which one to attack. Set RUNNER_COMPOSE_PROJECT to name it.`,
  );
}

/** Running containers of the target project, and which project that is. */
export async function inspectTargetProject(): Promise<{
  project: string;
  containers: ContainerInfo[];
}> {
  const list = (await getDocker().listContainers({
    all: false, // running only — a stopped container cannot take a fault
  })) as ContainerInfo[];
  const byProject = groupByProject(list);
  const project = resolveTargetProject(byProject);
  return { project, containers: byProject.get(project) ?? [] };
}

export interface DemoContainer {
  id: string;
  name: string; // container name, no leading slash
  service: string; // compose service label
  handle: Docker.Container;
}

export async function resolveDemoContainer(
  target: string,
): Promise<DemoContainer> {
  // Recon reports trace service names; the runner acts on containers. The alias
  // map lives in @firedrill/shared so both sides resolve names identically.
  const wanted = containerFor(target);
  const d = getDocker();

  // Identify the project from RUNNING containers only — a long-dead project
  // left over from an old `compose up` must not make the choice ambiguous, or
  // worse, win it.
  const { project } = await inspectTargetProject();

  // Then look inside it with `all: true`, unlike capability detection: a
  // stopped container is not a valid target, but it is a valid thing to act on
  // — the revert of a kill-restart must find a container that is, by design,
  // currently down.
  const scoped = (await d.listContainers({
    all: true,
    filters: { label: [`${PROJECT_LABEL}=${project}`] },
  })) as ContainerInfo[];

  const match = scoped.find((c) => {
    const names = (c.Names ?? []).map((n) => n.replace(/^\//, ""));
    return names.includes(wanted) || c.Labels?.[SERVICE_LABEL] === wanted;
  });

  if (!match) {
    const available = scoped.map(serviceNameOf).filter(Boolean).sort().join(", ");
    throw new Error(
      `target "${target}" is not a container in compose project "${project}". ` +
        `Allowed services: ${available || "(none running)"}`,
    );
  }

  return {
    id: match.Id ?? "",
    name: (match.Names?.[0] ?? `/${wanted}`).replace(/^\//, ""),
    service: match.Labels?.[SERVICE_LABEL] ?? wanted,
    handle: d.getContainer(match.Id ?? ""),
  };
}
