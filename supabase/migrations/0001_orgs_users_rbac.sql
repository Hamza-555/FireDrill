-- 0001: orgs, org_members, RBAC helpers, RLS foundation
-- Every later table carries org_id and reuses these policies/helpers.

create extension if not exists "pgcrypto";

-- ── orgs ──────────────────────────────────────────────────────────
create table public.orgs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

-- ── org_members ───────────────────────────────────────────────────
create type public.org_role as enum ('admin', 'operator', 'viewer');

create table public.org_members (
  org_id uuid not null references public.orgs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.org_role not null default 'viewer',
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

-- ── RBAC helper functions (security definer so RLS can call them) ─
create or replace function public.is_org_member(p_org_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.org_members
    where org_id = p_org_id and user_id = auth.uid()
  );
$$;

create or replace function public.has_org_role(p_org_id uuid, p_roles public.org_role[])
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.org_members
    where org_id = p_org_id and user_id = auth.uid() and role = any(p_roles)
  );
$$;

-- ── RLS ───────────────────────────────────────────────────────────
alter table public.orgs enable row level security;
alter table public.org_members enable row level security;

-- orgs: members can read; only admins can update; any authed user can create
-- an org (they become admin via trigger below).
create policy "orgs: members read" on public.orgs
  for select using (public.is_org_member(id));
create policy "orgs: authed insert" on public.orgs
  for insert with check (auth.uid() is not null);
create policy "orgs: admin update" on public.orgs
  for update using (public.has_org_role(id, array['admin']::public.org_role[]));

-- org_members: members can see the roster of their own orgs; admins manage it.
create policy "org_members: members read" on public.org_members
  for select using (public.is_org_member(org_id));
create policy "org_members: admin insert" on public.org_members
  for insert with check (public.has_org_role(org_id, array['admin']::public.org_role[]));
create policy "org_members: admin update" on public.org_members
  for update using (public.has_org_role(org_id, array['admin']::public.org_role[]));
create policy "org_members: admin delete" on public.org_members
  for delete using (public.has_org_role(org_id, array['admin']::public.org_role[]));

-- Creator of an org automatically becomes its admin.
create or replace function public.handle_new_org()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.org_members (org_id, user_id, role)
  values (new.id, auth.uid(), 'admin');
  return new;
end;
$$;

create trigger on_org_created
  after insert on public.orgs
  for each row when (auth.uid() is not null)
  execute function public.handle_new_org();
