const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { PGlite } = require('@electric-sql/pglite');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const ids = Array.from({length:24},(_,i)=>`${(i+1).toString(16).padStart(8,'0')}-0000-4000-8000-000000000000`);
const migration = fs.readFileSync(path.join(root,'supabase/migrations/20261216134810_vacation_daily_calendar.sql'),'utf8');

async function databaseTests(){
  const db = new PGlite();
  try{
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create table auth.users(id uuid primary key,email text);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create table public.players(id uuid primary key,estado text,email text,apodo text,nombre text);
      create table public.player_users(id uuid primary key,player_id uuid,active boolean);
      create table public.fitness_auth_sessions(player_user_id uuid,player_id uuid,token_hash text,expires_at timestamptz,revoked_at timestamptz);
      grant select on players to anon,authenticated;
      insert into players values ('${ids[0]}','activo','fabi@example.invalid','Fabi','Fabiana'),('${ids[1]}','activo','cata@example.invalid','Cata','Catalina'),('${ids[2]}','reposo','male@example.invalid','Male','Malena');
      insert into player_users select id,id,true from players;
      insert into fitness_auth_sessions select id,id,encode(sha256(convert_to('token-'||id,'UTF8')),'hex'),now()+interval '1 day',null from players;
      insert into fitness_auth_sessions values
        ('${ids[0]}','${ids[0]}',encode(sha256(convert_to('expired','UTF8')),'hex'),now()-interval '1 day',null),
        ('${ids[0]}','${ids[0]}',encode(sha256(convert_to('revoked','UTF8')),'hex'),now()+interval '1 day',now());
      insert into auth.users values ('${ids[0]}','fabi@example.invalid'),('${ids[2]}','male@example.invalid');
      create table vacation_availability(season_year int,player_id uuid,week_start date,available boolean);
      insert into vacation_availability values (2026,'${ids[0]}','2026-11-30',true),(2026,'${ids[1]}','2026-12-28',false);
    `);
    await db.exec(migration);
    const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
    assert.equal(await scalar('select count(*)::int from vacation_days'),13);
    assert.equal(await scalar("select min(day)::text from vacation_days"),'2026-12-01');
    assert.equal(await scalar("select max(day)::text from vacation_days"),'2027-01-03');
    await db.exec('set role anon');
    const headers=token=>db.query("select set_config('request.headers',$1,false)",[JSON.stringify(token?{'x-gm-fitness-session':token}:{})]);
    const save=changes=>db.query('select vacation_save_days(2026,$1::jsonb)',[JSON.stringify(changes)]);
    for(const token of [null,'forged','expired','revoked',`token-${ids[2]}`]){
      await headers(token);
      assert.equal(await scalar('select vacation_daily_identity()'),null);
      await assert.rejects(save([{day:'2027-02-18',status:'vacation'}]),/no valida/);
    }
    await headers(`token-${ids[0]}`);
    assert.equal(await scalar('select vacation_daily_identity()'),ids[0]);
    await save([{day:'2027-02-18',status:'vacation'},{day:'2027-02-19',status:'available'}]);
    assert.equal(await scalar("select player_alias from vacation_days where day='2027-02-18'"),'Fabi');
    await db.query("update vacation_days set player_alias='Cata' where day='2027-02-18'");
    assert.equal(await scalar("select player_alias from vacation_days where day='2027-02-18'"),'Fabi'); // server-stamped
    await assert.rejects(db.query("insert into vacation_days values (2026,$1,'2027-02-20','vacation','Cata',now())",[ids[1]]),/row-level security/);
    await assert.rejects(db.query('update vacation_days set player_id=$1 where player_id=$2',[ids[1],ids[0]]),/row-level security/);
    await headers(`token-${ids[1]}`);
    await db.query("update vacation_days set status='available' where player_id=$1 and day='2027-02-18'",[ids[0]]);
    assert.equal(await scalar("select status from vacation_days where day='2027-02-18'"),'vacation');
    await db.query('delete from vacation_days where player_id=$1',[ids[0]]);
    assert.equal(await scalar("select count(*)::int from vacation_days where player_id=$1",[ids[0]]),8);
    await headers(`token-${ids[0]}`);
    await save([{day:'2027-02-18',status:'unknown'}]);
    await save([{day:'2026-12-02',status:'unknown'}]);
    assert.equal(await scalar("select count(*)::int from vacation_days where day='2027-02-18'"),0);
    assert.equal(await scalar("select count(*)::int from vacation_days where player_id=$1",[ids[1]]),7);
    for(const change of [{day:'2026-11-30',status:'vacation'},{day:'2027-03-01',status:'vacation'},{day:'2027-02-30',status:'available'},{day:'2027-02-18',status:'bogus'},null])await assert.rejects(save([change]));
    await assert.rejects(save([{day:'2027-02-17',status:'vacation'},{day:'2027-03-01',status:'vacation'}]));
    assert.equal(await scalar("select count(*)::int from vacation_days where day='2027-02-17'"),0);
    await headers(null);
    assert.equal(await scalar('select count(*)::int from vacation_days'),0);
    // Existing real Supabase Auth session also works without a custom token.
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[0]]);
    assert.equal(await scalar('select vacation_daily_identity()'),ids[0]);
    await save([{day:'2027-02-20',status:'vacation'}]);
    await db.query("select set_config('request.jwt.claim.sub','',false)");
    await db.exec("reset role; update vacation_days set status='vacation' where player_id='"+ids[0]+"' and day='2026-12-01';");
    await db.exec(migration); // safe retry must not overwrite a daily edit
    assert.equal(await scalar("select status from vacation_days where player_id=$1 and day='2026-12-01'",[ids[0]]),'vacation');
    assert.equal(await scalar("select count(*)::int from vacation_days where player_id=$1 and day='2026-12-02'",[ids[0]]),0);
    await db.exec('set role anon');
    await headers(`token-${ids[0]}`);
    await assert.rejects(db.query('select * from fitness_auth_sessions'),/permission denied/);
    await db.exec('reset role; update player_users set active=false; set role anon;');
    assert.equal(await scalar('select vacation_daily_identity()'),null);
    // Standalone installation does not require the old weekly table.
    const fresh=new PGlite();
    await fresh.exec(`create role anon;create role authenticated;create schema auth;create table auth.users(id uuid,email text);create function auth.uid() returns uuid language sql as $$select null::uuid$$;create table players(id uuid primary key,estado text,email text,apodo text,nombre text);create table player_users(id uuid primary key,player_id uuid,active boolean);create table fitness_auth_sessions(player_user_id uuid,player_id uuid,token_hash text,expires_at timestamptz,revoked_at timestamptz);`);
    await fresh.exec(migration);await fresh.close();
    console.log('PASS daily SQL: existing sessions, JWT fallback, invalid sessions, own-only edits, alias stamping, cross-month migration, atomic errors, idempotency and standalone install.');
  }finally{await db.close();}
}

async function browserTests(){
  const names=['Fabi','Cata','Male','Consu','Paz'];
  const roster=ids.map((id,i)=>({id,apodo:names[i]||(i===23?'<img src=x onerror=alert(1)>':`Jugadora ${i+1}`),nombre:`Nombre ${i+1}`,estado:'activo',equipos:[i%2?'Power':'Dreams']}));
  let rows=[];
  for(let ms=Date.UTC(2026,11,1);ms<Date.UTC(2027,2,1);ms+=86400000){
    const day=new Date(ms).toISOString().slice(0,10);
    roster.forEach((player,i)=>rows.push({player_id:player.id,day,status:((i===0&&day>='2027-02-15'&&day<='2027-02-22')||(i===1&&day>='2027-02-17'&&day<='2027-02-20')||(i>=5&&i<=8&&day==='2027-02-18'))?'vacation':'available',player_alias:player.apodo}));
  }
  const events=[{id:'train',title:'Entrenamiento Golden',datetime:'2027-02-19T01:00:00Z',type:'TRAIN',team:'Golden Moms'},{id:'match',title:'Amistoso Golden',datetime:'2027-02-20T14:00:00Z',type:'MATCH',team:'Golden Moms'}];
  let fail=false,missing=false,identity=ids[0],lastChanges=[],pages=new Set(),saveCalls=0;
  const server=http.createServer((req,res)=>{
    const pathname=new URL(req.url,'http://local').pathname;
    const full=path.resolve(root,pathname==='/'?'index.html':'.'+pathname);
    if(!full.startsWith(root+path.sep)||!fs.existsSync(full)||!fs.statSync(full).isFile()){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',full.endsWith('.js')?'text/javascript':full.endsWith('.css')?'text/css':full.endsWith('.html')?'text/html':'application/octet-stream');
    res.end(fs.readFileSync(full));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
    const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.clock.install({time:new Date('2026-12-16T15:00:00Z')});
    await page.addInitScript(({player,id})=>{
      localStorage.setItem('gm_player_session',JSON.stringify({user:{...player,player_id:id,username:'fabi',role:'jugadora'},expiresAt:Date.parse('2027-12-01')}));
      localStorage.setItem('gm_fitness_session',JSON.stringify({session_token:'fixture-token',expires_at:'2027-12-01T00:00:00Z'}));
    },{player:roster[0],id:ids[0]});
    await page.route(/^https:\/\//,async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.hostname==='unpkg.com')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(process.env.SUPABASE_BROWSER_BUNDLE,'utf8')});
      if(!url.hostname.endsWith('supabase.co'))return route.abort();
      const resource=url.pathname.split('/').pop();let body=[];
      if(resource==='vacation_daily_identity'){
        if(missing)return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({code:'PGRST202'})});
        body=identity;
      }
      if(resource==='players')body=roster;
      if(resource==='events')body=events;
      if(resource==='vacation_days'){
        const offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||1000);
        pages.add(offset);body=rows.slice().sort((a,b)=>a.day.localeCompare(b.day)||a.player_id.localeCompare(b.player_id)).slice(offset,offset+limit);
      }
      if(resource==='vacation_save_days'){
        saveCalls++;
        if(fail)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({code:'08006',message:'Test offline'})});
        lastChanges=request.postDataJSON().p_changes;
        for(const change of lastChanges){
          rows=rows.filter(row=>!(row.player_id===ids[0]&&row.day===change.day));
          if(change.status!=='unknown')rows.push({...change,player_id:ids[0],player_alias:'Fabi'});
        }
        body=lastChanges.length;
      }
      return route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('body:not(.auth-loading)').waitFor();
    await page.locator('#mobileNavSelect').selectOption('vacations');
    await page.locator('.vac-planner[data-ready="true"]').waitFor();
    assert.equal(await page.locator('#vacFrom').isVisible(),false);
    assert.equal(await page.locator('[data-vac-day]').count(),31);
    assert.deepEqual([...pages].sort((a,b)=>a-b),[0,1000,2000]);
    assert.equal(await page.locator('#vacationPlanner input[type=password]').count(),0);
    assert.equal(await page.locator('#v-dash').isVisible(),false);
    // Training planning excludes national holidays, Christmas Eve and New Year's Eve.
    const decemberTraining=await page.locator('[data-vac-day][data-training="true"]').count();
    assert.equal(decemberTraining,7);
    assert.equal(await page.locator('[data-vac-day="2026-12-08"]').getAttribute('data-training'),'false');
    assert.equal(await page.locator('[data-vac-day="2026-12-08"] .vac-event.is-training').count(),0);
    assert.equal(await page.locator('[data-vac-day="2026-12-08"] .vac-holiday').textContent(),'Feriado');
    assert.equal(await page.locator('[data-vac-day="2026-12-25"] .vac-holiday').textContent(),'Feriado');
    for(const day of ['2026-12-08','2026-12-24','2026-12-25','2026-12-31']){
      const cell=page.locator(`[data-vac-day="${day}"]`);
      assert.equal(await cell.getAttribute('data-training'),'false');
      assert.equal(await cell.locator('.vac-event.is-training').count(),0);
      assert.equal(await cell.evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(225, 228, 232)');
    }
    assert.equal(saveCalls,0); // styling/exclusions never change availability
    assert.equal(await page.locator('[data-vac-day="2026-12-24"] .vac-holiday').getAttribute('title'),'Nochebuena');
    assert.equal(await page.locator('[data-vac-day="2026-12-31"] .vac-holiday').getAttribute('title'),'Fin de año');
    if(process.env.VAC_SCREENSHOT)await page.locator('.vac-calendar').screenshot({path:process.env.VAC_SCREENSHOT.replace('.png','-december.png')});
    await page.locator('[data-vac-day="2026-12-24"]').click();
    assert.match(await page.locator('.vac-quick-day-off').textContent(),/Nochebuena.*Sin entrenamiento/);
    assert.equal(await page.locator('#vacDayAvailable').getAttribute('aria-pressed'),'true');
    await page.locator('#vacDayUnavailable').click();await page.locator('.vac-success').waitFor();
    assert.equal(rows.find(row=>row.player_id===ids[0]&&row.day==='2026-12-24').status,'vacation');
    assert.equal(await page.locator('[data-vac-day="2026-12-24"]').evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(225, 228, 232)');
    await page.locator('[data-vac-day="2026-12-08"]').click();
    assert.equal(await page.locator('.vac-quick-training').count(),0);
    assert.match(await page.locator('.vac-holiday-detail').textContent(),/Inmaculada Concepción/);
    await page.locator('#vacQuickClose').click();
    await page.locator('#vacNext').click();
    const januaryTraining=await page.locator('[data-vac-day][data-training="true"]').count();
    assert.equal(januaryTraining,8);
    assert.equal(await page.locator('[data-vac-day="2027-01-01"]').getAttribute('data-training'),'false');
    assert.equal(await page.locator('[data-vac-day="2027-01-01"] .vac-holiday').textContent(),'Feriado');
    assert.equal(await page.locator('[data-vac-day="2027-01-01"]').evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(225, 228, 232)');
    await page.locator('#vacNext').click();
    assert.equal(await page.locator('[data-vac-day]').count(),28);
    const februaryTraining=await page.locator('[data-vac-day][data-training="true"]').count();
    assert.equal(februaryTraining,8);
    assert.equal(decemberTraining+januaryTraining+februaryTraining,23);
    assert.equal(await page.locator('[data-vac-day="2027-02-17"]').getAttribute('data-training'),'false');
    assert.equal(await page.locator('[data-vac-day="2027-02-20"]').getAttribute('data-training'),'false');
    await page.locator('[data-vac-day="2027-02-16"]').click();
    assert.match(await page.locator('.vac-event-detail.is-training').textContent(),/Entrenamiento por evaluar/);
    assert.match(await page.locator('.vac-quick-training').textContent(),/23 disponibles/);
    await page.locator('#vacQuickClose').click();
    if(process.env.VAC_SCREENSHOT)await page.locator('.vac-calendar').screenshot({path:process.env.VAC_SCREENSHOT.replace('.png','-calendar.png')});
    await page.locator('[data-vac-day="2027-02-18"]').click();
    await page.locator('#vacDayDialog').waitFor();
    assert.equal(await page.locator('#vacDayUnavailable').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#vacDayAvailable').getAttribute('aria-pressed'),'false');
    assert.match(await page.locator('#vacQuickTitle').textContent(),/18.*febrero/);
    assert.match(await page.locator('.vac-quick-head').textContent(),/Fabi/);
    assert.match(await page.locator('.vac-big-count').textContent(),/18.*24/);
    assert.equal(await page.locator('[data-vac-day="2027-02-18"] .vac-event').textContent(),'Entreno');
    assert.equal(await page.locator('.vac-event-detail.is-training').count(),1); // no duplicate of existing training
    assert.equal(await page.locator('.vac-event-detail.is-training').textContent(),'Entrenamiento Golden');
    assert.match(await page.locator('.vac-quick-training').textContent(),/18 disponibles.*6 no disponibles/);
    assert.equal(await page.locator('[data-vac-day="2027-02-20"] .vac-event').textContent(),'Amistoso');
    assert.match(await page.locator('.vac-ranges').textContent(),/Fabi.*15 feb.*22 feb/);
    assert.equal(await page.locator('#vacationPlanner img').count(),0);
    if(process.env.VAC_SCREENSHOT)await page.screenshot({path:process.env.VAC_SCREENSHOT,fullPage:false});
    // Closing or pressing Escape never changes a response.
    const beforeClose=saveCalls;
    await page.locator('#vacQuickClose').click();
    await page.locator('[data-vac-day="2027-02-18"]').click();
    await page.keyboard.press('Escape');
    assert.equal(saveCalls,beforeClose);
    assert.equal(await page.locator('#vacDayDialog').isVisible(),false);
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.vacDay),'2027-02-18');
    const cata=JSON.stringify(rows.filter(row=>row.player_id===ids[1]));
    await page.locator('[data-vac-day="2027-02-23"]').click();
    await page.locator('#vacDayUnavailable').click();await page.locator('.vac-success').waitFor();
    assert.equal(await page.locator('#vacDayDialog').isVisible(),false);
    assert.equal(await page.locator('#vacFrom').isVisible(),false);
    assert.deepEqual(lastChanges,[{day:'2027-02-23',status:'vacation'}]);
    assert.match(await page.locator('[data-vac-day="2027-02-23"]').getAttribute('class'),/vac-vacation/);
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.vacDay),'2027-02-23');
    assert.equal(JSON.stringify(rows.filter(row=>row.player_id===ids[1])),cata);
    // Switching back is also exactly two taps, with no separate Save step.
    await page.locator('[data-vac-day="2027-02-23"]').click();
    await page.locator('#vacDayAvailable').click();await page.locator('.vac-success').waitFor();
    assert.deepEqual(lastChanges,[{day:'2027-02-23',status:'available'}]);
    assert.match(await page.locator('[data-vac-day="2027-02-23"]').getAttribute('class'),/vac-available/);
    await page.locator('[data-vac-day="2027-02-23"]').click();
    await page.locator('#vacDayUnavailable').click();await page.locator('.vac-success').waitFor();
    // A range crossing New Year saves precisely its four days.
    await page.locator('#vacRangeDetails summary').click();
    await page.locator('#vacFrom').fill('2026-12-30');await page.locator('#vacFrom').dispatchEvent('change');
    await page.locator('#vacTo').fill('2027-01-02');await page.locator('#vacTo').dispatchEvent('change');
    await page.locator('#vacSave').click();await page.locator('.vac-success').waitFor();
    assert.deepEqual(lastChanges.map(row=>row.day),['2026-12-30','2026-12-31','2027-01-01','2027-01-02']);
    // Unknown removes one day, monthly confirmation fills it without erasing vacation.
    await page.locator('[data-vac-day="2027-02-24"]').click();await page.locator('#vacQuickReset').click();await page.locator('.vac-success').waitFor();
    await page.locator('#vacMonthOptions summary').click();
    await page.locator('#vacFill').click();await page.locator('.vac-success').waitFor();
    assert.deepEqual(lastChanges,[{day:'2027-02-24',status:'available'}]);
    assert.equal(rows.find(row=>row.player_id===ids[0]&&row.day==='2027-02-23').status,'vacation');
    fail=true;await page.locator('[data-vac-day="2027-02-25"]').click();
    await page.locator('#vacDayUnavailable').click();await page.locator('#vacDayDialog .vac-error').waitFor();
    assert.equal(await page.locator('#vacDayDialog').isVisible(),true);
    assert.equal(await page.locator('.vac-success').count(),0);
    assert.equal(await page.locator('#vacFrom').inputValue(),'2027-02-25');
    assert.equal(rows.find(row=>row.player_id===ids[0]&&row.day==='2027-02-25').status,'available');
    assert.match(await page.locator('[data-vac-day="2027-02-25"]').getAttribute('class'),/vac-available/);
    fail=false;await page.locator('#vacDayUnavailable').click();await page.locator('.vac-success').waitFor();
    assert.equal(await page.locator('#vacDayDialog').isVisible(),false);
    await page.locator('#vacTeam').selectOption('Power');
    assert.match(await page.locator('.vac-big-count').textContent(),/12/);
    await page.locator('#vacTeam').selectOption('all');
    await page.locator('.vac-matrix summary').click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,JSON.stringify(await page.evaluate(()=>[...document.querySelectorAll('.vac-planner,.vac-roster,.vac-matrix,.vac-table-scroll,#v-vacations,main')].map(node=>({element:node.id||node.className,width:node.getBoundingClientRect().width,scroll:node.scrollWidth,min:getComputedStyle(node).minWidth,max:getComputedStyle(node).maxWidth,grid:getComputedStyle(node).gridTemplateColumns})))));
    assert.equal(await page.locator('.vac-table-scroll').evaluate(node=>node.scrollWidth>node.clientWidth),true);
    await page.setViewportSize({width:1280,height:900});
    await page.locator('#tab-dash').click();await page.locator('#tab-vacations').click();await page.locator('.vac-planner[data-ready="true"]').waitFor();
    assert.equal(await page.locator('#v-vacations').getAttribute('aria-hidden'),'false');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    // Genuine Supabase session fallback requires no extra form either.
    await page.evaluate(()=>localStorage.removeItem('gm_fitness_session'));
    await page.evaluate(()=>GoldenVacations.render());
    assert.equal(await page.locator('#vacSave').isEnabled(),true);
    assert.equal(await page.locator('#vacationPlanner input[type=password]').count(),0);
    // Desktop uses the same two-tap flow and restores keyboard focus.
    await page.locator('[data-vac-day="2027-02-26"]').click();
    await page.locator('#vacDayUnavailable').click();await page.locator('.vac-success').waitFor();
    assert.equal(await page.locator('#vacDayDialog').isVisible(),false);
    assert.deepEqual(lastChanges,[{day:'2027-02-26',status:'vacation'}]);
    await page.locator('#vacYear').selectOption('2027');await page.locator('.vac-planner[data-ready="true"]').waitFor();
    await page.locator('#vacNext').click();await page.locator('#vacNext').click();
    assert.equal(await page.locator('[data-vac-day]').count(),29);
    missing=true;await page.evaluate(()=>GoldenVacations.render());
    assert.match(await page.locator('.vac-planner .vac-error').textContent(),/Falta activar/);
    assert.equal(await page.locator('#vacSave').isEnabled(),false);
    assert.equal(await page.locator('.vac-big-count').count(),0);
    await page.locator('[data-vac-day="2028-02-18"]').click();
    assert.equal(await page.locator('#vacDayAvailable').isEnabled(),false);
    assert.equal(await page.locator('#vacDayUnavailable').isEnabled(),false);
    await page.locator('#vacQuickClose').click();
    missing=false;identity=ids[1];await page.evaluate(()=>GoldenVacations.render());
    assert.equal(await page.locator('#vacSave').isEnabled(),false);
    assert.equal(await page.locator('#vacationPlanner input[type=password]').count(),0);
    page.once('dialog',dialog=>dialog.accept());await page.locator('#userPill').click();
    assert.equal(await page.locator('.vac-aliases').count(),0);
    assert.equal(errors.length,0,errors.join('\n'));
    assert.ok(saveCalls>=6);
    console.log('PASS actual app: 23 training dates, gray holidays plus Dec 24/31, preserved editable availability, no duplicate events, two-tap edits, errors/retry, ranges, pagination, filters and mobile/desktop layout.');
  }finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
}
(async()=>{await databaseTests();await browserTests();})().catch(error=>{console.error(error);process.exitCode=1;});
