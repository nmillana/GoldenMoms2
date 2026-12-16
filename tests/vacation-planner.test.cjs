// Run with NODE_PATH pointing at installed playwright and @electric-sql/pglite.
// SQL tests run against an isolated PostgreSQL engine. Browser fixtures never
// connect to production and are not included in the application's entrypoint.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { PGlite } = require('@electric-sql/pglite');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];

async function databaseTests(){
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema extensions;
      -- pgcrypto digest('sha256') equivalent for the isolated WASM engine.
      create function extensions.digest(bytea,text) returns bytea language sql immutable
        as $$ select sha256($1) $$;
      create table public.players(id uuid primary key, estado text);
      create table public.player_users(id uuid primary key, player_id uuid, active boolean);
      create table public.fitness_auth_sessions(player_user_id uuid, player_id uuid, token_hash text, expires_at timestamptz, revoked_at timestamptz);
      insert into public.players values ('${ids[0]}','activo'),('${ids[1]}','activo'),('${ids[2]}','reposo');
      insert into public.player_users values ('${ids[0]}','${ids[0]}',true),('${ids[1]}','${ids[1]}',true),('${ids[2]}','${ids[2]}',true);
      insert into public.fitness_auth_sessions
        select id,id,encode(sha256(convert_to('token-' || id,'UTF8')),'hex'),now()+interval '1 day',null from public.players;
      insert into public.fitness_auth_sessions values
        ('${ids[0]}','${ids[0]}',encode(sha256(convert_to('expired','UTF8')),'hex'),now()-interval '1 day',null),
        ('${ids[0]}','${ids[0]}',encode(sha256(convert_to('revoked','UTF8')),'hex'),now()+interval '1 day',now());
    `);
    const migration = fs.readdirSync(path.join(root,'supabase/migrations')).find(file => file.endsWith('_vacation_planner.sql'));
    await db.exec(fs.readFileSync(path.join(root,'supabase/migrations',migration),'utf8'));
    await db.exec('set role anon');
    const headers = token => db.query("select set_config('request.headers', $1, false)", [JSON.stringify(token ? {'x-gm-fitness-session':token} : {})]);
    const scalar = async (sql,args=[]) => Object.values((await db.query(sql,args)).rows[0])[0];
    const save = changes => db.query('select public.vacation_save_availability(2026,$1::jsonb)',[JSON.stringify(changes)]);
    for(const token of [null,'fake','expired','revoked',`token-${ids[2]}`]){
      await headers(token);
      assert.equal(await scalar('select public.vacation_current_player_id()'),null);
      await assert.rejects(save([{week_start:'2026-11-30',status:'available'}]), /validar/);
    }
    await headers(`token-${ids[0]}`);
    assert.equal(await scalar('select public.vacation_current_player_id()'),ids[0]);
    await save([{week_start:'2026-11-30',status:'available'},{week_start:'2026-12-28',status:'unavailable'},{week_start:'2027-02-22',status:'available'}]);
    assert.equal(await scalar('select count(*)::int from vacation_availability'),3);
    await assert.rejects(db.query('insert into vacation_availability values (2026,$1,\'2026-12-07\',true,now())',[ids[1]]), /row-level security/);
    await assert.rejects(db.query('update vacation_availability set player_id=$1',[ids[1]]), /row-level security/);
    await assert.rejects(db.query('select * from fitness_auth_sessions'), /permission denied/);
    await headers(`token-${ids[1]}`);
    assert.equal(await scalar('select count(*)::int from vacation_availability'),3); // shared roster
    await db.query('update vacation_availability set available=false where player_id=$1',[ids[0]]);
    assert.equal(await scalar('select count(*)::int from vacation_availability where available'),2); // other owner unchanged
    await db.query('delete from vacation_availability where player_id=$1',[ids[0]]);
    assert.equal(await scalar('select count(*)::int from vacation_availability'),3);
    await save([{week_start:'2026-11-30',status:'unavailable'}]);
    await headers(`token-${ids[0]}`);
    await save([{week_start:'2026-11-30',status:'unknown'}]);
    assert.equal(await scalar('select count(*)::int from vacation_availability'),3); // only one own week removed
    for(const change of [
      {week_start:'2026-11-23',status:'available'}, {week_start:'2027-03-01',status:'available'},
      {week_start:'2026-12-01',status:'available'}, {week_start:'2027-02-30',status:'available'},
      {week_start:'2026-12-07',status:'bogus'}, {week_start:'2026-12-07'}, null
    ]) await assert.rejects(save([change]));
    // A bad week rolls back even the valid change that precedes it.
    await assert.rejects(save([{week_start:'2026-12-07',status:'available'},{week_start:'2027-03-01',status:'available'}]));
    assert.equal(await scalar("select count(*)::int from vacation_availability where week_start='2026-12-07'"),0);
    await headers(null);
    assert.equal(await scalar('select count(*)::int from vacation_availability'),0);
    await db.exec('reset role; update player_users set active=false');
    await db.exec('set role anon');
    await headers(`token-${ids[0]}`);
    assert.equal(await scalar('select public.vacation_current_player_id()'),null);
    console.log('PASS PostgreSQL: valid/invalid/expired/revoked/inactive sessions, shared reads, own writes, ID spoofing, partial updates, dates and atomic rollback.');
  } finally { await db.close(); }
}

async function browserTests(){
  const roster = [
    {id:ids[0],apodo:'Ale',nombre:'Alejandra',equipos:['Dreams']},
    {id:ids[1],apodo:'Bea',nombre:'Beatriz',equipos:['Power']},
    {id:ids[2],apodo:'<img src=x onerror=alert(1)>',nombre:'Carolina',equipos:['Dreams']}
  ];
  const harness = fs.readFileSync(path.join(root,'index.html'),'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'')
    .replace('class="auth-loading"','')
    .replace('<div id="bootScreen"','<div hidden id="bootScreen"')
    .replace('</body>','<script src="/vacation-planner.js"></script></body>');
  const server = http.createServer((req,res) => {
    const file = req.url.split('?')[0];
    if(file === '/'){res.setHeader('Content-Type','text/html');res.end(fs.readFileSync(path.join(root,'index.html'),'utf8'));return;}
    if(file === '/harness'){res.setHeader('Content-Type','text/html');res.end(harness);return;}
    const full = path.join(root,file);
    if(!full.startsWith(root + path.sep)){res.writeHead(403);res.end();return;}
    if(fs.existsSync(full) && fs.statSync(full).isFile()){
      res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'application/octet-stream');
      res.end(fs.readFileSync(full));
    } else {res.writeHead(404);res.end();}
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser = await chromium.launch({headless:true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {})});
    const page = await browser.newPage({viewport:{width:390,height:844}});
    await page.clock.install({time:new Date('2026-12-16T15:00:00Z')});
    const errors=[];
    page.on('pageerror',error => errors.push(error.message));
    await page.route(/^https:\/\//,route => route.abort());
    await page.addInitScript(({roster,ids}) => {
      window.currentUser = {...roster[0],player_id:ids[0],username:'ale'};
      window.SUPA_CONFIG={url:'https://fixture.invalid',key:'test'};
      window.ensureSupabaseReady=async()=>true;
      window.__rows=[{player_id:ids[1],week_start:'2026-12-28',available:true}];
      window.__fail=false; window.__missing=false;
      window.__session=()=>localStorage.setItem('gm_fitness_session',JSON.stringify({session_token:'test',expires_at:'2027-12-01T00:00:00Z'}));
      window.__session();
      window.GoldenFitness={rememberLogin:async()=>{window.__session();return true;}};
      const fake={
        rpc:async(method,args)=>{
          if(window.__missing)return {error:{code:'PGRST202'}};
          if(method==='vacation_current_player_id')return {data:window.currentUser.player_id};
          if(window.__fail)return {error:{message:'network'}};
          window.__lastChanges=args.p_changes;
          for(const change of args.p_changes){
            window.__rows=window.__rows.filter(r=>!(r.player_id===currentUser.player_id&&r.week_start===change.week_start));
            if(change.status!=='unknown')window.__rows.push({player_id:currentUser.player_id,week_start:change.week_start,available:change.status==='available'});
          }
          return {data:args.p_changes.length};
        },
        from:table=>{
          const chain={select:()=>chain,eq:()=>chain,order:()=>chain,then:resolve=>Promise.resolve({data:table==='players'?roster:window.__rows}).then(resolve)};
          return chain;
        }
      };
      window.supabase={createClient:()=>fake};
    },{roster,ids});
    await page.goto(`http://127.0.0.1:${server.address().port}/harness`);
    await page.evaluate(()=>{document.getElementById('v-dash').style.display='none';document.getElementById('v-vacations').style.display='block';return GoldenVacations.render();});
    const selects=page.locator('[data-vac-week]');
    assert.equal(await selects.count(),13);
    assert.equal(await selects.first().getAttribute('data-vac-week'),'2026-11-30');
    assert.equal(await selects.last().getAttribute('data-vac-week'),'2027-02-22');
    const dec28=page.locator('[data-vac-week="2026-12-28"]');
    await dec28.selectOption('unavailable');
    let summary=page.locator('.vac-summary-week').filter({hasText:'28 dic'});
    await summary.locator('summary').click();
    assert.match(await summary.textContent(),/1 disponibles/);
    assert.equal(await page.locator('.vac-names img').count(),0); // names are escaped
    await page.locator('#vacMonth').selectOption('2027-01');
    assert.equal(await dec28.inputValue(),'unavailable'); // same cross-month week
    await page.locator('#vacSave').click();
    await page.locator('.vac-success').waitFor();
    assert.deepEqual(await page.evaluate(()=>window.__lastChanges),[{week_start:'2026-12-28',status:'unavailable'}]);
    assert.equal((await page.evaluate(()=>window.__rows)).length,2); // preserves teammate
    await page.reload();
    await page.evaluate(()=>{document.getElementById('v-vacations').style.display='block';return GoldenVacations.render();});
    // Refresh fixtures from local page memory then test failure does not claim success.
    await page.locator('[data-vac-week="2026-12-07"]').selectOption('available');
    await page.evaluate(()=>window.__fail=true);
    await page.locator('#vacSave').click();
    await page.locator('.vac-error').waitFor();
    assert.equal(await page.locator('[data-vac-week="2026-12-07"]').inputValue(),'available');
    assert.equal(await page.locator('.vac-success').count(),0);
    await page.evaluate(()=>window.__fail=false);
    await page.locator('#vacSave').click();
    await page.locator('.vac-success').waitFor();
    await page.locator('#vacTeam').selectOption('Power');
    assert.match(await page.locator('#vacTeamTitle').locator('..').textContent(),/1 jugadoras activas/);
    await page.locator('#vacTeam').selectOption('all');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    if(process.env.VAC_SCREENSHOT)await page.screenshot({path:process.env.VAC_SCREENSHOT,fullPage:true});
    await page.setViewportSize({width:1280,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.locator('#vacYear').selectOption('2027');
    await page.locator('[data-vac-week="2028-02-28"]').waitFor();
    assert.equal(await page.locator('[data-vac-week]').count(),14);
    assert.match(await page.locator('.vac-week-edit').last().textContent(),/29 feb/);
    await page.evaluate(()=>{localStorage.removeItem('gm_fitness_session');return GoldenVacations.render();});
    await page.locator('#vacPassword').waitFor();
    await page.locator('#vacPassword').fill('fixture-password');
    await page.locator('#vacAuth button').click();
    await page.locator('[data-vac-week]').first().waitFor();
    await page.evaluate(()=>{window.__missing=true;return GoldenVacations.render();});
    assert.match(await page.locator('.vac-error').textContent(),/Falta activar/);
    await page.evaluate(()=>{GoldenVacations.clear();window.currentUser=null;return GoldenVacations.render();});
    assert.equal(await page.locator('[data-vac-week]').count(),0);
    assert.equal(errors.length,0,errors.join('\n'));
    console.log('PASS browser: 13 weeks, Dec/Jan boundary, filters, saved-only counts, partial saves, failure retention, escaped names, access validation, missing migration, logout, mobile/desktop overflow.');
    if(process.env.SUPABASE_BROWSER_BUNDLE){
      const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
      const app=await context.newPage();
      const appErrors=[];
      const resources=[];
      app.on('pageerror',error=>appErrors.push(error.message));
      await app.clock.install({time:new Date('2026-12-16T15:00:00Z')});
      await app.addInitScript(({player,id})=>{
        localStorage.setItem('gm_player_session',JSON.stringify({user:{...player,player_id:id,username:'ale',role:'jugadora'},expiresAt:Date.parse('2027-12-01')}));
        localStorage.setItem('gm_fitness_session',JSON.stringify({session_token:'test',expires_at:'2027-12-01T00:00:00Z'}));
      },{player:roster[0],id:ids[0]});
      await app.route(/^https:\/\//,async route=>{
        const url=new URL(route.request().url());
        if(url.hostname==='unpkg.com')return route.fulfill({contentType:'text/javascript',body:fs.readFileSync(process.env.SUPABASE_BROWSER_BUNDLE,'utf8')});
        if(url.hostname.endsWith('supabase.co')){
          const resource=url.pathname.split('/').pop();
          resources.push(resource);
          let body=[];
          if(resource==='vacation_current_player_id')body=ids[0];
          if(resource==='players')body=roster.map(p=>({...p,estado:'activo'}));
          return route.fulfill({contentType:'application/json',body:JSON.stringify(body),headers:{'content-range':`0-${Math.max(body.length-1,0)}/${body.length||0}`}});
        }
        return route.abort();
      });
      await app.goto(`http://127.0.0.1:${server.address().port}/`);
      await app.locator('body:not(.auth-loading)').waitFor();
      await app.locator('#mobileNavSelect').selectOption('vacations');
      try { await app.locator('[data-vac-week]').first().waitFor({timeout:10000}); }
      catch(error){console.error('Integration diagnostics',appErrors,resources,await app.locator('#v-vacations').textContent(),await app.evaluate(()=>({hasUser:!!currentUser,hasFitnessSession:!!localStorage.getItem('gm_fitness_session'),connected:IS_CONNECTED})));throw error;}
      assert.equal(await app.locator('#v-dash').isVisible(),false);
      assert.equal(await app.locator('#v-vacations').getAttribute('aria-hidden'),'false');
      assert.equal(await app.locator('[data-vac-week]').count(),13);
      await app.locator('[data-vac-week="2026-12-07"]').selectOption('unavailable');
      await app.locator('#mobileNavSelect').selectOption('dash');
      await app.locator('#mobileNavSelect').selectOption('vacations');
      await app.locator('[data-vac-week]').first().waitFor();
      assert.equal(await app.locator('[data-vac-week="2026-12-07"]').inputValue(),'unavailable');
      assert.equal(await app.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await app.evaluate(()=>{document.activeElement.blur();scrollTo(0,0);});
      if(process.env.VAC_SCREENSHOT)await app.screenshot({path:process.env.VAC_SCREENSHOT,fullPage:true});
      await app.setViewportSize({width:1280,height:900});
      await app.locator('#tab-dash').click();
      await app.locator('#tab-vacations').click();
      await app.locator('[data-vac-week]').first().waitFor();
      assert.equal(await app.locator('#tab-vacations').getAttribute('aria-selected'),'true');
      assert.equal(await app.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      assert.equal(appErrors.length,0,appErrors.join('\n'));
      await context.close();
      console.log('PASS Golden integration: real app startup, mobile and desktop tabs, panel ARIA state, retained drafts and no page errors.');
    }
  } finally {if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
}
(async()=>{await databaseTests();await browserTests();})().catch(error=>{console.error(error);process.exitCode=1;});
