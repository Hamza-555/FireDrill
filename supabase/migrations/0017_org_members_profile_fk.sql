-- 0017: let the member list say WHO its members are.
--
-- 0016 added `profiles` so the browser could resolve a user_id to an email
-- without reading auth.users, which RLS correctly forbids. It did not connect
-- the two tables: org_members.user_id and profiles.id both reference
-- auth.users(id), but neither references the other, so as far as PostgREST is
-- concerned there is no relationship to traverse. The members query
--
--     select user_id, role, profile:profiles(email) from org_members
--
-- therefore failed outright with "Could not find a relationship between
-- 'org_members' and 'profiles' in the schema cache" -- not a missing name, the
-- whole query. The Settings page rendered an empty roster on a table that had
-- rows in it.
--
-- The fix is the foreign key that was always implied: a membership belongs to a
-- profile. Deletion behaviour does not change, because both sides already
-- cascade from the same root -- removing an auth user removes the profile and
-- the membership either way.

-- Any auth user without a profile row would block the constraint. The 0016
-- backfill and the on_auth_user_created trigger should make this a no-op; it is
-- here so the migration cannot fail on a database where the trigger was
-- disabled or a user was inserted around it.
insert into public.profiles (id, email)
select u.id, lower(u.email) from auth.users u
on conflict (id) do nothing;

alter table public.org_members
  add constraint org_members_user_id_profile_fkey
  foreign key (user_id) references public.profiles(id) on delete cascade;
