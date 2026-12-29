// The coach's planning rules, written out so they can be read and changed.
// The week is built in code from these rules (a small free model is not reliable enough to periodise),
// and Workers AI only adapts it when the athlete asks for a change in chat.
import { getConfig } from './coach.js';
import { season } from './features.js';
import { planReview, volumeCap } from './daily.js';
import { gymDays } from './strength.js';

const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const dowOf = d => (new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7; // Mon=0

// ---------- session library (heart rate: Z2 130-143, Z3 144-150, Z4 151-160, Z5 161-164) ----------
const S = {
  strength: m => ({ name: 'Strength and core', sport: 'WeightTraining', mins: m, steps: '', why: `Gym ${m} min: squats or leg press, Romanian deadlifts, lunges, rows, push-ups and core, 3 sets of 8-10. You want to gain muscle, and strong legs and trunk carry you through long race days.` }),
  walk: m => ({ name: 'Walk and mobility', sport: 'Walk', mins: m, steps: '', why: 'Keeps the daily exercise rule without adding load.' }),
  rest: () => ({ name: 'Rest', sport: 'Rest', mins: 0, steps: '', why: 'Rest day you marked.' }),
  easy: m => ({ name: 'Easy spin', sport: 'Ride', mins: m, steps: `- ${m}m Z1 HR`, why: 'Recovery: legs moving, heart rate under 130.' }),
  openers: () => ({ name: 'Openers', sport: 'Ride', mins: 50, steps: '- 20m Z1 HR\n\nMain set 3x\n- 2m Z4 HR\n- 3m Z1 HR\n\n- 15m Z1 HR', why: 'Day before a race: short and sharp so your legs feel ready, not tired.' }),
  endurance: (m, sport = 'Ride') => ({ name: sport === 'MountainBikeRide' ? 'Trail endurance' : 'Endurance ride', sport, mins: m, steps: `- 10m Z1 HR\n- ${m - 15}m Z2 HR\n- 5m Z1 HR`, why: sport === 'MountainBikeRide' ? 'Steady Z2 on trails, with time on technical sections for off-road races.' : 'Aerobic base: the engine every race this year runs on. Stay in Z2 even on climbs.' }),
  cadence: m => ({ name: 'Endurance with high cadence', sport: 'Ride', mins: m, steps: `- 15m Z1 HR\n\nMain set 6x\n- 5m Z2 HR 95-105rpm\n- 3m Z2 HR\n\n- ${Math.max(10, m - 63)}m Z2 HR`, why: 'Smooth, fast pedalling: fast group speeds are held at 90+ rpm, not by grinding.' }),
  tempo: (reps = 3, len = 12) => ({ name: `Tempo ${reps}×${len}`, sport: 'Ride', mins: 25 + reps * (len + 4), steps: `- 15m Z2 HR\n\nMain set ${reps}x\n- ${len}m Z3 HR\n- 4m Z1 HR\n\n- 10m Z1 HR`, why: 'Muscular endurance at tempo, the base for holding a fast pace for 3 hours.' }),
  hills: (reps = 6) => ({ name: `Hill strength ${reps}×4`, sport: 'Ride', mins: 25 + reps * 8, steps: `- 15m Z2 HR\n\nMain set ${reps}x\n- 4m Z4 HR 60-70rpm seated\n- 4m Z1 HR\n\n- 10m Z1 HR`, why: 'Low-cadence seated climbs build leg strength on the bike, for long climbs on race day.' }),
  threshold: (reps = 2, len = 20) => ({ name: `Threshold ${reps}×${len}`, sport: 'Ride', mins: 25 + reps * (len + 5), steps: `- 15m Z2 HR\n\nMain set ${reps}x\n- ${len}m Z4 HR\n- 5m Z1 HR\n\n- 10m Z1 HR`, why: 'Raises the pace you can hold for an hour, the biggest lever for a fast race time.' }),
  vo2: (reps = 5) => ({ name: `VO2 ${reps}×4`, sport: 'Ride', mins: 30 + reps * 8, steps: `- 20m Z2 HR\n\nMain set ${reps}x\n- 4m Z5 HR\n- 4m Z1 HR\n\n- 10m Z1 HR`, why: 'Hard efforts lift your ceiling and let you close gaps and follow surges in the bunch.' }),
  overUnder: (reps = 4) => ({ name: `Over-unders ${reps}×5`, sport: 'Ride', mins: 30 + reps * 9, steps: `- 20m Z2 HR\n\nMain set ${reps}x\n- 3m Z4 HR\n- 2m Z5 HR\n- 4m Z1 HR\n\n- 10m Z1 HR`, why: 'Race-like surges above threshold and back, like short climbs in a fast group.' }),
  raceTempo: (reps = 2, len = 30) => ({ name: `Race-pace tempo ${reps}×${len}`, sport: 'Ride', mins: 30 + reps * (len + 5), steps: `- 20m Z2 HR\n\nMain set ${reps}x\n- ${len}m Z3 HR 90-95rpm\n- 5m Z1 HR\n\n- 10m Z1 HR`, why: 'Holds race effort for long blocks, at race cadence.' }),
  long: (m, extra = '') => ({ name: 'Long ride', sport: 'Ride', mins: m, steps: extra === 'tempo' ? `- 20m Z1 HR\n- ${m - 75}m Z2 HR\n\nMain set 3x\n- 12m Z3 HR\n- 3m Z2 HR\n\n- 10m Z1 HR` : extra === 'finish' ? `- 15m Z1 HR\n- ${m - 45}m Z2 HR\n- 20m Z3 HR\n- 10m Z1 HR` : `- 15m Z1 HR\n- ${m - 25}m Z2 HR\n- 10m Z1 HR`, why: extra === 'tempo' ? 'Long Z2 with tempo blocks late in the ride, when you are already tired, like the second half of a race.' : 'Your weekly long ride: builds the endurance for your longest races. Eat and drink on it the way you will in races.' }),
  groupRide: m => ({ name: 'Fast group ride', sport: 'Ride', mins: m, steps: `- 20m Z2 HR\n\nMain set 2x\n- 20m Z4 HR\n- 10m Z2 HR\n\n- ${m - 80}m Z2 HR`, why: 'Road race simulation: ride with a fast bunch, practise drafting, wheel-following and eating at speed. Two 20-minute hard blocks at the front.' }),
  backToBack: m => ({ name: 'Long MTB day', sport: 'MountainBikeRide', mins: m, steps: `- 20m Z1 HR\n- ${m - 30}m Z2 HR\n- 10m Z1 HR`, why: 'Back-to-back long days build the durability that multi-day and long races need.' }),
  race: r => ({ name: r.name, sport: r.sport || 'Ride', mins: /^\d+:\d\d$/.test(r.goalTime || '') ? (+r.goalTime.split(':')[0]) * 60 + (+r.goalTime.split(':')[1]) : Math.round((r.km || 60) / 20 * 60), steps: '', why: `${r.priority} race. ${r.goal || ''} ${r.reasoning || ''}`.trim() })
};

// What each key session is there to fix, named in front of its reason.
const LIMITER = { tempo: 'holding a steady pace for hours', hills: 'climbing strength', threshold: 'the pace you can hold for an hour', vo2: 'your top-end ceiling', overUnder: 'recovering from surges', raceTempo: 'race pace over long blocks', long: 'endurance late in a long ride', longTempo: 'pace on tired legs', group: 'speed in a bunch', b2b: 'riding well on day two' };
const RIDES = ['Ride', 'MountainBikeRide', 'GravelRide', 'VirtualRide'];
export const rideMins = week => week.reduce((s, x) => s + (RIDES.includes(x.sport) && !x.key ? x.mins : 0), 0);
const hm = m => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}`;

// ---------- the playbook ----------
// Phases in config.json each have a "type" that picks one of these rule sets.
export const PHASE_TYPES = {
  base: { ramp: 3, hours: [6, 9], weekday: ['strength', 'tempo', 'endurance', 'hills', 'easy'], weekend: ['long', 'mtb'], focus: 'Build weekly hours. Tempo and low-cadence hill strength as the two key sessions. Long ride grows week by week.' },
  build: { ramp: 3, hours: [7, 10], weekday: ['strength', 'vo2', 'endurance', 'threshold', 'easy'], weekend: ['longTempo', 'mtb'], focus: 'Threshold and VO2 work. C races are raced hard as training. Long ride with tempo blocks.' },
  speed: { ramp: 2, hours: [7, 10], weekday: ['strength', 'overUnder', 'cadence', 'raceTempo', 'easy'], weekend: ['group', 'endurance'], focus: 'Road race specific: race-pace tempo at 90+ rpm, over-unders for climbs, a fast group ride each Saturday, then taper.' },
  recover: { ramp: -4, hours: [3, 5], weekday: ['strength', 'easy', 'walk', 'easy', 'walk'], weekend: ['endurance', 'mtbShort'], focus: 'Easy riding after a big race.' },
  camp: { ramp: 5, hours: [14, 20], weekday: ['camp', 'camp', 'camp', 'camp', 'camp'], weekend: ['camp', 'camp'], focus: 'A training camp of long days.' },
  stageBase: { ramp: 3, hours: [8, 11], weekday: ['strength', 'tempo', 'endurance', 'hills', 'easy'], weekend: ['long', 'b2b'], focus: 'Volume, back-to-back weekend days, strength twice a week.' },
  stageBuild: { ramp: 3, hours: [9, 13], weekday: ['strength', 'threshold', 'endurance', 'vo2', 'easy'], weekend: ['b2b', 'b2b'], focus: 'Long back-to-back days and threshold climbing.' },
  peak: { ramp: 1, hours: [9, 12], weekday: ['strength', 'threshold', 'endurance', 'overUnder', 'easy'], weekend: ['b2b', 'b2b'], focus: 'Last big block, then a 10-day taper.' }
};
const GENERAL = [
  'Hard days are hard and easy days are easy: about 80% of time in Z1-Z2.',
  'Raise fitness (CTL) by about 3 points a week, never more than 5. Every 4th week is lighter (about 65% of load).',
  'A week never holds more than about 10% more riding than the week before, or than the four-week average after a light week. Races and training camps are the exception.',
  'Two key sessions a week plus a long ride. Never two hard days in a row. Some exercise every day; strength twice a week.',
  'Weekends and leave days carry the long rides. Travel days are walks; rest days you mark are rest.',
  'Race weeks: openers the day before, easy the day after, and the race replaces that weekend\'s long ride. Taper 10 days before B and A races: volume down 40%, intensity stays.'
];
export function playbookFor(cfg, races, phases) {
  const by = p => races.filter(r => r.priority === p).map(r => `${r.name} (${r.date}${r.goal ? ', ' + r.goal : ''})`);
  const lines = [];
  if (by('A').length) lines.push(`Plan backwards from the races. A race, the season goal: ${by('A').join('; ')}.`);
  if (by('B').length) lines.push(`B races, secondary goals: ${by('B').join('; ')}.`);
  if (by('C').length) lines.push(`C races, used as hard training days: ${by('C').join('; ')}.`);
  lines.push(`Heart rate based. ${cfg.zones?.lthr ? 'LTHR ' + cfg.zones.lthr + '.' : ''}`);
  lines.push(...GENERAL);
  if (cfg.nutrition?.avoid) lines.push(`On the bike, avoid ${cfg.nutrition.avoid}.`);
  return [...lines.map(l => '- ' + l), '', ...phases.map(p => { const t = PHASE_TYPES[p.type] || PHASE_TYPES.base; return `${p.name} (${p.from} to ${p.to}): ${p.focus || t.focus} (${t.hours[0]}-${t.hours[1]} h a week)`; })].join('\n');
}
export async function playbookText(env) {
  const cfg = await getConfig(env, 'static', {});
  const { races, season: sea } = await season(env);
  return playbookFor(cfg, races, sea.phases || []);
}

// ---------- build one week ----------
export async function buildWeek(env, today) {
  const { races, season: sea } = await season(env);
  const cfg = await getConfig(env, 'static', {});
  const start = addDays(today, 1), days = [...Array(7)].map((_, i) => addDays(start, i));
  const phaseOf = d => sea.phases.find(p => p.from <= d && p.to >= d) || sea.phases[0];
  const ph = phaseOf(start), rules = PHASE_TYPES[ph.type] || PHASE_TYPES.base;
  const weekNo = Math.floor(dayDiff(ph.from, start) / 7) + 1, weeksInPhase = Math.ceil((dayDiff(ph.from, ph.to) + 1) / 7);
  const recovery = weekNo % 4 === 0;

  // Fitness and recent volume set the starting point; the phase range caps it.
  const w = await env.DB.prepare('SELECT ctl,atl FROM wellness WHERE ctl IS NOT NULL AND d <= ? ORDER BY d DESC LIMIT 1').bind(today).first();
  const ctl = w?.ctl || 30;
  const recent = (await env.DB.prepare('SELECT id,d,sport,name,min,load,zones,rpe,feel FROM activities WHERE d > ?').bind(addDays(today, -28)).all()).results;
  const avgH = recent.reduce((s, a) => s + (a.min || 0), 0) / 60 / 4;
  const vol = volumeCap(recent, today), style = await getConfig(env, 'style', null);
  // Start from what was really done: after a week mostly missed, key sessions go back to their starting size.
  const sentPlan = (await env.DB.prepare("SELECT d,name,sport,mins,text,status FROM plan WHERE d >= ? AND d < ? AND status = 'sent'").bind(addDays(today, -7), today).all()).results;
  const review = planReview({ plan: sentPlan, acts: recent.concat(await gymDays(env, addDays(today, -7), recent)), today });
  const held = review.total >= 3 && review.rate < 0.6;
  const stepNo = held ? 1 : weekNo;
  const targetLoad = Math.round(7 * (ctl + 6 * rules.ramp) * (recovery ? 0.65 : 1));
  let hours = Math.min(rules.hours[1], Math.max(rules.hours[0], Math.max(avgH * 1.25, targetLoad / 52)));
  if (recovery) hours = Math.max(rules.hours[0] * 0.7, hours * 0.65);

  // Taper before B and A races
  const nextBA = races.find(r => r.date >= start && r.priority !== 'C');
  const taperDays = nextBA ? dayDiff(start, nextBA.date) : 99;
  const taper = taperDays >= 0 && taperDays <= 10;
  if (taper) hours *= 0.6;

  const leave = (cfg.leave || []).concat((cfg.leaveIdeas || []).filter(l => l.booked));
  const marks = (await env.DB.prepare('SELECT * FROM markers WHERE d_to >= ? AND d_from <= ?').bind(start, days[6]).all()).results;
  const isOff = d => dowOf(d) >= 5 || leave.some(l => l.from <= d && l.to >= d);
  const markOf = d => marks.find(m => m.d_from <= d && m.d_to >= d);
  const raceOn = d => races.find(r => r.date === d);

  const mins = Math.round(hours * 60);
  const longFloor = recovery || taper ? 120 : 150 + 15 * Math.min(6, stepNo - 1);
  const hard = s => /Tempo|Threshold|VO2|Over-unders|Hill strength|Race-pace|Fast group/.test(s.name) || s.key;
  const build = scale => {
    const size = (m, min) => Math.max(min, Math.round(m * scale / 15) * 15);
    const longMins = size(Math.round(Math.min(ph.type === 'speed' ? 210 : 270, Math.max(longFloor, mins * 0.33)) / 15) * 15, 75);
    const mtbMins = size(Math.min(180, Math.max(90, mins * 0.22)), 60);
    const enduranceMins = size(Math.min(120, Math.max(60, mins * 0.14)), 45);
    const pick = key => ({
      strength: S.strength(recovery || taper ? 30 : 45), easy: S.easy(45), walk: S.walk(40), endurance: S.endurance(enduranceMins),
      tempo: S.tempo(recovery ? 2 : 3, stepNo > 3 ? 15 : 12), hills: S.hills(recovery ? 4 : stepNo > 3 ? 7 : 6),
      threshold: S.threshold(2, recovery ? 12 : stepNo > 2 ? 20 : 15), vo2: S.vo2(recovery ? 3 : 5), overUnder: S.overUnder(taper ? 3 : 4),
      cadence: S.cadence(Math.max(75, enduranceMins + 15)), raceTempo: S.raceTempo(2, taper ? 15 : 30),
      long: S.long(longMins, stepNo > 3 ? 'finish' : ''), longTempo: S.long(longMins, longMins >= 105 ? 'tempo' : ''), group: scale < 0.8 ? S.long(longMins) : S.groupRide(Math.max(120, longMins - 30)),
      mtb: S.endurance(mtbMins, 'MountainBikeRide'), mtbShort: S.endurance(75, 'MountainBikeRide'), b2b: S.backToBack(size(Math.max(150, longMins / scale), 75)),
      camp: S.backToBack(dowOf(start) % 3 === 2 ? 150 : 210)
    }[key]);

    // Fill a Mon-Sun template, then move the long ride onto leave days if the weekend is taken.
    const week = days.map(d => {
      const dw = dowOf(d), m = markOf(d), r = raceOn(d);
      if (r) return { d, ...S.race(r), key: true };
      if (m) return { d, ...(m.kind === 'travel' ? S.walk(30) : S.rest()), why: `${m.kind === 'travel' ? 'Travel' : 'Rest'}: ${m.label}.` };
      if (raceOn(addDays(d, 1))) return { d, ...S.openers() };
      if (raceOn(addDays(d, -1))) return { d, ...S.easy(45), why: 'Day after a race: easy spin to flush the legs.' };
      const fam = leave.find(l => l.kind === 'family' && l.from <= d && l.to >= d);
      if (fam) return { d, ...S.walk(45), why: `${fam.label}: a walk keeps the daily rule.` };
      const key = dw < 5 ? rules.weekday[dw] : rules.weekend[dw - 5];
      const s = pick(key);
      if (LIMITER[key]) s.why = `Works on: ${LIMITER[key]}. ${s.why}`;
      // A weekday that is leave or a public holiday gets a longer ride instead of an easy one.
      const nearRace = races.some(r => { const g = dayDiff(d, r.date); return g >= 0 && g <= 3; });
      if (dw < 5 && isOff(d) && !taper && !nearRace && ['easy', 'walk', 'endurance'].includes(key)) return { d, ...S.endurance(Math.max(enduranceMins, mtbMins), 'MountainBikeRide'), why: 'Day off work: a longer trail ride.' };
      return { d, ...s };
    });
    // Never two hard days in a row: if a race or key day sits next to another hard day, make the later one easy.
    for (let i = 1; i < week.length; i++) if (hard(week[i]) && hard(week[i - 1])) week[i] = { d: week[i].d, ...S.endurance(enduranceMins), why: 'Moved to an easy day: no two hard days in a row.' };
    // One hard session a week, if that's the coaching style: keep the first and make the others steady.
    if (style?.keys === 1) week.filter(x => hard(x) && !x.key).slice(1).forEach(x => Object.assign(x, S.endurance(enduranceMins), { why: 'Steady today: your coaching style is one hard session a week.' }));
    return week;
  };

  // Hold the week to the cap. Shorten the steady rides first, then turn easy rides into walks,
  // and only then give up a key session. The long ride goes last.
  const camp = rules === PHASE_TYPES.camp;
  let week = build(1);
  const wanted = rideMins(week);
  if (!camp) {
    for (let scale = 0.95; rideMins(week) > vol.cap && scale > 0.45; scale -= 0.05) week = build(scale);
    while (rideMins(week) > vol.cap) {
      const rides = week.filter(x => RIDES.includes(x.sport) && !x.key && x.name !== 'Openers').sort((a, b) => a.mins - b.mins);
      const long = rides.filter(x => !hard(x)).pop();
      const drop = rides.find(x => !hard(x) && x !== long) || rides.filter(x => x !== long).sort((a, b) => a.d < b.d ? 1 : -1)[0];
      if (!drop) break;
      Object.assign(drop, S.walk(40), { why: 'A walk today, to keep the week within 10% of your recent riding.' });
    }
  }
  const total = rideMins(week);
  const capNote = camp ? ' Camp weeks are planned big on purpose, so the 10% cap is off.'
    : total < wanted ? ` The phase asked for ${hm(wanted)}; held to ${hm(total)} because ${vol.from} was ${hm(vol.basis)} and the plan grows by about 10% a week at most.` : '';
  const heldNote = held ? ` Only ${review.hit} of ${review.total} planned sessions went as planned last week, so the key sessions start again from their first size.` : '';

  const brief = `${ph.name} phase, week ${weekNo} of ${weeksInPhase}${recovery ? ' (lighter week)' : ''}${taper ? `, taper for ${nextBA.name}` : ''}. Target about ${Math.round(week.reduce((s, x) => s + (x.sport === 'WeightTraining' || x.sport === 'Walk' ? 0 : x.mins), 0) / 6) / 10} h on the bike, fitness ${ctl.toFixed(0)} rising about ${rules.ramp} a week.${capNote}${heldNote}`;
  return { brief, cap: camp ? null : vol.cap, raceMins: week.reduce((s, x) => s + (x.key ? x.mins : 0), 0), phase: ph.name, week: week.map(({ key, ...x }) => x) };
}
