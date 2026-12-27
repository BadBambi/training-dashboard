// Run from the top of the repo with: node --test worker/test/*.test.mjs   (Node 22.5 or later). All data is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { LIFTS, nextSet, schemeFor, strengthView, saveSet, deleteSet, swapLift, saveLiftNote, loadStrength, gymDays, strengthLine } from '../src/strength.js';
import { planReview } from '../src/daily.js';

const today = '2027-02-01'; // a Monday
const build = { sets: 3, reps: [8, 10] };
const last = (d, ...sets) => ({ d, sets: sets.map(([kg, reps, rpe]) => ({ kg, reps, rpe })) });

test('weight goes up only after the top of the range on every set', () => {
  assert.deepEqual([nextSet('squat', build, last('2027-01-25', [60, 10], [60, 10], [60, 10]), today)].map(x => [x.kg, x.reps])[0], [65, 8]);
  const same = nextSet('squat', build, last('2027-01-25', [60, 10], [60, 9], [60, 8]), today);
  assert.deepEqual([same.kg, same.reps], [60, 9]);
});
test('a very hard session is repeated, and a missed one keeps its weight', () => {
  assert.equal(nextSet('squat', build, last('2027-01-25', [60, 10, 9], [60, 10, 9]), today).kg, 60);
  const missed = nextSet('squat', build, last('2027-01-25', [60, 8], [60, 7]), today);
  assert.deepEqual([missed.kg, missed.reps], [60, 8]);
});
test('a long gap, and a move from low reps to high reps, both start lighter', () => {
  assert.equal(nextSet('squat', build, last('2026-12-20', [100, 10], [100, 10]), today).kg, 90);
  assert.equal(nextSet('squat', build, last('2027-01-25', [100, 5], [100, 5]), today).kg, 90);
});
test('bodyweight lifts add reps, holds add seconds, and a first time gives no weight', () => {
  assert.equal(nextSet('pushup', build, last('2027-01-25', [0, 12], [0, 11]), today).reps, 12);
  assert.equal(nextSet('plank', build, last('2027-01-25', [0, 40]), today).reps, 45);
  assert.equal(nextSet('squat', build, null, today).kg, null);
});
test('the plan follows the season, and goes light before an A or B race', () => {
  assert.equal(schemeFor({ type: 'build' }, today), 'heavy');
  assert.equal(schemeFor({ type: 'peak' }, today), 'hold');
  assert.equal(schemeFor({ type: 'base' }, today, [{ date: '2027-02-08', priority: 'B' }]), 'light');
  assert.equal(schemeFor({ type: 'base' }, today, [{ date: '2027-02-08', priority: 'C' }]), 'build');
});
test('weeks in a row survive a week that has only just started', () => {
  const rows = ['2027-01-14', '2027-01-20', '2027-01-27'].map(d => ({ d, lift: 'squat', n: 1, kg: 60, reps: 8 }));
  assert.equal(strengthView({ rows, today }).streak, 3);
  assert.equal(strengthView({ rows: rows.slice(0, 2), today }).streak, 0);
});
test('every lift has steps, and every swap points to a real lift and back', () => {
  for (const [id, L] of Object.entries(LIFTS)) { assert.ok(L.how.length >= 4, id); if (L.swap) assert.equal(LIFTS[L.swap].swap, id); }
});

function makeEnv(schema = true) {
  const db = new DatabaseSync(':memory:');
  const sql = fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  db.exec(schema ? sql : sql.split('\n').filter(l => !/ lifts /.test(l)).join('\n'));
  const stmt = (q, a = []) => ({ bind: (...x) => stmt(q, x), first: async () => db.prepare(q).get(...a) ?? null, all: async () => ({ results: db.prepare(q).all(...a) }), run: async () => db.prepare(q).run(...a) });
  return { DB: { prepare: q => stmt(q) } };
}
const ctx = { today, phase: { type: 'base' }, races: [], plan: [] };
test('sets are saved, corrected, removed and checked', async () => {
  const env = makeEnv();
  await saveSet(env, today, { lift: 'squat', n: 1, kg: '62.5', reps: '8' });
  await saveSet(env, today, { lift: 'squat', n: 1, kg: '65', reps: '8' });
  let v = await loadStrength(env, ctx);
  assert.deepEqual(v.routine[0].done.map(s => s.kg), [65]);
  assert.equal(v.routine[0].last, null, 'today is not last time');
  await deleteSet(env, today, { lift: 'squat', n: 1 });
  assert.equal((await loadStrength(env, ctx)).routine[0].done.length, 0);
  for (const bad of [{ lift: 'nope', n: 1, kg: 5, reps: 5 }, { lift: 'squat', n: 1, kg: '', reps: 5 }, { lift: 'squat', n: 1, kg: -5, reps: 5 }, { lift: 'squat', n: 1, kg: 5, reps: '' }, { lift: 'squat', n: 99, kg: 5, reps: 5 }]) await assert.rejects(saveSet(env, today, bad));
});
test('a swap goes there and back, and notes reach the coach', async () => {
  const env = makeEnv();
  await swapLift(env, { lift: 'squat' }); assert.equal((await loadStrength(env, ctx)).routine[0].id, 'legpress');
  await swapLift(env, { lift: 'legpress' }); assert.equal((await loadStrength(env, ctx)).routine[0].id, 'squat');
  await saveLiftNote(env, { lift: 'squat', note: 'left knee' });
  await saveSet(env, today, { lift: 'squat', n: 1, kg: 60, reps: 8 });
  assert.match(await strengthLine(env, today), /60 kg x 8.*left knee/);
});
test('a logged gym day counts as done, once', async () => {
  const env = makeEnv(), d = '2027-01-28';
  for (let n = 1; n <= 12; n++) await saveSet(env, d, { lift: n > 6 ? 'rdl' : 'squat', n: n > 6 ? n - 6 : n, kg: 60, reps: 8 });
  const plan = [{ d, name: 'Strength and core', sport: 'WeightTraining', mins: 45, status: 'sent' }];
  assert.equal(planReview({ plan, acts: await gymDays(env, '2027-01-25', []), today }).hit, 1);
  assert.equal((await gymDays(env, '2027-01-25', [{ d, sport: 'workout' }])).length, 0);
});
test('before schema.sql is re-run the screen still loads', async () => { assert.equal((await loadStrength(makeEnv(false), ctx)).routine.length, 6); });
