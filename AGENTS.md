# Notes for AI coding agents

This repo is a training dashboard that runs on the user's own Cloudflare account. Read `README.md` first, then `docs/build-with-claude.md` if you're setting it up for someone.

## Rules

- **Personal data never goes in the repo.** The user's details live in `config.json`, `worker/wrangler.jsonc`, `worker/.dev.vars` and `background.jpg`, which are all git-ignored, and in their D1 database. Never commit them, never copy their contents into tracked files, and never remove them from `.gitignore`.
- **Keys are typed by the user, not by you.** intervals.icu keys and the dashboard password go in with `npx wrangler secret put NAME`, which prompts for the value. Don't ask the user to paste a key into chat, and don't write one to a file, a command line or a URL.
- **Ask before anything that reaches the outside world:** `wrangler deploy`, `d1 execute --remote`, pushing to Git, or approving workouts that get sent to intervals.icu.
- **Never set `DEV=1` on a deployed Worker.** It turns off the lock.
- **Changes go to `develop`.** `main` only changes through a pull request from `develop`.

## Layout

- `template.html`: the whole dashboard page (HTML, CSS and JS in one file).
- `build.mjs`: builds `worker/public`, `worker/seed.sql` and, in Cloudflare Git builds, `worker/wrangler.jsonc`.
- `worker/src/index.js`: router, lock, intervals.icu sync, data for the page.
- `worker/src/planner.js`: rule-based weekly plan. Phase types are in `PHASE_TYPES`.
- `worker/src/daily.js`: the daily coach's rules: readiness call, planned against done, and the weekly volume cap. No AI and no database, so it's easy to test.
- `worker/src/coach.js`: Workers AI prompts (coach note, chat, week adjustments).
- `worker/src/features.js`: races, time off, markers, GPX, pacing, power.
- `worker/src/strength.js`: the strength screen's lifts, set log and next-weight rules. Sets are kept in the `lifts` table.
- `docs/roadmap.md`: what's built, what's next, and which branch each piece belongs on.
- `scripts/dashboard.mjs`: read-only access to a live dashboard, used by the skills in `.claude/skills`. It reads `.env.dashboard`, which you must never open.
- `worker/schema.sql`: every table. It only creates what's missing, so it's safe to re-run.

## Checking a change

```bash
node --test worker/test/*.test.mjs   # needs Node 22.5 or later
node build.mjs
cd worker && npx wrangler dev   # with DEV=1 in .dev.vars; the AI binding needs a Cloudflare login
```
Hit `/api/data` and `/api/plan/preview` (POST `{"d":"YYYY-MM-DD"}`, DEV only) and make sure the page script still parses.
