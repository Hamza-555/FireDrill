// Shared Postgres connection for the repo-level db scripts (migrate, seed).
//
// These talk to Postgres directly rather than through supabase-js, because
// supabase-js speaks PostgREST and PostgREST cannot run DDL. Migrations are
// DDL, so they need the real connection string.
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { Client } from "pg";

config({ path: fileURLToPath(new URL("../../.env", import.meta.url)) });

export function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

export function connectionString(): string {
  const url = process.env.SUPABASE_DB_URL;
  if (!url) {
    fail(
      "SUPABASE_DB_URL is not set.\n\n" +
        "It is the direct Postgres connection string, NOT the API URL. Supabase\n" +
        "dashboard → Connect → Session pooler (or Direct connection). It looks like:\n" +
        "  postgresql://postgres.<ref>:<password>@<host>:5432/postgres\n\n" +
        "Add it to .env. It contains your database password — .env is gitignored.",
    );
  }
  return url;
}

// Verify the certificate chain if we can, and fall back only if the server
// presents one Node cannot verify (Supabase's direct-connection endpoints use
// their own CA; the poolers use a public one). The fallback is still an
// encrypted connection — it just stops authenticating the server — so it is
// worth warning about rather than defaulting to silently.
export async function connect(): Promise<Client> {
  const url = connectionString();
  const strict = new Client({ connectionString: url, ssl: { rejectUnauthorized: true } });
  try {
    await strict.connect();
    return strict;
  } catch (err) {
    await strict.end().catch(() => {});
    const message = err instanceof Error ? err.message : String(err);
    if (!/certificate|self.signed|unable to (verify|get)/i.test(message)) throw err;
    console.warn(
      `warning: could not verify the database's TLS certificate (${message}).\n` +
        "         Continuing over an encrypted-but-unverified connection.",
    );
    const relaxed = new Client({
      connectionString: url,
      ssl: { rejectUnauthorized: false },
    });
    await relaxed.connect();
    return relaxed;
  }
}
