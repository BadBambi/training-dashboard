# Build your own with Claude

You can have Claude Code set this up for you. It interviews you about your riding and races, writes your private config, and walks you through Cloudflare. You stay in charge of anything that costs money, sends data, or needs a password.

## Before you start

- [Claude Code](https://claude.com/claude-code) on your computer.
- A Cloudflare account with a domain on it (the free plan is enough).
- An intervals.icu account connected to Garmin, Wahoo, Strava or similar, with at least a few weeks of rides.
- Optional: a health-data MCP server that Claude can read. It makes the interview shorter, but it isn't needed.

Then fork this repo (or use it as a template), clone it, and open Claude Code in the folder.

## The prompt

Paste this into Claude Code. Change anything in square brackets.

```text
Set up this training dashboard for me, following AGENTS.md and README.md. Work through these steps in order and tell me when each one is done.

1. Interview me to write config.json. Ask one question at a time and wait for my answer.
   - Me: name, initials, year of birth, sex, weight, where I ride (a town, not my address), my bike computer, and whether I have a power meter.
   - Heart-rate zones: I'll give you my LTHR and max heart rate, or you can work them out with me.
   - Races for the next 12 months: for each one, the name, date, distance, type of bike, priority (A = season goal, B = secondary goal, C = hard training day), goal or goal time, the start town with its coordinates and start time, and in my own words why the race matters and how the plan should treat it.
   - Season phases: suggest phases working backwards from my A and B races, each with one of the types in worker/src/planner.js (base, build, speed, recover, camp, stageBase, stageBuild, peak). Show them to me and change them until I'm happy.
   - Time off: public holidays where I live, leave I've booked, and family days.
   - Daily habits, foods I avoid, and nutrition targets if I have them.
   Use config.example.json as the shape. Read it back to me before saving.

2. Check config.json is git-ignored and that nothing personal is in any tracked file.

3. Set up Cloudflare with me: wrangler login, create the D1 database, write worker/wrangler.jsonc from the example, and run schema.sql and seed.sql against the remote database. Ask me before each remote command.

4. Help me pick a lock: a password (I'll type it into `wrangler secret put DASHBOARD_PASSWORD` myself) or Cloudflare Access [if I already use Zero Trust].

5. Have me add my intervals.icu API key and athlete ID with `wrangler secret put`. I type the values. Never ask me to paste them here.

6. Build and deploy, after I say go. Then check the site asks for my password or Access login, and that the API refuses requests without it.

7. Optional: set up Cloudflare Git builds from my fork, using the build settings and variables in the README.

Rules: ask before deploying, running anything remote, pushing or sending anything to intervals.icu. Keep everything personal in config.json, the git-ignored files and my D1 database.
```

## After setup

- Open your dashboard, sign in, and tap **Sync now** to pull a year of rides.
- Add races, time off, travel and rest days, and a background photo in the dashboard. They save straight to your database.
- On the Workouts screen, **Propose** a week, read it, then **Approve** to send it to intervals.icu and on to your bike computer.

To change the code later, ask Claude in this folder. It follows `AGENTS.md`: changes go to `develop`, and `main` updates through a pull request.
