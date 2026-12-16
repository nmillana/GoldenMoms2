begin;

-- Standalone daily calendar; the weekly planner migration is optional.
-- Reuses Golden's existing credential-verified session. No new login flow.
create schema if not exists golden_private;
revoke all on schema golden_private from public;
grant usage on schema golden_private to anon, authenticated;

create or replace function golden_private.vacation_daily_player_id()
returns uuid language sql stable security definer set search_path = ''
as $$
  select u.player_id from public.player_users u
  join public.players p on p.id=u.player_id
  where u.active is true and lower(p.estado::text)='activo'
    and (exists (
      select 1 from public.fitness_auth_sessions s
      where s.player_user_id=u.id and s.player_id=u.player_id
        and s.expires_at>now() and s.revoked_at is null
        and s.token_hash=encode(sha256(convert_to(nullif(
          coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb
            ->> 'x-gm-fitness-session',''),'UTF8')),'hex')
    ) or exists (
      select 1 from auth.users a where a.id=auth.uid()
        and lower(a.email)=lower(nullif(p.email,''))
    )) limit 1;
$$;
revoke all on function golden_private.vacation_daily_player_id() from public;
grant execute on function golden_private.vacation_daily_player_id() to anon,authenticated;
create or replace function public.vacation_daily_identity()
returns uuid language sql stable security invoker set search_path = ''
as $$ select golden_private.vacation_daily_player_id(); $$;
revoke all on function public.vacation_daily_identity() from public;
grant execute on function public.vacation_daily_identity() to anon,authenticated;

-- Import the legacy table only at first installation. A later retry must not
-- re-create dates that a player deliberately returned to "Sin responder".
do $install$ begin
if to_regclass('public.vacation_days') is null then
create table public.vacation_days (
  season_year integer not null check (season_year between 2020 and 2100),
  player_id uuid not null references public.players(id) on delete cascade,
  day date not null,
  status text not null check (status in ('available','vacation')),
  player_alias text not null,
  updated_at timestamptz not null default now(),
  primary key (season_year,player_id,day),
  constraint vacation_day_in_summer check (day>=make_date(season_year,12,1) and day<make_date(season_year+1,3,1))
);
  if to_regclass('public.vacation_availability') is not null then
    execute $copy$
      insert into public.vacation_days(season_year,player_id,day,status,player_alias)
      select w.season_year,w.player_id,d.day::date,
        case when w.available then 'available' else 'vacation' end,
        coalesce(nullif(p.apodo,''),p.nombre,'Jugadora')
      from public.vacation_availability w join public.players p on p.id=w.player_id
      cross join lateral generate_series(
        greatest(w.week_start,make_date(w.season_year,12,1))::timestamp,
        least(w.week_start+6,make_date(w.season_year+1,3,1)-1)::timestamp,
        interval '1 day') as d(day)
      on conflict(season_year,player_id,day) do nothing
    $copy$;
  end if;
end if;
end $install$;
create or replace function golden_private.vacation_stamp_alias()
returns trigger language plpgsql set search_path = ''
as $$
begin
  select coalesce(nullif(p.apodo,''),p.nombre,'Jugadora') into new.player_alias
    from public.players p where p.id=new.player_id;
  new.updated_at:=now();
  return new;
end;
$$;
revoke all on function golden_private.vacation_stamp_alias() from public;
drop trigger if exists vacation_stamp_alias on public.vacation_days;
create trigger vacation_stamp_alias before insert or update on public.vacation_days
  for each row execute function golden_private.vacation_stamp_alias();

alter table public.vacation_days enable row level security;
revoke all on public.vacation_days from public,anon,authenticated;
grant select,insert,update,delete on public.vacation_days to anon,authenticated;
drop policy if exists vacation_days_read on public.vacation_days;
create policy vacation_days_read on public.vacation_days for select to anon,authenticated
  using ((select golden_private.vacation_daily_player_id()) is not null);
drop policy if exists vacation_days_insert on public.vacation_days;
create policy vacation_days_insert on public.vacation_days for insert to anon,authenticated
  with check (player_id=(select golden_private.vacation_daily_player_id()));
drop policy if exists vacation_days_update on public.vacation_days;
create policy vacation_days_update on public.vacation_days for update to anon,authenticated
  using (player_id=(select golden_private.vacation_daily_player_id()))
  with check (player_id=(select golden_private.vacation_daily_player_id()));
drop policy if exists vacation_days_delete on public.vacation_days;
create policy vacation_days_delete on public.vacation_days for delete to anon,authenticated
  using (player_id=(select golden_private.vacation_daily_player_id()));

create or replace function public.vacation_save_days(p_season_year integer,p_changes jsonb)
returns integer language plpgsql security invoker set search_path = ''
as $$
declare
  v_player uuid:=golden_private.vacation_daily_player_id();
  v_change jsonb;
  v_day date;
  v_count integer:=0;
begin
  if v_player is null then raise exception 'Sesion de Golden no valida.' using errcode='42501'; end if;
  if p_season_year is null or p_season_year not between 2020 and 2100
    or p_changes is null or jsonb_typeof(p_changes)<>'array' then
    raise exception 'Fechas invalidas.' using errcode='22023';
  end if;
  if jsonb_array_length(p_changes)>91 then raise exception 'Demasiados dias.' using errcode='22023'; end if;
  for v_change in select value from jsonb_array_elements(p_changes) loop
    if jsonb_typeof(v_change)<>'object' or coalesce(v_change->>'day','') !~ '^\d{4}-\d{2}-\d{2}$'
      or coalesce(v_change->>'status','') not in ('available','vacation','unknown') then
      raise exception 'Respuesta invalida.' using errcode='22023';
    end if;
    v_day:=(v_change->>'day')::date;
    if v_day<make_date(p_season_year,12,1) or v_day>=make_date(p_season_year+1,3,1) then
      raise exception 'Dia fuera de temporada.' using errcode='22023';
    end if;
    if v_change->>'status'='unknown' then
      delete from public.vacation_days where season_year=p_season_year and player_id=v_player and day=v_day;
    else
      insert into public.vacation_days(season_year,player_id,day,status,player_alias)
      values (p_season_year,v_player,v_day,v_change->>'status','')
      on conflict(season_year,player_id,day) do update set status=excluded.status;
    end if;
    v_count:=v_count+1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.vacation_save_days(integer,jsonb) from public;
grant execute on function public.vacation_save_days(integer,jsonb) to anon,authenticated;
notify pgrst,'reload schema';
commit;
