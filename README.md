# Training dashboard

A private training dashboard and AI coach for cyclists, running on the free tier of your own Cloudflare account.

It pulls your rides from [intervals.icu](https://intervals.icu), plans your weeks backwards from your races, and puts the planned workouts on your bike computer through intervals.icu. You can chat to the coach, log meals, and give feedback after each ride. It's locked so only you can open it: with a password, or with Cloudflare Access if you already use Zero Trust.

## What you get

- **Today:** form, this week's riding, race countdown, last ride map, a daily coach note and your daily checklist.
- **Today's call:** go hard, go easy or rest, with the reason. It uses your 7-day load against your last 28 days, hard days in a row and how yesterday felt, plus resting heart rate, HRV and sleep when you have them.
- **Health:** resting heart rate, weight and heart-rate zones.
- **Workouts:** a proposed week of heart-rate workouts that you approve before anything is sent, held to about 10% more riding than you've been doing, planned against done, feedback (RPE and feel), power bests once you ride with watts, and a year in review.
- **Strength:** today's lifts with last time's weights and what to try next. Tick sets off as you go, with a rest timer, how-to steps, swaps, a note per lift, and progress over time.
- **Nutrition:** type a meal in plain words and Workers AI estimates the macros against your targets.
- **Race plan:** season timeline, race-day card with GPX elevation profile, pacing advice, a pace table by segment, a 16-day forecast, a fuelling plan with its maths, and travel and rest days.
- **Coach:** chat, standing instructions, your coaching style, the coaching rules, and a weekly patterns summary.
- **Phone:** install it on your home screen as a web app.

## How it works

```
Browser ──▶ your lock (password or Cloudflare Access) ──▶ Worker
                                                 ├─ static page (worker/public)
                                                 ├─ /api/*  ──▶ D1 database
                                                 │           ──▶ Workers AI (free models)
                                                 │           ──▶ intervals.icu API
                                                 └─ cron: sync every 3 h, weekly summary on Mondays
```

- **Planning** is rule-based ([worker/src/planner.js](worker/src/planner.js)): each season phase in your config has a `type` (base, build, speed, recover, camp, stageBase, stageBuild, peak) with weekly hours, key sessions and a fitness ramp. Workers AI only adjusts the week for your standing instructions, your race reasoning or a chat request.
- **Workouts are heart-rate based**, so they work without a power meter.
- **Nothing reaches your calendar or bike computer** until you tap Approve.

## Build it with Claude

Rather do it by conversation? [docs/build-with-claude.md](docs/build-with-claude.md) has a prompt that has Claude Code interview you, write your config and walk you through Cloudflare, step by step.

## What you need

- A Cloudflare account (the free plan is enough) with a domain on it.
- Optional: Cloudflare Zero Trust (free for up to 50 users) if you'd rather sign in with Google, GitHub or an email code than a password.
- An intervals.icu account, connected to Garmin, Wahoo or another source.
- Node.js 18 or later on your computer.

## Setup

1. **Make your config.** Copy the example and fill in your own athlete details, zones, races, season phases and leave. Your copy is git-ignored.
   ```bash
   cp config.example.json config.json
   ```
   You can add a background photo later from the dashboard. It's stored in your database, not in the code.

2. **Sign in to Cloudflare** and note your account ID.
   ```bash
   cd worker && npx wrangler login && npx wrangler whoami
   ```

3. **Create the database.**
   ```bash
   npx wrangler d1 create training-dashboard
   ```

4. **Make your Worker config.** Copy the example and fill in every value marked `CHANGE`: account ID, hostname, database ID and time zone offset.
   ```bash
   cp wrangler.example.jsonc wrangler.jsonc
   ```

5. **Choose how to lock it.** Pick one:
   - **Password (simplest).** Leave `ACCESS_AUD` empty and set a password as a secret. Your browser asks for it once and remembers it. Any username works.
     ```bash
     npx wrangler secret put DASHBOARD_PASSWORD
     ```
   - **Cloudflare Access (optional).** In the Zero Trust dashboard, go to Access → Applications and add a self-hosted application for your hostname, with a policy that allows only you. Put your team name in `ACCESS_TEAM` and the application's **Application Audience (AUD) Tag** in `ACCESS_AUD`. The Worker checks the Access token itself as well.

   If neither is set, the dashboard stays locked and shows a message saying so.

6. **Build and load your config.**
   ```bash
   cd .. && node build.mjs && cd worker
   npx wrangler d1 execute training-dashboard --remote --file schema.sql
   npx wrangler d1 execute training-dashboard --remote --file seed.sql
   ```

7. **Add your intervals.icu keys as secrets.** Find them in intervals.icu under Settings → Developer Settings: the API key, and your athlete ID (it starts with `i`). Wrangler asks for each value, so they never sit in a file. Without them, sync and sending workouts won't work.
   ```bash
   npx wrangler secret put INTERVALS_API_KEY
   npx wrangler secret put INTERVALS_ATHLETE_ID
   ```

8. **Deploy.**
   ```bash
   npx wrangler deploy
   ```
   Open your hostname, sign in, and tap **Sync now** to pull a year of history.

After the first install your config lives in D1. Add races, leave and public holidays, travel and rest days in the dashboard. Re-running the `seed.sql` step replaces the saved config with your `config.json`, so only do it on purpose.

## Deploy on every push (optional)

Cloudflare can build and deploy straight from your fork, so you never deploy by hand. Your settings stay in Cloudflare as build variables, not in the repo.

1. Do the setup above once, so the Worker, its database, its lock and its secrets exist.
2. In the Cloudflare dashboard, open the Worker, go to **Settings → Builds** and connect your GitHub fork.
3. Set:
   - **Root directory:** leave blank (the top of the repo)
   - **Build command:** `node build.mjs`
   - **Deploy command:** `npx wrangler deploy --config worker/wrangler.jsonc`
   - **Branch control:** production branch `main`, and untick non-production branch builds (preview links are off, so they can't deploy)
4. Under **Build variables**, add:

   | Variable | Value |
   |---|---|
   | `WORKER_NAME` | the Worker's name, exactly as it appears in Cloudflare |
   | `D1_DATABASE_NAME` | your database name |
   | `D1_DATABASE_ID` | your database ID |
   | `HOSTNAME` | your dashboard's hostname |
   | `TZ_OFFSET_MIN` | minutes ahead of UTC, such as `120` |
   | `ACCESS_TEAM` | only if you use Cloudflare Access |
   | `ACCESS_AUD` | only if you use Cloudflare Access |

The build writes `wrangler.jsonc` from these. Each push or merge to your production branch then deploys, and your data, secrets and background photo stay as they are. The build log says it used `config.example.json`: that only affects `seed.sql`, which a Git build never runs, so your saved config in D1 is untouched.

A good flow is to work on a `develop` branch, open a pull request into `main`, and merge it to deploy.

## Updating an existing install

New versions can add tables. `schema.sql` only creates what's missing, so after pulling a new version run it once against your database:

```bash
cd worker && npx wrangler d1 execute training-dashboard --remote --file schema.sql
```

## Ask Claude Code about your training

The repo has four skills in `.claude/skills`: `recovery-check`, `weekly-review`, `plan-my-week` and `fuel-and-pace`. They read your live dashboard and can't change it. To set them up, create `.env.dashboard` at the top of the repo (it's git-ignored) and type in your address and sign-in. The top of [scripts/dashboard.mjs](scripts/dashboard.mjs) shows the lines. With Cloudflare Access, use a service token and add it to your application's policy.

## Run it locally

```bash
cd worker
cp wrangler.jsonc wrangler.jsonc.bak   # keep your real one
printf 'DEV=1\n' > .dev.vars              # skips the lock, local only
npx wrangler d1 execute training-dashboard --local --file schema.sql
npx wrangler d1 execute training-dashboard --local --file seed.sql
npx wrangler dev
```

`DEV=1` turns off the lock, so never set it on a deployed Worker. Workers AI always runs remotely, even in local dev.

## Privacy

- Your config, keys and Cloudflare IDs live only in git-ignored files (`config.json`, `wrangler.jsonc`, `.dev.vars`) and in your own Cloudflare account.
- intervals.icu keys are Worker secrets.
- The password is a Worker secret and is only checked over HTTPS.
- There is no public `workers.dev` address and no preview URLs. Pages are `noindex`.
- Weather comes from [Open-Meteo](https://open-meteo.com) using the race venue or home coordinates in your config. Use a town rather than your home address.

## Notes

- Workers AI models are smaller than frontier models, and the free tier has a daily allowance. The coach keeps answers short, and planning does not rely on the model.
- Coaching rules are general guidance, not medical advice.
- If you show Garmin data, Garmin's brand guidelines ask for attribution. The dashboard adds "Derived in part from Garmin device data" when your device name contains "Garmin".

## Credits

Inspired by the [Athlete AI community](https://www.skool.com/athlete-ai-community).

## License

MIT, see [LICENSE](LICENSE).
