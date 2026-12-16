'use strict';
(function(){
  const DAY = 86400000;
  const STATUS = { vacation: 'No disponible', available: 'Disponible', unknown: 'Sin responder' };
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
    owner: '', players: [], rows: [], events: [], ready: false, loading: false, saving: false, error: '', notice: '', version: 0,
    quickOpen: false, rangeOpen: false, monthOptionsOpen: false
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
  // National holidays within this calendar's December-February season.
  // Verified 2026-12-16: gob.cl/noticias/feriados-2026-revisa-cuantos-habra-y-cuales-son-irrenunciables/
  // January 2 exception: bcn.cl/leychile/navegar?i=1098384 (Law 20.983).
  function summerHoliday(day){
    const fixed = { '12-08': 'Inmaculada Concepción', '12-25': 'Navidad', '01-01': 'Año Nuevo' };
    if(fixed[day.slice(5)]) return fixed[day.slice(5)];
    if(day.slice(5) === '01-02' && date(day.slice(0, 4) + '-01-01').getUTCDay() === 0) return 'Feriado de Año Nuevo';
    return '';
  }
  function dayOff(day){
    const holiday = summerHoliday(day);
    if(holiday) return { name: holiday, badge: 'Feriado', national: true };
    if(day.slice(5) === '12-24') return { name: 'Nochebuena', badge: 'Nocheb.' };
    if(day.slice(5) === '12-31') return { name: 'Fin de año', badge: 'Fin año' };
    return null;
  }
  function isTrainingDay(day){
    const weekday = date(day).getUTCDay();
    return (weekday === 2 || weekday === 4) && !dayOff(day);
  }
  function eventsOn(day){
    const actual = state.events.filter(event => event.day === day && (state.team === 'all' || event.team === state.team || event.team === 'Golden Moms'));
    if(isTrainingDay(day) && !actual.some(event => event.type === 'TRAIN')){
      return [{ id: 'summer-training-' + day, day, title: 'Entrenamiento por evaluar', type: 'TRAIN', planned: true }, ...actual];
    }
    return actual;
  }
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
          const total = counts(day, players, map), mine = state.ready ? (map.get(key(state.owner, day))?.status || 'unknown') : 'unknown', events = eventsOn(day), off = dayOff(day);
          const description = state.ready ? `${total.available.length} disponibles, ${total.vacation.length} no disponibles, ${total.unknown.length} sin responder` : 'Disponibilidad aún no cargada';
          const context = off ? `Sin entrenamiento: ${off.name}. ` : isTrainingDay(day) ? 'Entrenamiento. ' : '';
          return `<button type="button" class="vac-day vac-${mine} ${state.selected === day ? 'is-selected' : ''} ${events.length ? 'has-event' : ''} ${isTrainingDay(day) ? 'has-training' : ''} ${off ? 'is-day-off' : ''}" data-vac-day="${day}" data-training="${isTrainingDay(day)}" aria-pressed="${state.selected === day}" aria-haspopup="dialog" aria-label="${h(label(day, true))}. ${h(context)}Mi estado: ${h(STATUS[mine])}. ${h(description)}. Toca para cambiar tu disponibilidad." ${state.saving ? 'disabled' : ''}>
            <span class="vac-day-number">${Number(day.slice(8))}</span>
            ${off ? `<span class="vac-holiday" title="${h(off.name)}">${off.badge}</span>` : ''}
            ${events.slice(0, 1).map(event => `<span class="vac-event ${event.type === 'TRAIN' ? 'is-training' : ''}" title="${h(event.title)}">${h(eventText(event))}${events.length > 1 ? ' +' + (events.length - 1) : ''}</span>`).join('')}
            <span class="vac-day-count">${state.ready ? total.available.length + ' disp.' : '—'}</span>
            ${state.ready && total.vacation.length ? `<small>${total.vacation.length} no disp.</small>` : ''}
          </button>`;
        }).join('')}
        ${Array.from({ length: (7 - (padding + list.length) % 7) % 7 }, () => '<span class="vac-empty" aria-hidden="true"></span>').join('')}
      </div><p class="vac-training-note">Martes y jueves: <strong>${list.filter(isTrainingDay).length} fechas para evaluar entrenamiento</strong>. Se excluyen feriados, Nochebuena y 31 de diciembre.</p><p class="vac-help">Toca un día para marcarlo como disponible o no disponible. El gris indica fechas sin entrenamiento.</p>
    </section>`;
  }
  function selectedDay(){
    if(!state.ready) return '';
    const total = counts(state.selected), all = roster().length, off = dayOff(state.selected);
    return `<section class="vac-card vac-detail" aria-labelledby="vacDayTitle"><span class="vac-eyebrow">DISPONIBILIDAD DEL EQUIPO</span><h3 id="vacDayTitle">${h(label(state.selected, true))}</h3>
      ${off ? `<p class="vac-holiday-detail">${off.national ? 'Feriado nacional · ' : ''}${h(off.name)} · Sin entrenamiento</p>` : ''}
      ${eventsOn(state.selected).map(event => `<div class="vac-event-detail ${event.type === 'TRAIN' ? 'is-training' : ''}">${h(event.title || eventText(event))}</div>`).join('')}
      <div class="vac-big-count"><strong>${total.available.length}</strong><span>disponibles de ${all} jugadoras</span></div>
      <div class="vac-bar" role="img" aria-label="${total.available.length} disponibles, ${total.vacation.length} no disponibles, ${total.unknown.length} sin responder">${['available', 'vacation', 'unknown'].map(status => `<span class="vac-${status}" style="width:${all ? 100 * total[status].length / all : 0}%"></span>`).join('')}</div>
      <div class="vac-day-groups">${['vacation', 'available', 'unknown'].map(status => `<div><h4><i class="vac-dot vac-${status}"></i>${STATUS[status]} <span>${total[status].length}</span></h4><div class="vac-aliases">${total[status].map(player => `<span>${h(alias(player))}</span>`).join('') || '<small>Ninguna</small>'}</div></div>`).join('')}</div>
    </section>`;
  }
  function quickEditor(){
    const mine = rowMap().get(key(state.owner, state.selected))?.status || 'unknown';
    const eligible = state.ready && state.players.some(player => String(player.id) === state.owner);
    const total = counts(state.selected);
    const training = eventsOn(state.selected).some(event => event.type === 'TRAIN');
    return `<dialog id="vacDayDialog" class="vac-day-dialog" aria-labelledby="vacQuickTitle" aria-describedby="vacQuickHint" aria-busy="${state.saving}">
      <div class="vac-quick-head"><span>MI DISPONIBILIDAD · ${h(alias(current() || {}))}</span><button type="button" id="vacQuickClose" aria-label="Cerrar" ${state.saving ? 'disabled' : ''}>×</button></div>
      <h3 id="vacQuickTitle">${h(label(state.selected, true))}</h3>
      ${dayOff(state.selected) ? `<p class="vac-quick-day-off">${h(dayOff(state.selected).name)} · Sin entrenamiento</p>` : ''}
      ${training ? `<p class="vac-quick-training"><strong>Entrenamiento</strong>${state.ready ? `<span>${total.available.length} disponibles · ${total.vacation.length} no disponibles · ${total.unknown.length} sin responder</span>` : ''}</p>` : ''}
      <p id="vacQuickHint">Elige tu respuesta. Se guarda al tocar el botón.</p>
      <p class="vac-current-status">Ahora: <strong>${h(STATUS[mine])}</strong></p>
      <div class="vac-quick-actions">
        <button type="button" id="vacDayAvailable" class="vac-quick-choice vac-available" data-vac-response="available" aria-pressed="${mine === 'available'}" ${!eligible || state.saving ? 'disabled' : ''}><span aria-hidden="true">✓</span><span>Disponible<small>Puedo asistir</small></span></button>
        <button type="button" id="vacDayUnavailable" class="vac-quick-choice vac-vacation" data-vac-response="vacation" aria-pressed="${mine === 'vacation'}" ${!eligible || state.saving ? 'disabled' : ''}><span aria-hidden="true">−</span><span>No disponible<small>No puedo asistir</small></span></button>
      </div>
      <div class="vac-quick-feedback" role="status" aria-live="polite">${state.saving ? '<p>Guardando tu respuesta…</p>' : ''}${state.error ? `<p class="vac-error" role="alert">${h(state.error)}</p>` : ''}</div>
      ${mine !== 'unknown' ? `<button type="button" id="vacQuickReset" class="vac-quick-reset" ${!eligible || state.saving ? 'disabled' : ''}>Dejar sin responder</button>` : ''}
    </dialog>`;
  }
  function editor(){
    const eligible = state.ready && state.players.some(player => String(player.id) === state.owner);
    return `<section class="vac-card vac-editor" aria-labelledby="vacEditTitle"><h3 id="vacEditTitle">¿Quieres marcar varios días?</h3>
      <details id="vacRangeDetails" class="vac-secondary-option" ${state.rangeOpen ? 'open' : ''}><summary>Marcar un rango de fechas</summary><p class="vac-help">Para vacaciones o ausencias de varios días. Se registra como ${h(alias(current() || {}))}.</p>
      <form id="vacRange"><fieldset ${!eligible || state.saving ? 'disabled' : ''}>
        <label>Desde<input class="input" type="date" id="vacFrom" value="${state.from}" min="${first()}" max="${last()}" required></label>
        <label>Hasta<input class="input" type="date" id="vacTo" value="${state.to}" min="${first()}" max="${last()}" required></label>
        <label>Mi respuesta<select class="input" id="vacStatus">${Object.entries(STATUS).map(([value, text]) => `<option value="${value}" ${state.mode === value ? 'selected' : ''}>${text}</option>`).join('')}</select></label>
        <button type="submit" class="btn p" id="vacSave">${state.saving ? 'Guardando…' : 'Guardar rango'}</button>
      </fieldset></form></details>
      <details id="vacMonthOptions" class="vac-secondary-option" ${state.monthOptionsOpen ? 'open' : ''}><summary>Confirmar disponibilidad del mes</summary>
      <button class="btn vac-fill" type="button" id="vacFill" ${!eligible || state.saving ? 'disabled' : ''}>Confirmar días pendientes de ${h(monthTitle().split(' ')[0])} como disponibles</button>
      <p class="vac-help">Conserva los días que ya marcaste como no disponibles.</p></details>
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
    return `<section class="vac-card vac-roster" aria-labelledby="vacRosterTitle"><h3 id="vacRosterTitle">Días no disponibles por jugadora</h3>
      <div class="vac-ranges">${onVacation.map(({ player, ranges }) => `<div class="vac-range-row"><strong>${h(alias(player))}</strong><span>${ranges.map(range => `<span class="vac-range-chip">${h(range.from === range.to ? label(range.from) : label(range.from) + ' – ' + label(range.to))}</span>`).join('')}</span></div>`).join('') || '<p class="vac-help">Aún no hay días marcados como no disponibles para este mes y equipo.</p>'}</div>
      <details class="vac-matrix"><summary>Ver disponibilidad por día · ${players.length} jugadoras</summary><p class="vac-help">Desliza la tabla para ver todos los días.</p><div class="vac-table-scroll" role="region" tabindex="0" aria-label="Disponibilidad diaria de las jugadoras"><table><caption class="sr-only">Disponibilidad de ${h(monthTitle())}</caption><thead><tr><th scope="col">Apodo</th>${list.map(day => `<th scope="col" class="${day === state.selected ? 'is-selected' : ''}">${Number(day.slice(8))}</th>`).join('')}</tr></thead><tbody>
        ${players.map(player => `<tr><th scope="row">${h(alias(player))}</th>${list.map(day => { const value = map.get(key(player.id, day))?.status || 'unknown'; return `<td class="vac-${value} ${day === state.selected ? 'is-selected' : ''}" title="${h(alias(player) + ' · ' + label(day) + ' · ' + STATUS[value])}"><span class="sr-only">${STATUS[value]}</span>${value === 'vacation' ? '−' : value === 'available' ? '✓' : '·'}</td>`; }).join('')}</tr>`).join('')}
      </tbody></table></div></details></section>`;
  }
  function draw(){
    const host = document.getElementById('vacationPlanner');
    if(!host) return;
    host.innerHTML = `<div class="vac-planner" data-ready="${state.ready}" aria-busy="${state.loading || state.saving}"><header class="vac-header"><span class="vac-eyebrow">VERANO GOLDEN</span><h2>Calendario de vacaciones</h2><p>Toca un día y elige: disponible o no disponible.</p></header>
      <div class="vac-toolbar"><label>Temporada<select class="input" id="vacYear" ${state.loading || state.saving ? 'disabled' : ''}>${[defaultYear - 1, defaultYear, defaultYear + 1].map(year => `<option value="${year}" ${state.year === year ? 'selected' : ''}>Dic ${year} – feb ${year + 1}</option>`).join('')}</select></label>
      <label>Equipo<select class="input" id="vacTeam"><option value="all">Todas las jugadoras</option>${['Golden Moms', 'Dreams', 'Power'].map(team => `<option ${state.team === team ? 'selected' : ''}>${team}</option>`).join('')}</select></label>
      <button class="btn" id="vacRefresh" type="button" ${state.loading || state.saving ? 'disabled' : ''}>Actualizar</button></div>
      <div class="vac-legend">${Object.entries(STATUS).map(([status, text]) => `<span><i class="vac-dot vac-${status}"></i>${text}</span>`).join('')}<span><i class="vac-dot vac-training-dot"></i>Entrenamiento</span><span><i class="vac-dot vac-day-off-dot"></i>Sin entrenamiento</span><span><i class="vac-dot vac-event-dot"></i>Evento Golden</span></div>
      <div id="vacFeedback" aria-live="polite">${state.error ? `<p class="vac-message vac-error" role="alert">${h(state.error)}</p>` : ''}${state.notice ? `<p class="vac-message vac-success">${h(state.notice)}</p>` : ''}${state.loading ? '<p class="vac-message" role="status">Actualizando calendario…</p>' : ''}</div>
      <div class="vac-calendar-layout">${calendar()}${selectedDay()}</div>${editor()}${overview()}</div>${quickEditor()}`;
    bind(host);
    document.body.classList.toggle('vac-day-open', state.quickOpen);
    if(state.quickOpen){
      host.querySelector('#vacDayDialog').showModal();
      if(!state.saving) host.querySelector('#vacDayAvailable')?.focus({ preventScroll: true });
    }
  }
  function select(day, quickOpen = false){ state.selected = state.from = state.to = day; state.notice = ''; state.quickOpen = quickOpen; draw(); }
  function closeQuick(){
    if(state.saving) return;
    state.quickOpen = false;
    draw();
    document.querySelector(`[data-vac-day="${state.selected}"]`)?.focus({ preventScroll: true });
  }
  function changeMonth(amount){ state.month = Math.max(0, Math.min(2, state.month + amount)); select(monthKey() + '-01'); }
  function bind(host){
    host.querySelector('#vacPrev').onclick = () => changeMonth(-1);
    host.querySelector('#vacNext').onclick = () => changeMonth(1);
    host.querySelector('#vacYear').onchange = event => { state.year = Number(event.target.value); state.month = 0; state.selected = state.from = state.to = first(); state.rows = []; state.events = []; load(); };
    host.querySelector('#vacTeam').onchange = event => { state.team = event.target.value; draw(); };
    host.querySelector('#vacRefresh').onclick = load;
    host.querySelectorAll('[data-vac-day]').forEach(button => button.onclick = () => select(button.dataset.vacDay, true));
    host.querySelector('#vacQuickClose').onclick = closeQuick;
    const dialog = host.querySelector('#vacDayDialog');
    dialog.oncancel = event => { event.preventDefault(); closeQuick(); };
    dialog.onclick = event => {
      const rect = dialog.getBoundingClientRect();
      if(event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) closeQuick();
    };
    host.querySelectorAll('[data-vac-response]').forEach(button => button.onclick = () => save([{ day: state.selected, status: button.dataset.vacResponse }]));
    host.querySelector('#vacQuickReset')?.addEventListener('click', () => save([{ day: state.selected, status: 'unknown' }]));
    host.querySelector('#vacRangeDetails').ontoggle = event => { state.rangeOpen = event.target.open; };
    host.querySelector('#vacMonthOptions').ontoggle = event => { state.monthOptionsOpen = event.target.open; };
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
    const version = state.version, owner = state.owner, quick = state.quickOpen;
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
      state.notice = changes.length === 1 ? `${label(changes[0].day)}: ${STATUS[changes[0].status]}. Guardado.` : `${changes.length} días guardados para ${alias(current())}.`;
      if(quick){ state.quickOpen = false; if(typeof showToast === 'function') showToast(state.notice); }
    } catch(error){ if(version === state.version) state.error = errorMessage(error); }
    finally {
      if(version === state.version){
        state.saving = false; draw();
        if(quick && !state.quickOpen) document.querySelector(`[data-vac-day="${state.selected}"]`)?.focus({ preventScroll: true });
      }
    }
  }
  function clear(){ state.version++; state.owner = ''; state.players = []; state.rows = []; state.events = []; state.ready = false; state.loading = false; state.saving = false; state.quickOpen = false; state.rangeOpen = false; state.monthOptionsOpen = false; state.error = ''; state.notice = ''; draw(); }
  window.addEventListener('storage', event => { if(event.key === 'gm_player_session' || event.key === 'gm_fitness_session') clear(); });
  window.GoldenVacations = { render: load, clear };
})();
