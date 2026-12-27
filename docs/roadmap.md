# Roadmap

What's built, what's next, and which branch each piece belongs on. The detail behind the ideas is in [future-notes.md](future-notes.md).

Each piece is one feature branch, merged into `develop`, then a pull request into `main`. Merging into `main` deploys.

## Where things stand

| Capability | State | Branch |
|---|---|---|
| Dashboard with training, health, food and races in one place | Live | `main` |
| Installs on a phone's home screen | Live | `main` |
| Chat with a coach that knows your data, goals and races | Live | `main` |
| Readiness call, planned against done, weekly volume cap | Live | `main` |
| Pace table and fuel maths, heart-rate drift, coaching style, Claude Code skills | Live | `main` |
| Strength: today's lifts, set logging, rest timer, how-to, progress | Built | `feature/strength` |
| Health module: lab results, scorecard, three changes at a time | Scoped | `feature/longevity-coach` |
| Everyday health: your normal range, what moves it, early alerts | Next | `feature/health-ranges` |
| Race page: course facts, where it gets hard, race-week checklist | Planned | `feature/race-week` |
| Coach on Telegram, with a morning brief | Planned | `feature/telegram-coach` |
| Your data inside Claude and other AI apps | Planned | `feature/claude-connector` |
| Make it yours: guided setup, colours, choose and reorder screens | Planned | `feature/personalise` |
| Gear and fuel: what you have, when it runs out | Planned | `feature/gear-and-fuel` |
| Linked notes for Obsidian | Planned | `feature/brain-vault` |

## Build order, and why

1. **Strength.** Today's lifts with last time's weights, tick to log, a rest timer, how-to steps, swaps, a note per lift, and progress per lift. Still open: log a set by telling the coach, a four-week block based on a training max, and placing gym days away from key rides.
2. **Health module.** Lab results by hand or PDF, a scorecard by body system, and three changes with retest dates.
3. **Everyday health.** Resting heart rate, HRV, sleep and weight, each shown against your own 28-day normal range and with its source. A page per number says what it means, how it's measured, and what seems to move it for you, such as a late dinner. When a number stays outside your range for three days, it says so and offers an easier tomorrow or "I feel fine". It never gives a diagnosis.
4. **Race page and race week.** Course facts with sources, the elevation profile, where it gets hard, and what the course changes in your plan. A day-by-day checklist for race week: bike service, number pickup, carbs per kilo, race-morning breakfast.
5. **Telegram coach.** Runs on the Worker, so no computer has to stay on. It sends a morning brief (today's call, today's session, race countdown) and answers questions through the existing chat. The bot token and the one allowed chat ID are Worker secrets. If Cloudflare Access is in front of the site, the webhook path needs its own bypass rule, and the Worker must check Telegram's secret header.
6. **Claude connector.** A read-only MCP endpoint on the Worker, so Claude can read your training without copying it out. Every answer names the source of its numbers. It needs its own sign-in.
7. **Make it yours.** A first-run chat for goals, devices and injuries that ends with "here's what I understood" to correct. Colour sets, and screens you can reorder or hide. Simple ways to see progress, such as one number each morning or streaks.
8. **Gear and fuel.** Track bike parts and shoes by distance and race food by stock, and check both against upcoming races. It makes a shopping list. It never buys or books anything by itself.
9. **Brain vault.** An export with one note per workout and per day, tagged by type, effort and recovery, and linked by date. It's most useful once sleep and HRV have a few months of history.

## Ideas, not planned

- Direct connections to more devices and apps. Today your rides and health numbers arrive through intervals.icu.
- Building a new screen by describing it to the coach.
- Modules for recovery and sleep, body, cycle and mind.
- Ordering gels or booking a hotel with your approval. That needs shop accounts and payments, so a list with links comes first.

## Rules for every module

- Real data only. If something is missing, say so.
- Show the numbers behind any advice.
- Nothing is sent, bought or changed outside the dashboard without a tap.
- No diagnosis and no medication advice.
