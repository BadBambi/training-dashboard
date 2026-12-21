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
