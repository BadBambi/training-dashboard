# Future notes

Ideas for later versions. Nothing here is built yet.

## 1. Longevity layer (health beyond training)

**The idea:** pair training data with blood results, medical history and food, then cross-reference them. For example, low ferritin together with an iron gap in the food log, or a rising resting heart rate together with poor sleep.

**What fits this dashboard:**
- **Lab results in D1.** A `labs` table (marker, value, unit, range, date, lab). Entry by hand, or upload a lab PDF and have AI pull out the values for you to check before saving.
- **A scorecard by body system:** heart, metabolic, inflammation, hormones, liver and kidney, nutrients, sleep and recovery, fitness, body composition. Each shows green, amber or red, with the number behind it and its source.
- **Three changes at a time.** Each has the marker that should move and a retest date, plus progress on the Health screen.
- **Routines on the existing crons:** a weekly check-in (the weekly summary already exists), a monthly 30-day comparison, and a reminder two weeks before a blood draw.
- **A doctor brief:** a one-page summary of what changed, what you're working on, and questions to ask.

**Guardrails, if we build it:**
- Never suggest starting, stopping or changing medication.
- Tell the user to see a doctor for anything urgent or flagged critical.
- Say how confident each point is.
- Workers AI models are small, so keep the AI to tracking, trends and questions for the doctor, not diagnosis.

## 2. South Africa

**Already works:** intervals.icu, Garmin through intervals.icu, Open-Meteo weather, and Cloudflare (Johannesburg and Cape Town data centres).

**To add:**
- **Public holidays, filled in automatically.** `https://date.nager.at/api/v3/PublicHolidays/{year}/ZA` is free and needs no key. Tested: it returns all 12 holidays for 2027, including Sunday holidays moved to the Monday. It could be a "country" setting in config, and should be checked against gov.za.
- **Blood tests.** Ampath offers self-referral tests, quoted by phone or WhatsApp. Lancet and PathCare need checking. There's no US-style direct-to-Claude lab connector, so the likely route is uploading the lab's PDF.
- **Medical records.** There's no patient-facing records API. Discovery's HealthID is for doctors, with patient consent. Medical history would come from the user's own answers.
- **Food.** Local foods and portion sizes. Look into the SA food composition tables (SAMRC) to improve meal estimates. Not checked yet.
- **Altitude and heat.** Gauteng riders train at about 1,750 m. Heart-rate zones and pacing advice could take altitude, and race-day heat, into account.
- **SA race calendar.** A starter list of popular SA races (road, MTB stage races, gravel), with venue coordinates, so adding a race is a pick from a list.
- **Units and money:** metric already; use rand for any costs.

**POPIA:** health data is "special personal information" under POPIA. Today each person hosts their own copy, so they are their own responsible party. If we ever host it for other people, we'd need upfront, specific consent, a personal information impact assessment, and care with cross-border transfers. Get legal advice before doing that.

## 3. Other ideas

- **Style picker:** a few looks (photo with frosted cards, light, dark, high contrast) and an accent colour, saved in config.
- **Choose screens:** let people hide screens they don't use.
- **Restore config:** a "download my config" button, so it can be restored from D1.
- **Food log via Tarin:** pull meals in from Tarin instead of logging them twice.
