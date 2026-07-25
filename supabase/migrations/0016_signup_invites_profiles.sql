-- 0016: let people actually join FireDrill.
--
-- Until now a user could only exist by being created in the Supabase
-- dashboard, and their role could only be set by hand in SQL. That is fine for
-- one developer and impossible for anyone else — including someone cloning
-- this repo to try it.
--
-- Three pieces:
--   profiles     — email mirrored out of auth.users, because org_members holds
--                  only user_id and RLS (correctly) will not let the browser
--                  read auth.users. Without this a member list can show that
--                  three people exist but not who they are.
--   org_invites  — an admin pre-authorises an email + role. No mail is sent
--                  and none needs to be: the invite is claimed the next time
--                  that person signs in, which works whether they had an
--                  account already or make one afterwards.
--   claim_org_invites() — the one privileged step, scoped so it can only ever
--                  act on invites matching the CALLER'S OWN email.

-- ── profiles ──────────────────────────────────────────────────────
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- You can see yourself, and anyone you share an org with. Not the whole user
-- table: org membership is the boundary everywhere else in this schema and it
-- should not stop being the boundary here.
create policy "profiles: self and co-members read" on public.profiles
  for select using (
    id = auth.uid()
    or exists (
      select 1
        from public.org_members mine
        join public.org_members theirs on theirs.org_id = mine.org_id
       where mine.user_id = auth.uid()
         and theirs.user_id = profiles.id
    )
  );

create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, lower(new.email))
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Anyone who signed up before this migration.
insert into public.profiles (id, email)
select id, lower(email) from auth.users
on conflict (id) do nothing;

-- ── org_invites ───────────────────────────────────────────────────
create table public.org_invites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  email text not null,
  role public.org_role not null default 'viewer',
  invited_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id)
);

-- One OUTSTANDING invite per email per org. Accepted ones stay as a record of
-- who let whom in, which is the sort of thing you want when a drill that
-- injects real faults turns out to have been launched by someone unexpected.
create unique index org_invites_pending_idx
  on public.org_invites (org_id, lower(email))
  where accepted_at is null;

alter table public.org_invites enable row level security;

create policy "org_invites: members read" on public.org_invites
  for select using (public.is_org_member(org_id));

create policy "org_invites: admin insert" on public.org_invites
  for insert with check (
    public.has_org_role(org_id, array['admin']::public.org_role[])
  );

create policy "org_invites: admin delete" on public.org_invites
  for delete using (
    public.has_org_role(org_id, array['admin']::public.org_role[])
  );

-- ── claiming ──────────────────────────────────────────────────────
--
-- security definer because it writes org_members, which only admins may write
-- — and the person accepting an invite is by definition not a member yet.
--
-- The safety of that rests entirely on one line: the email comes from
-- auth.users for auth.uid(), never from an argument. A caller cannot name
-- someone else's invite, because they cannot name an email at all.
create or replace function public.claim_org_invites()
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_email text;
  v_claimed integer := 0;
begin
  select lower(u.email) into v_email
    from auth.users u where u.id = auth.uid();
  if v_email is null then
    return 0;
  end if;

  with claimed as (
    update public.org_invites
       set accepted_at = now(), accepted_by = auth.uid()
     where lower(email) = v_email
       and accepted_at is null
     returning org_id, role
  )
  insert into public.org_members (org_id, user_id, role)
  select org_id, auth.uid(), role from claimed
  on conflict (org_id, user_id) do update set role = excluded.role;

  get diagnostics v_claimed = row_count;
  return v_claimed;
end;
$$;

revoke all on function public.claim_org_invites() from public;
grant execute on function public.claim_org_invites() to authenticated;
