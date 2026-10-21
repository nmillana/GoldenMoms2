begin;

-- SofaScore Clausura 2026, consultado el 21-10-2026:
-- https://www.sofascore.com/minifootball/tournament/chile/wonder-moms-cup/34087#id:100176
-- Solo corrige fechas y horas. Conserva resultados, citaciones y otros datos.
do $$
declare
  v_tournament_id uuid;
  v_count integer;
begin
  select id into v_tournament_id
  from public.tournaments
  where name = 'Wonder Mom''s Cup Clausura 2026'
  order by created_at desc
  limit 1;

  if v_tournament_id is null then
    raise exception 'No se encontro Wonder Mom''s Cup Clausura 2026';
  end if;

  select count(*) into v_count
  from public.tournament_schedule
  where tournament_id = v_tournament_id and phase = 'regular';

  if v_count <> 56 then
    raise exception 'Se esperaban 56 partidos de fase regular; hay %', v_count;
  end if;

  update public.tournament_schedule
  set scheduled_date = case jornada
        when 5 then date '2026-10-15'
        when 6 then date '2026-10-22'
        when 7 then date '2026-10-29'
      end,
      date_label = case jornada
        when 5 then '15-oct'
        when 6 then '22-oct'
        when 7 then '29-oct'
      end
  where tournament_id = v_tournament_id
    and phase = 'regular'
    and jornada in (5, 6, 7)
    and (scheduled_date, date_label) is distinct from
        (case jornada when 5 then date '2026-10-15'
                      when 6 then date '2026-10-22'
                      else date '2026-10-29' end,
         case jornada when 5 then '15-oct'
                      when 6 then '22-oct'
                      else '29-oct' end);

  update public.tournament_schedule ts
  set scheduled_time = correction.scheduled_time
  from (values
    (2, 'Pumahuinas', 'Ssoccer Moms', time '21:00'),
    (3, 'Mamurris', 'Ssoccer Moms', time '21:00'),
    (4, 'Las Juanas', 'The British Queens', time '21:00'),
    (4, 'Team Dragón', 'Mamurris', time '21:00'),
    (4, 'Mamajuana', 'Panteras', time '20:00'),
    (5, 'Mamajuana', 'Pumahuinas', time '21:00'),
    (5, 'Las Juanas', 'Golden Power', time '20:00'),
    (5, 'New Reds', 'Mamurris', time '22:00'),
    (6, 'Golden Power', 'Pedro Pé', time '21:00'),
    (6, 'New Reds', 'Queenlastair', time '21:00'),
    (6, 'Ssoccer Moms', 'Team Dragón', time '20:00'),
    (7, 'Panteras', 'Team Dragón', time '21:00'),
    (7, 'Queenlastair', 'Mamajuana', time '21:00')
  ) as correction(jornada, home_team_label, away_team_label, scheduled_time)
  where ts.tournament_id = v_tournament_id
    and ts.phase = 'regular'
    and ts.jornada = correction.jornada
    and ts.home_team_label = correction.home_team_label
    and ts.away_team_label = correction.away_team_label
    and ts.scheduled_time is distinct from correction.scheduled_time;
end;
$$;

-- Los eventos de los dos equipos usan los mismos partidos y horarios.
with corrected(team, jornada, match_time) as (
  values
    ('Dreams', 5, make_timestamptz(2026, 10, 15, 20, 0, 0, 'America/Santiago')),
    ('Power', 5, make_timestamptz(2026, 10, 15, 20, 0, 0, 'America/Santiago')),
    ('Dreams', 6, make_timestamptz(2026, 10, 22, 21, 0, 0, 'America/Santiago')),
    ('Power', 6, make_timestamptz(2026, 10, 22, 21, 0, 0, 'America/Santiago')),
    ('Dreams', 7, make_timestamptz(2026, 10, 29, 20, 0, 0, 'America/Santiago')),
    ('Power', 7, make_timestamptz(2026, 10, 29, 21, 0, 0, 'America/Santiago'))
)
update public.events e
set datetime = corrected.match_time
from corrected
where e.team = corrected.team
  and e.title ilike ('Wonder Moms J' || corrected.jornada || ' - %')
  and e.datetime is distinct from corrected.match_time;

commit;

select ts.jornada, ts.scheduled_date, count(*) as partidos,
       min(ts.scheduled_time) as primera_hora,
       max(ts.scheduled_time) as ultima_hora
from public.tournament_schedule ts
join public.tournaments t on t.id = ts.tournament_id
where t.name = 'Wonder Mom''s Cup Clausura 2026' and ts.phase = 'regular'
group by ts.jornada, ts.scheduled_date
order by ts.jornada;
