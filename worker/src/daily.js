// The daily coach's rules: a readiness call each morning, planned against done,
// and the cap on how much riding the next week may hold.
// Everything here is plain arithmetic on your own data, so each answer can show its working.

const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const zonesOf = a => typeof a.zones === 'string' ? JSON.parse(a.zones) : a.zones || [];

// Minutes per heart-rate zone in a planned workout's steps, counting repeats: { 1: 25, 3: 36 }.
export function plannedZones(text) {
  const out = {};
  let rep = 1;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) { rep = 1; continue; }
    const head = line.match(/ (\d+)x$/);
    if (head) { rep = +head[1]; continue; }
    const m = line.match(/^- (\d+(?:\.\d+)?)(m|s|h) Z([1-7]) HR/);
    if (m) out[m[3]] = (out[m[3]] || 0) + rep * +m[1] * (m[2] === 'h' ? 60 : m[2] === 's' ? 1 / 60 : 1);
  }
  return out;
}
const minsFrom = (zones, from) => Object.entries(zones).reduce((s, [z, m]) => s + (+z >= from ? m : 0), 0);
export const isHardPlan = p => minsFrom(plannedZones(p?.text), 3) >= 10;

// A day was hard if it held 20 minutes or more above Z3, an effort of 8 or more out of 10,
// or clearly more load than your usual training day.
function hardDay(acts, usualLoad) {
  const above = acts.reduce((s, a) => s + zonesOf(a).slice(3).reduce((t, v) => t + (v || 0), 0), 0) / 60;
  const load = acts.reduce((s, a) => s + (a.load || 0), 0);
  return above >= 20 || acts.some(a => a.rpe >= 8) || (load >= 60 && load >= 1.5 * usualLoad);
}

// ---------- readiness ----------
// Uses training up to yesterday, so the call doesn't change once you've ridden today.
// Each warning sign scores 1 or 2. None: train as planned. 1 or 2: go easy. 3 or more: rest.
export function readiness({ acts = [], wellness = [], plan = [], markers = [], races = [], today }) {
  const past = acts.filter(a => a.d < today);
  const since = n => past.filter(a => a.d >= addDays(today, -n));
  const load = n => since(n).reduce((s, a) => s + (a.load || 0), 0);
  const load7 = load(7), load28 = load(28), usual = load28 / 28;
  const ratio = load28 ? Math.round(load7 / 7 / usual * 100) / 100 : null;
  const planned = plan.find(p => p.d === today && p.status !== 'proposed' && p.status !== 'rejected');
  const race = races.find(r => r.date === today);
  const mark = markers.find(m => m.d_from <= today && m.d_to >= today);
  const signs = [], used = [], missing = [];
  const sign = (score, text) => signs.push({ score, text });

  // Training load: the last 7 days against your own last 28. A ratio needs a base to mean anything.
  const spread = new Set(since(28).map(a => a.d)).size;
  if (load28 && spread >= 6) {
    used.push(`load ${ratio}× your 28-day average`);
    if (ratio >= 1.5) sign(2, `Your last 7 days carried ${ratio}× your 28-day average load. Above 1.5 is a sharp jump.`);
    else if (ratio > 1.3) sign(1, `Your last 7 days carried ${ratio}× your 28-day average load. Above 1.3 is building fast.`);
  } else missing.push('enough recent rides for a load trend');

  // Stacked hard days, counting back from yesterday.
  const trained = new Set(since(28).map(a => a.d)).size;
  let stacked = 0;
  while (stacked < 7) {
    const day = past.filter(a => a.d === addDays(today, -1 - stacked));
    if (!day.length || !hardDay(day, trained ? load28 / trained : 0)) break;
    stacked++;
  }
  if (stacked >= 2) sign(stacked >= 3 ? 2 : 1, `${stacked} hard days in a row, up to yesterday.`);

  // How yesterday felt.
  const felt = past.filter(a => a.d === addDays(today, -1) && a.feel >= 4)[0];
  if (felt) sign(1, `You said ${felt.name} yesterday felt ${felt.feel >= 5 ? 'weak' : 'poor'}.`);

  // Resting heart rate, HRV and sleep: only fresh readings count, against your own baseline.
  const series = k => {
    const all = wellness.filter(w => w[k] && w.d <= today);
    const last = all[all.length - 1];
    const base = all.slice(0, -1).filter(w => w.d >= addDays(today, -29));
    return { v: last && last.d >= addDays(today, -1) ? last[k] : null, base: base.length >= 14 ? mean(base.map(w => w[k])) : null };
  };
  const rhr = series('rhr'), hrv = series('hrv'), sleep = series('sleep_s');
  if (rhr.v && rhr.base) {
    used.push('resting heart rate');
    const up = Math.round(rhr.v - rhr.base);
    if (up >= 5) sign(up >= 8 ? 2 : 1, `Resting heart rate is ${rhr.v}, ${up} above your 4-week average.`);
  } else missing.push('resting heart rate');
  if (hrv.v && hrv.base) {
    used.push('HRV');
    const down = Math.round((1 - hrv.v / hrv.base) * 100);
    if (down >= 12) sign(down >= 25 ? 2 : 1, `HRV is ${Math.round(hrv.v)}, ${down}% under your 4-week average.`);
  } else missing.push('HRV');
  if (sleep.v) {
    used.push('sleep');
    if (sleep.v < 6 * 3600) sign(sleep.v < 4.5 * 3600 ? 2 : 1, `You slept ${Math.floor(sleep.v / 3600)}h ${String(Math.floor(sleep.v % 3600 / 60)).padStart(2, '0')}.`);
  } else missing.push('sleep');

  const score = signs.reduce((s, x) => s + x.score, 0);
  const session = planned && planned.sport !== 'Rest' ? `${planned.name}${planned.mins ? `, ${planned.mins} min` : ''}` : '';
  const why = signs.map(s => s.text);
  const base = { ratio, stacked, why, used, missing, score };
  const seen = used.length ? `Judged on ${used.join(', ')}.` : 'There is very little to judge on yet.';

  if (race) return { ...base, call: 'race', title: 'Race day', text: why.length ? `${race.name} today. Start conservatively, because there are warning signs.` : `${race.name} today. Nothing in your numbers says hold back.`, seen };
  if (mark) return { ...base, call: 'rest', title: mark.kind === 'travel' ? 'Travel day' : 'Rest day', text: `You marked today: ${mark.label}. Walk or stretch if you feel like it.`, seen };
  if (score >= 3) return { ...base, call: 'rest', title: 'Rest today', text: session ? `Skip ${session}. A walk or some stretching is plenty.` : 'A walk or some stretching is plenty.', seen };
  if (score >= 1) return { ...base, call: 'easy', title: 'Go easy', text: isHardPlan(planned) ? `Swap ${session} for 45 minutes in Z1 to Z2, and do the hard session on another day.` : session ? `${session} is fine if it stays in Z1 to Z2.` : 'Keep anything you do in Z1 to Z2.', seen };
  if (!used.length) return { ...base, call: 'easy', title: 'Start easy', text: 'There are too few recent rides to judge a hard day, so ride easy and build from there.', seen };
  if (planned && planned.sport === 'Rest') return { ...base, call: 'rest', title: 'Rest day', text: 'Your plan has rest today, and nothing says otherwise.', seen };
  if (session && !isHardPlan(planned)) return { ...base, call: 'easy', title: 'Train as planned', text: `${session}. It's an easy day, so keep it easy.`, seen };
  return { ...base, call: 'hard', title: 'Good to go hard', text: session ? `${session}, as planned.` : 'Nothing is planned today, so a hard session is an option.', seen };
}

// ---------- planned against done ----------
const FAMILY = { Ride: 'bike', VirtualRide: 'bike', MountainBikeRide: 'bike', GravelRide: 'bike', WeightTraining: 'strength', Walk: 'walk' };
// Some watches record gym work as a plain "workout", and any exercise covers a planned walk.
const matches = (family, a) => a.sport === family || (family === 'strength' && a.sport === 'workout') || family === 'walk';

export function planReview({ plan = [], acts = [], today, days = 7 }) {
  const from = addDays(today, -days);
  const window = acts.filter(a => a.d >= from && a.d < today);
  const taken = new Set();
  const sessions = plan.filter(p => p.d >= from && p.d < today && p.status === 'sent' && p.sport !== 'Rest').sort((a, b) => a.d < b.d ? -1 : 1);
  const free = (d, test) => window.filter(a => a.d === d && !taken.has(a.id) && test(a)).sort((a, b) => b.min - a.min)[0];
  const rows = sessions.map(p => ({ p, a: free(p.d, a => matches(FAMILY[p.sport] || 'bike', a)) }));
  rows.forEach(r => r.a && taken.add(r.a.id));
  // Not done on the day: look a day either side before calling it missed.
  for (const r of rows) if (!r.a) {
    const strict = a => a.sport === (FAMILY[r.p.sport] || 'bike');
    r.a = free(addDays(r.p.d, 1), strict) || free(addDays(r.p.d, -1), strict);
    if (r.a) { r.moved = true; taken.add(r.a.id); }
  }
  for (const r of rows) if (!r.a) { r.a = free(r.p.d, () => true); if (r.a) { r.swapped = true; taken.add(r.a.id); } }

  const items = rows.map(({ p, a, moved, swapped }) => {
    const item = { d: p.d, name: p.name, planned: p.mins || 0, done: a ? a.min : 0, key: isHardPlan(p) };
    if (!a) return { ...item, status: 'missed', note: 'Nothing recorded' };
    if (swapped) return { ...item, status: 'swapped', note: `Did ${a.name} instead` };
    const wantHard = minsFrom(plannedZones(p.text), 3), zones = zonesOf(a);
    const gotHard = zones.slice(2).reduce((s, v) => s + (v || 0), 0) / 60;
    const notes = [];
    if (moved) notes.push(`done on ${a.d}`);
    if (wantHard >= 10 && zones.length && gotHard < wantHard / 2) notes.push(`${Math.round(gotHard)} of ${Math.round(wantHard)} min at Z3 or above`);
    const short = p.mins && a.min < p.mins * 0.8;
    return { ...item, status: short ? 'shortened' : 'hit', note: notes.join(', ') };
  });
  const count = s => items.filter(i => i.status === s).length;
  const hit = count('hit'), total = items.length;
  return { from, to: addDays(today, -1), items, total, hit, shortened: count('shortened'), swapped: count('swapped'), missed: count('missed'), rate: total ? Math.round(hit / total * 100) / 100 : null };
}
export const reviewLine = r => !r.total ? '' : `Planned against done, ${r.from} to ${r.to}: ${r.hit} of ${r.total} sessions done as planned${r.shortened ? `, ${r.shortened} shortened` : ''}${r.swapped ? `, ${r.swapped} swapped` : ''}${r.missed ? `, ${r.missed} missed` : ''}.`;

// ---------- the volume cap ----------
// No more than 10% above last week's riding. After a light week (taper, illness, travel) the
// four-week average stands in, so one quiet week doesn't shrink the plan. Never under 2½ hours.
export function volumeCap(acts, today) {
  const ride = n => acts.filter(a => a.sport === 'bike' && a.d > addDays(today, -n) && a.d <= today).reduce((s, a) => s + (a.min || 0), 0);
  const last = ride(7), avg = Math.round(ride(28) / 4);
  const from = last >= avg ? 'last week' : 'your four-week average';
  const basis = Math.max(last, avg);
  return { last, avg, basis, from, cap: Math.max(150, Math.round(basis * 1.1)) };
}

// ---------- terrain ----------
// How much longer a kilometre takes at a given grade, against flat road. A rough fit for a fit amateur:
// 3% up takes about twice as long, 8% about three and a half times, and descents save at most half.
export const slope = grade => grade >= 0 ? 1 + 0.3 * grade : Math.max(0.5, 1 + 0.1 * grade);

// ---------- heart-rate drift on a long ride ----------
// Compares speed per heartbeat in the first and second half, with climbs evened out and the
// first 10 minutes left out. Wind, heat and stops still show up in it, so it's a guide.
export function drift({ time = [], heartrate = [], distance = [], altitude = [] }) {
  const steps = [];
  let a = 0;
  // Blocks of about 30 seconds, because grade from one second to the next is mostly noise.
  for (let i = 1; i < time.length; i++) {
    if (time[i] - time[a] < 30) continue;
    const s = time[i] - time[a], m = distance[i] - distance[a];
    const hr = heartrate.slice(a, i).filter(Boolean);
    const grade = m > 0 ? Math.max(-15, Math.min(15, ((altitude[i] ?? 0) - (altitude[a] ?? 0)) / m * 100)) : 0;
    if (time[a] - time[0] >= 600 && s <= 60 && m / s > 1.5 && hr.length) steps.push({ s, m: m * slope(grade), hr: mean(hr) });
    a = i;
  }
  const total = steps.reduce((t, x) => t + x.s, 0);
  if (total < 3000) return null;
  let run = 0; const halves = [[], []];
  for (const x of steps) { halves[run < total / 2 ? 0 : 1].push(x); run += x.s; }
  const perBeat = h => h.reduce((t, x) => t + x.m, 0) / h.reduce((t, x) => t + x.hr * x.s / 60, 0);
  const hrOf = h => Math.round(h.reduce((t, x) => t + x.hr * x.s, 0) / h.reduce((t, x) => t + x.s, 0));
  const pct = Math.round((1 - perBeat(halves[1]) / perBeat(halves[0])) * 1000) / 10;
  return { pct, hr: halves.map(hrOf), mins: Math.round(total / 60), verdict: pct < 5 ? 'Steady' : pct <= 10 ? 'Some drift' : 'Faded' };
}

// ---------- race pacing by segment ----------
// Shares the finish time out over the course by how slow each part is, and gives each a heart-rate range.
const flatKm = (km, elev) => km + 0.02 * elev; // a round trip's climbs and descents together
export function paceTable({ gpx, goalMins, rides = [], zones = [] }) {
  if (!gpx?.profile?.length || zones.length < 4) return null;
  const P = gpx.profile, cost = (from, to) => {
    let c = 0;
    for (let i = 1; i < P.length; i++) {
      const [k0, e0] = P[i - 1], [k1, e1] = P[i], km = Math.min(k1, to) - Math.max(k0, from);
      if (km > 0 && k1 > k0) c += km * slope((e1 - e0) / ((k1 - k0) * 10));
    }
    return c;
  };
  const end = P[P.length - 1][0], all = cost(0, end);
  let mins = goalMins, basis = 'your goal time';
  if (!mins) {
    const speeds = rides.filter(a => a.sport === 'bike' && a.km && a.min >= 60).sort((a, b) => b.min - a.min).slice(0, 5).map(a => flatKm(a.km, a.elev || 0) / a.min).sort((a, b) => a - b);
    if (speeds.length < 3) return null;
    mins = Math.round(all / speeds[Math.floor(speeds.length / 2)]);
    basis = `an estimate from your ${speeds.length} longest rides`;
  }
  const cuts = [];
  let at = 0;
  for (const c of gpx.climbs || []) {
    if (c.from - at > 2) cuts.push({ from: at, to: c.from, kind: 'rolling' });
    const from = c.from - at > 2 ? c.from : at;
    if (c.to > from) { cuts.push({ from, to: Math.min(c.to, end), kind: 'climb', grade: c.grade, gain: c.gain }); at = Math.min(c.to, end); }
  }
  if (end - at > 0.5) cuts.push({ from: at, to: end, kind: 'rolling' }); else if (cuts.length) cuts[cuts.length - 1].to = end;
  if (cuts.length === 1) { const s = cuts[0]; cuts.splice(0, 1, ...[0, 1, 2].map(i => ({ ...s, from: s.from + (s.to - s.from) * i / 3, to: s.from + (s.to - s.from) * (i + 1) / 3 }))); }
  // Up to four hours: mostly Z3 with Z4 on climbs. Longer than that: one zone lower.
  const long = mins > 240, z = i => [zones[i - 2] + 1, zones[i - 1]]; // heart-rate range of zone i
  let clock = 0;
  const segments = cuts.map(s => {
    const m = mins * cost(s.from, s.to) / all;
    clock += m;
    const zone = s.kind === 'climb' ? (long ? 3 : 4) : (long ? 2 : 3);
    return { from: Math.round(s.from * 10) / 10, to: Math.round(s.to * 10) / 10, kind: s.kind, grade: s.grade ?? null, mins: Math.round(m), at: Math.round(clock), kmh: Math.round((s.to - s.from) / m * 600) / 10, zone, hr: z(zone) };
  });
  return { mins: Math.round(mins), basis, segments };
}
