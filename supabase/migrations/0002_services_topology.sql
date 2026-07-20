-- 0002: services (discovered by recon) + topology_edges (dependency graph)

create table public.services (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  name text not null,
  signoz_service_name text not null,
  resilience_score numeric(5,2) check (resilience_score between 0 and 100),
  observability_score numeric(5,2) check (observability_score between 0 and 100),
  created_at timestamptz not null default now(),
  unique (org_id, signoz_service_name)
);

create table public.topology_edges (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  from_service text not null,
  to_service text not null,
  created_at timestamptz not null default now(),
  unique (org_id, from_service, to_service)
);

create index services_org_idx on public.services (org_id);
create index topology_edges_org_idx on public.topology_edges (org_id);

-- ── RLS ───────────────────────────────────────────────────────────
-- Web (anon key + user JWT): members read; admin/operator write.
-- Agent uses the service-role key, which bypasses RLS entirely.
alter table public.services enable row level security;
alter table public.topology_edges enable row level security;

create policy "services: members read" on public.services
  for select using (public.is_org_member(org_id));
create policy "services: operator write" on public.services
  for all using (public.has_org_role(org_id, array['admin','operator']::public.org_role[]))
  with check (public.has_org_role(org_id, array['admin','operator']::public.org_role[]));

create policy "topology_edges: members read" on public.topology_edges
  for select using (public.is_org_member(org_id));
create policy "topology_edges: operator write" on public.topology_edges
  for all using (public.has_org_role(org_id, array['admin','operator']::public.org_role[]))
  with check (public.has_org_role(org_id, array['admin','operator']::public.org_role[]));
