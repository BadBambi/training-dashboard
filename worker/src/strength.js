// Strength: today's routine, a log for every set, and what to lift next time.
// Rules only, no AI. Weights are in kilograms. Built to support riding, so legs and trunk come first.
import { getConfig, setConfig } from './coach.js';

const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

// step: how much weight to add at a time. body: done with bodyweight, so reps go up instead. secs: a timed hold.
export const LIFTS = {
  squat: { name: 'Back squat', step: 5, swap: 'legpress', for: 'Pushing power for climbs and long days.', how: ['Bar on your upper back, hands just outside your shoulders.', 'Feet about shoulder width, toes turned out a little.', 'Brace, then sit down between your heels.', 'Go as deep as you can with a flat back.', 'Push the floor away, knees in line with your toes.'] },
  legpress: { name: 'Leg press', step: 10, swap: 'squat', for: 'Pushing power, with less load on your back.', how: ['Feet mid-plate, shoulder width apart.', 'Lower until your knees reach about 90 degrees.', 'Keep your lower back on the pad.', 'Push through mid-foot and stop just short of locking your knees.'] },
  rdl: { name: 'Romanian deadlift', step: 5, swap: 'hipthrust', for: 'Hamstrings and lower back, which tire late in long rides.', how: ['Stand tall with the bar against your thighs.', 'Soften your knees, then push your hips back.', 'Slide the bar down your legs, back flat.', 'Stop when your hamstrings are tight, about mid-shin.', 'Squeeze your glutes to stand up.'] },
  hipthrust: { name: 'Hip thrust', step: 5, swap: 'rdl', for: 'Glutes, with little strain on your lower back.', how: ['Upper back on a bench, bar over your hips on a pad.', 'Feet flat, shins upright at the top.', 'Drive your hips up until your body is level.', 'Pause for a second, then lower slowly.'] },
  lunge: { name: 'Walking lunge', step: 2.5, swap: 'stepup', each: true, for: 'One leg at a time, which evens out left and right.', how: ['Hold dumbbells at your sides.', 'Take a long step and lower your back knee towards the floor.', 'Keep your front heel down.', 'Drive up into the next step.'] },
  stepup: { name: 'Step-up', step: 2.5, swap: 'lunge', each: true, for: 'Single-leg strength, close to a pedal stroke.', how: ['Use a box about knee height.', 'Put your whole foot on the box.', 'Stand up with the top leg only.', 'Lower slowly, over about two seconds.'] },
  row: { name: 'Bent-over row', step: 2.5, swap: 'cablerow', for: 'Upper back, for holding your position on the bike.', how: ['Hinge at the hips with a flat back.', 'Let your arms hang straight.', 'Pull to your lower ribs.', 'Lower under control.'] },
  cablerow: { name: 'Seated cable row', step: 2.5, swap: 'row', for: 'Upper back, without loading your lower back.', how: ['Sit tall with soft knees.', 'Pull the handle to your stomach.', 'Squeeze your shoulder blades together.', 'Let your arms straighten slowly.'] },
  pushup: { name: 'Push-up', step: 0, swap: 'bench', body: true, for: 'Chest and arms, for control on rough ground.', how: ['Hands a little wider than your shoulders.', 'Body in one straight line.', 'Lower your chest to just above the floor.', 'Push back up. Raise your hands on a bench to make it easier.'] },
  bench: { name: 'Dumbbell bench press', step: 2.5, swap: 'pushup', for: 'Chest and arms, for control on rough ground.', how: ['Lie flat with your feet on the floor.', 'Lower the dumbbells beside your chest.', 'Keep your elbows at about 45 degrees.', 'Press up until your arms are straight.'] },
  plank: { name: 'Plank', step: 0, body: true, secs: true, for: 'A steady trunk, so power goes into the pedals.', how: ['Elbows under your shoulders.', 'Squeeze your glutes and pull your ribs down.', 'Keep one straight line from head to heels.', 'Stop when your hips start to sag.'] }
};
const ROUTINE = ['squat', 'rdl', 'lunge', 'row', 'pushup', 'plank'];

// Sets and reps by training phase: build in winter, hold on to it when the riding gets hard.
const SCHEMES = {
  build: { sets: 3, reps: [8, 10], rest: 120, label: 'Building: three sets of 8 to 10' },
  heavy: { sets: 3, reps: [5, 6], rest: 180, label: 'Heavier: three sets of 5 to 6' },
  hold: { sets: 2, reps: [5, 6], rest: 180, label: 'Holding: two short sets while the riding is hard' },
  light: { sets: 2, reps: [8, 10], rest: 90, label: 'Light week: two easy sets, no new weights' }
};
const PHASE_SCHEME = { base: 'build', stageBase: 'build', build: 'heavy', speed: 'hold', stageBuild: 'hold', peak: 'hold', camp: 'light', recover: 'light' };
export function schemeFor(phase, today, races = []) {
  const race = races.find(r => r.priority !== 'C' && r.date >= today && dayDiff(today, r.date) <= 10);
  return race ? 'light' : PHASE_SCHEME[phase?.type] || 'build';
}

// What to lift this time, from the last time. Reps go up first, then weight.
export function nextSet(lift, scheme, last, today) {
  const L = LIFTS[lift], [lo, hi] = L.secs ? [30, 60] : scheme.reps;
  if (!last?.sets?.length) return { kg: null, reps: lo, why: L.body ? `First time. Aim for ${lo}${L.secs ? ' seconds' : ''} and stop with a little left.` : `First time. Pick a weight you could lift ${lo + 3} times, and do ${lo}.` };
  const top = Math.max(...last.sets.map(s => s.kg || 0)), work = last.sets.filter(s => (s.kg || 0) === top);
  const low = Math.min(...work.map(s => s.reps)), hard = work.some(s => s.rpe >= 9), gap = dayDiff(last.d, today);
  const round = kg => Math.max(0, Math.round(kg / 2.5) * 2.5);
  if (L.body) {
    if (scheme === SCHEMES.light || gap > 21) return { kg: 0, reps: Math.max(1, Math.min(low, hi)), why: 'Same as last time, nice and easy.' };
    const more = L.secs ? 5 : 1;
    return hard ? { kg: 0, reps: low, why: 'Last time was very hard. Repeat it.' } : { kg: 0, reps: low + more, why: `${more} more ${L.secs ? 'seconds' : 'rep'} than last time.` };
  }
  if (gap > 21) return { kg: round(top * 0.9), reps: lo, why: `${gap} days since the last one, so about 10% lighter.` };
  if (scheme === SCHEMES.light) return { kg: round(top * 0.8), reps: lo, why: 'Light week: about 20% under last time.' };
  if (low < lo && scheme.reps[0] > low + 2) return { kg: round(top * 0.9), reps: lo, why: `More reps than last time, so a little lighter.` };
  if (low < lo) return { kg: top, reps: lo, why: `You got ${low} last time. Same weight, aim for ${lo}.` };
  if (hard) return { kg: top, reps: Math.min(low, hi), why: 'Last time was very hard. Repeat it before adding more.' };
  if (low >= hi && last.sets.length >= Math.min(2, scheme.sets)) return { kg: top + L.step, reps: lo, why: `You got ${low} on every set. Add ${L.step} kg.` };
  return { kg: top, reps: Math.min(hi, low + 1), why: 'Same weight, one more rep.' };
}
// Estimated one-rep max (Epley). Only used to compare your own sets with each other.
export const e1rm = s => Math.round(s.kg * (1 + s.reps / 30) * 10) / 10;

const monday = d => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
export function strengthView({ rows = [], swaps = {}, notes = {}, phase, races = [], plan = [], today }) {
  const key = schemeFor(phase, today, races), scheme = SCHEMES[key];
  const byLift = {};
  for (const r of rows) ((byLift[r.lift] ??= {})[r.d] ??= []).push(r);
  const routine = ROUTINE.map(k => (swaps[k] && LIFTS[swaps[k]] ? swaps[k] : k)).map(id => {
    const L = LIFTS[id], days = Object.keys(byLift[id] || {}).filter(d => d < today).sort(), d = days[days.length - 1];
    const last = d ? { d, sets: byLift[id][d].sort((a, b) => a.n - b.n).map(({ kg, reps, rpe }) => ({ kg, reps, rpe })) } : null;
    const target = nextSet(id, scheme, last, today);
    return { id, name: L.name, for: L.for, how: L.how, each: !!L.each, body: !!L.body, secs: !!L.secs, swap: L.swap ? { id: L.swap, name: LIFTS[L.swap].name } : null, sets: scheme.sets, rest: L.secs || L.body ? 60 : scheme.rest, target, last, note: notes[id] || '',
      done: ((byLift[id] || {})[today] || []).map(({ n, kg, reps, rpe }) => ({ n, kg, reps, rpe })) };
  });
  const best = s => s.reduce((m, x) => (LIFTS[x.lift]?.body ? x.reps > m.v : e1rm(x) > m.v) ? { v: LIFTS[x.lift]?.body ? x.reps : e1rm(x), kg: x.kg, reps: x.reps } : m, { v: 0 });
  const progress = Object.entries(byLift).filter(([id]) => LIFTS[id]).map(([id, days]) => ({ id, name: LIFTS[id].name, body: !!LIFTS[id].body, secs: !!LIFTS[id].secs, pts: Object.keys(days).sort().map(d => ({ d, ...best(days[d]) })) }));
  const gym = new Set(rows.map(r => r.d)), wk = monday(today);
  let streak = 0;
  for (let w = [...gym].some(d => d >= wk) ? wk : addDays(wk, -7); [...gym].some(d => d >= w && d <= addDays(w, 6)); w = addDays(w, -7)) streak++;
  const next = plan.filter(p => p.sport === 'WeightTraining' && p.status !== 'proposed' && p.d >= today).sort((a, b) => a.d < b.d ? -1 : 1)[0];
  return { scheme: key, label: scheme.label, routine, progress, streak, week: [...gym].filter(d => d >= wk).length, planned: next?.d || null, volume: rows.filter(r => r.d === today).reduce((s, r) => s + (r.kg || 0) * r.reps, 0) };
}

// ---------- database ----------
const rowsSince = async (env, d) => { try { return (await env.DB.prepare('SELECT d,lift,n,kg,reps,rpe,at FROM lifts WHERE d >= ? ORDER BY d,lift,n').bind(d).all()).results; } catch { return []; } }; // empty until schema.sql is re-run
export async function loadStrength(env, { today, phase, races, plan }) {
  return strengthView({ rows: await rowsSince(env, addDays(today, -365)), swaps: await getConfig(env, 'lift_swaps', {}), notes: await getConfig(env, 'lift_notes', {}), phase, races, plan, today });
}
const known = id => { if (!LIFTS[id]) throw new Error('Unknown lift'); return id; };
export async function saveSet(env, today, b) {
  const lift = known(String(b.lift)), n = Math.round(+b.n), reps = Math.round(+b.reps), kg = b.kg === '' || b.kg == null ? 0 : Math.round(+b.kg * 100) / 100;
  if (!(n >= 1 && n <= 12)) throw new Error('Too many sets');
  if (!(reps >= 1 && reps <= 600)) throw new Error(LIFTS[lift].secs ? 'Enter the seconds you held' : 'Enter the reps you did');
  if (!(kg >= 0 && kg <= 600) || (!kg && !LIFTS[lift].body)) throw new Error('Enter the weight in kg');
  const rpe = b.rpe ? Math.max(1, Math.min(10, Math.round(+b.rpe))) : null;
  await env.DB.prepare('INSERT OR REPLACE INTO lifts (d,lift,n,kg,reps,rpe,at) VALUES (?,?,?,?,?,?,?)').bind(today, lift, n, kg, reps, rpe, new Date().toISOString()).run();
}
export const deleteSet = (env, today, b) => env.DB.prepare('DELETE FROM lifts WHERE d=? AND lift=? AND n=?').bind(today, known(String(b.lift)), +b.n).run();
export async function saveLiftNote(env, b) {
  const notes = await getConfig(env, 'lift_notes', {});
  notes[known(String(b.lift))] = String(b.note || '').trim().slice(0, 200);
  await setConfig(env, 'lift_notes', notes);
}
export async function swapLift(env, b) {
  const id = known(String(b.lift)), to = LIFTS[id].swap, swaps = await getConfig(env, 'lift_swaps', {});
  if (!to) throw new Error('No swap for this one');
  if (ROUTINE.includes(id)) swaps[id] = to; else delete swaps[to];
  await setConfig(env, 'lift_swaps', swaps);
}
// Logged gym days as sessions, so planned against done counts them even with no watch recording.
export async function gymDays(env, from, acts = []) {
  const days = {};
  for (const r of await rowsSince(env, from)) days[r.d] = (days[r.d] || 0) + 1;
  return Object.entries(days).filter(([d]) => !acts.some(a => a.d === d && ['strength', 'workout'].includes(a.sport))).map(([d, n]) => ({ id: 'gym-' + d, d, sport: 'strength', name: 'Gym log', min: n * 4, zones: null }));
}
export async function strengthLine(env, today) {
  const rows = await rowsSince(env, addDays(today, -14)), notes = await getConfig(env, 'lift_notes', {});
  const top = {};
  for (const r of rows) { const k = r.d + r.lift; if (LIFTS[r.lift] && (!top[k] || r.kg > top[k].kg)) top[k] = r; }
  const said = Object.entries(notes).filter(([id, v]) => v && LIFTS[id]).map(([id, v]) => `${LIFTS[id].name}: "${v}"`);
  return [Object.keys(top).length ? `Gym in the last 14 days, best set per lift: ${Object.values(top).map(r => `${r.d} ${LIFTS[r.lift].name} ${r.kg ? r.kg + ' kg x ' : ''}${r.reps}${LIFTS[r.lift].secs ? ' s' : ''}`).join('; ')}.` : '', said.length ? `The athlete's notes on lifts: ${said.join('; ')}.` : ''].filter(Boolean).join(' ');
}
