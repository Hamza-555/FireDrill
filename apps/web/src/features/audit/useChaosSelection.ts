// "What can I attack, and with what?" — shared by the one-click audit button
// and the schedule editor.
//
// Both surfaces ask the same question and must answer it identically: a
// schedule that offers a (service, fault) pair the button would grey out is a
// schedule that fires forever and produces nothing. The logic lived inside
// RunAuditButton first; it is here now because there are two callers, not
// because a hook is tidier.
//
// Everything derives from the live capability snapshot the agent writes, so
// the options are what the RUNNER will accept — never a guess from the service
// list, which includes containers no fault can touch.
import { useMemo } from "react";
import {
  EXPERIMENT_LIBRARY,
  capabilityMap,
  type ActionType,
} from "@firedrill/shared";
import { useCapabilities, EMPTY_CAPS } from "@/lib/capabilities";
import type { MultiSelectOption } from "./MultiSelect";

export interface ChaosSelection {
  serviceOptions: MultiSelectOption[];
  actionOptions: MultiSelectOption[];
  /** Distinct (service, fault) pairs the current selection could produce. */
  runnablePairs: number;
  /** Attackable services inside the current selection. */
  servicesInScope: number;
  /** Every discovered container, attackable or not. */
  discovered: string[];
  stale: boolean;
}

export function useChaosSelection(
  orgId: string | undefined,
  services: string[],
  actions: string[],
): ChaosSelection {
  const { data: capState } = useCapabilities(orgId);
  const caps = capState?.caps ?? EMPTY_CAPS;

  const capabilities = useMemo(() => capabilityMap(caps), [caps]);
  const discovered = caps.containers;

  const serviceOptions = useMemo<MultiSelectOption[]>(() => {
    // A service is attackable if ANY catalogued fault can run against it.
    const attackable = new Set(Object.values(capabilities).flat());
    return discovered.map((name: string) => ({
      value: name,
      label: name,
      disabled: !attackable.has(name),
      disabledReason:
        "No chaos action supports this service (infra or unsupported).",
    }));
  }, [discovered, capabilities]);

  // Fault types, narrowed by the current service selection: picking a service
  // with no error-injection flag should grey out "errors" rather than let you
  // choose it and quietly get nothing.
  const actionOptions = useMemo<MultiSelectOption[]>(() => {
    const scope = services.length ? services : discovered;
    return EXPERIMENT_LIBRARY.map((t) => {
      const targets = (capabilities[t.action_type] ?? []).filter((s: string) =>
        scope.includes(s),
      );
      return {
        value: t.action_type,
        label: t.title,
        hint: targets.length
          ? `${t.action_type} — ${targets.length} target${targets.length === 1 ? "" : "s"}`
          : undefined,
        disabled: targets.length === 0,
        disabledReason: `No selected service supports ${t.action_type}.`,
      };
    });
  }, [capabilities, services, discovered]);

  const runnablePairs = useMemo(() => {
    const svcScope = services.length ? services : discovered;
    const actScope = actions.length
      ? (actions as ActionType[])
      : EXPERIMENT_LIBRARY.map((t) => t.action_type);
    return actScope.reduce(
      (n, a) =>
        n + (capabilities[a] ?? []).filter((s: string) => svcScope.includes(s)).length,
      0,
    );
  }, [services, actions, discovered, capabilities]);

  const servicesInScope = useMemo(() => {
    const attackable = new Set(Object.values(capabilities).flat());
    const scope = services.length ? services : discovered;
    return scope.filter((s: string) => attackable.has(s)).length;
  }, [services, discovered, capabilities]);

  return {
    serviceOptions,
    actionOptions,
    runnablePairs,
    servicesInScope,
    discovered,
    stale: Boolean(capState?.stale),
  };
}
