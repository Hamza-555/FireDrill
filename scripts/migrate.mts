// Apply supabase/migrations/*.sql to a Postgres database, in order, once each.
//
// Why this exists: the migrations were originally applied by pasting them into
// the Supabase SQL editor. That works for one person on one database and is
// unreproducible for everyone else — a fresh clone had no path to a working
// schema at all. This is that path.
//
//   pnpm db:migrate              apply everything not yet applied
//   pnpm db:migrate --dry-run    list what would run, touch nothing
//   pnpm db:migrate --baseline   record every migration as applied WITHOUT
//                                running it (for a database that already has
//                                the schema — see below)
//
// The ledger is a table, `public.schema_migrations`, holding one row per
// applied file. It is created on first run. A database that predates this
// script has the schema but no ledger, so a plain `db:migrate` would try to
// re-run 0001 and fail on `create table orgs` — the migrations are not
// idempotent, by design (a migration describes a change exactly once).
// `--baseline` is the one-time fix for exactly that database.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { connect, fail } from "./lib/pg.mjs";

const MIGRATIONS_DIR = fileURLToPath(new URL("../supabase/migrations", import.meta.url));

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const baseline = args.has("--baseline");

async function main(): Promise<void> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort(); // 0001_… 0002_… — zero-padded, so lexical order is apply order

  if (!files.length) fail(`No .sql files found in ${MIGRATIONS_DIR}`);

  const client = await connect();
  try {
    // Serialise concurrent runs. Two `db:migrate` processes against one
    // database would otherwise both see the same pending list and both apply
    // it. The lock is released when the session ends, however it ends.
    await client.query("select pg_advisory_lock(hashtext('firedrill_migrate'))");

    await client.query(`
      create table if not exists public.schema_migrations (
        name       text primary key,
        applied_at timestamptz not null default now()
      )
    `);

    const { rows } = await client.query<{ name: string }>(
      "select name from public.schema_migrations",
    );
    const applied = new Set(rows.map((r) => r.name));
    const pending = files.filter((f) => !applied.has(f));

    if (!pending.length) {
      console.log(`Up to date — all ${files.length} migration(s) already applied.`);
      return;
    }

    if (baseline) {
      for (const name of pending) {
        await client.query(
          "insert into public.schema_migrations (name) values ($1) on conflict do nothing",
          [name],
        );
        console.log(`  baselined  ${name}`);
      }
      console.log(
        `\nRecorded ${pending.length} migration(s) as applied without running them.\n` +
          "Only correct if this database already has that schema.",
      );
      return;
    }

    console.log(`${pending.length} migration(s) pending:`);
    for (const name of pending) console.log(`  - ${name}`);
    if (dryRun) {
      console.log("\n--dry-run: nothing was applied.");
      return;
    }
    console.log("");

    for (const name of pending) {
      const sql = readFileSync(`${MIGRATIONS_DIR}/${name}`, "utf8");
      process.stdout.write(`  applying   ${name} … `);
      // One transaction per file: a migration either lands whole or not at all,
      // and the ledger row commits with it, so a failure never leaves a file
      // half-applied but recorded. (`alter type … add value` is transactional
      // from Postgres 12 on as long as the new value is not used in the same
      // transaction — 0010 only adds, so this holds.)
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into public.schema_migrations (name) values ($1)", [
          name,
        ]);
        await client.query("commit");
        console.log("ok");
      } catch (err) {
        await client.query("rollback").catch(() => {});
        console.log("FAILED");
        throw new Error(
          `${name} failed and was rolled back:\n  ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    console.log(`\nApplied ${pending.length} migration(s).`);
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
