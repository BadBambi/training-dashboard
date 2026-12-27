// Build list items 3 to 6: feedback, ease-off rule, power and year data, races that move,
// GPX profiles, pacing notes and travel/rest markers.
import { AI_MODEL, getConfig, setConfig } from './coach.js';
import { drift, paceTable } from './daily.js';

const ICU = 'https://intervals.icu/api/v1';
const icuAuth = env => 'Basic ' + btoa('API_KEY:' + env.INTERVALS_API_KEY);
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

// Race venues for weather come from each race's "venue" in config.json: { place, lat, lon, start }.

// ---------- season: races and phases that move with race dates ----------
// When a race moves, the phase boundary at that race moves with it, and a short recovery
// phase right after it (two weeks or less) moves whole. Neighbouring phases stretch or shrink.
export async function season(env) {
  const cfg = await getConfig(env, 'static', {});
  const moved = await getConfig(env, 'race_dates', {});
  const edits = await getConfig(env, 'race_edits', {}), added = await getConfig(env, 'races_added', []);
  const orig = (cfg.races || []).slice().sort((a, b) => a.date < b.date ? -1 : 1);
  const races = orig.concat(added.map(r => ({ ...r, added: true }))).map(r => ({ ...r, ...(edits[r.name] || {}), date: moved[r.name] || r.date, moved: !!moved[r.name], venue: r.venue || null }))
    .sort((a, b) => a.date < b.date ? -1 : 1);
  let phases = (cfg.season?.phases || []).map(p => ({ ...p }));
  for (const r of orig) {
    if (!moved[r.name]) continue;
    const s = dayDiff(r.date, moved[r.name]);
    for (const p of phases) {
      const endGap = dayDiff(p.to, r.date), startGap = dayDiff(r.date, p.from);
      if (endGap >= 0 && endGap <= 3) { p.to = addDays(p.to, s); p.shifted = s; }
      else if (startGap >= 1 && startGap <= 3) { p.from = addDays(p.from, s); if (dayDiff(p.from, p.to) <= 14 - s) p.to = addDays(p.to, s); p.shifted = s; }
    }
  }
  phases.sort((a, b) => a.from < b.from ? -1 : 1);
  for (let i = 1; i < phases.length; i++) {
    phases[i].from = addDays(phases[i - 1].to, 1);
    if (phases[i].to < phases[i].from) phases[i].to = phases[i].from;
  }
  const end = phases.length ? [cfg.season.to, phases[phases.length - 1].to].sort().pop() : cfg.season?.to;
  return { races, season: { ...cfg.season, phases, to: end } };
}
// Save a race's details and the athlete's reasoning for it; a new name adds a race.
export async function saveRace(env, b) {
  const name = String(b.name || '').trim().slice(0, 80);
  if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) throw new Error('A race needs a name and a date');
  const fields = { priority: ['A', 'B', 'C'].includes(b.priority) ? b.priority : 'C', goal: String(b.goal || '').slice(0, 200), reasoning: String(b.reasoning || '').slice(0, 1500), km: +b.km || null, sport: b.sport === 'Ride' ? 'Ride' : 'MountainBikeRide' };
  const cfg = await getConfig(env, 'static', {});
  if ((cfg.races || []).some(r => r.name === name)) {
    const edits = await getConfig(env, 'race_edits', {}); edits[name] = fields; await setConfig(env, 'race_edits', edits);
    await moveRace(env, name, b.date);
  } else {
    const added = (await getConfig(env, 'races_added', [])).filter(r => r.name !== name);
    added.push({ name, short: String(b.short || name).slice(0, 30), date: b.date, ...fields });
    await setConfig(env, 'races_added', added);
  }
  await env.DB.prepare('DELETE FROM config WHERE k=?').bind('pacing:' + name).run();
}
export async function deleteRace(env, name) {
  await setConfig(env, 'races_added', (await getConfig(env, 'races_added', [])).filter(r => r.name !== name));
}
export async function moveRace(env, name, date) {
  const cfg = await getConfig(env, 'static', {});
  const r = (cfg.races || []).find(x => x.name === name);
  if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Unknown race or bad date');
  const moved = await getConfig(env, 'race_dates', {});
  if (date === r.date) delete moved[name]; else moved[name] = date;
  await setConfig(env, 'race_dates', moved);
}

// ---------- markers (travel, rest) ----------
export const listMarkers = async env => (await env.DB.prepare('SELECT * FROM markers ORDER BY d_from').all()).results;
export async function addMarker(env, b) {
  const kind = b.kind === 'travel' ? 'travel' : 'rest';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.from || '')) throw new Error('Pick a start date');
  const to = /^\d{4}-\d{2}-\d{2}$/.test(b.to || '') && b.to >= b.from ? b.to : b.from;
  await env.DB.prepare('INSERT INTO markers (d_from,d_to,kind,label) VALUES (?,?,?,?)').bind(b.from, to, kind, String(b.label || (kind === 'travel' ? 'Travel' : 'Rest day')).slice(0, 80)).run();
}
export const removeMarker = (env, id) => env.DB.prepare('DELETE FROM markers WHERE id=?').bind(id).run();

// ---------- feedback ----------
export async function feedback(env, b) {
  const id = String(b.id || ''), rpe = b.rpe ? Math.max(1, Math.min(10, Math.round(+b.rpe))) : null, feel = b.feel ? Math.max(1, Math.min(5, Math.round(+b.feel))) : null;
  const note = String(b.note || '').slice(0, 500);
  const a = await env.DB.prepare('SELECT id FROM activities WHERE id=?').bind(id).first();
  if (!a) throw new Error('Unknown session');
  await env.DB.prepare('UPDATE activities SET rpe=COALESCE(?,rpe), feel=COALESCE(?,feel), my_note=? WHERE id=?').bind(rpe, feel, note || null, id).run();
  // RPE and feel also go back to intervals.icu so they stay in one place.
  const put = {}; if (rpe) put.icu_rpe = rpe; if (feel) put.feel = feel;
  if (Object.keys(put).length && env.INTERVALS_API_KEY) {
    const r = await fetch(`${ICU}/activity/${id}`, { method: 'PUT', headers: { authorization: icuAuth(env), 'content-type': 'application/json' }, body: JSON.stringify(put) });
    if (!r.ok) return { ok: true, icu: false };
  }
  await env.DB.prepare('DELETE FROM session_notes WHERE id=?').bind(id).run(); // rewrite the coach note with the feedback
  return { ok: true, icu: true };
}

// ---------- power curve (only once rides carry watts) ----------
export async function syncPower(env) {
  const r = await fetch(`${ICU}/athlete/${env.INTERVALS_ATHLETE_ID}/power-curves.json?curves=1y&type=Ride`, { headers: { authorization: icuAuth(env) } });
  if (!r.ok) return;
  const c = (await r.json()).list?.[0];
  if (!c?.secs?.length) return setConfig(env, 'power', null);
  const want = [5, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600];
  const pts = want.map(t => { const i = c.secs.indexOf(t); return i >= 0 ? { s: t, w: c.watts[i], d: (c.start_date_local || [])[i] || null } : null; }).filter(Boolean);
  await setConfig(env, 'power', { pts, at: new Date().toISOString() });
}

// ---------- ride analysis: heart-rate drift on rides of 75 minutes or more ----------
// A few rides per sync, newest first, so one run stays inside the free plan's request limit.
export async function analyseRides(env, today, limit = 3) {
  const todo = (await env.DB.prepare("SELECT a.id FROM activities a LEFT JOIN analysis n ON n.id=a.id WHERE n.id IS NULL AND a.sport='bike' AND a.min >= 75 AND a.hr IS NOT NULL AND a.d >= ? ORDER BY a.d DESC LIMIT ?").bind(addDays(today, -42), limit).all()).results;
  for (const { id } of todo) {
    const r = await fetch(`${ICU}/activity/${id}/streams.json?types=time,heartrate,distance,altitude`, { headers: { authorization: icuAuth(env) } });
    if (!r.ok) continue;
    const streams = Object.fromEntries((await r.json()).map(s => [s.type, s.data || []]));
    // Rides without enough steady data are saved as null, so they aren't fetched again.
    await env.DB.prepare('INSERT OR REPLACE INTO analysis (id,data,at) VALUES (?,?,?)').bind(id, JSON.stringify(drift(streams)), new Date().toISOString()).run();
  }
}
// Empty until schema.sql has been run after an update, rather than breaking the page.
export async function listAnalysis(env, today) {
  try {
    const rows = (await env.DB.prepare('SELECT a.id, a.d, a.name, a.min, n.data FROM analysis n JOIN activities a ON a.id=n.id WHERE a.d >= ? ORDER BY a.d DESC').bind(addDays(today, -42)).all()).results;
    return rows.map(({ data, ...r }) => ({ ...r, ...(JSON.parse(data) || {}), min: r.min })).filter(r => r.pct !== undefined);
  } catch { return []; }
}

// ---------- pacing table per race ----------
export function pacePlans(races, gpx, rides, zones, today) {
  const out = {};
  for (const r of races.filter(x => x.date >= today && gpx[x.name])) {
    const m = /^(\d+):(\d\d)$/.exec(r.goalTime || '');
    const p = paceTable({ gpx: gpx[r.name], goalMins: m ? +m[1] * 60 + +m[2] : null, rides, zones });
    if (p) out[r.name] = p;
  }
  return out;
}

// ---------- coaching style: a short interview the planner and the AI both follow ----------
export async function saveStyle(env, b) {
  const text = (v, n) => String(v || '').trim().slice(0, n);
  const style = { keys: +b.keys === 1 ? 1 : 2, tone: ['plain', 'explain', 'push'].includes(b.tone) ? b.tone : 'plain', admire: text(b.admire, 300), enjoy: text(b.enjoy, 300), avoid: text(b.avoid, 300) };
  await setConfig(env, 'style', style);
  return style;
}

// ---------- GPX profile per race ----------
export async function saveGpx(env, b) {
  const prof = (b.profile || []).slice(0, 600).map(p => [Math.round(+p[0] * 100) / 100, Math.round(+p[1])]).filter(p => isFinite(p[0]) && isFinite(p[1]));
  if (prof.length < 10) throw new Error('That GPX had no elevation data');
  const climbs = (b.climbs || []).slice(0, 12).map(c => ({ from: +c.from, to: +c.to, gain: Math.round(+c.gain), grade: Math.round(+c.grade * 10) / 10 }));
  await env.DB.prepare('INSERT OR REPLACE INTO race_gpx (race,km,gain,profile,climbs,at) VALUES (?,?,?,?,?,?)').bind(String(b.race).slice(0, 80), +b.km, Math.round(+b.gain), JSON.stringify(prof), JSON.stringify(climbs), new Date().toISOString()).run();
  await env.DB.prepare('DELETE FROM config WHERE k=?').bind('pacing:' + b.race).run();
}
export const listGpx = async env => Object.fromEntries((await env.DB.prepare('SELECT * FROM race_gpx').all()).results.map(g => [g.race, { km: g.km, gain: g.gain, profile: JSON.parse(g.profile), climbs: JSON.parse(g.climbs) }]));

// ---------- pacing advice per race ----------
export async function pacing(env, name, today) {
  const cached = await getConfig(env, 'pacing:' + name);
  if (cached && cached.d === today) return cached.text;
  const { races } = await season(env);
  const r = races.find(x => x.name === name); if (!r) throw new Error('Unknown race');
  const g = (await listGpx(env))[name];
  const cfg = await getConfig(env, 'static', {});
  const w = await env.DB.prepare('SELECT ctl,atl FROM wellness WHERE ctl IS NOT NULL ORDER BY d DESC LIMIT 1').first();
  const rides = (await env.DB.prepare("SELECT sport,min,km,elev FROM activities WHERE sport='bike' AND d >= ?").bind(addDays(today, -180)).all()).results;
  const table = pacePlans([r], g ? { [name]: g } : {}, rides, cfg.zones?.hr || [], today)[name];
  const longest = await env.DB.prepare("SELECT name,min,km,elev,hr FROM activities WHERE sport='bike' ORDER BY min DESC LIMIT 3").all();
  const z = cfg.zones || {};
  const r2 = await env.AI.run(AI_MODEL, { max_tokens: 320, messages: [
    { role: 'system', content: `You are a cycling coach giving race-day pacing advice by heart rate (the athlete has no power meter). Zone tops Z1-Z7 in bpm: ${(z.hr || []).join(', ')} (Z3 tempo, Z4 threshold, LTHR ${z.lthr}). A race longer than 90 minutes is ridden mostly in Z3 with short Z4 on climbs; going into Z5 or above should be brief, only to hold a wheel or crest a climb. Priority C races are hard training days, not all-out efforts; B and A races are goals. For a road race with a fast time goal, staying in a fast bunch matters more than solo efforts: advice should be about holding wheels. Write four short bullet points starting with "- ": start, the hardest section, when to hold back, and the finish, plus one bullet on eating${cfg.nutrition?.avoid ? ' (avoiding ' + cfg.nutrition.avoid + ')' : ''}. Use only the facts given. Talk to the athlete as "you".` },
    { role: 'user', content: `Race: ${r.name} (priority ${r.priority}) on ${r.date}, ${r.km ? r.km + ' km' : 'distance unknown'}${r.goal ? ', goal: ' + r.goal : ''}.${r.reasoning ? ' The athlete says how to treat this race: "' + r.reasoning + '". Follow that.' : ''} ${g ? `Course from GPX: ${g.km} km, ${g.gain} m climbing; climbs: ${g.climbs.map(c => `km ${c.from}-${c.to} +${c.gain} m at ${c.grade}%`).join('; ')}.` : 'No course profile uploaded.'}${table ? ` Pacing table the athlete already sees, so agree with it: ${table.segments.map(s => `km ${s.from}-${s.to} ${s.kind}, Z${s.zone}, ${s.mins} min`).join('; ')}.` : ''}
HR zone tops Z1-Z7: ${(z.hr || []).join(', ')}, LTHR ${z.lthr}, max ${z.maxHr}. Fitness (CTL) ${w?.ctl?.toFixed(1)}. Longest rides: ${longest.results.map(a => `${a.name} ${a.min} min ${a.km} km ${a.elev} m avg HR ${a.hr}`).join('; ')}.` }
  ] });
  const text = String(r2.response || '').trim().slice(0, 1200);
  await setConfig(env, 'pacing:' + name, { d: today, text });
  return text;
}

// ---------- time off: leave and public holidays, saved in the config row in D1 ----------
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
export async function saveLeave(env, b) {
  const from = String(b.from || ''), to = String(b.to || b.from || ''), label = String(b.label || '').trim().slice(0, 80);
  const kind = ['booked', 'holiday', 'family'].includes(b.kind) ? b.kind : 'booked';
  if (!isDate(from) || !isDate(to) || to < from) throw new Error('Pick a start and end date');
  if (!label) throw new Error('Give it a label, such as Family holiday');
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  let pto = 0;
  if (kind === 'booked') { for (let i = 0; i < days; i++) { const w = new Date(Date.parse(from) + i * 864e5).getUTCDay(); if (w && w < 6) pto++; } }
  if (b.pto !== undefined && b.pto !== '') pto = Math.max(0, Math.min(60, Math.round(+b.pto) || 0));
  const cfg = await getConfig(env, 'static', {});
  const leave = (cfg.leave || []).filter(l => !(l.from === from && l.label === label));
  leave.push({ from, to, label, kind, pto, note: String(b.note || '').slice(0, 200) || undefined });
  cfg.leave = leave.sort((a, b) => a.from.localeCompare(b.from));
  await setConfig(env, 'static', cfg);
  return cfg.leave;
}
export async function deleteLeave(env, b) {
  const cfg = await getConfig(env, 'static', {});
  cfg.leave = (cfg.leave || []).filter(l => !(l.from === String(b.from) && l.label === String(b.label)));
  await setConfig(env, 'static', cfg);
  return cfg.leave;
}
