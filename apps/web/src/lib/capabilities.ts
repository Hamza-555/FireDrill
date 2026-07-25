import { useQuery } from "@tanstack/react-query";
import {
  Capabilities,
  scopeToDiscovered,
  type Capabilities as CapabilitiesT,
} from "@firedrill/shared";
import { supabase } from "./supabase";

// What the target system can actually take, for the web.
//
// The runner is the only component that can compute this (Docker + the demo's
// flag file), and the browser must never call it: it holds no shared secret and
// the runner is not a public surface. So the agent snapshots capability into
// system_capabilities on every recon/plan, and the web reads that row through
// the same RLS-scoped client it uses for everything else.
//
// When the row is missing we return an EMPTY capability set rather than
// guessing from the service list. A guess here would put faults in the UI that
// the runner will refuse at injection time — the exact drift this whole model
// exists to remove. Empty renders as "run recon", which is both true and
// actionable.
export const EMPTY_CAPS: CapabilitiesT = {
  containers: [],
  denied: [],
  flags: { errors: [], latency: [] },
  flagsPresent: [],
  project: "demo",
};

export interface CapabilityState {
  caps: CapabilitiesT;
  /** No snapshot yet — recon has not run since capabilities were introduced. */
  stale: boolean;
  updatedAt: string | null;
}

export function useCapabilities(orgId: string | undefined) {
  return useQuery({
    queryKey: ["capabilities", orgId],
    enabled: !!orgId,
    queryFn: async (): Promise<CapabilityState> => {
      const [services, snapshot] = await Promise.all([
        supabase
          .from("services")
          .select("signoz_service_name")
          .eq("org_id", orgId!),
        supabase
          .from("system_capabilities")
          .select("payload, updated_at")
          .eq("org_id", orgId!)
          .maybeSingle(),
      ]);
      if (services.error) throw services.error;

      const discovered = (services.data ?? []).map(
        (r) => r.signoz_service_name as string,
      );

      const raw = snapshot.data?.payload;
      const parsed = raw ? Capabilities.safeParse(raw) : null;
      if (!parsed?.success) {
        return { caps: EMPTY_CAPS, stale: true, updatedAt: null };
      }

      return {
        caps: scopeToDiscovered(parsed.data, discovered),
        stale: false,
        updatedAt: (snapshot.data?.updated_at as string) ?? null,
      };
    },
  });
}
