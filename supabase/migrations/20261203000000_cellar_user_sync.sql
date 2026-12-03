create table public.user_sync (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key text not null check (char_length(key) between 1 and 80),
  data jsonb not null,
  device text,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.user_sync enable row level security;
create policy "own rows select" on public.user_sync for select to authenticated using ((select auth.uid()) = user_id);
create policy "own rows insert" on public.user_sync for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own rows update" on public.user_sync for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own rows delete" on public.user_sync for delete to authenticated using ((select auth.uid()) = user_id);
create or replace function public.user_sync_touch() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
create trigger user_sync_touch before insert or update on public.user_sync for each row execute function public.user_sync_touch();
alter table public.user_sync replica identity full;
alter publication supabase_realtime add table public.user_sync;
