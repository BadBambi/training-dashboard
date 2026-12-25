# Roadmap

What's built, what's next, and which branch each piece belongs on. The detail behind the ideas is in [future-notes.md](future-notes.md).

Each piece is one feature branch, merged into `develop`, then a pull request into `main`. Merging into `main` deploys.

## Where things stand

| Capability | State | Branch |
|---|---|---|
| Dashboard with training, health, food and races in one place | Built | `main` |
| Installs on a phone's home screen | Built | `main` |
| Chat with a coach that knows your data, goals and races | Built | `main` |
| Readiness call, planned against done, weekly volume cap | Built | `feature/daily-coach` |
| Pace table and fuel maths, heart-rate drift, coaching style, Claude Code skills | Built | `feature/daily-coach` |
| Where time went in a race, and course research per race | Later | |
| Health module: lab results, scorecard, three changes at a time | Scoped | `feature/longevity-coach` |
| Strength module | Planned | `feature/strength` |
| Coach on Telegram, with a morning brief | Planned | `feature/telegram-coach` |
| Your data inside Claude and other AI apps | Planned | `feature/claude-connector` |
| Gear and fuel: what you have, when it runs out | Planned | `feature/gear-and-fuel` |
| Linked notes for Obsidian | Planned | `feature/brain-vault` |

## Build order, and why

1. **Daily coach.** Everything after this repeats or uses its call, so it comes first.
2. **Health module.** Lab results by hand or PDF, a scorecard by body system, and three changes with retest dates.
3. **Strength module.** The planner already sets gym sessions but has nowhere to log them. Log sets, reps and weight, show progress per lift, and place gym days away from key rides.
4. **Telegram coach.** Runs on the Worker, so no computer has to stay on. It sends a morning brief (today's call, today's session, race countdown) and answers questions through the existing chat. The bot token and the one allowed chat ID are Worker secrets. If Cloudflare Access is in front of the site, the webhook path needs its own bypass rule, and the Worker must check Telegram's secret header.
5. **Claude connector.** A read-only MCP endpoint on the Worker, so Claude can read your training without copying it out. It needs its own sign-in.
6. **Gear and fuel.** Track bike parts by distance and race food by stock, and check both against upcoming races. It makes a shopping list. It never buys anything by itself.
7. **Brain vault.** An export with one note per workout and per day, tagged by type, effort and recovery, and linked by date. It's most useful once sleep and HRV have a few months of history.

## Rules for every module

- Real data only. If something is missing, say so.
- Show the numbers behind any advice.
- Nothing is sent, bought or changed outside the dashboard without a tap.
- No diagnosis and no medication advice.
