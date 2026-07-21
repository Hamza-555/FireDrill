// SigNoz alerts — READ path (rule list + currently-firing alerts).
//
// The write path (creating alert rules) is the 06-remediate differentiator and
// will be added here once built. For 04-observe we only need to know: what
// alerts exist, and is anything firing right now?
//
// Endpoints validated live against SigNoz Cloud:
//   GET /api/v1/rules  -> { status, data: { rules: [...] } }
//   GET /api/v1/alerts -> { status, data: [ ...alertmanager-style... ] }
// Both returned empty on a fresh instance (no rules configured yet), so the
// firing-alert field names below follow SigNoz's Alertmanager-compatible shape
// and are marked to re-verify the first time a real alert fires (stage 06).
import { signozFetch } from "./client";

export interface AlertRule {
  id: string;
  name: string;
  disabled: boolean;
  state: string | null;
}

interface RawRule {
  id?: string | number;
  alert?: string;
  state?: string;
  disabled?: boolean;
}

export async function listAlertRules(): Promise<AlertRule[]> {
  const res = await signozFetch<{ data?: { rules?: RawRule[] } }>(
    "/api/v1/rules",
  );
  return (res.data?.rules ?? []).map((r) => ({
    id: String(r.id ?? ""),
    name: r.alert ?? "",
    disabled: r.disabled ?? false,
    state: r.state ?? null,
  }));
}

export interface ActiveAlert {
  name: string;
  state: string;
  activeAtMs: number | null;
  labels: Record<string, string>;
}

interface RawActiveAlert {
  labels?: Record<string, string>;
  state?: string;
  status?: { state?: string };
  activeAt?: string;
  startsAt?: string;
}

// Currently-firing alerts. Poll this across an observation window to catch an
// alert transitioning to firing and read its start time (for time-to-detect).
export async function listActiveAlerts(): Promise<ActiveAlert[]> {
  const res = await signozFetch<{ data?: RawActiveAlert[] }>("/api/v1/alerts");
  return (res.data ?? []).map((a) => {
    const when = a.activeAt ?? a.startsAt ?? null;
    return {
      name: a.labels?.alertname ?? "",
      state: a.state ?? a.status?.state ?? "",
      activeAtMs: when ? Date.parse(when) : null,
      labels: a.labels ?? {},
    };
  });
}
