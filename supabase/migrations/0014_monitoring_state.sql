-- 0014: monitoring_state — a readable mirror of FireDrill's two write targets.
--
-- The web app needs to show what alert rules exist in SigNoz and what watchdogs
-- exist in n8n, but it cannot ask either system directly: doing so would mean
-- shipping a SigNoz admin key and an n8n API key to the browser, which is the
-- same mistake as shipping the service-role key.
--
-- So the agent polls both and mirrors the answer here, and the web reads it
-- over RLS like everything else. Identical in shape and intent to
-- system_capabilities (0011), for identical reasons.
--
-- This is a VIEW, never an authority. 04-observe still queries SigNoz live when
-- deciding whether an alert fired, and 06-remediate still checks live before
-- proposing. A stale row makes a page look wrong; it cannot make a drill behave
-- wrong.
create table public.monitoring_state (
  org_id uuid primary key references public.orgs(id) on delete cascade,
  payload jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.monitoring_state enable row level security;

-- Readable by any member of the org; only the agent (service role, which
-- bypasses RLS) ever writes it.
create policy "monitoring_state: members read" on public.monitoring_state
  for select using (public.is_org_member(org_id));

-- The page updates itself as the agent refreshes.
alter publication supabase_realtime add table public.monitoring_state;
