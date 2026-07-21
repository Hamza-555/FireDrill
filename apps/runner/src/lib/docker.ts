// Docker access + the chaos-safety allowlist.
//
// SAFETY (CLAUDE.md hard rule): the runner may only act on containers that
// belong to the target-system compose project. resolveDemoContainer refuses
// anything without label com.docker.compose.project=<PROJECT>, so the runner
// physically cannot kill FireDrill's own services, other projects, or system
// containers — regardless of what it's asked to do.
import Docker from "dockerode";

// The demo's compose project name (dir basename). Override if you renamed it.
const PROJECT = process.env.RUNNER_COMPOSE_PROJECT ?? "demo";

let docker: Docker | null = null;

export function getDocker(): Docker {
  if (docker) return docker;
  // dockerode picks the Windows named pipe or the unix socket automatically;
  // DOCKER_HOST overrides both when set.
  docker = new Docker();
  return docker;
}

// A few trace/service names differ from the container name. Recon reports the
// trace service name; the runner acts on containers.
const NAME_ALIASES: Record<string, string> = {
  "frontend-web": "frontend",
};

export interface DemoContainer {
  id: string;
  name: string; // container name, no leading slash
  service: string; // compose service label
  handle: Docker.Container;
}

export async function resolveDemoContainer(
  target: string,
): Promise<DemoContainer> {
  const wanted = NAME_ALIASES[target] ?? target;
  const d = getDocker();
  const list = await d.listContainers({
    all: true,
    filters: { label: [`com.docker.compose.project=${PROJECT}`] },
  });

  const match = list.find((c) => {
    const names = (c.Names ?? []).map((n) => n.replace(/^\//, ""));
    const service = c.Labels?.["com.docker.compose.service"];
    return names.includes(wanted) || service === wanted;
  });

  if (!match) {
    const available = list
      .map((c) => c.Labels?.["com.docker.compose.service"])
      .filter((s): s is string => Boolean(s))
      .sort()
      .join(", ");
    throw new Error(
      `target "${target}" is not a container in compose project "${PROJECT}". ` +
        `Allowed services: ${available || "(none running)"}`,
    );
  }

  return {
    id: match.Id,
    name: (match.Names?.[0] ?? `/${wanted}`).replace(/^\//, ""),
    service: match.Labels?.["com.docker.compose.service"] ?? wanted,
    handle: d.getContainer(match.Id),
  };
}
