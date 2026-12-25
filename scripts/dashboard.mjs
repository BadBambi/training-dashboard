#!/usr/bin/env node
// Reads your own dashboard from the command line, for the skills in .claude/skills.
//   node scripts/dashboard.mjs ready review plan     print those parts of the data
//   node scripts/dashboard.mjs                       list the parts you can ask for
//
// It only reads. Your address and sign-in go in .env.dashboard (git-ignored), typed in by you:
//   DASHBOARD_URL=https://training.example.com
//   DASHBOARD_PASSWORD=...                           if you use the password lock
//   CF_ACCESS_CLIENT_ID=...                          if you use Cloudflare Access: a service token
//   CF_ACCESS_CLIENT_SECRET=...
import fs from 'node:fs';

const file = new URL('../.env.dashboard', import.meta.url);
const env = { ...process.env };
if (fs.existsSync(file)) for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
  const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (m) env[m[1]] ??= m[2].replace(/^(["'])(.*)\1$/, '$2');
}
const fail = msg => { console.error(msg); process.exit(1); };
if (!env.DASHBOARD_URL) fail('Set DASHBOARD_URL in .env.dashboard first. The top of scripts/dashboard.mjs shows what goes in it.');
const url = new URL('/api/data', env.DASHBOARD_URL);
if (url.protocol !== 'https:' && url.hostname !== 'localhost') fail('DASHBOARD_URL must start with https://');

const headers = {};
if (env.CF_ACCESS_CLIENT_ID) Object.assign(headers, { 'CF-Access-Client-Id': env.CF_ACCESS_CLIENT_ID, 'CF-Access-Client-Secret': env.CF_ACCESS_CLIENT_SECRET || '' });
else if (env.DASHBOARD_PASSWORD) headers.authorization = 'Basic ' + Buffer.from('me:' + env.DASHBOARD_PASSWORD).toString('base64');

const r = await fetch(url, { headers, redirect: 'manual' }).catch(e => fail(`Could not reach the dashboard: ${e.cause?.code || e.message}`));
if (r.status !== 200) fail(`The dashboard answered ${r.status}. Check the address and sign-in in .env.dashboard.`);
const data = await r.json();
const want = process.argv.slice(2);
if (!want.length) console.log(Object.keys(data).join('\n'));
else console.log(JSON.stringify(Object.fromEntries(want.map(k => [k, data[k] ?? null])), null, 1));
