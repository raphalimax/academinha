-- Academinha: tabelas do Strava (rodar uma vez no SQL Editor, depois do schema.sql)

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
