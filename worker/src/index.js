// Training 2027: one Worker that serves the dashboard API, syncs intervals.icu on a cron,
// and uses Workers AI for meal parsing and a daily coach note.
// Static files (index.html, bg.jpg) are served from ./public by the assets binding.

import * as C from './coach.js';
import * as F from './features.js';
import * as G from './strength.js';
import { readiness, planReview } from './daily.js';
const ICU = 'https://intervals.icu/api/v1';
const AI_MODEL = C.AI_MODEL;

// ---------- helpers ----------
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' }
});
const localNow = env => new Date(Date.now() + Number(env.TZ_OFFSET_MIN || 0) * 60000);
const today = env => localNow(env).toISOString().slice(0, 10);
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const icuAuth = env => 'Basic ' + btoa('API_KEY:' + env.INTERVALS_API_KEY);
const sportOf = t => ({ Ride: 'bike', VirtualRide: 'bike', MountainBikeRide: 'bike', GravelRide: 'bike', EBikeRide: 'bike', Run: 'run', TrailRun: 'run', VirtualRun: 'run', Walk: 'walk', Hike: 'walk', Swim: 'swim', WeightTraining: 'strength' }[t] || 'workout');
const num = v => (v === null || v === undefined || v === '' || isNaN(+v)) ? null : +v;

// ---------- Cloudflare Access check (defence in depth behind the Access app) ----------
let certCache = null;
const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
async function verifyAccess(req, env) {
  if (env.DEV === '1') return { email: 'dev@local' };
  if (!env.ACCESS_AUD) return null; // refuse everything until the Access app's AUD is configured
  const token = req.headers.get('cf-access-jwt-assertion');
  if (!token) return null;
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) return null;
  const header = JSON.parse(new TextDecoder().decode(b64u(h)));
  const payload = JSON.parse(new TextDecoder().decode(b64u(p)));
  const issuer = `https://${env.ACCESS_TEAM}.cloudflareaccess.com`;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (payload.iss !== issuer || !aud.includes(env.ACCESS_AUD) || payload.exp * 1000 < Date.now()) return null;
  if (!certCache || certCache.at < Date.now() - 3600e3) {
    const r = await fetch(issuer + '/cdn-cgi/access/certs');
    certCache = { at: Date.now(), keys: (await r.json()).keys };
  }
  const jwk = certCache.keys.find(k => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), new TextEncoder().encode(h + '.' + p));
  return ok ? { email: payload.email } : null;
}

// ---------- intervals.icu sync ----------
async function icu(env, path) {
  const r = await fetch(ICU + path, { headers: { authorization: icuAuth(env) } });
  if (!r.ok) throw new Error(`intervals.icu ${path.split('?')[0]} returned ${r.status}`);
  return r.json();
}
async function sync(env, days = 14) {
  const id = env.INTERVALS_ATHLETE_ID, end = today(env), start = addDays(end, -days);
  const acts = await icu(env, `/athlete/${id}/activities?oldest=${start}&newest=${end}`);
  // Upsert without touching my_note, which only the dashboard writes.
  const actStmt = env.DB.prepare(`INSERT INTO activities (id,d,sport,name,min,km,elev,hr,load,kcal,device,zones,rpe,feel,notes,watts,eftp) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET d=excluded.d,sport=excluded.sport,name=excluded.name,min=excluded.min,km=excluded.km,elev=excluded.elev,hr=excluded.hr,load=excluded.load,kcal=excluded.kcal,device=excluded.device,zones=excluded.zones,rpe=COALESCE(excluded.rpe,activities.rpe),feel=COALESCE(excluded.feel,activities.feel),notes=excluded.notes,watts=excluded.watts,eftp=excluded.eftp`);
  await env.DB.batch(acts.filter(a => a.id).map(a => actStmt.bind(
    a.id, (a.start_date_local || '').slice(0, 10), sportOf(a.type), a.name || a.type || 'Workout',
    Math.round((a.moving_time || a.elapsed_time || 0) / 60), Math.round((a.distance || 0) / 100) / 10,
    Math.round(a.total_elevation_gain || 0), num(a.average_heartrate), num(a.icu_training_load), num(a.calories),
    a.device_name || '', a.icu_hr_zone_times ? JSON.stringify(a.icu_hr_zone_times) : null,
    num(a.icu_rpe), num(a.feel), a.description ? String(a.description).slice(0, 1000) : null,
    a.device_watts ? num(a.icu_average_watts) : null, num(a.icu_eftp) ?? num(a.icu_pm_ftp_watts))).concat([env.DB.prepare('SELECT 1')]));
  const well = await icu(env, `/athlete/${id}/wellness?oldest=${start}&newest=${end}`);
  const wStmt = env.DB.prepare(`INSERT OR REPLACE INTO wellness (d,ctl,atl,rhr,hrv,sleep_s,weight) VALUES (?,?,?,?,?,?,?)`);
  await env.DB.batch(well.filter(w => w.id).map(w => wStmt.bind(w.id, num(w.ctl), num(w.atl), num(w.restingHR), num(w.hrv), num(w.sleepSecs), num(w.weight))).concat([env.DB.prepare('SELECT 1')]));
  // GPS track for the newest ride that has one, trimmed ~500 m at each end so home isn't on the map
  const withGps = acts.filter(a => a.id && (a.distance || 0) > 1500).sort((a, b) => (a.start_date_local < b.start_date_local ? 1 : -1))[0];
  if (withGps && !(await env.DB.prepare('SELECT 1 FROM routes WHERE id=?').bind(withGps.id).first())) {
    const st = await icu(env, `/activity/${withGps.id}/streams.json?types=latlng,distance`);
    const dist = st.find(s => s.type === 'distance')?.data, ll = st.find(s => s.type === 'latlng');
    if (dist && ll?.data && ll?.data2) {
      const tot = dist[dist.length - 1], pts = [];
      for (let i = 0; i < dist.length; i += 2) if (ll.data[i] != null && dist[i] >= 500 && dist[i] <= tot - 500) pts.push([+ll.data[i].toFixed(5), +ll.data2[i].toFixed(5)]);
      await env.DB.prepare('INSERT OR REPLACE INTO routes (id,pts,km) VALUES (?,?,?)').bind(withGps.id, JSON.stringify(pts), Math.round(tot / 100) / 10).run();
    }
  }
  await F.syncPower(env).catch(() => {});
  await F.analyseRides(env, end).catch(() => {}); // the table may not exist until schema.sql is re-run
  const detail = `${acts.length} activities, ${well.length} wellness days`;
  await env.DB.prepare('INSERT OR REPLACE INTO sync (k,at,detail) VALUES (?,?,?)').bind('intervals', new Date().toISOString(), detail).run();
  return detail;
}

// ---------- Workers AI ----------
async function parseMeal(env, text) {
  const schema = { type: 'object', properties: { kcal: { type: 'number' }, protein_g: { type: 'number' }, carbs_g: { type: 'number' }, fat_g: { type: 'number' }, summary: { type: 'string' } }, required: ['kcal', 'protein_g', 'carbs_g', 'fat_g', 'summary'] };
  const r = await env.AI.run(AI_MODEL, {
    messages: [
      { role: 'system', content: 'You estimate nutrition for meals described in plain words. Use typical portion sizes when amounts are missing. Reply only with JSON: kcal, protein_g, carbs_g, fat_g for the whole description, and a short summary of what you counted.' },
      { role: 'user', content: text }
    ],
    response_format: { type: 'json_schema', json_schema: schema }, max_tokens: 300
  });
  const out = typeof r.response === 'string' ? JSON.parse(r.response) : r.response;
  return { kcal: num(out.kcal), protein_g: num(out.protein_g), carbs_g: num(out.carbs_g), fat_g: num(out.fat_g), summary: String(out.summary || '').slice(0, 200) };
}
async function coachNote(env, data) {
  const d = data.pulled.date;
  const cached = await env.DB.prepare('SELECT text FROM notes WHERE d=?').bind(d).first();
  if (cached) return cached.text;
  const t = data.training, next = data.races.filter(r => r.date >= d)[0];
  const facts = [
    `Today ${d}. Fitness (CTL) ${t.ctl}, fatigue (ATL) ${t.atl}, form ${t.tsb}. Last 7 days load ${t.load7d}.`,
    `Rides in the last 7 days: ${data.acts.filter(a => a.d > addDays(d, -7)).map(a => `${a.d} ${a.name} ${a.min} min ${a.km} km`).join('; ') || 'none'}.`,
    `Today's call, already shown to the athlete, so agree with it: ${data.ready.title}. ${data.ready.text} ${data.ready.why.join(' ')}`,
    next ? `Next race: ${next.name} on ${next.date} (${next.goal || ''}).` : '',
    data.health.rhr ? `Resting HR ${data.health.rhr.v} bpm (normal ${data.health.rhr.normal.join('-')}).` : '',
    `Daily rule: ${data.checklist.join(', ')}.${data.nutrition.avoid ? ' Avoids: ' + data.nutrition.avoid + '.' : ''} Food today: ${data.nutrition.totals.kcal} kcal, ${data.nutrition.totals.protein_g} g protein.`
  ].join(' ');
  const r = await env.AI.run(AI_MODEL, {
    messages: [
      { role: 'system', content: 'You are a concise cycling coach. All of the athlete’s races are cycling events. Write two or three plain sentences for the athlete this morning: how they are doing and one concrete suggestion for today. Use only the numbers given. No emojis, no greetings, no medical advice.' },
      { role: 'user', content: facts + '\n' + (await C.context(env, d)) }
    ], max_tokens: 160
  });
  const text = String(r.response || '').trim().slice(0, 600);
  if (text) await env.DB.prepare('INSERT OR REPLACE INTO notes (d,text,at) VALUES (?,?,?)').bind(d, text, new Date().toISOString()).run();
  return text;
}

// ---------- build the page's DATA object ----------
async function buildData(env) {
  const d = today(env);
  const cfg = JSON.parse((await env.DB.prepare("SELECT v FROM config WHERE k='static'").first())?.v || '{}');
  const [acts, well, route, food, checks, weights, syncRow] = await Promise.all([
    env.DB.prepare('SELECT * FROM activities WHERE d >= ? ORDER BY d DESC').bind(addDays(d, -365)).all(),
    env.DB.prepare('SELECT * FROM wellness WHERE d >= ? ORDER BY d').bind(addDays(d, -365)).all(),
    env.DB.prepare('SELECT r.*, a.name, a.d FROM routes r JOIN activities a ON a.id=r.id ORDER BY a.d DESC LIMIT 1').first(),
    env.DB.prepare('SELECT * FROM food WHERE d >= ? ORDER BY at').bind(addDays(d, -6)).all(),
    env.DB.prepare('SELECT item, done FROM checks WHERE d=?').bind(d).all(),
    env.DB.prepare('SELECT * FROM weights ORDER BY d').all(),
    env.DB.prepare("SELECT * FROM sync WHERE k='intervals'").first()
  ]);
  const A = acts.results.map(a => ({ ...a, zones: a.zones ? JSON.parse(a.zones) : null }));
  const W = well.results;
  const fit = W.filter(w => w.ctl != null).map(w => ({ d: w.d, ctl: Math.round(w.ctl * 10) / 10, atl: Math.round(w.atl * 10) / 10 }));
  const last = fit[fit.length - 1] || { ctl: 0, atl: 0 }, prev = fit[fit.length - 2] || last;
  const yr = fit.filter(f => f.d >= addDays(d, -365));
  const maxF = yr.reduce((m, f) => f.ctl > m.ctl ? f : m, yr[0] || last), minF = yr.reduce((m, f) => f.ctl < m.ctl ? f : m, yr[0] || last);
  const loadIn = n => A.filter(a => a.d > addDays(d, -n)).reduce((s, a) => s + (a.load || 0), 0);
  const load7 = loadIn(7), load28 = loadIn(28);
  const rhrs = W.filter(w => w.rhr), hrvs = W.filter(w => w.hrv), sleeps = W.filter(w => w.sleep_s);
  const latestRhr = rhrs[rhrs.length - 1];
  const tsb = Math.round((prev.ctl - prev.atl) * 10) / 10;
  const zs = [0, 0, 0, 0, 0, 0, 0];
  A.filter(a => a.d.startsWith(d.slice(0, 4))).forEach(a => (a.zones || []).slice(0, 7).forEach((v, i) => zs[i] += v || 0));
  const todayFood = food.results.filter(f => f.d === d);
  const sum = (rows, k) => Math.round(rows.reduce((s, f) => s + (f[k] || 0), 0));
  const allWeights = [...weights.results.map(w => ({ d: w.d, v: w.kg, src: 'Weigh-in' })), ...W.filter(w => w.weight).map(w => ({ d: w.d, v: w.weight, src: 'intervals.icu' }))].sort((a, b) => a.d < b.d ? -1 : 1);
  const lastW = allWeights[allWeights.length - 1] || cfg.health?.weight;
  const garminDev = (A.find(a => /garmin/i.test(a.device)) || {}).device || cfg.devices?.garmin || 'Garmin';
  const seas = await F.season(env), markers = await F.listMarkers(env), gpx = await F.listGpx(env);
  const recentPlan = (await env.DB.prepare("SELECT d,name,sport,mins,text,status FROM plan WHERE d >= ? AND d <= ? AND status IN ('sent','approved')").bind(addDays(d, -7), d).all()).results;
  const gym = await G.gymDays(env, addDays(d, -7), A), phase = (seas.season.phases || []).find(p => p.from <= d && p.to >= d);
  const plan = await C.listPlan(env, d);
  const data = {
    ...cfg,
    live: true,
    pulled: { date: d, label: syncRow ? `intervals.icu synced ${new Date(Date.parse(syncRow.at) + Number(env.TZ_OFFSET_MIN || 0) * 60000).toISOString().slice(0, 16).replace('T', ' ')}` : 'not synced yet', how: 'Live from the training-2027 Worker (D1, synced from intervals.icu)' },
    devices: { garmin: garminDev },
    sources: [
      { name: 'intervals.icu', ok: !!syncRow, note: syncRow ? `syncing every 3 hours, last ${syncRow.detail}` : 'waiting for the first sync' },
      { name: 'Sleep and HRV', ok: sleeps.length > 0 || hrvs.length > 0, note: sleeps.length || hrvs.length ? `${sleeps.length} nights of sleep, ${hrvs.length} days of HRV` : 'none yet. Turn on wellness in intervals.icu\'s Garmin settings, or upload your Garmin export' },
      { name: 'Weight', ok: allWeights.length > 0, note: `${allWeights.length} weigh-in${allWeights.length === 1 ? '' : 's'}` },
      { name: 'Food log', ok: food.results.length > 0, note: food.results.length ? `${food.results.length} entries in the last 7 days` : 'nothing logged in the dashboard in the last 7 days' }
    ],
    training: {
      ctl: Math.round(last.ctl * 10) / 10, atl: Math.round(last.atl * 10) / 10, tsb,
      ctlMax: { v: maxF?.ctl, d: maxF?.d }, ctlMin: { v: minF?.ctl, d: minF?.d },
      acwr: load28 ? Math.round((load7 / 7) / (load28 / 28) * 100) / 100 : null, load7d: load7, loadFlag: null,
      readiness: { drivers: [
        { used: true, text: `Form ${tsb > 0 ? '+' : ''}${tsb} at the start of the day` },
        { used: hrvs.length >= 14, text: hrvs.length ? `HRV: ${hrvs.length} days recorded` : 'HRV: no readings yet' },
        { used: rhrs.length >= 14, text: `Resting HR: ${rhrs.length} day${rhrs.length === 1 ? '' : 's'} recorded${rhrs.length < 14 ? ', baseline needs 14' : ''}` },
        { used: sleeps.length >= 14, text: sleeps.length ? `Sleep: ${sleeps.length} nights recorded` : 'Sleep: no readings yet' }
      ] }
    },
    fitness: fit,
    acts: A.map(({ zones, kcal, ...a }) => a),
    hrZoneSeconds: zs,
    route: route ? { id: route.id, name: route.name, km: route.km, pts: JSON.parse(route.pts) } : { pts: [] },
    health: {
      weightGoal: cfg.health?.weightGoal,
      rhr: latestRhr ? { v: latestRhr.rhr, d: latestRhr.d, src: 'intervals.icu', normal: cfg.health?.rhr?.normal || [45, 50], series: rhrs.slice(-90).map(w => ({ d: w.d, v: w.rhr })) } : cfg.health?.rhr,
      weight: lastW ? { ...lastW, n: allWeights.length, series: allWeights.slice(-90) } : null
    },
    nutrition: {
      ...cfg.nutrition, date: d,
      totals: { kcal: sum(todayFood, 'kcal'), protein_g: sum(todayFood, 'protein_g'), carbs_g: sum(todayFood, 'carbs_g'), fat_g: sum(todayFood, 'fat_g') },
      items: todayFood.map(f => ({ id: f.id, at: f.at, text: f.text, kcal: f.kcal, protein_g: f.protein_g, carbs_g: f.carbs_g, fat_g: f.fat_g })),
      history: [...Array(7)].map((_, i) => { const k = addDays(d, i - 6), rows = food.results.filter(f => f.d === k); return { date: k, logged: rows.length > 0, kcal: sum(rows, 'kcal'), protein_g: sum(rows, 'protein_g') }; })
    },
    checks: Object.fromEntries(checks.results.map(c => [c.item, !!c.done])),
    ...seas,
    markers,
    gpx,
    pace: F.pacePlans(seas.races, gpx, A.filter(a => a.d >= addDays(d, -180)), cfg.zones?.hr || [], d),
    analysis: await F.listAnalysis(env, d),
    style: await C.getConfig(env, 'style', null),
    ready: readiness({ acts: A, wellness: W, plan: recentPlan, markers, races: seas.races, today: d }),
    review: planReview({ plan: recentPlan, acts: A.concat(gym), today: d }),
    strength: await G.loadStrength(env, { today: d, phase, races: seas.races, plan }),
    power: await C.getConfig(env, 'power', null),
    planBrief: await C.getConfig(env, 'plan_brief', ''),
    playbook: await (await import('./planner.js')).playbookText(env),
    plan,
    instructions: await C.getConfig(env, 'instructions', ''),
    chat: await C.chatHistory(env),
    sessionNotes: Object.fromEntries((await env.DB.prepare('SELECT id,text FROM session_notes').all()).results.map(r => [r.id, r.text])),
    weekly: await env.DB.prepare('SELECT wk,text FROM weekly ORDER BY wk DESC LIMIT 1').first()
  };
  return data;
}

// ---------- background photo, stored in D1 in chunks (D1 limits statement size) ----------
const CHUNK = 60000;
async function getBackground(env) {
  try {
    const rows = (await env.DB.prepare("SELECT i, data FROM media WHERE k = 'background' ORDER BY i").all()).results;
    if (!rows.length) return null;
    const [type, ...parts] = rows.map(r => r.data);
    const b64 = parts.join('');
    return { type, bytes: Uint8Array.from(atob(b64), c => c.charCodeAt(0)) };
  } catch { return null; }
}
async function saveBackground(env, dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Choose a JPEG, PNG or WebP photo');
  if (m[2].length > 2_800_000) throw new Error('That photo is over 2 MB. Try a smaller one.');
  const stmts = [env.DB.prepare("DELETE FROM media WHERE k = 'background'"), env.DB.prepare("INSERT INTO media (k, i, data) VALUES ('background', 0, ?)").bind(m[1])];
  for (let i = 0; i * CHUNK < m[2].length; i++) stmts.push(env.DB.prepare("INSERT INTO media (k, i, data) VALUES ('background', ?, ?)").bind(i + 1, m[2].slice(i * CHUNK, (i + 1) * CHUNK)));
  await env.DB.batch(stmts);
}

// ---------- password lock (when Cloudflare Access isn't used) ----------
const sha = async t => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
async function passwordOk(req, env) {
  const h = req.headers.get('authorization') || '';
  if (!h.startsWith('Basic ')) return false;
  let pass = '';
  try { pass = new TextDecoder().decode(Uint8Array.from(atob(h.slice(6)), c => c.charCodeAt(0))).split(':').slice(1).join(':'); } catch { return false; }
  const [a, b] = await Promise.all([sha(pass), sha(env.DASHBOARD_PASSWORD)]);
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ---------- router ----------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    // Background photo lives in D1 (uploaded from the dashboard), not in the repo.
    if (url.pathname === '/bg.jpg' && (env.ACCESS_AUD || env.DEV === '1' || (env.DASHBOARD_PASSWORD && await passwordOk(req, env)))) {
      const bg = await getBackground(env);
      if (bg) return new Response(bg.bytes, { headers: { 'content-type': bg.type, 'cache-control': 'private, max-age=86400' } });
    }
    // Two ways to lock the dashboard: Cloudflare Access (ACCESS_AUD set) or a password (DASHBOARD_PASSWORD secret).
    if (!env.ACCESS_AUD && env.DEV !== '1') {
      if (!env.DASHBOARD_PASSWORD) return new Response('Locked: set ACCESS_AUD (Cloudflare Access) or the DASHBOARD_PASSWORD secret. See the README.', { status: 503 });
      if (!(await passwordOk(req, env))) return new Response('Sign in', { status: 401, headers: { 'www-authenticate': 'Basic realm="Training dashboard", charset="UTF-8"', 'cache-control': 'no-store' } });
      if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    } else {
      if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
      const who = await verifyAccess(req, env);
      if (!who) return json({ error: 'Not signed in through Cloudflare Access' }, 403);
    }
    try {
      if (url.pathname === '/api/data' && req.method === 'GET') return json(await buildData(env));
      if (url.pathname === '/api/coach' && req.method === 'GET') return json({ text: await coachNote(env, await buildData(env)) });
      if (url.pathname === '/api/sync' && req.method === 'POST') { const b = await req.clone().json().catch(() => ({})); return json({ ok: true, detail: await sync(env, Math.min(365, Math.max(1, +b.days || 14))) }); }
      if (req.method === 'POST') {
        const body = await req.json().catch(() => ({}));
        if (url.pathname === '/api/food') {
          const text = String(body.text || '').trim().slice(0, 500);
          if (!text) return json({ error: 'Describe what you ate' }, 400);
          const m = await parseMeal(env, text);
          const at = new Date().toISOString();
          await env.DB.prepare('INSERT INTO food (d,at,text,kcal,protein_g,carbs_g,fat_g,source) VALUES (?,?,?,?,?,?,?,?)').bind(today(env), at, text, m.kcal, m.protein_g, m.carbs_g, m.fat_g, 'dashboard').run();
          return json({ ok: true, ...m });
        }
        if (url.pathname === '/api/food/delete') {
          await env.DB.prepare('DELETE FROM food WHERE id=?').bind(Number(body.id)).run();
          return json({ ok: true });
        }
        if (url.pathname === '/api/plan/propose') return json({ ok: true, n: await C.proposeWeek(env, today(env), String(body.reason || '').slice(0, 500)), plan: await C.listPlan(env, today(env)) });
        if (url.pathname === '/api/plan/approve') return json({ ok: true, sent: await C.approve(env, (body.ids || []).map(Number)), plan: await C.listPlan(env, today(env)) });
        if (url.pathname === '/api/plan/remove') { await C.removePlan(env, Number(body.id)); return json({ ok: true, plan: await C.listPlan(env, today(env)) }); }
        if (url.pathname === '/api/chat') {
          const text = String(body.text || '').trim().slice(0, 1000);
          if (!text) return json({ error: 'Ask something' }, 400);
          return json(await C.chat(env, today(env), text));
        }
        if (url.pathname === '/api/instructions') { await C.setConfig(env, 'instructions', String(body.text || '').slice(0, 2000)); return json({ ok: true }); }
        if (url.pathname.startsWith('/api/strength/')) {
          const d = today(env), what = url.pathname.slice('/api/strength/'.length);
          const run = { set: () => G.saveSet(env, d, body), 'set/delete': () => G.deleteSet(env, d, body), note: () => G.saveLiftNote(env, body), swap: () => G.swapLift(env, body) }[what];
          if (!run) return json({ error: 'Not found' }, 404);
          try { await run(); return json({ ok: true }); } catch (e) { return json({ error: /no such table/.test(e.message) ? 'Run schema.sql on your database first (see Updating in the README)' : e.message }, 400); }
        }
        if (url.pathname === '/api/style') return json({ ok: true, style: await F.saveStyle(env, body) });
        if (url.pathname === '/api/plan/preview' && env.DEV === '1') return json(await (await import('./planner.js')).buildWeek(env, String(body.d)));
        if (url.pathname === '/api/notes' && env.DEV === '1') return json({ n: await C.sessionNotes(env, today(env)) });
        if (url.pathname === '/api/weekly') return json({ ok: true, text: await C.weeklySummary(env, today(env)) });
        if (url.pathname === '/api/feedback') return json(await F.feedback(env, body));
        if (url.pathname === '/api/race/save') { await F.saveRace(env, body); return json({ ok: true }); }
        if (url.pathname === '/api/race/delete') { await F.deleteRace(env, String(body.name)); return json({ ok: true }); }
        if (url.pathname === '/api/race/move') { await F.moveRace(env, String(body.name), String(body.date)); return json({ ok: true }); }
        if (url.pathname === '/api/race/gpx') { await F.saveGpx(env, body); return json({ ok: true }); }
        if (url.pathname === '/api/race/pacing') return json({ text: await F.pacing(env, String(body.name), today(env)) });
        if (url.pathname === '/api/marker') { await F.addMarker(env, body); return json({ ok: true, markers: await F.listMarkers(env) }); }
        if (url.pathname === '/api/background') { try { await saveBackground(env, body.image); return json({ ok: true }); } catch (e) { return json({ error: e.message }, 400); } }
        if (url.pathname === '/api/background/delete') { await env.DB.prepare("DELETE FROM media WHERE k = 'background'").run(); return json({ ok: true }); }
        if (url.pathname === '/api/leave') { try { return json({ ok: true, leave: await F.saveLeave(env, body) }); } catch (e) { return json({ error: e.message }, 400); } }
        if (url.pathname === '/api/leave/delete') return json({ ok: true, leave: await F.deleteLeave(env, body) });
        if (url.pathname === '/api/marker/remove') { await F.removeMarker(env, Number(body.id)); return json({ ok: true, markers: await F.listMarkers(env) }); }
        if (url.pathname === '/api/check') {
          await env.DB.prepare('INSERT OR REPLACE INTO checks (d,item,done,at) VALUES (?,?,?,?)').bind(today(env), String(body.item).slice(0, 100), body.done ? 1 : 0, new Date().toISOString()).run();
          return json({ ok: true });
        }
        if (url.pathname === '/api/weight') {
          const kg = num(body.kg);
          if (!kg || kg < 30 || kg > 200) return json({ error: 'Weight in kg, please' }, 400);
          await env.DB.prepare('INSERT OR REPLACE INTO weights (d,kg,at) VALUES (?,?,?)').bind(today(env), kg, new Date().toISOString()).run();
          return json({ ok: true });
        }
      }
      return json({ error: 'Not found' }, 404);
    } catch (e) {
      return json({ error: String(e.message || e) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    // Backfill a year on the first run, then two weeks each time.
    if (event.cron === '0 4 * * 1') { ctx.waitUntil(C.weeklySummary(env, today(env))); return; }
    const first = !(await env.DB.prepare("SELECT 1 FROM sync WHERE k='intervals'").first());
    ctx.waitUntil(sync(env, first ? 365 : 14).then(() => C.sessionNotes(env, today(env))));
  }
};
