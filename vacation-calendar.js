'use strict';
(function(){
  const DAY = 86400000;
  const STATUS = { vacation: 'De vacaciones', available: 'Disponible', unknown: 'Sin responder' };
  const h = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const ymd = value => value.toISOString().slice(0, 10);
  const date = value => new Date(value + 'T00:00:00Z');
  const localDay = value => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
  const today = localDay(Date.now());
  const defaultYear = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 3 ? 1 : 0);
  const current = () => typeof currentUser !== 'undefined' ? currentUser : null;
  const alias = player => player.apodo || player.nombre || player.username || 'Jugadora';
  const label = (value, full = false) => date(value).toLocaleDateString('es-CL', { ...(full ? { weekday: 'long' } : {}), day: 'numeric', month: full ? 'long' : 'short', timeZone: 'UTC' });
  const state = {
    year: defaultYear, month: 0, team: 'all', selected: `${defaultYear}-12-01`, from: `${defaultYear}-12-01`, to: `${defaultYear}-12-01`, mode: 'vacation',
    owner: '', players: [], rows: [], events: [], ready: false, loading: false, saving: false, error: '', notice: '', version: 0
  };
  if(today >= `${defaultYear}-12-01` && today < `${defaultYear + 1}-03-01`){
    state.month = Number(today.slice(5, 7)) === 12 ? 0 : Number(today.slice(5, 7));
    state.selected = state.from = state.to = today;
  }
  const first = () => `${state.year}-12-01`;
  const last = () => ymd(new Date(Date.UTC(state.year + 1, 2, 1) - DAY));
  const monthKey = () => state.month === 0 ? `${state.year}-12` : `${state.year + 1}-0${state.month}`;
  const monthTitle = () => date(monthKey() + '-01').toLocaleDateString('es-CL', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  function days(from, to){
    const result = [];
    for(let ms = date(from).getTime(); ms <= date(to).getTime(); ms += DAY) result.push(ymd(new Date(ms)));
    return result;
  }
  function monthDays(){
    const [year, month] = monthKey().split('-').map(Number);
    return days(monthKey() + '-01', ymd(new Date(Date.UTC(year, month, 0))));
  }
  const roster = () => state.players.filter(p => state.team === 'all' || (Array.isArray(p.equipos) && p.equipos.includes(state.team)));
  const key = (player, day) => `${player}:${day}`;
  const rowMap = () => new Map(state.rows.map(row => [key(row.player_id, row.day), row]));
  function counts(day, players = roster(), map = rowMap()){
    const result = { available: [], vacation: [], unknown: [] };
    players.forEach(player => result[map.get(key(player.id, day))?.status || 'unknown'].push(player));
    return result;
  }
  const eventsOn = day => state.events.filter(event => event.day === day && (state.team === 'all' || event.team === state.team || event.team === 'Golden Moms'));
  const eventText = event => event.type === 'TRAIN' ? 'Entreno' : event.type === 'MATCH' ? (/amistoso/i.test(event.title || '') ? 'Amistoso' : 'Partido') : 'Evento';

  function client(){
    try {
      const session = JSON.parse(localStorage.getItem('gm_fitness_session') || sessionStorage.getItem('gm_fitness_session') || 'null');
      if(session?.session_token && Date.parse(session.expires_at) > Date.now() && window.supabase?.createClient){
        return window.supabase.createClient(SUPA_CONFIG.url, SUPA_CONFIG.key, {
          global: { headers: { 'x-gm-fitness-session': session.session_token } },
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
        });
      }
    } catch(e){}
    return typeof supa !== 'undefined' ? supa : null;
  }
  function errorMessage(error){
    if(['42P01', '42883', 'PGRST202', 'PGRST205'].includes(error?.code)) return 'Falta activar el calendario compartido en Golden. Aún no hay conteos disponibles.';
    if(error?.code === '42501') return 'No se pudo sincronizar tu sesión de Golden. Renueva tu ingreso principal para guardar.';
    return 'No se pudo actualizar el calendario. Revisa tu conexión e intenta nuevamente.';
  }
  async function fetchDays(db){
    const rows = [];
    for(let offset = 0; ; offset += 1000){
      const result = await db.from('vacation_days').select('player_id,day,status,player_alias,updated_at').eq('season_year', state.year).order('day').order('player_id').range(offset, offset + 999);
      if(result.error) throw result.error;
      rows.push(...(result.data || []));
      if((result.data || []).length < 1000) return rows;
    }
  }
  async function load(){
    if(state.loading || state.saving) return;
    const owner = String(current()?.player_id || '');
    if(state.owner !== owner) clear();
    state.owner = owner;
    if(!owner){ state.error = 'Ingresa a Golden para ver el calendario del equipo.'; draw(); return; }
    state.loading = true; state.ready = false; state.error = ''; state.notice = '';
    const version = ++state.version;
    draw();
    try {
      if(!await ensureSupabaseReady()) throw new Error('offline');
      const db = client();
      const identity = await db.rpc('vacation_daily_identity');
      if(identity.error) throw identity.error;
      if(String(identity.data || '') !== owner) throw { code: '42501' };
      const [players, rows, events] = await Promise.all([
        db.from('players').select('id,apodo,nombre,equipos').eq('estado', 'activo').order('nombre'),
        fetchDays(db),
        db.from('events').select('id,title,datetime,type,team').gte('datetime', first() + 'T00:00:00-03:00').lt('datetime', `${state.year + 1}-03-01T00:00:00-03:00`).order('datetime')
      ]);
      if(players.error) throw players.error;
      if(events.error) throw events.error;
      if(version !== state.version) return;
      state.players = (players.data || []).sort((a, b) => alias(a).localeCompare(alias(b), 'es'));
      state.rows = rows;
      state.events = (events.data || []).map(event => ({ ...event, day: localDay(event.datetime) }));
      state.ready = true;
    } catch(error){ if(version === state.version) state.error = errorMessage(error); }
    finally { if(version === state.version){ state.loading = false; draw(); } }
  }
  function calendar(){
    const list = monthDays(), map = rowMap(), players = roster(), padding = (date(list[0]).getUTCDay() + 6) % 7;
    return `<section class="vac-calendar vac-card" aria-labelledby="vacMonthTitle">
      <div class="vac-month-nav"><button type="button" id="vacPrev" aria-label="Mes anterior" ${state.month === 0 || state.saving ? 'disabled' : ''}>‹</button><h3 id="vacMonthTitle">${h(monthTitle())}</h3><button type="button" id="vacNext" aria-label="Mes siguiente" ${state.month === 2 || state.saving ? 'disabled' : ''}>›</button></div>
      <div class="vac-grid" role="group" aria-label="Calendario de ${h(monthTitle())}">
        ${['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'].map(day => `<span class="vac-weekday">${day}</span>`).join('')}
        ${Array.from({ length: padding }, () => '<span class="vac-empty" aria-hidden="true"></span>').join('')}
        ${list.map(day => {
          const total = counts(day, players, map), mine = state.ready ? (map.get(key(state.owner, day))?.status || 'unknown') : 'unknown', events = eventsOn(day);
          const description = state.ready ? `${total.available.length} disponibles, ${total.vacation.length} de vacaciones, ${total.unknown.length} sin responder` : 'Disponibilidad aún no cargada';
          return `<button type="button" class="vac-day vac-${mine} ${state.selected === day ? 'is-selected' : ''} ${events.length ? 'has-event' : ''}" data-vac-day="${day}" aria-pressed="${state.selected === day}" aria-label="${h(label(day, true))}. ${h(description)}. Mi estado: ${h(STATUS[mine])}" ${state.saving ? 'disabled' : ''}>
            <span class="vac-day-number">${Number(day.slice(8))}</span>
            ${events.slice(0, 1).map(event => `<span class="vac-event ${event.type === 'TRAIN' ? 'is-training' : ''}" title="${h(event.title)}">${h(eventText(event))}${events.length > 1 ? ' +' + (events.length - 1) : ''}</span>`).join('')}
            <span class="vac-day-count">${state.ready ? total.available.length + ' disp.' : '—'}</span>
            ${state.ready && total.vacation.length ? `<small>${total.vacation.length} vac.</small>` : ''}
          </button>`;
        }).join('')}
        ${Array.from({ length: (7 - (padding + list.length) % 7) % 7 }, () => '<span class="vac-empty" aria-hidden="true"></span>').join('')}
      </div><p class="vac-help">El color de cada día muestra tu respuesta. Los números cuentan las respuestas guardadas del equipo.</p>
    </section>`;
  }
  function selectedDay(){
    if(!state.ready) return '';
    const total = counts(state.selected), all = roster().length;
    return `<section class="vac-card vac-detail" aria-labelledby="vacDayTitle"><span class="vac-eyebrow">DISPONIBILIDAD DEL EQUIPO</span><h3 id="vacDayTitle">${h(label(state.selected, true))}</h3>
      ${eventsOn(state.selected).map(event => `<div class="vac-event-detail ${event.type === 'TRAIN' ? 'is-training' : ''}">${h(event.title || eventText(event))}</div>`).join('')}
      <div class="vac-big-count"><strong>${total.available.length}</strong><span>disponibles de ${all} jugadoras</span></div>
      <div class="vac-bar" role="img" aria-label="${total.available.length} disponibles, ${total.vacation.length} de vacaciones, ${total.unknown.length} sin responder">${['available', 'vacation', 'unknown'].map(status => `<span class="vac-${status}" style="width:${all ? 100 * total[status].length / all : 0}%"></span>`).join('')}</div>
      <div class="vac-day-groups">${['vacation', 'available', 'unknown'].map(status => `<div><h4><i class="vac-dot vac-${status}"></i>${STATUS[status]} <span>${total[status].length}</span></h4><div class="vac-aliases">${total[status].map(player => `<span>${h(alias(player))}</span>`).join('') || '<small>Ninguna</small>'}</div></div>`).join('')}</div>
    </section>`;
  }
  function editor(){
    const eligible = state.ready && state.players.some(player => String(player.id) === state.owner);
    return `<section class="vac-card vac-editor" aria-labelledby="vacEditTitle"><div class="vac-card-head"><div><h3 id="vacEditTitle">Mis vacaciones y disponibilidad</h3><p>Registrando como <strong>${h(alias(current() || {}))}</strong></p></div></div>
      <p class="vac-help">Toca un día en el calendario o elige un rango. Puedes marcar solo los días que estarás fuera.</p>
      <form id="vacRange"><fieldset ${!eligible || state.saving ? 'disabled' : ''}>
        <label>Desde<input class="input" type="date" id="vacFrom" value="${state.from}" min="${first()}" max="${last()}" required></label>
        <label>Hasta<input class="input" type="date" id="vacTo" value="${state.to}" min="${first()}" max="${last()}" required></label>
        <label>Mi respuesta<select class="input" id="vacStatus">${Object.entries(STATUS).map(([value, text]) => `<option value="${value}" ${state.mode === value ? 'selected' : ''}>${text}</option>`).join('')}</select></label>
        <button type="submit" class="btn p" id="vacSave">${state.saving ? 'Guardando…' : 'Guardar días'}</button>
      </fieldset></form>
      <button class="btn vac-fill" type="button" id="vacFill" ${!eligible || state.saving ? 'disabled' : ''}>Confirmar días pendientes de ${h(monthTitle().split(' ')[0])} como disponibles</button>
      <p class="vac-help">Esta opción conserva los días que ya marcaste de vacaciones. Una fecha sin responder aún no cuenta como disponible.</p>
    </section>`;
  }
  function vacationRanges(player){
    const list = state.rows.filter(row => String(row.player_id) === String(player.id) && row.status === 'vacation').map(row => row.day).sort(), result = [];
    list.forEach(day => {
      const previous = result[result.length - 1];
      if(previous && date(day) - date(previous.to) === DAY) previous.to = day;
      else result.push({ from: day, to: day });
    });
    const month = monthDays();
    return result.filter(range => range.from <= month[month.length - 1] && range.to >= month[0]);
  }
  function overview(){
    if(!state.ready) return '';
    const players = roster(), list = monthDays(), map = rowMap(), onVacation = players.map(player => ({ player, ranges: vacationRanges(player) })).filter(item => item.ranges.length);
    return `<section class="vac-card vac-roster" aria-labelledby="vacRosterTitle"><h3 id="vacRosterTitle">Vacaciones por jugadora</h3>
      <div class="vac-ranges">${onVacation.map(({ player, ranges }) => `<div class="vac-range-row"><strong>${h(alias(player))}</strong><span>${ranges.map(range => `<span class="vac-range-chip">${h(range.from === range.to ? label(range.from) : label(range.from) + ' – ' + label(range.to))}</span>`).join('')}</span></div>`).join('') || '<p class="vac-help">Aún no hay vacaciones registradas para este mes y equipo.</p>'}</div>
      <details class="vac-matrix"><summary>Ver disponibilidad por día · ${players.length} jugadoras</summary><p class="vac-help">Desliza la tabla para ver todos los días.</p><div class="vac-table-scroll" role="region" tabindex="0" aria-label="Disponibilidad diaria de las jugadoras"><table><caption class="sr-only">Disponibilidad de ${h(monthTitle())}</caption><thead><tr><th scope="col">Apodo</th>${list.map(day => `<th scope="col" class="${day === state.selected ? 'is-selected' : ''}">${Number(day.slice(8))}</th>`).join('')}</tr></thead><tbody>
        ${players.map(player => `<tr><th scope="row">${h(alias(player))}</th>${list.map(day => { const value = map.get(key(player.id, day))?.status || 'unknown'; return `<td class="vac-${value} ${day === state.selected ? 'is-selected' : ''}" title="${h(alias(player) + ' · ' + label(day) + ' · ' + STATUS[value])}"><span class="sr-only">${STATUS[value]}</span>${value === 'vacation' ? '−' : value === 'available' ? '✓' : '·'}</td>`; }).join('')}</tr>`).join('')}
      </tbody></table></div></details></section>`;
  }
  function draw(){
    const host = document.getElementById('vacationPlanner');
    if(!host) return;
    host.innerHTML = `<div class="vac-planner"><header class="vac-header"><span class="vac-eyebrow">VERANO GOLDEN</span><h2>Calendario de vacaciones</h2><p>Días libres, entrenamientos y partidos, en un solo lugar.</p></header>
      <div class="vac-toolbar"><label>Temporada<select class="input" id="vacYear" ${state.loading || state.saving ? 'disabled' : ''}>${[defaultYear - 1, defaultYear, defaultYear + 1].map(year => `<option value="${year}" ${state.year === year ? 'selected' : ''}>Dic ${year} – feb ${year + 1}</option>`).join('')}</select></label>
      <label>Equipo<select class="input" id="vacTeam"><option value="all">Todas las jugadoras</option>${['Golden Moms', 'Dreams', 'Power'].map(team => `<option ${state.team === team ? 'selected' : ''}>${team}</option>`).join('')}</select></label>
      <button class="btn" id="vacRefresh" type="button" ${state.loading || state.saving ? 'disabled' : ''}>Actualizar</button></div>
      <div class="vac-legend">${Object.entries(STATUS).map(([status, text]) => `<span><i class="vac-dot vac-${status}"></i>${text}</span>`).join('')}<span><i class="vac-dot vac-event-dot"></i>Evento Golden</span></div>
      <div id="vacFeedback" aria-live="polite">${state.error ? `<p class="vac-message vac-error" role="alert">${h(state.error)}</p>` : ''}${state.notice ? `<p class="vac-message vac-success">${h(state.notice)}</p>` : ''}${state.loading ? '<p class="vac-message" role="status">Actualizando calendario…</p>' : ''}</div>
      <div class="vac-calendar-layout">${calendar()}${selectedDay()}</div>${editor()}${overview()}</div>`;
    bind(host);
  }
  function select(day){ state.selected = state.from = state.to = day; state.notice = ''; draw(); }
  function changeMonth(amount){ state.month = Math.max(0, Math.min(2, state.month + amount)); select(monthKey() + '-01'); }
  function bind(host){
    host.querySelector('#vacPrev').onclick = () => changeMonth(-1);
    host.querySelector('#vacNext').onclick = () => changeMonth(1);
    host.querySelector('#vacYear').onchange = event => { state.year = Number(event.target.value); state.month = 0; state.selected = state.from = state.to = first(); state.rows = []; state.events = []; load(); };
    host.querySelector('#vacTeam').onchange = event => { state.team = event.target.value; draw(); };
    host.querySelector('#vacRefresh').onclick = load;
    host.querySelectorAll('[data-vac-day]').forEach(button => button.onclick = () => { const day = button.dataset.vacDay; select(day); host.querySelector(`[data-vac-day="${day}"]`)?.focus(); });
    host.querySelector('#vacFrom').onchange = event => { state.from = event.target.value; if(state.to < state.from){ state.to = state.from; host.querySelector('#vacTo').value = state.to; } };
    host.querySelector('#vacTo').onchange = event => { state.to = event.target.value; };
    host.querySelector('#vacStatus').onchange = event => { state.mode = event.target.value; };
    host.querySelector('#vacRange').onsubmit = event => { event.preventDefault(); saveRange(); };
    host.querySelector('#vacFill').onclick = () => { const map = rowMap(); save(monthDays().filter(day => !map.has(key(state.owner, day))).map(day => ({ day, status: 'available' }))); };
  }
  async function saveRange(){
    if(!state.from || !state.to || state.from > state.to || state.from < first() || state.to > last()){ state.error = 'Elige un rango válido entre diciembre y febrero.'; draw(); return; }
    await save(days(state.from, state.to).map(day => ({ day, status: state.mode })));
  }
  async function save(changes){
    if(state.saving || !state.ready) return;
    if(!changes.length){ state.notice = 'Estos días ya tienen una respuesta guardada.'; draw(); return; }
    const version = state.version, owner = state.owner;
    state.saving = true; state.error = ''; state.notice = ''; draw();
    try {
      const db = client(), identity = await db.rpc('vacation_daily_identity');
      if(identity.error) throw identity.error;
      if(String(identity.data || '') !== owner) throw { code: '42501' };
      const result = await db.rpc('vacation_save_days', { p_season_year: state.year, p_changes: changes });
      if(result.error) throw result.error;
      if(version !== state.version) return;
      const changed = new Set(changes.map(change => key(owner, change.day)));
      state.rows = state.rows.filter(row => !changed.has(key(row.player_id, row.day)));
      changes.filter(change => change.status !== 'unknown').forEach(change => state.rows.push({ ...change, player_id: owner, player_alias: alias(current()) }));
      state.notice = `${changes.length} día${changes.length === 1 ? '' : 's'} guardado${changes.length === 1 ? '' : 's'} para ${alias(current())}.`;
    } catch(error){ if(version === state.version) state.error = errorMessage(error); }
    finally { if(version === state.version){ state.saving = false; draw(); } }
  }
  function clear(){ state.version++; state.owner = ''; state.players = []; state.rows = []; state.events = []; state.ready = false; state.loading = false; state.saving = false; state.error = ''; state.notice = ''; draw(); }
  window.addEventListener('storage', event => { if(event.key === 'gm_player_session' || event.key === 'gm_fitness_session') clear(); });
  window.GoldenVacations = { render: load, clear };
})();
