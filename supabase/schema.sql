-- Academinha: schema do Supabase (rodar uma vez no SQL Editor do projeto)
-- Modelo: um único usuário (você), login por e-mail + senha, RLS por auth.uid().
-- A anon/publishable key fica só no aparelho (tela de configuração do app), nunca no código.

-- 1) Estado por exercício: nota/carga e variação escolhida (espelha note_<id> e variant_<id> do localStorage)
create table if not exists public.exercise_state (
  user_id     uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  exercise_id text        not null,             -- ex.: full3x_upperA_0
  note        text,
  variant     smallint    not null default 0,   -- 0 = exercício principal
  updated_at  timestamptz not null default now(),
  primary key (user_id, exercise_id)
);

-- 2) Exercícios marcados como feitos, por dia (espelha done_<AAAA-MM-DD>_<id>). Vira histórico de treinos.
create table if not exists public.done_log (
  user_id     uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  day         date        not null,
  exercise_id text        not null,
  created_at  timestamptz not null default now(),
  primary key (user_id, day, exercise_id)
);

-- 2b) Séries registradas por dia (espelha log_<AAAA-MM-DD>_<id>): base do gráfico de evolução de carga/volume.
--     sets = [[kg, reps], ...]; name = exercício efetivamente feito (com a troca escolhida).
--     Já rodou o schema antes? Rode este arquivo inteiro de novo: tudo aqui é idempotente.
create table if not exists public.set_log (
  user_id     uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  day         date        not null,
  exercise_id text        not null,
  name        text        not null,
  sets        jsonb       not null,
  updated_at  timestamptz not null default now(),
  primary key (user_id, day, exercise_id)
);

-- 2c) Check-in de jiu-jitsu por dia (espelha chk_<AAAA-MM-DD>_<atividade>). Também em checkin.sql.
create table if not exists public.checkin (
  user_id     uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  day         date        not null,
  activity    text        not null default 'bjj',
  created_at  timestamptz not null default now(),
  primary key (user_id, day, activity)
);

-- 3) Histórico de notas/cargas: preenchido sozinho por trigger quando a nota muda.
--    O app não mostra isso (para continuar simples); fica para consulta no painel do Supabase.
create table if not exists public.note_history (
  id          bigint generated always as identity primary key,
  user_id     uuid        not null references auth.users(id) on delete cascade,
  exercise_id text        not null,
  note        text        not null,
  saved_at    timestamptz not null default now()
);

create or replace function public.log_note_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.note is not null and new.note <> '' and (tg_op = 'INSERT' or new.note is distinct from old.note) then
    insert into public.note_history (user_id, exercise_id, note) values (new.user_id, new.exercise_id, new.note);
  end if;
  return new;
end $$;

drop trigger if exists trg_note_history on public.exercise_state;
create trigger trg_note_history after insert or update of note on public.exercise_state
for each row execute function public.log_note_change();

-- RLS: cada linha só é visível/alterável pelo dono. Sem policy para o papel anon => anon não lê nada.
alter table public.exercise_state enable row level security;
alter table public.done_log       enable row level security;
alter table public.note_history   enable row level security;
alter table public.set_log        enable row level security;
alter table public.checkin        enable row level security;

drop policy if exists "dono" on public.exercise_state;
create policy "dono" on public.exercise_state for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "dono" on public.done_log;
create policy "dono" on public.done_log for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "dono" on public.set_log;
create policy "dono" on public.set_log for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "dono" on public.checkin;
create policy "dono" on public.checkin for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "dono le" on public.note_history;
create policy "dono le" on public.note_history for select to authenticated
  using ((select auth.uid()) = user_id);
-- (sem insert/update/delete para clientes: só o trigger escreve)

-- Exemplo de consulta no painel: cargas anotadas de um exercício
-- select saved_at, note from note_history where exercise_id = 'full3x_upperA_0' order by saved_at desc;


-- ===== Strava (também em strava.sql, para quem já rodou este arquivo antes) =====
-- Tokens do Strava por usuário. RLS ligado e SEM policy: o app (anon/authenticated) não lê nem escreve.
-- Só a Edge Function "strava" mexe aqui, com a service role.
create table if not exists public.strava_tokens (
  user_id       uuid        primary key references auth.users(id) on delete cascade,
  athlete_id    bigint      not null,
  access_token  text        not null,
  refresh_token text        not null,
  expires_at    bigint      not null,        -- epoch em segundos (formato do Strava)
  scope         text,
  last_sync_at  timestamptz,
  created_at    timestamptz not null default now()
);
alter table public.strava_tokens enable row level security;

-- Atividades vindas do Strava. O app só lê as próprias; quem escreve é a função.
create table if not exists public.strava_activities (
  id                   bigint      primary key,          -- id da atividade no Strava
  user_id              uuid        not null references auth.users(id) on delete cascade,
  name                 text,
  sport_type           text,
  start_date           timestamptz,
  start_local          text,                             -- horário local "AAAA-MM-DDTHH:MM:SS"
  day                  date,                             -- dia local
  elapsed_time         integer,                          -- segundos
  moving_time          integer,
  distance             double precision,                 -- metros
  total_elevation_gain double precision,
  average_heartrate    double precision,
  max_heartrate        double precision,
  average_speed        double precision,
  calories             double precision,                 -- só vem no detalhe da atividade
  device_name          text,
  detail_done          boolean     not null default false,
  updated_at           timestamptz not null default now()
);
create index if not exists strava_activities_user_day on public.strava_activities (user_id, day desc);
alter table public.strava_activities enable row level security;

drop policy if exists "dono le" on public.strava_activities;
create policy "dono le" on public.strava_activities for select to authenticated
  using ((select auth.uid()) = user_id);
