-- Academinha: check-in de jiu-jitsu (e outras atividades no futuro).
-- Rode no SQL Editor do Supabase. Pode rodar quantas vezes quiser: tudo aqui é idempotente.
-- Espelha chk_<AAAA-MM-DD>_<atividade> do localStorage. Hoje a única atividade é 'bjj'.
create table if not exists public.checkin (
  user_id     uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  day         date        not null,
  activity    text        not null default 'bjj',
  created_at  timestamptz not null default now(),
  primary key (user_id, day, activity)
);

alter table public.checkin enable row level security;

drop policy if exists "dono" on public.checkin;
create policy "dono" on public.checkin for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
