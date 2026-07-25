import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "./supabase";
import { useAuth } from "./auth";

export interface Org {
  id: string;
  name: string;
  role: "admin" | "operator" | "viewer";
}

interface OrgValue {
  orgs: Org[];
  currentOrg: Org | null;
  setCurrentOrgId: (id: string) => void;
  loading: boolean;
}

const OrgContext = createContext<OrgValue>({
  orgs: [],
  currentOrg: null,
  setCurrentOrgId: () => {},
  loading: true,
});

const STORAGE_KEY = "firedrill.currentOrgId";

export function OrgProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [currentOrgId, setCurrentOrgIdState] = useState<string | null>(() =>
    localStorage.getItem(STORAGE_KEY),
  );

  // RLS means this returns only orgs the signed-in user actually belongs to,
  // so there's no filtering to do client-side.
  const { data: orgs = [], isLoading } = useQuery({
    queryKey: ["orgs", session?.user.id],
    enabled: !!session,
    queryFn: async (): Promise<Org[]> => {
      // Claim any invite addressed to this account BEFORE reading membership,
      // so someone invited while they were signed out lands straight in the
      // org instead of seeing "no organization" until their next reload.
      //
      // Runs on every session because the invite may arrive at any time, and
      // it is cheap: the function matches on the caller's own email and
      // returns 0 when there is nothing outstanding. Never fatal — a failure
      // here should not stop an existing member from using the app.
      const { error: claimErr } = await supabase.rpc("claim_org_invites");
      if (claimErr) {
        console.warn("claim_org_invites failed:", claimErr.message);
      }

      const { data, error } = await supabase
        .from("org_members")
        .select("role, orgs(id, name)");
      if (error) throw error;
      return (data ?? []).flatMap((row) => {
        const org = row.orgs as unknown as { id: string; name: string } | null;
        return org
          ? [{ id: org.id, name: org.name, role: row.role as Org["role"] }]
          : [];
      });
    },
  });

  // Fall back to the first org rather than rendering an empty shell when the
  // stored id is stale (org deleted, or membership revoked).
  useEffect(() => {
    if (!orgs.length) return;
    const stillValid = orgs.some((o) => o.id === currentOrgId);
    if (!stillValid) setCurrentOrgIdState(orgs[0].id);
  }, [orgs, currentOrgId]);

  const setCurrentOrgId = (id: string) => {
    localStorage.setItem(STORAGE_KEY, id);
    setCurrentOrgIdState(id);
  };

  const currentOrg = orgs.find((o) => o.id === currentOrgId) ?? null;

  return (
    <OrgContext.Provider
      value={{ orgs, currentOrg, setCurrentOrgId, loading: isLoading }}
    >
      {children}
    </OrgContext.Provider>
  );
}

export const useOrg = () => useContext(OrgContext);
