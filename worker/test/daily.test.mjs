// Run from the top of the repo with: node --test worker/test/*.test.mjs
// Needs Node 22.5 or later (it uses the built-in SQLite). All data here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { readiness, planReview, plannedZones, volumeCap, drift, slope, paceTable } from '../src/daily.js';
import { buildWeek, rideMins } from '../src/planner.js';
import { proposeWeek } from '../src/coach.js';
import { saveStyle } from '../src/features.js';

const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const today = '2027-02-01'; // a Monday
let id = 0;
const ride = (back, min = 60, load = 50, more = {}) => ({ id: 'a' + ++id, d: addDays(today, -back), sport: 'bike', name: 'Ride', min, load, zones: null, rpe: null, feel: null, ...more });
const steady = () => [2, 4, 6, 9, 11, 13, 16, 18, 20, 23, 25, 27].map(b => ride(b));
const TEMPO = '- 15m Z2 HR\n\nMain set 3x\n- 12m Z3 HR\n- 4m Z1 HR\n\n- 10m Z1 HR';

test('planned zones count repeats, and only inside the repeated block', () => {
  assert.deepEqual(plannedZones(TEMPO), { 1: 22, 2: 15, 3: 36 });
});

test('steady training gives a green light in one line', () => {
  const r = readiness({ acts: steady(), today });
  assert.equal(r.call, 'hard');
  assert.equal(r.why.length, 0);
  assert.ok(r.missing.includes('HRV') && r.missing.includes('sleep'));
});

test('a sharp jump in load with stacked hard days means rest', () => {
  const r = readiness({ acts: [...steady(), ride(1, 180, 220), ride(2, 180, 220), ride(3, 180, 220)], today });
  assert.equal(r.call, 'rest');
  assert.ok(r.stacked >= 3 && r.ratio >= 1.5);
});

test('one warning sign swaps a hard session for an easy one', () => {
  const wellness = [...Array(20)].map((_, i) => ({ d: addDays(today, i - 19), rhr: i === 19 ? 53 : 47 }));
  const plan = [{ d: today, name: 'Tempo 3×12', sport: 'Ride', mins: 73, text: TEMPO, status: 'sent' }];
  const r = readiness({ acts: steady(), wellness, plan, today });
  assert.equal(r.call, 'easy');
  assert.match(r.text, /Swap Tempo/);
});

test('an old heart-rate reading is not treated as this morning', () => {
  const wellness = [...Array(20)].map((_, i) => ({ d: addDays(today, i - 24), rhr: i === 19 ? 60 : 47 }));
  assert.equal(readiness({ acts: steady(), wellness, today }).call, 'hard');
});

test('no recent rides never gives a green light, and today\'s own ride does not change the call', () => {
  assert.equal(readiness({ today }).title, 'Start easy');
  assert.equal(readiness({ acts: [...steady(), ride(0, 300, 400)], today }).call, 'hard');
});

test('planned against done: done, moved, shortened, swapped, missed', () => {
  const p = (back, name, sport, mins, text = '') => ({ d: addDays(today, -back), name, sport, mins, text, status: 'sent' });
  const plan = [p(7, 'Strength', 'WeightTraining', 45), p(6, 'Tempo', 'Ride', 73, TEMPO), p(5, 'Long', 'Ride', 180), p(3, 'Endurance', 'Ride', 60), p(1, 'Easy', 'Ride', 45)];
  const acts = [ride(7, 40, 20, { sport: 'workout' }), ride(6, 75, 60, { zones: '[1800,2400,300,0,0,0,0]' }), ride(5, 90), ride(2, 60), ride(1, 30, 20, { sport: 'run', name: 'Park run' })];
  const r = planReview({ plan, acts, today });
  assert.deepEqual(r.items.map(i => i.status), ['hit', 'hit', 'shortened', 'hit', 'swapped']);
  assert.match(r.items[1].note, /5 of 36 min/);
  assert.match(r.items[3].note, /done on/);
  assert.equal(planReview({ plan, acts: [], today }).missed, 5);
});

test('the cap uses last week, or the four-week average after a light week', () => {
  assert.equal(volumeCap([ride(1, 300), ride(8, 100)], today).cap, 330);
  assert.equal(volumeCap([ride(1, 60), ride(8, 400), ride(15, 400), ride(22, 340)], today).cap, 330);
  assert.equal(volumeCap([], today).cap, 150);
});

// ---------- the planner against a real (in-memory) database ----------
function makeEnv(acts, { plan = [], ctl = 40, cfg = {}, ai } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const base = JSON.parse(fs.readFileSync(new URL('../../config.example.json', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO config VALUES ('static', ?)").run(JSON.stringify({ ...base, ...cfg }));
  db.prepare('INSERT INTO wellness (d,ctl,atl) VALUES (?,?,?)').run(today, ctl, ctl);
  for (const a of acts) db.prepare('INSERT INTO activities (id,d,sport,name,min,load,zones) VALUES (?,?,?,?,?,?,?)').run(a.id, a.d, a.sport, a.name, a.min, a.load, a.zones);
  for (const p of plan) db.prepare("INSERT INTO plan (d,name,sport,mins,text,status) VALUES (?,?,?,?,?,'sent')").run(p.d, p.name, p.sport, p.mins, p.text || '');
  const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({ results: db.prepare(sql).all(...args) }), run: async () => db.prepare(sql).run(...args) });
  return { db, DB: { prepare: sql => stmt(sql), batch: async list => { for (const s of list) await s.run(); } }, AI: { run: async () => ({ response: ai || '' }) } };
}
const total = r => rideMins(r.week) - r.raceMins;

test('a proposed week stays inside the cap in every phase, week and starting volume', async () => {
  const starts = ['2027-01-10', today, '2027-02-20', '2027-03-20', '2027-04-10', '2027-04-24', '2027-05-10', '2027-07-04', '2027-08-20', '2027-09-04'];
  for (const start of starts) for (const weekly of [60, 180, 300, 420, 600]) {
    const acts = [1, 8, 15, 22].flatMap(b => [0, 2, 4].map(k => ({ ...ride(0, weekly / 3), d: addDays(start, -b - k) })));
    const env = makeEnv(acts);
    env.db.prepare('UPDATE wellness SET d=?').run(start);
    const r = await buildWeek(env, start);
    assert.ok(total(r) <= r.cap, `${start} at ${weekly} min: ${total(r)} over ${r.cap}`);
    assert.equal(r.week.length, 7);
    assert.ok(r.week.every(x => x.mins >= 0 && !/-\d+m|NaN|undefined/.test(x.steps)), `${start} at ${weekly}: bad steps`);
    assert.ok(!r.week.some(x => /undefined|NaN/.test(x.why)));
  }
});

test('the brief says when the cap held the week back', async () => {
  const r = await buildWeek(makeEnv(steady()), today);
  assert.match(r.brief, /held to/);
});

test('a mostly missed week starts the key sessions again', async () => {
  const late = '2027-02-10'; // week 6 of the example base phase
  const plan = [1, 2, 3, 4].map(b => ({ d: addDays(late, -b), name: 'Tempo', sport: 'Ride', mins: 73, text: TEMPO }));
  const acts = [10, 12, 14, 17, 19, 21, 24, 26].map(b => ({ ...ride(0, 200, 120), d: addDays(late, -b) }));
  const env = makeEnv(acts, { plan });
  const r = await buildWeek(env, late);
  assert.match(r.brief, /0 of 4 planned sessions/);
});

test('camp weeks are exempt from the cap', async () => {
  const cfg = { season: { from: '2027-01-04', to: '2027-09-19', phases: [{ name: 'Camp', type: 'camp', from: '2027-01-25', to: '2027-02-28', focus: 'Camp' }] }, races: [], leave: [] };
  const r = await buildWeek(makeEnv(steady(), { cfg }), today);
  assert.equal(r.cap, null);
  assert.ok(rideMins(r.week) > 600);
});

test('riding added by the AI is trimmed back to the cap', async () => {
  const days = [...Array(7)].map((_, i) => addDays(today, i + 1));
  const ai = JSON.stringify({ sessions: days.map(date => ({ date, name: 'Huge ride', sport: 'Ride', mins: 300, why: 'More', steps: '- 300m Z2 HR' })) });
  const env = makeEnv(steady(), { ai });
  const rule = await buildWeek(env, today);
  await proposeWeek(env, today, 'Give me much more riding');
  const saved = env.db.prepare("SELECT * FROM plan WHERE status='proposed'").all();
  assert.equal(saved.length, 7);
  assert.ok(rideMins(saved) <= rule.cap + rule.raceMins, `${rideMins(saved)} over ${rule.cap}`);
});

test('at five hours a week the key sessions and the long ride survive the cap', async () => {
  const acts = [1, 8, 15, 22].flatMap(b => [0, 2, 4].map(k => ride(b + k, 100)));
  const { week } = await buildWeek(makeEnv(acts), today);
  assert.equal(week.filter(x => /Tempo|Hill strength/.test(x.name)).length, 2);
  assert.ok(week.some(x => x.name === 'Long ride'));
});

// ---------- part 2: drift, pacing, coaching style ----------
const streams = hrAt => { const s = { time: [], heartrate: [], distance: [], altitude: [] }; for (let t = 0; t <= 7200; t++) { s.time.push(t); s.heartrate.push(hrAt(t)); s.distance.push(t * 7); s.altitude.push(100); } return s; };
test('drift is near zero on an even ride and rises when heart rate climbs at the same speed', () => {
  assert.equal(drift(streams(() => 135)).verdict, 'Steady');
  const d = drift(streams(t => t < 3900 ? 130 : 146));
  assert.ok(d.pct > 10 && d.pct < 12, `${d.pct}`);
  assert.equal(d.verdict, 'Faded');
});
test('a climb in the second half is not mistaken for drift', () => {
  const s = streams(() => 140); let dist = 0, alt = 100;
  for (let t = 0; t <= 7200; t++) { const up = t > 3900; dist += up ? 7 / slope(5) : 7; alt += up ? 7 / slope(5) * 0.05 : 0; s.distance[t] = dist; s.altitude[t] = alt; }
  assert.ok(Math.abs(drift(s).pct) < 2, `${drift(s).pct}`);
});
test('short or empty rides give no drift figure', () => { assert.equal(drift({}), null); });

const profile = [...Array(101)].map((_, i) => [i / 2, i < 40 ? 100 : i < 60 ? 100 + (i - 40) * 25 : 600]);
const course = { km: 50, gain: 500, profile, climbs: [{ from: 20, to: 30, gain: 500, grade: 5 }] };
const hr = [129, 143, 150, 160, 164, 170, 180];
test('the pace table adds up to the goal and covers the whole course', () => {
  const p = paceTable({ gpx: course, goalMins: 150, zones: hr });
  assert.deepEqual(p.segments.map(s => s.kind), ['rolling', 'climb', 'rolling']);
  assert.equal(p.segments[0].from, 0); assert.equal(p.segments[2].to, 50);
  assert.ok(Math.abs(p.segments.reduce((s, x) => s + x.mins, 0) - 150) <= 2);
  assert.ok(p.segments[1].kmh < p.segments[0].kmh);
  assert.deepEqual(p.segments[1].hr, [151, 160]);
});
test('without a goal it estimates from long rides, or says nothing', () => {
  assert.equal(paceTable({ gpx: course, zones: hr }), null);
  const rides = [120, 150, 180].map(min => ({ sport: 'bike', min, km: min * 0.4, elev: 0 }));
  assert.match(paceTable({ gpx: course, rides, zones: hr }).basis, /estimate/);
});
test('climbs that touch the start, the finish or each other leave no gaps', () => {
  const g = { ...course, climbs: [{ from: 0.5, to: 10, gain: 60, grade: 3 }, { from: 10, to: 30, gain: 500, grade: 3 }, { from: 45, to: 50, gain: 60, grade: 3 }] };
  const s = paceTable({ gpx: g, goalMins: 200, zones: hr }).segments;
  assert.equal(s[0].from, 0); assert.equal(s.at(-1).to, 50);
  for (let i = 1; i < s.length; i++) assert.equal(s[i].from, s[i - 1].to);
});
test('the one-hard-session style is followed by the planner', async () => {
  const acts = [1, 8, 15, 22].flatMap(b => [0, 2, 4].map(k => ride(b + k, 160)));
  const env = makeEnv(acts);
  await saveStyle(env, { keys: '1', tone: 'push' });
  const { week } = await buildWeek(env, today);
  assert.equal(week.filter(x => /Tempo|Hill strength/.test(x.name)).length, 1);
});
