// Training 2027: one Worker that serves the dashboard API, syncs intervals.icu on a cron,
// and uses Workers AI for meal parsing and a daily coach note.
// Static files (index.html, bg.jpg) are served from ./public by the assets binding.

import * as C from './coach.js';
import * as F from './features.js';
const ICU = 'https://intervals.icu/api/v1';
const AI_MODEL = C.AI_MODEL;

// ---------- helpers ----------
const json = (data, status = 200, setCookie = null) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', ...(setCookie ? { 'set-cookie': setCookie } : {}) }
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
async function sync(env, days = 14, userId = 'legacy') {
  const id = env.INTERVALS_ATHLETE_ID, end = today(env), start = addDays(end, -days);
  const acts = await icu(env, `/athlete/${id}/activities?oldest=${start}&newest=${end}`);
  // Upsert without touching my_note, which only the dashboard writes.
  const actStmt = env.DB.prepare(`INSERT INTO activities (id,user_id,source,d,sport,name,min,km,elev,hr,load,kcal,device,zones,rpe,feel,notes,watts,eftp) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET d=excluded.d,sport=excluded.sport,name=excluded.name,min=excluded.min,km=excluded.km,elev=excluded.elev,hr=excluded.hr,load=COALESCE(excluded.load,activities.load),kcal=excluded.kcal,device=excluded.device,zones=excluded.zones,rpe=COALESCE(excluded.rpe,activities.rpe),feel=COALESCE(excluded.feel,activities.feel),notes=excluded.notes,watts=excluded.watts,eftp=excluded.eftp,user_id=excluded.user_id,source=excluded.source`);
  await env.DB.batch(acts.filter(a => a.id).map(a => actStmt.bind(
    String(a.id), userId, 'intervals', (a.start_date_local || '').slice(0, 10), sportOf(a.type), a.name || a.type || 'Workout',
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
async function buildData(env, userId = 'legacy', user = null) {
  const d = today(env);
  const cfg = await C.getConfig(env, 'static', {});
  const [acts, well, route, food, checks, weights, syncRow, stravaSync, healthMetrics] = await Promise.all([
    env.DB.prepare('SELECT * FROM activities WHERE d >= ? AND (user_id=? OR user_id=\'legacy\') ORDER BY d DESC').bind(addDays(d, -365), userId).all(),
    env.DB.prepare('SELECT * FROM wellness WHERE d >= ? AND (user_id=? OR user_id=\'legacy\') ORDER BY d').bind(addDays(d, -365), userId).all(),
    env.DB.prepare('SELECT r.*, a.name, a.d FROM routes r JOIN activities a ON a.id=r.id WHERE (a.user_id=? OR a.user_id=\'legacy\') ORDER BY a.d DESC LIMIT 1').bind(userId).first(),
    env.DB.prepare('SELECT * FROM food WHERE d >= ? ORDER BY at').bind(addDays(d, -6)).all(),
    env.DB.prepare('SELECT item, done FROM checks WHERE d=?').bind(d).all(),
    env.DB.prepare('SELECT * FROM weights WHERE user_id=? OR user_id=\'legacy\' ORDER BY d').bind(userId).all(),
    env.DB.prepare("SELECT * FROM sync WHERE k='intervals'").first(),
    env.DB.prepare('SELECT * FROM sync WHERE k=?').bind(`strava:${userId}`).first(),
    env.DB.prepare('SELECT * FROM health_metrics WHERE user_id=? AND d>=? ORDER BY d').bind(userId, addDays(d, -365)).all()
  ]);
  const A = acts.results.map(a => ({ ...a, zones: a.zones ? JSON.parse(a.zones) : null }));
  const W = well.results;
  let fit = W.filter(w => w.ctl != null).map(w => ({ d: w.d, ctl: Math.round(w.ctl * 10) / 10, atl: Math.round(w.atl * 10) / 10 }));
  if (!fit.length && A.length) {
    const loads = new Map();
    A.forEach(a => loads.set(a.d, (loads.get(a.d) || 0) + (a.load || a.min || 0)));
    const start = addDays(d, -365);
    let ctl = 0, atl = 0;
    fit = [];
    for (let i = 0; i <= 365; i++) {
      const k = addDays(start, i); if (k > d) break;
      const load = loads.get(k) || 0;
      ctl = ctl + (load - ctl) / 42;
      atl = atl + (load - atl) / 7;
      if (load || i % 7 === 0) fit.push({ d: k, ctl: Math.round(ctl * 10) / 10, atl: Math.round(atl * 10) / 10 });
    }
  }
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
  const accountName = String(user?.name || cfg.athlete?.name || 'Athlete').trim();
  const accountInitials = accountName.split(/\s+/).filter(Boolean).slice(0,2).map(p=>p[0]).join('').toUpperCase();
  const data = {
    ...cfg,
    athlete: { ...(cfg.athlete || {}), name: accountName, initials: accountInitials },
    account: user ? { id: user.id, email: user.email, name: accountName } : null,
    live: true,
    strava: { connected: !!stravaSync },
    pulled: { date: d, label: stravaSync ? `Strava synced ${new Date(Date.parse(stravaSync.at) + Number(env.TZ_OFFSET_MIN || 0) * 60000).toISOString().slice(0, 16).replace('T', ' ')}` : (syncRow ? `intervals.icu synced ${new Date(Date.parse(syncRow.at) + Number(env.TZ_OFFSET_MIN || 0) * 60000).toISOString().slice(0, 16).replace('T', ' ')}` : 'not synced yet'), how: stravaSync ? 'Live from the training dashboard Worker (D1, synced from Strava)' : 'Live from the training-2027 Worker (D1, synced from intervals.icu)' },
    devices: { garmin: garminDev },
    sources: [
      { name: 'Strava', ok: !!stravaSync, note: stravaSync ? `connected, last ${stravaSync.detail}` : 'not connected — connect it to import all activities' },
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
      weight: lastW ? { ...lastW, n: allWeights.length, series: allWeights.slice(-90) } : null,
      metrics: (healthMetrics.results||[]).reduce((out,m)=>{(out[m.type]||(out[m.type]=[])).push({d:m.d,v:m.value,unit:m.unit,source:m.source});return out;},{}),
    },
    nutrition: {
      ...cfg.nutrition, date: d,
      totals: { kcal: sum(todayFood, 'kcal'), protein_g: sum(todayFood, 'protein_g'), carbs_g: sum(todayFood, 'carbs_g'), fat_g: sum(todayFood, 'fat_g') },
      items: todayFood.map(f => ({ id: f.id, at: f.at, text: f.text, kcal: f.kcal, protein_g: f.protein_g, carbs_g: f.carbs_g, fat_g: f.fat_g })),
      history: [...Array(7)].map((_, i) => { const k = addDays(d, i - 6), rows = food.results.filter(f => f.d === k); return { date: k, logged: rows.length > 0, kcal: sum(rows, 'kcal'), protein_g: sum(rows, 'protein_g') }; })
    },
    checks: Object.fromEntries(checks.results.map(c => [c.item, !!c.done])),
    ...(await F.season(env)),
    markers: await F.listMarkers(env),
    gpx: await F.listGpx(env),
    easeOff: F.easeOff(W),
    power: await C.getConfig(env, 'power', null),
    planBrief: await C.getConfig(env, 'plan_brief', ''),
    playbook: await (await import('./planner.js')).playbookText(env),
    plan: await C.listPlan(env, d),
    instructions: await C.getConfig(env, 'instructions', ''),
    chat: await C.chatHistory(env),
    sessionNotes: Object.fromEntries((await env.DB.prepare('SELECT id,text FROM session_notes').all()).results.map(r => [r.id, r.text])),
    weekly: await env.DB.prepare('SELECT wk,text FROM weekly ORDER BY wk DESC LIMIT 1').first(),
    trainingProgram: cfg.training?.program || 'advancedHR',
  };
  return data;
}

// ---------- account sessions ----------
const randomId = () => (crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''));
const pbkdf2 = async (password, salt, iterations = 120000) => {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations }, key, 256);
  return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, '0')).join('');
};
async function passwordHash(password) {
  const salt = randomId();
  return `pbkdf2:120000:${salt}:${await pbkdf2(password, salt)}`;
}
async function passwordMatches(password, stored) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const actual = await pbkdf2(password, parts[2], Number(parts[1]) || 120000);
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ parts[3].charCodeAt(i);
  return diff === 0 && actual.length === parts[3].length;
}
function sessionId(req) {
  const cookie = req.headers.get('cookie') || '';
  const match = cookie.split(';').map(v => v.trim()).find(v => v.startsWith('td_session='));
  return match ? decodeURIComponent(match.slice(match.indexOf('=') + 1)) : null;
}
async function currentUser(req, env) {
  const access = env.ACCESS_AUD ? await verifyAccess(req, env) : null;
  if (access?.email) {
    let u = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(access.email.toLowerCase()).first();
    if (!u) {
      const id = randomId();
      await env.DB.prepare('INSERT INTO users (id,email,name,provider,created_at) VALUES (?,?,?,?,?)').bind(id, access.email.toLowerCase(), access.email.split('@')[0], 'access', new Date().toISOString()).run();
      u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(id).first();
      await initializeProfileConfig(env, id);
    }
    return u;
  }
  const sid = sessionId(req);
  if (!sid) return null;
  return env.DB.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?`).bind(sid, new Date().toISOString()).first();
}
function sessionCookie(sid, env) {
  const secure = env.DEV === '1' ? '' : ' Secure;';
  return `td_session=${encodeURIComponent(sid)}; HttpOnly;${secure} SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 30}`;
}

// ---------- Strava ----------
async function stravaRefresh(env, connection) {
  if (!connection || connection.expires_at * 1000 > Date.now()) return connection;
  const r = await fetch('https://www.strava.com/oauth/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: connection.refresh_token }) });
  if (!r.ok) throw new Error(`Strava token refresh failed (${r.status})`);
  const t = await r.json();
  await env.DB.prepare('UPDATE strava_connections SET access_token=?,refresh_token=?,expires_at=? WHERE user_id=?').bind(t.access_token, t.refresh_token || connection.refresh_token, t.expires_at, connection.user_id).run();
  return { ...connection, access_token: t.access_token, refresh_token: t.refresh_token || connection.refresh_token, expires_at: t.expires_at };
}
function decodePolyline(encoded) {
  if (!encoded) return [];
  let index = 0, lat = 0, lon = 0, coords = [];
  while (index < encoded.length) {
    let b, shift = 0, result = 0;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);
    shift = 0; result = 0;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lon += (result & 1) ? ~(result >> 1) : (result >> 1);
    coords.push([lat / 1e5, lon / 1e5]);
  }
  return coords;
}
async function syncStrava(env, userId, days = 365) {
  let connection = await env.DB.prepare('SELECT * FROM strava_connections WHERE user_id=?').bind(userId).first();
  if (!connection?.refresh_token) throw new Error('Strava is not connected');
  connection = await stravaRefresh(env, connection);
  const after = Math.floor((Date.now() - days * 86400000) / 1000);
  let page = 1, acts = [];
  while (page <= 20) {
    const r = await fetch(`https://www.strava.com/api/v3/athlete/activities?after=${after}&per_page=200&page=${page}`, { headers: { authorization: `Bearer ${connection.access_token}` } });
    if (!r.ok) throw new Error(`Strava activities returned ${r.status}`);
    const batch = await r.json();
    acts = acts.concat(batch || []);
    if (!batch?.length || batch.length < 200) break;
    page++;
  }
  const sportMap = { Ride:'bike', VirtualRide:'bike', GravelRide:'bike', MountainBikeRide:'bike', EBikeRide:'bike', Run:'run', TrailRun:'run', VirtualRun:'run', Hike:'walk', Walk:'walk', Swim:'swim', WeightTraining:'strength' };
  const stmt = env.DB.prepare(`INSERT INTO activities (id,user_id,source,d,sport,name,min,km,elev,hr,load,kcal,device,zones,rpe,feel,notes,watts,eftp) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET d=excluded.d,sport=excluded.sport,name=excluded.name,min=excluded.min,km=excluded.km,elev=excluded.elev,hr=excluded.hr,load=excluded.load,kcal=excluded.kcal,device=excluded.device,notes=excluded.notes,user_id=excluded.user_id,source=excluded.source`);
  await env.DB.batch(acts.map(a => stmt.bind(`strava:${a.id}`, userId, 'strava', String(a.start_date_local || a.start_date || '').slice(0,10), sportMap[a.type] || 'workout', a.name || a.type || 'Workout', Math.round((a.moving_time || 0)/60), Math.round((a.distance || 0)/100)/10, Math.round(a.total_elevation_gain || 0), num(a.average_heartrate), num(a.suffer_score), num(a.calories), 'Strava', null, null, null, a.description ? String(a.description).slice(0,1000) : null, num(a.average_watts), null)).concat([env.DB.prepare('SELECT 1')]));
  for (const a of acts) {
    const pts = decodePolyline(a.map?.summary_polyline);
    if (pts.length > 20) await env.DB.prepare('INSERT OR REPLACE INTO routes (id,pts,km) VALUES (?,?,?)').bind(`strava:${a.id}`, JSON.stringify(pts), Math.round((a.distance || 0)/100)/10).run();
  }
  await env.DB.prepare("INSERT OR REPLACE INTO sync (k,at,detail) VALUES (?,?,?)").bind(`strava:${userId}`, new Date().toISOString(), `${acts.length} activities`).run();
  return `${acts.length} activities imported from Strava`;
}

// ---------- router ----------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    if (url.pathname === '/api/auth/register' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const name = String(body.name || '').trim().slice(0, 100);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Enter a valid email address' }, 400);
      if (password.length < 10) return json({ error: 'Password must be at least 10 characters' }, 400);
      if (await env.DB.prepare('SELECT id FROM users WHERE email=?').bind(email).first()) return json({ error: 'An account already exists for that email' }, 409);
      const id = randomId();
      await env.DB.prepare('INSERT INTO users (id,email,password_hash,name,provider,created_at) VALUES (?,?,?,?,?,?)').bind(id, email, await passwordHash(password), name || email.split('@')[0], 'password', new Date().toISOString()).run();
      const sid = randomId();
      await env.DB.prepare('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)').bind(sid, id, new Date(Date.now() + 30*86400000).toISOString(), new Date().toISOString()).run();
      await env.DB.prepare('UPDATE activities SET user_id=? WHERE user_id IN (?,?)').bind(id, 'legacy', 'dev').run();
      await env.DB.prepare('UPDATE weights SET user_id=? WHERE user_id IN (?,?)').bind(id, 'legacy', 'dev').run();
      await env.DB.prepare('UPDATE wellness SET user_id=? WHERE user_id IN (?,?)').bind(id, 'legacy', 'dev').run();
      await env.DB.prepare('UPDATE strava_connections SET user_id=? WHERE user_id=?').bind(id, 'dev').run();
      await env.DB.prepare("UPDATE sync SET k=? WHERE k='strava:dev'").bind(`strava:${id}`).run();
      await initializeProfileConfig(env, id);
      return json({ ok: true, user: { id, email, name: name || email.split('@')[0] } }, 200, sessionCookie(sid, env));
    }

    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const email = String(body.email || '').trim().toLowerCase();
      const u = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first();
      if (!u || !(await passwordMatches(String(body.password || ''), u.password_hash))) return json({ error: 'Email or password is incorrect' }, 401);
      await initializeProfileConfig(env, u.id);
      const sid = randomId();
      await env.DB.prepare('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)').bind(sid, u.id, new Date(Date.now() + 30*86400000).toISOString(), new Date().toISOString()).run();
      return json({ ok: true, user: { id: u.id, email: u.email, name: u.name } }, 200, sessionCookie(sid, env));
    }

    if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
      const sid = sessionId(req);
      if (sid) await env.DB.prepare('DELETE FROM sessions WHERE id=?').bind(sid).run();
      const secure = env.DEV === '1' ? '' : ' Secure;';
      return json({ ok: true }, 200, `td_session=; HttpOnly;${secure} SameSite=Lax; Path=/; Max-Age=0`);
    }

    const user = await currentUser(req, env);
    env.__userId = user?.id || null;

    if (url.pathname === '/api/auth/me' && req.method === 'GET') {
      return user ? json({ user: { id: user.id, email: user.email, name: user.name } }) : json({ error: 'Not signed in' }, 401);
    }

    if (url.pathname === '/api/strava/connect' && req.method === 'GET') {
      if (!user) return json({ error: 'Sign in first' }, 401);
      if (!env.STRAVA_CLIENT_ID) return json({ error: 'STRAVA_CLIENT_ID is not configured' }, 503);
      const state = randomId();
      await env.DB.prepare('INSERT INTO oauth_states (state,user_id,created_at) VALUES (?,?,?)').bind(state, user.id, new Date().toISOString()).run();
      const redirectUri = env.DEV === '1' ? 'http://localhost:8787/api/strava/callback' : `${url.origin}/api/strava/callback`;
      const params = new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri, approval_prompt: 'auto', scope: 'activity:read_all', state });
      return Response.redirect(`https://www.strava.com/oauth/authorize?${params}`, 302);
    }

    if (url.pathname === '/api/strava/callback' && req.method === 'GET') {
      const state = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      const row = state ? await env.DB.prepare('SELECT * FROM oauth_states WHERE state=?').bind(state).first() : null;
      if (!row || !code) return json({ error: 'Strava authorization was cancelled or expired' }, 400);
      await env.DB.prepare('DELETE FROM oauth_states WHERE state=?').bind(state).run();
      const r = await fetch('https://www.strava.com/oauth/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, code, grant_type: 'authorization_code' }) });
      if (!r.ok) return json({ error: `Strava refused authorization (${r.status})` }, 400);
      const t = await r.json();
      await env.DB.prepare(`INSERT INTO strava_connections (user_id,athlete_id,access_token,refresh_token,expires_at,scope,connected_at) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET athlete_id=excluded.athlete_id,access_token=excluded.access_token,refresh_token=excluded.refresh_token,expires_at=excluded.expires_at,scope=excluded.scope,connected_at=excluded.connected_at`).bind(row.user_id, String(t.athlete?.id || ''), t.access_token, t.refresh_token, t.expires_at, 'activity:read_all', new Date().toISOString()).run();
      await syncStrava(env, row.user_id, 365);
      const origin = env.DEV === '1' ? 'http://localhost:8787' : url.origin;
      return Response.redirect(`${origin}/#workouts?strava=connected`, 302);
    }

    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    if (!user) return json({ error: 'Sign in to continue' }, 401);

    try {
      if (url.pathname === '/api/data' && req.method === 'GET') return json(await buildData(env, user.id, user));
      if (url.pathname === '/api/coach' && req.method === 'GET') return json({ text: await coachNote(env, await buildData(env, user.id, user)) });
      if (url.pathname === '/api/sync' && req.method === 'POST') { const b = await req.clone().json().catch(() => ({})); return json({ ok: true, detail: await sync(env, Math.min(365, Math.max(1, +b.days || 14)), user.id) }); }
      if (url.pathname === '/api/strava/sync' && req.method === 'POST') return json({ ok: true, detail: await syncStrava(env, user.id, 365) });
      if (url.pathname === '/api/training-plan/select' && req.method === 'POST') {
        const body = await req.clone().json().catch(() => ({}));
        const allowed = ['advancedHR', 'existing'];
        const program = allowed.includes(String(body.program)) ? String(body.program) : 'advancedHR';
        const cfg = await C.getConfig(env, 'static', {});
        cfg.training = { ...(cfg.training || {}), program };
        await C.setConfig(env, 'static', cfg);
        return json({ ok: true, program });
      }
      if (url.pathname === '/api/health/import' && req.method === 'POST') {
        const body = await req.json().catch(() => ({}));
        const text = String(body.text || '').slice(0, 20_000_000);
        if (!text) return json({ error: 'Choose an Apple Health CSV or JSON export' }, 400);
        let records = [];
        try {
          if (text.trim().startsWith('[') || text.trim().startsWith('{')) {
            const parsed = JSON.parse(text); records = Array.isArray(parsed) ? parsed : (parsed.data || parsed.metrics || parsed.records || []);
          } else {
            const lines = text.split(/\r?\n/).filter(Boolean); if (!lines.length) throw new Error('Empty file');
            const headers = lines.shift().split(',').map(h => h.trim().replace(/^"|"$/g,''));
            records = lines.map(line => { const cols=[]; let cur='',quoted=false; for(const ch of line){ if(ch==='"') quoted=!quoted; else if(ch===','&&!quoted){cols.push(cur.replace(/^"|"$/g,''));cur='';} else cur+=ch; } cols.push(cur.replace(/^"|"$/g,'')); return Object.fromEntries(headers.map((h,i)=>[h,cols[i]||''])); });
          }
        } catch (e) { return json({ error: 'Could not parse the health export: '+e.message }, 400); }
        const stmt = env.DB.prepare('INSERT OR REPLACE INTO health_metrics (user_id,d,type,value,unit,source,at) VALUES (?,?,?,?,?,?,?)');
        let count = 0, weights = 0;
        for (const r of records) {
          const rawDate = r.date || r.startDate || r.start_date || r.time || r.timestamp || r.datetime || r.Date || r.StartDate;
          if (!rawDate) continue;
          const d = String(rawDate).slice(0,10).replace(/(\d{4})[-\/](\d{2})[-\/](\d{2}).*/, '$1-$2-$3');
          if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
          const name = String(r.type || r.metric || r.name || r.activity || r.Type || r['Metric'] || '').toLowerCase();
          let type = '';
          if (/step/.test(name)) type='steps';
          else if (/resting.*heart|heart.*rest/.test(name)) type='resting_hr';
          else if (/weight|body mass/.test(name)) type='weight';
          else if (/hrv|heart rate variability/.test(name)) type='hrv';
          else if (/heart.*rate|bpm/.test(name)) type='heart_rate';
          else if (/sleep/.test(name)) type='sleep';
          else if (/active.*energy|calorie/.test(name)) type='active_energy';
          else if (/distance|walking.*running/.test(name)) type='distance';
          if (!type) continue;
          const value = Number(String(r.value ?? r.Value ?? r.qty ?? r.quantity ?? '').replace(/[^0-9.+-]/g,''));
          if (!Number.isFinite(value)) continue;
          await stmt.bind(user.id,d,type,value,String(r.unit||r.units||''),String(r.source||r.sourceName||r.device||'Apple Health'),new Date().toISOString()).run();
          count++;
          if (type==='weight') { await env.DB.prepare('INSERT OR REPLACE INTO weights (d,user_id,kg,at) VALUES (?,?,?,?)').bind(d,user.id,value,new Date().toISOString()).run(); weights++; }
        }
        return json({ok:true,count,weights,detail:`Imported ${count} health records, including ${weights} weight readings`});
      }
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
        if (url.pathname === '/api/food/delete') { await env.DB.prepare('DELETE FROM food WHERE id=?').bind(Number(body.id)).run(); return json({ ok: true }); }
        if (url.pathname === '/api/plan/propose') return json({ ok: true, n: await C.proposeWeek(env, today(env), String(body.reason || '').slice(0, 500)), plan: await C.listPlan(env, today(env)) });
        if (url.pathname === '/api/plan/approve') return json({ ok: true, sent: await C.approve(env, (body.ids || []).map(Number)), plan: await C.listPlan(env, today(env)) });
        if (url.pathname === '/api/plan/remove') { await C.removePlan(env, Number(body.id)); return json({ ok: true, plan: await C.listPlan(env, today(env)) }); }
        if (url.pathname === '/api/chat') {
          const text = String(body.text || '').trim().slice(0, 1000);
          if (!text) return json({ error: 'Ask something' }, 400);
          return json(await C.chat(env, today(env), text));
        }
        if (url.pathname === '/api/instructions') { await C.setConfig(env, 'instructions', String(body.text || '').slice(0, 2000)); return json({ ok: true }); }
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
          await env.DB.prepare('INSERT OR REPLACE INTO weights (d,user_id,kg,at) VALUES (?,?,?,?)').bind(today(env), user.id, kg, new Date().toISOString()).run();
          return json({ ok: true });
        }
        if (url.pathname === '/api/account/profile' && req.method === 'POST') {
          if (!user) return json({ error: 'Sign in to continue' }, 401);
          const body = await req.json().catch(() => ({}));
          const name = String(body.name || '').trim().slice(0, 100);
          if (!name) return json({ error: 'Name is required' }, 400);
          await env.DB.prepare('UPDATE users SET name=? WHERE id=?').bind(name, user.id).run();
          return json({ ok: true, user: { id: user.id, email: user.email, name } });
        }
      }
      return json({ error: 'Not found' }, 404);
    } catch (e) {
      return json({ error: String(e.message || e) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    if (event.cron === '0 4 * * 1') { ctx.waitUntil(C.weeklySummary(env, today(env))); return; }
    const first = !(await env.DB.prepare("SELECT 1 FROM sync WHERE k='intervals'").first());
    ctx.waitUntil((async () => {
      await sync(env, 14).catch(() => {});
      const strava = await env.DB.prepare('SELECT user_id FROM strava_connections').all();
      await Promise.all((strava.results || []).map(r => syncStrava(env, r.user_id, 365).catch(() => {})));
      await C.sessionNotes(env, today(env)).catch(() => {});
    })());
  }
};

async function initializeProfileConfig(env, userId) {
  const seed = await env.DB.prepare("SELECT v FROM config WHERE k='static'").first();
  if (seed) await env.DB.prepare('INSERT OR REPLACE INTO config (k,v) VALUES (?,?)').bind(`u:${userId}:static`, seed.v).run();
}
