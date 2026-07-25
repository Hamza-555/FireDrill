-- 0011: system_capabilities — what chaos the target system can actually take.
--
-- The runner is the only component that can answer this (it talks to Docker and
-- reads the flag file), but the web app needs the same answer to render the
-- library and playbook editors, and the web must never call the runner
-- directly: it holds no shared secret, and the runner is not a public surface.
--
-- So recon snapshots capability into this table on every run, and the web reads
-- it through the same RLS-scoped Supabase client it uses for everything else.
-- The agent still queries the runner live at plan time — this row is a cache for
-- rendering, never the authority for injection.
create table public.system_capabilities (
  org_id uuid primary key references public.orgs(id) on delete cascade,
  payload jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

-- Readable by any member of the org; only the agent (service role, which
-- bypasses RLS) ever writes it.
alter table public.system_capabilities enable row level security;

create policy "system_capabilities: members read" on public.system_capabilities
  for select using (public.is_org_member(org_id));
