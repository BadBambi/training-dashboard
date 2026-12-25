#!/usr/bin/env node
// Builds the dashboard for your Worker. Run with: node build.mjs
//
// Writes:
//   worker/public/      the page, icons, manifest and service worker (no personal data in any of it)
//   worker/seed.sql     your config.json (or the example) for loading into D1 the first time
//   worker/wrangler.jsonc  only when it doesn't exist yet AND the WORKER_NAME build variable is set,
//                       which is how Cloudflare's Git builds get your settings without them being in the repo.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const p = (...a) => path.join(here, ...a);
const env = process.env;

// ---- the page
const pub = p('worker', 'public');
fs.mkdirSync(pub, { recursive: true });
const HEAD = [
  '<meta name="robots" content="noindex, nofollow">',
  '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
  '<meta name="apple-mobile-web-app-title" content="Training">',
  '<meta name="theme-color" content="#14171A">', ''].join('\n');
let page = fs.readFileSync(p('template.html'), 'utf8')
  .replace('__DATA__', 'null')
  .replace('url(__BG__)', 'url(bg.jpg)')
  .replace('<meta name="viewport"', HEAD + '<meta name="viewport"')
  .replace('</body>', "<script>if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});</script>\n</body>");
fs.writeFileSync(path.join(pub, 'index.html'), page);
if (fs.existsSync(p('background.jpg'))) fs.copyFileSync(p('background.jpg'), path.join(pub, 'bg.jpg'));
for (const f of ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) fs.copyFileSync(p('icons', f), path.join(pub, f));
fs.copyFileSync(p('icons', 'logo.svg'), path.join(pub, 'logo.svg'));
fs.copyFileSync(p('sw.js'), path.join(pub, 'sw.js'));
fs.writeFileSync(path.join(pub, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
fs.writeFileSync(path.join(pub, 'manifest.webmanifest'), JSON.stringify({
  name: 'Training dashboard', short_name: 'Training', start_url: '/#today', scope: '/', display: 'standalone',
  background_color: '#14171A', theme_color: '#14171A',
  icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }] }));

// ---- seed.sql (first install only; after that your config lives in D1 and you edit it in the dashboard)
const cfgFile = fs.existsSync(p('config.json')) ? 'config.json' : 'config.example.json';
const cfg = JSON.parse(fs.readFileSync(p(cfgFile), 'utf8'));
delete cfg._readme;
const q = v => "'" + String(v).replace(/'/g, "''") + "'";
fs.writeFileSync(p('worker', 'seed.sql'), `INSERT OR REPLACE INTO config (k,v) VALUES ('static', ${q(JSON.stringify(cfg))});\n`);

// ---- wrangler.jsonc from build variables (Cloudflare Git builds)
const wr = p('worker', 'wrangler.jsonc');
let wrote = false;
if (!fs.existsSync(wr) && env.WORKER_NAME) {
  const need = ['WORKER_NAME', 'D1_DATABASE_NAME', 'D1_DATABASE_ID', 'HOSTNAME'];
  const missing = need.filter(k => !env[k]);
  if (missing.length) { console.error('Missing build variables: ' + missing.join(', ')); process.exit(1); }
  const example = fs.readFileSync(p('worker', 'wrangler.example.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const w = JSON.parse(example);
  w.name = env.WORKER_NAME;
  if (env.CLOUDFLARE_ACCOUNT_ID) w.account_id = env.CLOUDFLARE_ACCOUNT_ID; else delete w.account_id;
  w.routes = [{ pattern: env.HOSTNAME, custom_domain: true }];
  w.d1_databases = [{ binding: 'DB', database_name: env.D1_DATABASE_NAME, database_id: env.D1_DATABASE_ID }];
  w.vars = { TZ_OFFSET_MIN: env.TZ_OFFSET_MIN || '0', ACCESS_TEAM: env.ACCESS_TEAM || '', ACCESS_AUD: env.ACCESS_AUD || '' };
  fs.writeFileSync(wr, JSON.stringify(w, null, 2));
  wrote = true;
}
console.log(`Built worker/public and worker/seed.sql from ${cfgFile}${wrote ? ', and worker/wrangler.jsonc from build variables' : ''}`);

// Copy cycology2.png into the public assets for the sidebar and future branding.
if (fs.existsSync(p('cycology2.png'))) fs.copyFileSync(p('cycology2.png'), path.join(pub, 'cycology2.png'));

// Inject Profile and Coach Memory screen definitions during build so they are guaranteed in the public app.
page = fs.readFileSync(p('template.html'), 'utf8')
  .replace('__DATA__', 'null')
  .replace('// ---------- after-render per screen ----------', `S.profile = () => { const account=D.account||{},strava=(D.sources||[]).find(s=>s.name==='Strava'); return head('Your profile. <em>'+esc(account.name||D.athlete.name)+'.</em>',[account.email||'Account','Connected services','Hourly sync'])+'<div class="grid">'+card({t:'Account',tag:'Profile',cls:'c2',body:'<div class="frow"><input id="profileName" value="'+esc(account.name||D.athlete.name)+'"><button class="btn" id="profileSave">Save</button></div><div id="profileMsg"></div>',src:'Saved with this account'})+card({t:'Strava',tag:strava?.ok?'Connected':'Not connected',cls:'c2',body:'<p>'+esc(strava?.note||'Not connected')+'</p><button class="btn" id="stravaConnect">'+(strava?.ok?'Sync now':'Connect Strava')+'</button><div id="stravaMsg"></div>',src:'Hourly sync'})+card({t:'Training base',tag:'12-week plan',cls:'c2',body:'<p class="quote">Use the proven 3-build-weeks-plus-recovery structure extracted from the Cape Epic Advanced HR program.</p><select id="trainingProgram"><option value="advancedHR">Advanced HR · 12-week cycle</option><option value="existing">Existing race/phase planner</option></select><button class="btn" id="trainingSave">Use this base</button><div class="sub" id="trainingMsg">Races, taper and post-race recovery are applied automatically.</div>',src:'Cape Epic base · race-aware fitting'})+card({t:'Apple Health',tag:'Import',cls:'c2',body:'<p class="quote">Import an Apple Health CSV or JSON export. Steps, weight, sleep, heart rate, HRV and active energy are stored with this profile.</p><input id="healthfile" type="file" accept=".csv,.json,text/csv,application/json"><button class="btn" id="healthimport">Import health data</button><div class="sub" id="healthmsg"></div>',src:'Apple Health export · no continuous background sync'})+'</div>';};
S.memory = () => { const M=D.memory||{}; return head('Your coach knows <em>'+((M.nodes?M.nodes().length:0))+' things.</em>',[acts.length+' workouts'])+'<div class="grid">'+(LIVE?card({t:'Ask your coach',cls:'c2 r2',body:'<div id="chatlog"></div><form id="chatform"><input id="chattext"><button class="btn">Send</button></form>',src:'Workers AI'}):'')+card({t:'Standing instructions',cls:'c2',body:'<textarea id="instr">'+esc(D.instructions||'')+'</textarea><button class="btn" id="instrsave">Save</button><div id="instrmsg"></div>',src:'Weekly planning'})+'</div>';};
D.memory.nodes = () => [ ...acts.map(a=>({kind:'workout',label:a.name,sub:fdy(a.d)})), ...(D.memory.goals||[]).map(g=>({kind:'note',label:g.k,sub:g.q})) ];
// ---------- after-render per screen ----------`)
fs.writeFileSync(path.join(pub, 'index.html'), page);
