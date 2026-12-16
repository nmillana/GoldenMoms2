begin;

-- Uses the credential-verified session already issued by fitness_create_session.
-- No changes to player accounts, fitness data or treasury permissions.
create schema if not exists golden_private;
revoke all on schema golden_private from public;
grant usage on schema golden_private to anon, authenticated;

-- SECURITY DEFINER is limited to resolving the opaque, hashed session token.
-- The browser's local player_id / role is never trusted for authorization.
create or replace function golden_private.vacation_player_id()
returns uuid
language sql stable security definer
set search_path = ''
as $$
  select s.player_id
  from public.fitness_auth_sessions s
  join public.player_users u on u.id = s.player_user_id and u.player_id = s.player_id
  join public.players p on p.id = s.player_id
  where s.token_hash = pg_catalog.encode(extensions.digest(
      pg_catalog.convert_to(nullif(
        coalesce(nullif(pg_catalog.current_setting('request.headers', true), ''), '{}')::jsonb
          ->> 'x-gm-fitness-session', ''), 'UTF8'), 'sha256'), 'hex')
    and s.revoked_at is null and s.expires_at > now()
    and u.active is true and lower(p.estado::text) = 'activo'
  limit 1;
$$;
revoke all on function golden_private.vacation_player_id() from public;
grant execute on function golden_private.vacation_player_id() to anon, authenticated;

create or replace function public.vacation_current_player_id()
returns uuid language sql stable security invoker set search_path = ''
as $$ select golden_private.vacation_player_id(); $$;
revoke all on function public.vacation_current_player_id() from public;
grant execute on function public.vacation_current_player_id() to anon, authenticated;

create table public.vacation_availability (
  season_year integer not null check (season_year between 2020 and 2100),
  player_id uuid not null references public.players(id) on delete cascade,
  week_start date not null,
  available boolean not null,
  updated_at timestamptz not null default now(),
  primary key (season_year, player_id, week_start),
  constraint vacation_monday check (extract(isodow from week_start) = 1),
  constraint vacation_summer_week check (
    week_start <= make_date(season_year + 1, 3, 1) - 1
    and week_start + 6 >= make_date(season_year, 12, 1)
  )
);

alter table public.vacation_availability enable row level security;
revoke all on public.vacation_availability from public, anon, authenticated;
grant select, insert, update, delete on public.vacation_availability to anon, authenticated;

create policy vacation_team_read on public.vacation_availability
  for select to anon, authenticated
  using ((select golden_private.vacation_player_id()) is not null);
create policy vacation_insert_own on public.vacation_availability
  for insert to anon, authenticated
  with check (player_id = (select golden_private.vacation_player_id()));
create policy vacation_update_own on public.vacation_availability
  for update to anon, authenticated
  using (player_id = (select golden_private.vacation_player_id()))
  with check (player_id = (select golden_private.vacation_player_id()));
create policy vacation_delete_own on public.vacation_availability
  for delete to anon, authenticated
  using (player_id = (select golden_private.vacation_player_id()));

-- Apply only edited weeks in one transaction; no client-supplied owner ID.
create or replace function public.vacation_save_availability(p_season_year integer, p_changes jsonb)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  v_player uuid := golden_private.vacation_player_id();
  v_change jsonb;
  v_week date;
  v_count integer := 0;
begin
  if v_player is null then
    raise exception 'Vuelve a validar tu acceso.' using errcode = '42501';
  end if;
  if p_season_year is null or p_season_year not between 2020 and 2100
    or p_changes is null or jsonb_typeof(p_changes) <> 'array' then
    raise exception 'Temporada o semanas invalidas.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_changes) > 14 then
    raise exception 'Demasiadas semanas.' using errcode = '22023';
  end if;
  for v_change in select value from jsonb_array_elements(p_changes) loop
    if jsonb_typeof(v_change) <> 'object'
      or coalesce(v_change->>'week_start', '') !~ '^\d{4}-\d{2}-\d{2}$'
      or coalesce(v_change->>'status', '') not in ('available','unavailable','unknown') then
      raise exception 'Respuesta invalida.' using errcode = '22023';
    end if;
    v_week := (v_change->>'week_start')::date;
    if extract(isodow from v_week) <> 1
      or v_week > make_date(p_season_year + 1, 3, 1) - 1
      or v_week + 6 < make_date(p_season_year, 12, 1) then
      raise exception 'Semana fuera de temporada.' using errcode = '22023';
    end if;
    if v_change->>'status' = 'unknown' then
      delete from public.vacation_availability
      where season_year = p_season_year and player_id = v_player and week_start = v_week;
    else
      insert into public.vacation_availability(season_year, player_id, week_start, available)
      values (p_season_year, v_player, v_week, v_change->>'status' = 'available')
      on conflict (season_year, player_id, week_start) do update
        set available = excluded.available, updated_at = now();
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.vacation_save_availability(integer,jsonb) from public;
grant execute on function public.vacation_save_availability(integer,jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
