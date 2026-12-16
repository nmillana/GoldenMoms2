'use strict';

(function(){
  const SESSION_KEY = 'gm_fitness_session';
  const DAY = 86400000;
  const STATUS = { available: 'Disponible', unavailable: 'No disponible', unknown: 'Sin responder' };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  const yearNow = Number(today.find(p => p.type === 'year').value);
  const monthNow = Number(today.find(p => p.type === 'month').value);
  const defaultYear = monthNow < 3 ? yearNow - 1 : yearNow;
  const state = {
    year: defaultYear, month: 'all', team: 'all', owner: '', ready: false,
    loading: false, saving: false, authenticating: false, needsAuth: false,
    error: '', notice: '', players: [], rows: [], draft: new Map(), version: 0
  };
  const h = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const ymd = date => date.toISOString().slice(0, 10);
  const date = value => new Date(value + 'T00:00:00Z');
  const label = value => date(value).toLocaleDateString('es-CL', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const current = () => typeof currentUser !== 'undefined' ? currentUser : null;
  const name = player => player.apodo || player.nombre || 'Jugadora';
  const key = (player, week) => `${player}:${week}`;

  function weeks(year){
    const first = Date.UTC(year, 11, 1);
    const last = Date.UTC(year + 1, 2, 1) - DAY;
    const monday = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY;
    const result = [];
    for(let start = monday; start <= last; start += 7 * DAY){
      result.push({ start: ymd(new Date(start)), end: ymd(new Date(start + 6 * DAY)),
        from: ymd(new Date(Math.max(start, first))), to: ymd(new Date(Math.min(start + 6 * DAY, last))) });
    }
    return result;
  }

  function visibleWeeks(){
    return weeks(state.year).filter(week => state.month === 'all' ||
      (week.from <= `${state.month}-31` && week.to >= `${state.month}-01`));
  }
  function players(){
    return state.players.filter(p => state.team === 'all' || (Array.isArray(p.equipos) && p.equipos.includes(state.team)));
  }
  function savedStatus(player, week){
    const row = state.rows.find(row => String(row.player_id) === String(player) && row.week_start === week);
    return row ? (row.available ? 'available' : 'unavailable') : 'unknown';
  }
  function status(player, week){
    return String(player) === state.owner && state.draft.has(week) ? state.draft.get(week) : savedStatus(player, week);
  }
  function counts(week, roster = players()){
    const result = { available: [], unavailable: [], unknown: [] };
    // Team totals use only saved responses, never a local, unsaved selection.
    roster.forEach(player => result[savedStatus(player.id, week)].push(player));
    return result;
  }
  function session(){
    try {
      const parsed = JSON.parse(localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY) || 'null');
      return parsed?.session_token && Date.parse(parsed.expires_at) > Date.now() ? parsed : null;
    } catch(e){ return null; }
  }
  function client(){
    const token = session()?.session_token;
    if(!token) return null;
    const factory = window.supabase?.createClient;
    if(!factory) return null;
    return factory(SUPA_CONFIG.url, SUPA_CONFIG.key, {
      global: { headers: { 'x-gm-fitness-session': token } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
  }
  function errorMessage(error){
    if(['42P01', '42883', 'PGRST202', 'PGRST205'].includes(error?.code))
      return 'El planificador aún no está habilitado. Falta activar el guardado compartido en Golden.';
    if(error?.code === '42501') return 'Tu acceso venció. Valida tu contraseña para continuar.';
    return 'No se pudo conectar con el planificador. Revisa tu conexión y vuelve a intentar.';
  }

  async function load(){
    if(state.loading || state.saving) return;
    if(!current()?.player_id){ draw(); return; }
    const owner = String(current().player_id);
    if(state.owner !== owner) clear();
    state.owner = owner;
    const db = client();
    if(!db){ state.needsAuth = true; state.ready = false; draw(); return; }
    state.loading = true; state.error = ''; state.notice = '';
    const version = ++state.version;
    draw();
    try {
      const identity = await db.rpc('vacation_current_player_id');
      if(identity.error) throw identity.error;
      if(String(identity.data || '') !== owner){
        if(version === state.version){ state.needsAuth = true; state.ready = false; }
        return;
      }
      const [roster, availability] = await Promise.all([
        db.from('players').select('id,apodo,nombre,equipos').eq('estado', 'activo').order('nombre'),
        db.from('vacation_availability').select('player_id,week_start,available,updated_at').eq('season_year', state.year)
      ]);
      if(roster.error) throw roster.error;
      if(availability.error) throw availability.error;
      if(version !== state.version) return;
      state.players = (roster.data || []).sort((a,b) => name(a).localeCompare(name(b), 'es'));
      state.rows = availability.data || [];
      state.ready = true; state.needsAuth = false;
    } catch(error){
      if(version !== state.version) return;
      state.error = errorMessage(error); state.ready = false;
      if(error.code === '42501') state.needsAuth = true;
    } finally {
      if(version === state.version){ state.loading = false; draw(); }
    }
  }

  function weekText(week){ return `${label(week.from)} – ${label(week.to)}`; }
  function toolbar(){
    const seasonYears = Array.from(new Set([defaultYear - 1, defaultYear, defaultYear + 1, state.year])).sort((a,b) => a-b);
    return `<div class="vac-toolbar">
      <label>Temporada<select id="vacYear" class="input" ${state.loading || state.saving ? 'disabled' : ''}>
        ${seasonYears.map(year => `<option value="${year}" ${year === state.year ? 'selected' : ''}>Diciembre ${year} – febrero ${year + 1}</option>`).join('')}</select></label>
      <label>Mes<select id="vacMonth" class="input">
        <option value="all">Todo el verano</option>
        ${[[`${state.year}-12`, 'Diciembre'], [`${state.year+1}-01`, 'Enero'], [`${state.year+1}-02`, 'Febrero']].map(([value,text]) => `<option value="${value}" ${value === state.month ? 'selected' : ''}>${text}</option>`).join('')}
      </select></label>
      <label>Equipo<select id="vacTeam" class="input"><option value="all">Todas las jugadoras</option>
        ${['Golden Moms','Dreams','Power'].map(team => `<option ${state.team === team ? 'selected' : ''}>${team}</option>`).join('')}
      </select></label>
      <button type="button" class="btn" id="vacRefresh" ${state.loading || state.saving ? 'disabled' : ''}>Actualizar</button>
    </div>`;
  }

  function editor(){
    const canEdit = state.players.some(p => String(p.id) === state.owner);
    if(!canEdit) return '<p class="vac-message">Tu cuenta no tiene una jugadora activa en el plantel.</p>';
    const list = visibleWeeks();
    const answered = weeks(state.year).filter(w => status(state.owner, w.start) !== 'unknown').length;
    return `<section class="vac-card" aria-labelledby="vacMyTitle">
      <div class="vac-card-head"><div><h3 id="vacMyTitle">Mi disponibilidad</h3><p>${h(name(current()))} · ${answered} de ${weeks(state.year).length} semanas respondidas</p></div>
        <button class="btn" id="vacFill" type="button" ${state.saving ? 'disabled' : ''}>Completar pendientes como disponible</button></div>
      <p class="vac-help">Marca si estarás disponible durante cada semana. Si sales de vacaciones parte de ella, marca «No disponible». Las semanas que cruzan de mes tienen una sola respuesta.</p>
      <div class="vac-my-weeks">${list.map(week => {
        const value = status(state.owner, week.start);
        return `<label class="vac-week-edit vac-${value}"><span>${h(weekText(week))}${state.draft.has(week.start) ? '<small>Sin guardar</small>' : ''}</span>
          <select data-vac-week="${week.start}" aria-label="Disponibilidad del ${h(weekText(week))}" ${state.saving ? 'disabled' : ''}>
            ${Object.entries(STATUS).map(([id,text]) => `<option value="${id}" ${id === value ? 'selected' : ''}>${text}</option>`).join('')}
          </select></label>`;
      }).join('')}</div>
      <div class="vac-save"><span>${state.draft.size ? `${state.draft.size} semana(s) con cambios sin guardar` : 'Tus respuestas guardadas se comparten con el equipo.'}</span>
        <button type="button" class="btn p" id="vacSave" ${!state.draft.size || state.saving ? 'disabled' : ''}>${state.saving ? 'Guardando…' : 'Guardar disponibilidad'}</button></div>
    </section>`;
  }

  function overview(){
    const roster = players();
    const list = visibleWeeks();
    return `<section class="vac-card" aria-labelledby="vacTeamTitle"><div class="vac-card-head"><div><h3 id="vacTeamTitle">Disponibilidad del equipo</h3>
      <p>${roster.length} jugadoras activas · respuestas guardadas</p></div></div>
      <p class="vac-help">Solo contamos como disponibles a quienes lo confirmaron. Abre una semana para ver los nombres.</p>
      ${!roster.length ? '<p class="vac-message">No hay jugadoras activas en este equipo.</p>' : `<div class="vac-summary">${list.map(week => {
        const totals = counts(week.start, roster);
        return `<details class="vac-summary-week"><summary><span class="vac-range">${h(weekText(week))}</span>
          <span class="vac-totals"><span class="vac-tag vac-available">${totals.available.length} disponibles</span><span class="vac-tag vac-unavailable">${totals.unavailable.length} no disponibles</span><span class="vac-tag vac-unknown">${totals.unknown.length} sin responder</span></span></summary>
          <div class="vac-names">${Object.entries(STATUS).map(([id,text]) => `<div><strong>${text} (${totals[id].length})</strong><p>${totals[id].map(player => h(name(player))).join(', ') || 'Ninguna'}</p></div>`).join('')}</div></details>`;
      }).join('')}</div>`}
    </section>`;
  }

  function draw(){
    const host = document.getElementById('vacationPlanner');
    if(!host) return;
    host.innerHTML = `<div class="vac-planner"><header class="vac-header"><span class="vac-eyebrow">VERANO GOLDEN</span><h2>Planificador de vacaciones</h2><p>Organicemos el verano para seguir jugando juntas.</p></header>
      ${toolbar()}
      <div id="vacFeedback" aria-live="polite">${state.error ? `<p class="vac-message vac-error" role="alert">${h(state.error)}</p>` : ''}${state.notice ? `<p class="vac-message vac-success">${h(state.notice)}</p>` : ''}</div>
      ${!current() ? '<p class="vac-message">Ingresa a Golden para ver y guardar la disponibilidad.</p>' : ''}
      ${state.loading ? '<p class="vac-message" role="status">Cargando disponibilidad…</p>' : ''}
      ${state.needsAuth && !state.loading ? `<form id="vacAuth" class="vac-card vac-auth"><h3>Valida tu acceso</h3><p>Ingresa tu contraseña de Golden para consultar y guardar la disponibilidad como ${h(name(current() || {}))}.</p><label for="vacPassword">Contraseña</label><input class="input" id="vacPassword" type="password" autocomplete="current-password" required><button type="submit" class="btn p" ${state.authenticating ? 'disabled' : ''}>${state.authenticating ? 'Validando…' : 'Continuar'}</button></form>` : ''}
      ${state.ready && !state.needsAuth && !state.loading ? editor() + overview() : ''}
    </div>`;
    bind(host);
  }
  function setDraft(week, value){
    if(savedStatus(state.owner, week) === value) state.draft.delete(week);
    else state.draft.set(week, value);
  }
  function bind(host){
    host.querySelector('#vacYear')?.addEventListener('change', event => {
      if(state.draft.size && !confirm('Hay cambios sin guardar. ¿Cambiar de temporada y descartarlos?')){ event.target.value = state.year; return; }
      state.year = Number(event.target.value); state.month = 'all'; state.draft.clear(); state.ready = false; load();
    });
    host.querySelector('#vacMonth')?.addEventListener('change', event => { state.month = event.target.value; draw(); });
    host.querySelector('#vacTeam')?.addEventListener('change', event => { state.team = event.target.value; draw(); });
    host.querySelector('#vacRefresh')?.addEventListener('click', load);
    host.querySelectorAll('[data-vac-week]').forEach(select => select.addEventListener('change', event => {
      const week = event.target.dataset.vacWeek;
      setDraft(week, event.target.value); state.notice = ''; draw();
      host.querySelector(`[data-vac-week="${week}"]`)?.focus();
    }));
    host.querySelector('#vacFill')?.addEventListener('click', () => {
      visibleWeeks().filter(w => status(state.owner, w.start) === 'unknown').forEach(w => setDraft(w.start, 'available'));
      draw();
    });
    host.querySelector('#vacSave')?.addEventListener('click', save);
    host.querySelector('#vacAuth')?.addEventListener('submit', authenticate);
  }
  async function authenticate(event){
    event.preventDefault();
    if(state.authenticating) return;
    const password = document.getElementById('vacPassword').value;
    const user = current();
    const owner = String(user?.player_id || '');
    state.authenticating = true; state.error = ''; draw();
    try {
      const ready = await ensureSupabaseReady();
      if(!ready) throw new Error('offline');
      const ok = await window.GoldenFitness?.rememberLogin(user.username, password);
      if(String(current()?.player_id || '') !== owner) return;
      if(!ok){ state.error = 'No se pudo validar el acceso. Revisa tu contraseña y conexión.'; return; }
      state.needsAuth = false;
      await load();
    } catch(error){ state.error = errorMessage(error); }
    finally { state.authenticating = false; draw(); }
  }
  async function save(){
    if(!state.draft.size || state.saving) return;
    const db = client();
    if(!db){ state.needsAuth = true; draw(); return; }
    const version = state.version;
    const owner = state.owner;
    const changes = Array.from(state.draft, ([week_start, status]) => ({ week_start, status }));
    state.saving = true; state.error = ''; state.notice = ''; draw();
    try {
      const identity = await db.rpc('vacation_current_player_id');
      if(identity.error) throw identity.error;
      if(String(identity.data || '') !== owner) throw { code: '42501' };
      const result = await db.rpc('vacation_save_availability', { p_season_year: state.year, p_changes: changes });
      if(result.error) throw result.error;
      if(version !== state.version) return;
      changes.forEach(change => {
        state.rows = state.rows.filter(row => key(row.player_id, row.week_start) !== key(owner, change.week_start));
        if(change.status !== 'unknown') state.rows.push({ player_id: owner, week_start: change.week_start, available: change.status === 'available' });
      });
      state.draft.clear(); state.notice = 'Disponibilidad guardada y compartida con el equipo.';
    } catch(error){
      if(version !== state.version) return;
      state.error = errorMessage(error);
      if(error.code === '42501') state.needsAuth = true;
    } finally {
      if(version === state.version){ state.saving = false; draw(); }
    }
  }
  function clear(){
    state.version++; state.owner = ''; state.players = []; state.rows = []; state.draft.clear();
    state.loading = false; state.saving = false; state.authenticating = false;
    state.ready = false; state.needsAuth = false; state.error = ''; state.notice = '';
    draw();
  }
  window.addEventListener('beforeunload', event => {
    if(state.draft.size){ event.preventDefault(); event.returnValue = ''; }
  });
  window.addEventListener('storage', event => {
    if(event.key === 'gm_player_session' || event.key === SESSION_KEY){ clear(); }
  });
  window.GoldenVacations = { render: load, clear };
})();
