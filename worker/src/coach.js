// Coach features on free Workers AI: planned workouts (approve first, then sent to intervals.icu),
// chat, standing instructions, a note per synced session and a weekly pattern summary.
// No power meter data exists, so workouts use heart-rate zones (intervals.icu "HR" / "LTHR" steps).

import { season, listAnalysis } from './features.js';
import { planReview, reviewLine } from './daily.js';
import { gymDays, strengthLine } from './strength.js';
const ICU = 'https://intervals.icu/api/v1';
export const AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const icuAuth = env => 'Basic ' + btoa('API_KEY:' + env.INTERVALS_API_KEY);
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dow = d => DOW[new Date(d + 'T00:00:00Z').getUTCDay()];

async function ai(env, messages, opts = {}) {
  const r = await env.AI.run(AI_MODEL, { messages, max_tokens: opts.max || 400, ...(opts.schema ? { response_format: { type: 'json_schema', json_schema: opts.schema } } : {}) });
  if (opts.schema) return typeof r.response === 'string' ? JSON.parse(r.response) : r.response;
  // Workers AI hands back already-parsed JSON when the model answers in JSON.
  return (typeof r.response === 'object' && r.response !== null ? JSON.stringify(r.response) : String(r.response || '')).trim();
}

export const getConfig = async (env, k, dflt = null) => { const r = await env.DB.prepare('SELECT v FROM config WHERE k=?').bind(k).first(); return r ? JSON.parse(r.v) : dflt; };
export const setConfig = (env, k, v) => env.DB.prepare('INSERT OR REPLACE INTO config (k,v) VALUES (?,?)').bind(k, JSON.stringify(v)).run();

// One short block of facts every AI call shares, built from D1 only.
// One line about the athlete, from config.athlete.
export function athleteLine(cfg) {
  const a = cfg.athlete || {};
  const bits = [a.sex, a.birthYear ? 'born ' + a.birthYear : '', a.weightKg ? a.weightKg + ' kg' : ''].filter(Boolean).join(', ');
  return `Athlete: ${bits || 'adult'}${a.sports ? ', ' + a.sports : ''}${a.location?.place ? ', based near ' + a.location.place : ''}. ${a.device ? 'Records with ' + a.device + '. ' : ''}${a.powerMeter ? 'Has a power meter, but plans are written by heart rate so they work on any bike.' : 'Heart rate only: there is no power meter, so prescribe by heart rate.'}`;
}
const TONE = { plain: 'short and plain', explain: 'with the reasoning explained', push: 'direct and demanding, but never past a warning sign' };
export const styleLine = s => !s ? '' : `How the athlete wants to be coached: ${TONE[s.tone]}; ${s.keys === 1 ? 'one hard session' : 'two hard sessions'} a week.${s.admire ? ` Coaches or approaches they admire: ${s.admire}.` : ''}${s.enjoy ? ` Sessions they enjoy: ${s.enjoy}.` : ''}${s.avoid ? ` What has not worked for them: ${s.avoid}.` : ''}`;
export async function context(env, today) {
  const cfg = { ...(await getConfig(env, 'static', {})), ...(await season(env)) };
  const marks = (await env.DB.prepare('SELECT * FROM markers WHERE d_to >= ? AND d_from <= ?').bind(today, addDays(today, 21)).all()).results;
  const fb = (await env.DB.prepare('SELECT d,name,rpe,feel,notes,my_note FROM activities WHERE d >= ? AND (rpe IS NOT NULL OR feel IS NOT NULL OR my_note IS NOT NULL OR notes IS NOT NULL) ORDER BY d').bind(addDays(today, -21)).all()).results;
  const instr = await getConfig(env, 'instructions', ''), style = await getConfig(env, 'style', null);
  const drifts = (await listAnalysis(env, today)).slice(0, 4);
  const recent = (await env.DB.prepare('SELECT d,name,min,km,elev,hr,load FROM activities WHERE d >= ? ORDER BY d').bind(addDays(today, -14)).all()).results;
  const w = await env.DB.prepare('SELECT ctl,atl FROM wellness WHERE ctl IS NOT NULL AND d <= ? ORDER BY d DESC LIMIT 1').bind(today).first();
  const phase = (cfg.season?.phases || []).find(p => p.from <= today && p.to >= today);
  const nextPhase = (cfg.season?.phases || []).find(p => p.from > today);
  const races = (cfg.races || []).filter(r => r.date >= today).map(r => `${r.name} ${r.date} (priority ${r.priority}${r.goal ? ', goal: ' + r.goal : ''}${r.km ? ', ' + r.km + ' km' : ''}${r.reasoning ? '; how the athlete wants it treated: "' + r.reasoning + '"' : ''})`);
  const goals = (cfg.memory?.goals || []).map(g => `${g.k}: "${g.q}"`);
  const leave = (cfg.leave || []).filter(l => l.to >= today && l.from <= addDays(today, 21)).map(l => `${l.label} ${l.from} to ${l.to}`);
  const plan = (await env.DB.prepare("SELECT d,name,mins,status FROM plan WHERE d >= ? AND status != 'rejected' ORDER BY d").bind(today).all()).results;
  const done = (await env.DB.prepare('SELECT id,d,sport,name,min,zones FROM activities WHERE d >= ?').bind(addDays(today, -7)).all()).results;
  const review = planReview({
    plan: (await env.DB.prepare("SELECT d,name,sport,mins,text,status FROM plan WHERE d >= ? AND d < ? AND status = 'sent'").bind(addDays(today, -7), today).all()).results,
    acts: done.concat(await gymDays(env, addDays(today, -7), done)), today
  });
  const z = cfg.zones || {};
  return [
    `Today is ${dow(today)} ${today}. ${athleteLine(cfg)}`,
    `Heart-rate zone tops (bpm) Z1-Z7: ${(z.hr || []).join(', ')}. LTHR ${z.lthr}, max HR ${z.maxHr}.`,
    w ? `Fitness (CTL) ${w.ctl.toFixed(1)}, fatigue (ATL) ${w.atl.toFixed(1)}, form ${(w.ctl - w.atl).toFixed(1)}.` : '',
    phase ? `Current training phase: ${phase.name} (${phase.from} to ${phase.to}): ${phase.focus}.` : '',
    nextPhase ? `Next phase: ${nextPhase.name} from ${nextPhase.from}: ${nextPhase.focus}.` : '',
    `Upcoming races: ${races.join('; ') || 'none'}.`,
    goals.length ? `The athlete's goals in their own words: ${goals.join('; ')}.` : '',
    leave.length ? `Leave and holidays soon: ${leave.join('; ')}.` : '',
    marks.length ? `Travel and rest days the athlete marked: ${marks.map(m => `${m.kind} ${m.d_from}${m.d_to !== m.d_from ? ' to ' + m.d_to : ''} (${m.label})`).join('; ')}. No riding on travel days unless they say otherwise; rest days are walks or mobility only.` : '',
    fb.length ? `Athlete feedback on recent sessions (RPE 1-10, feel 1 strong to 5 weak): ${fb.map(f => `${f.d} ${f.name}: ${f.rpe ? 'RPE ' + f.rpe : ''}${f.feel ? ' feel ' + f.feel : ''}${f.my_note ? ' "' + f.my_note + '"' : ''}${f.notes ? ' device note "' + f.notes.slice(0, 200) + '"' : ''}`).join('; ')}. Let this shape the next sessions: high RPE or poor feel on easy days means ease off.` : '',
    `Last 14 days: ${recent.map(a => `${a.d} ${a.name} ${a.min} min ${a.km} km ${a.elev} m avg HR ${a.hr ?? '?'} load ${a.load ?? '?'}`).join('; ') || 'no sessions'}.`,
    reviewLine(review),
    drifts.length ? `Heart-rate drift on long rides (under 5% is steady, over 10% means they faded): ${drifts.map(x => `${x.d} ${x.name} ${x.pct}%`).join('; ')}.` : '',
    await strengthLine(env, today),
    styleLine(style),
    plan.length ? `Planned sessions: ${plan.map(p => `${p.d} ${p.name} ${p.mins} min (${p.status})`).join('; ')}.` : '',
    (cfg.athlete?.notes || []).length ? `Notes from the athlete: ${cfg.athlete.notes.join('; ')}.` : '',
    (cfg.checklist || []).length ? `Daily rules: ${cfg.checklist.join('; ')}.` : '',
    `Coaching rules:\n${await (await import('./planner.js')).playbookText(env)}`,
    instr ? `Standing instructions from the athlete (always follow): ${instr}` : ''
  ].filter(Boolean).join('\n');
}

// ---------- planned workouts ----------
const STEP_RE = /^- (\d+(\.\d+)?)(m|s|h) (Z[1-7] HR|\d{2,3}-\d{2,3}% LTHR|\d{2,3}% LTHR)( .*)?$/;
// Small models put raw line breaks inside JSON strings; escape them so JSON.parse works.
function escapeInStrings(t) {
  let out = '', inStr = false, esc = false;
  for (const ch of t) {
    if (inStr && !esc && ch === '\n') { out += '\\n'; continue; }
    if (inStr && !esc && ch === '\t') { out += ' '; continue; }
    out += ch;
    if (esc) { esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') inStr = !inStr;
  }
  return out;
}
function cleanSteps(text) {
  // Keep only lines intervals.icu understands: headers like "Main set 3x" and "- 10m Z2 HR" steps.
  const out = [];
  let pending = 0;
  const lines = String(text || '').split('\n').map(x => x.trim());
  const hasBlank = lines.some(x => !x);
  for (let l of lines) {
    const rep = l.match(/^-?\s*(?:main set\s*)?(\d+)\s*x$/i);
    if (rep) { if (out.length && out[out.length - 1]) out.push(''); out.push(`Main set ${rep[1]}x`); pending = hasBlank ? 0 : 2; continue; }
    if (pending && STEP_RE.test(l)) { out.push(l); if (--pending === 0) out.push(''); continue; }
    if (!l) { out.push(''); continue; }
    if (STEP_RE.test(l)) out.push(l);
    else if (/^[A-Za-z][A-Za-z ]{0,30}( \d+x)?$/.test(l)) out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const stepMins = text => String(text).split('\n').reduce((s, l, i, arr) => {
  const m = l.match(/^- (\d+(?:\.\d+)?)(m|s|h)/); if (!m) return s;
  // find repeat count of the block this step belongs to
  let rep = 1; for (let j = i; j >= 0; j--) { if (!arr[j].trim()) break; const h = arr[j].match(/ (\d+)x$/); if (h) { rep = +h[1]; break; } }
  return s + rep * (+m[1]) * (m[2] === 'h' ? 60 : m[2] === 's' ? 1 / 60 : 1);
}, 0);

export async function proposeWeek(env, today, reason = '') {
  const { buildWeek, rideMins } = await import('./planner.js');
  const plan = await buildWeek(env, today);
  let sessions = plan.week;
  const instr = await getConfig(env, 'instructions', '');
  const { races } = await season(env);
  const notes = races.filter(r => r.reasoning && r.date >= today && r.date <= addDays(today, 56)).map(r => `${r.name} on ${r.date}: ${r.reasoning}`);
  const standing = [instr ? `Standing instructions: ${instr}` : '', notes.length ? `What the athlete wants from upcoming races: ${notes.join(' | ')}` : ''].filter(Boolean).join('\n');
  reason = [reason, standing].filter(Boolean).join('\n');
  if (reason) {
    // Let the model adapt the rule-built week to the athlete's request, then keep only valid steps.
    const days = sessions.map(x => x.d);
    const out = await ai(env, [
      { role: 'system', content: `You adjust a cycling coach's planned week to the athlete's request. Keep the same JSON shape and the same dates (${days.join(', ')}). Keep the key sessions (tempo, threshold, VO2, over-unders, hill strength, long ride, group ride, races) unless the request makes one impossible; then move it to the nearest free day, never two hard days in a row. Steps use intervals.icu text like "- 15m Z2 HR". Reply with only JSON {"sessions":[{"date","name","sport","mins","why","steps"}]}.` },
      { role: 'user', content: `Request and standing wishes (only change what they require; return the week unchanged otherwise): ${reason}\n\nWeek: ${JSON.stringify(sessions.map(x => ({ date: x.d, name: x.name, sport: x.sport, mins: x.mins, why: x.why, steps: x.steps })))}\n\n${await context(env, today)}` }
    ], { max: 2500 });
    const got = [];
    for (const m of escapeInStrings(String(out)).matchAll(/\{[^{}]*"date"[^{}]*\}/g)) { try { got.push(JSON.parse(m[0])); } catch {} }
    const byDay = Object.fromEntries(got.filter(g => days.includes(g.date)).map(g => [g.date, g]));
    if (Object.keys(byDay).length >= 5) sessions = sessions.map(x => { const g = byDay[x.d]; if (!g) return x; const steps = ['WeightTraining', 'Walk', 'Rest'].includes(g.sport) ? '' : cleanSteps(g.steps); return { d: x.d, name: String(g.name || x.name).slice(0, 80), sport: g.sport || x.sport, mins: Math.round(stepMins(steps)) || +g.mins || 0, why: String(g.why || '').slice(0, 300), steps }; });
  }
  // The model may have added riding. Put the days it grew most back to the rule-built version until the week fits the cap.
  if (plan.cap) {
    const grown = i => (sessions[i].mins || 0) - (plan.week[i].mins || 0);
    const limit = Math.max(plan.cap + plan.raceMins, rideMins(plan.week));
    while (rideMins(sessions) > limit) {
      const i = sessions.map((_, k) => k).sort((a, b) => grown(b) - grown(a))[0];
      if (grown(i) <= 0) break;
      sessions[i] = plan.week[i];
    }
  }
  const now = new Date().toISOString();
  await env.DB.prepare("DELETE FROM plan WHERE status='proposed'").run();
  const rows = sessions.map(x => env.DB.prepare('INSERT INTO plan (d,name,sport,mins,text,why,status,at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(x.d, x.name, x.sport, x.mins || null, x.steps || '', x.why || '', 'proposed', now));
  if (rows.length) await env.DB.batch(rows);
  await setConfig(env, 'plan_brief', plan.brief);
  return rows.length;
}

export async function approve(env, ids) {
  const sent = [];
  for (const id of ids) {
    const p = await env.DB.prepare("SELECT * FROM plan WHERE id=? AND status='proposed'").bind(id).first();
    if (!p) continue;
    if (p.sport === 'Rest') { await env.DB.prepare("UPDATE plan SET status='approved' WHERE id=?").bind(id).run(); continue; }
    // Replace any session already sent for that day, so a reworked week doesn't double up.
    const old = (await env.DB.prepare("SELECT id, icu_id FROM plan WHERE d=? AND status='sent'").bind(p.d).all()).results;
    for (const o of old) { await removeFromIcu(env, o.icu_id); await env.DB.prepare("UPDATE plan SET status='replaced' WHERE id=?").bind(o.id).run(); }
    const body = { category: 'WORKOUT', start_date_local: p.d + 'T00:00:00', type: p.sport, name: p.name, description: (p.why ? p.why + '\n\n' : '') + (p.text || ''), external_id: 'training2027-' + p.id };
    const r = await fetch(`${ICU}/athlete/${env.INTERVALS_ATHLETE_ID}/events`, { method: 'POST', headers: { authorization: icuAuth(env), 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`intervals.icu refused ${p.name} (${r.status})`);
    const ev = await r.json();
    await env.DB.prepare("UPDATE plan SET status='sent', icu_id=? WHERE id=?").bind(String(ev.id), id).run();
    sent.push(p.name);
  }
  return sent;
}
async function removeFromIcu(env, icuId) {
  if (!icuId) return;
  await fetch(`${ICU}/athlete/${env.INTERVALS_ATHLETE_ID}/events/${icuId}`, { method: 'DELETE', headers: { authorization: icuAuth(env) } });
}
export async function removePlan(env, id) {
  const p = await env.DB.prepare('SELECT * FROM plan WHERE id=?').bind(id).first();
  if (!p) return;
  if (p.status === 'sent') await removeFromIcu(env, p.icu_id);
  await env.DB.prepare("UPDATE plan SET status='rejected' WHERE id=?").bind(id).run();
}
export const listPlan = async (env, today) => (await env.DB.prepare("SELECT id,d,name,sport,mins,text,why,status FROM plan WHERE d >= ? AND status IN ('proposed','sent','approved') ORDER BY d, status").bind(addDays(today, -1)).all()).results;

// ---------- chat ----------
export async function chat(env, today, text) {
  const ctx = await context(env, today);
  const hist = (await env.DB.prepare('SELECT role,text FROM chat ORDER BY id DESC LIMIT 10').all()).results.reverse();
  const schema = { type: 'object', properties: { reply: { type: 'string' }, change_plan: { type: 'boolean' }, change_request: { type: 'string' } }, required: ['reply', 'change_plan'] };
  const out = await ai(env, [
    { role: 'system', content: `You are the athlete's cycling coach, talking to them directly as "you". Reply in two to four plain sentences that give a reason, using only the facts given; say when data is missing (say so if sleep, HRV or power data is missing). No medical diagnosis. If the athlete wants the coming week's plan changed (missed a session, ill, travelling, wants more or less), set change_plan true, put their request in change_request, and in reply say briefly how you would change the week and that they can tap the button to see the new proposal; the plan is only changed after they approve it. Never mention these field names in the reply.\n\n${ctx}` },
    ...hist.map(h => ({ role: h.role, content: h.text })),
    { role: 'user', content: text }
  ], { schema, max: 500 });
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO chat (at,role,text) VALUES (?,?,?)').bind(now, 'user', text),
    env.DB.prepare('INSERT INTO chat (at,role,text) VALUES (?,?,?)').bind(now, 'assistant', String(out.reply || '').slice(0, 2000))
  ]);
  return { reply: out.reply, change_plan: !!out.change_plan, change_request: out.change_request || text };
}
export const chatHistory = async env => (await env.DB.prepare('SELECT id,at,role,text FROM chat ORDER BY id DESC LIMIT 30').all()).results.reverse();

// ---------- notes per session and weekly patterns ----------
export async function sessionNotes(env, today, limit = 3) {
  const todo = (await env.DB.prepare('SELECT a.* FROM activities a LEFT JOIN session_notes n ON n.id=a.id WHERE n.id IS NULL AND a.d >= ? ORDER BY a.d DESC LIMIT ?').bind(addDays(today, -7), limit).all()).results;
  for (const a of todo) {
    const around = (await env.DB.prepare('SELECT d,name,min,km,hr,load FROM activities WHERE d BETWEEN ? AND ? AND id != ? ORDER BY d').bind(addDays(a.d, -7), a.d, a.id).all()).results;
    const planned = await env.DB.prepare("SELECT name,mins,text FROM plan WHERE d=? AND status='sent'").bind(a.d).first();
    const text = await ai(env, [
      { role: 'system', content: 'You are a cycling coach talking to the athlete as "you". In two short sentences, say what this session did for the athlete given the week around it, and how it compared to the plan if there was one. Use only the numbers given. Heart rate only, no power.' },
      { role: 'user', content: `Session: ${a.d} ${a.name}, ${a.min} min, ${a.km} km, ${a.elev} m climbing, avg HR ${a.hr ?? '?'}, load ${a.load ?? '?'}.${a.rpe ? ' Athlete RPE ' + a.rpe + '/10.' : ''}${a.feel ? ' Feel ' + a.feel + ' (1 strong, 5 weak).' : ''}${a.my_note ? ' Athlete said: "' + a.my_note + '".' : ''}${a.notes ? ' Device note: "' + a.notes.slice(0, 200) + '".' : ''} HR zone seconds Z1-Z7: ${a.zones || 'unknown'}. LTHR 161.\nWeek before: ${around.map(x => `${x.d} ${x.name} ${x.min} min load ${x.load ?? '?'}`).join('; ') || 'nothing'}.\n${planned ? `Planned: ${planned.name} ${planned.mins} min: ${planned.text}` : 'Nothing was planned.'}` }
    ], { max: 140 });
    if (text) await env.DB.prepare('INSERT OR REPLACE INTO session_notes (id,text,at) VALUES (?,?,?)').bind(a.id, text.slice(0, 500), new Date().toISOString()).run();
  }
  return todo.length;
}
export async function weeklySummary(env, today) {
  const wk = addDays(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7)); // Monday
  const weeks = (await env.DB.prepare(`SELECT strftime('%Y-%W', d) w, MIN(d) d, COUNT(*) n, SUM(min) min, SUM(km) km, SUM(elev) elev, SUM(load) load, ROUND(AVG(hr)) hr FROM activities WHERE d >= ? AND d < ? GROUP BY w ORDER BY w`).bind(addDays(wk, -84), wk).all()).results;
  const text = await ai(env, [
    { role: 'system', content: 'You are a cycling coach. Look at 12 weeks of training and write to the athlete as "you" in three short bullet points on patterns: consistency, how load is trending, and one habit to keep or change. Each bullet one sentence, starting with "- ". Use only the numbers given.' },
    { role: 'user', content: (await context(env, today)) + '\nWeekly totals (week starting, sessions, minutes, km, metres, load, avg HR):\n' + weeks.map(w => `${w.d}: ${w.n}, ${w.min}, ${Math.round(w.km)}, ${w.elev}, ${w.load}, ${w.hr}`).join('\n') }
  ], { max: 260 });
  if (text) await env.DB.prepare('INSERT OR REPLACE INTO weekly (wk,text,at) VALUES (?,?,?)').bind(wk, text.slice(0, 1200), new Date().toISOString()).run();
  return text;
}
