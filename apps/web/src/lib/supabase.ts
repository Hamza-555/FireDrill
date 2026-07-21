import { createClient } from "@supabase/supabase-js";

// Browser client: anon key ONLY. Every query is constrained by the RLS
// policies from migrations 0001-0003. The service-role key never appears in
// this app — that key is the agent's, and it bypasses RLS entirely.
const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!url || !anonKey) {
  throw new Error(
    "Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Add them to the " +
      "repo-root .env — they must carry the VITE_ prefix to reach the browser.",
  );
}

export const supabase = createClient(url, anonKey);
