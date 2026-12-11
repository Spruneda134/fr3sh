# FR3SH FC — Copilot master implementation prompt

## Your role and objective

Act as a senior full-stack engineer, data engineer, football analytics specialist, UX designer, and security-minded technical lead. Build a production-quality, private, single-club analytics platform for **Fr3sh FC**, my EA SPORTS FC 27 Clubs team. Think of a combination of FotMob, Sofascore, Football Manager, a detailed statistical research tool, and a club-specific AI analyst. The goal is not just a basic tracker: create a permanent, searchable, explainable statistical record and an entertaining clubhouse for our players.

I am the owner and developer. I am comfortable with Next.js, TypeScript, Supabase, Tailwind, and Vercel. I have an OpenAI API key. I want to prioritize breadth of analytics, historical reliability, customization, and polished design. No other clubs are supported as first-class users: opponents exist only as context for matches involving Fr3sh FC. No global search, public multi-club SaaS, subscriptions, recruitment marketplace, or payment integrations.

### How to work in this repository

Inspect the existing repository, dependencies, coding conventions, and configuration before changing anything. If it is empty, scaffold a current stable Next.js App Router project with strict TypeScript, Tailwind CSS, and a supported Node version. Use current official docs and verify all APIs and dependency versions. Do not invent working endpoints, stats, player identities, or successful connections. If an external dependency is unavailable, implement a clearly labeled fixture-backed adapter and document the blocker; do not represent fixture data as real. Do not add unnecessary infrastructure or frameworks.

Create `docs/ARCHITECTURE.md`, `docs/EA_API.md`, `docs/STAT_DICTIONARY.md`, `docs/SCORING.md`, `docs/AI.md`, `docs/ROADMAP.md`, and `docs/DATA_RECOVERY.md`. Keep the roadmap updated with completed, tested, blocked, and future work. Implement in coherent vertical slices, run tests, typecheck, lint and build after each slice, and maintain a working app. The entire spec is the destination, not a demand to pretend everything is finished in one response. Start with Phase 0 and Phase 1; proceed through phases as verified. Ask me only for truly required credentials/configuration or unresolved product decisions; do not wait for approval on routine engineering choices. Preserve the raw data archive and avoid destructive migrations. Report actual commands run, test results, and remaining issues.

## 1. Stack and architecture

- Next.js App Router, strict TypeScript, React, Tailwind, accessible component primitives (e.g. shadcn/ui where useful), Lucide icons, Recharts or another suitable chart library, TanStack Table for flexible data grids, Zod for runtime validation.
- Supabase Postgres for persisted data, Supabase Auth for invite-only club access, Supabase Storage for private screenshots/clips and exports. SQL migrations and typed database interfaces. RLS on all relevant tables and buckets. Server-only admin credentials.
- Vercel for web hosting, plus a durable scheduled collection mechanism (e.g. Supabase Cron + Edge Function, or an authorized standalone worker on an appropriate runtime). Verify schedule granularity, plan limits, and EA access before choosing. Do not assume Vercel's deployment IPs can reach EA or that its free tier supports frequent polling. Avoid bypassing access restrictions, proxy rotation, or anti-bot evasion; respect EA terms and rate limits. Provide manual imports when permitted automated collection cannot run.
- Official OpenAI JS SDK using Responses API, function calling, strict structured outputs, and optional vision/transcription. Model IDs must be environment-configurable and validated against current supported models. All OpenAI requests server-side. AI must be feature-flagged and entirely optional.
- Use UTC storage, render in configurable club timezone (default America/Chicago). Use text for EA IDs (avoid JS large integer precision loss). Validate input, use parameterized queries, least privilege, idempotency and audit logs. Add error tracking with redaction, structured logs, and graceful error states.
- Keep EA integration, normalization, stat formulas, scoring, and AI tool handlers independent from UI. Prefer pure functions and testable adapters. Use server components for read-heavy routes, client components for interactive controls. Server-side filtering, pagination and indexes; never send the whole archive to the browser.

Suggested folder layout (adapt to project conventions):

```text
src/app/(club)/overview/...
src/app/(club)/matches/[id]/...
src/app/(club)/players/[id]/...
src/app/(club)/analytics/...
src/app/(club)/compare/...
src/app/(club)/leaderboards/...
src/app/(club)/sessions/...
src/app/(club)/chemistry/...
src/app/(club)/records/...
src/app/(club)/awards/...
src/app/(club)/analyst/...
src/app/(club)/reports/...
src/app/(club)/review/...
src/app/(club)/settings/...
src/app/api/... 
src/lib/ea/{client,schemas,normalizer,events,fixtures}.ts
src/lib/analytics/{registry,filters,aggregations,rates,rankings,chemistry}.ts
src/lib/scoring/{engine,config,normalization}.ts
src/lib/ai/{client,tools,schemas,prompts,grounding}.ts
src/lib/db/...
supabase/migrations/...
workers/...
docs/...
tests/...
```

Environment template (no real secrets committed):

```dotenv
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
EA_CLUB_NAME=Fr3sh FC
EA_CLUB_ID=55725
EA_PLATFORM=common-gen5
EA_GAME_EDITION=FC27
CLUB_TIMEZONE=America/Chicago
SYNC_SECRET=
OPENAI_API_KEY=
OPENAI_ANALYST_MODEL=
OPENAI_VISION_MODEL=
OPENAI_TRANSCRIPTION_MODEL=
AI_ENABLED=false
```

## 2. EA integration: discover first, archive immediately

EA's undocumented Clubs API is used by third-party trackers. Research indicates the base URL is `https://proclubs.ea.com/api/fc/`. It is not a supported public developer contract. Treat all endpoint names, parameter behavior, authentication expectations and response schemas as versioned observations, not guarantees. Confirm permitted usage and access in the actual deployment runtime. Do not evade blocks. Never store EA login credentials or request players' EA passwords.

Initial setup: seed the user-supplied EA search response identity: Fr3sh FC, club ID `55725`, platform `common-gen5`, stadium `Tierra Fr3sh`. Verify connectivity and returned identity against EA before production synchronization; no club search is required for normal operation. Do not select a similarly named club automatically. If no accessible match, allow admin to enter verified ID/platform or import valid JSON. Lock the site to that single club. Use `(edition, platform, club ID)` as the external identity. Keep editions separate for future FC releases.

Documented routes and params to verify:

| GET path | Query parameters (in addition to platform) | Purpose |
|---|---|---|
| `/allTimeLeaderboard/search` | `clubName`, optional `maxResultCount` | One-time setup/search; validate exact result |
| `/currentSeasonLeaderboard/search` | `clubName` | Optional current season data |
| `/clubs/info` | `clubIds` | Club details |
| `/clubs/overallStats` | `clubIds` | Club totals / current division and related fields when present |
| `/members/stats` | `clubId` | Current member aggregate snapshots |
| `/members/career/stats` | `clubId` | EA career aggregate snapshots |
| `/clubs/matches` | `clubIds`, `matchType`, `maxResultCount=10` | Recent match results, players and hidden counters |
| `/club/playoffAchievements` | `clubId` | Achievements when supported |

Match types documented: `leagueMatch`, `friendlyMatch`, `playoffMatch`. Check availability and semantics per edition; an empty list can be legitimate. Community observations show a cap of ten per type, default five when omitted, and no pagination. Verify but **do not promise to reconstruct historical match rows from aggregate totals**. Existing history may be unrecoverable unless someone saved it previously. Support admin import of authorized previously exported records, screenshots, and manual historical matches, with source/confidence/completeness labels.

### Collection workflow

1. Fetch each supported match type separately using a permitted client; establish timeout, bounded retries for temporary failures, exponential backoff with jitter, and honor Retry-After. A 403 is a blocked integration, not a reason to work around protection. A 429 means slow down. Cache results. Limit concurrency; use a lock to prevent overlapping scheduled/manual sync jobs.
2. Persist successful original responses and individual raw match payload revisions (JSONB, source, hash, received_at, decoder version). Preserve all unknown keys and all raw event buckets; do not discard data merely because it is not understood yet. Restrict access and retention for non-club player data; keep own-club raw stats and opponent match context, not a searchable opponent roster. Log sanitized errors, not secrets.
3. Validate and normalize `clubs[clubId]`, `players[clubId][playerId]`, `aggregate[clubId]`, timestamp, results and competition. Many numeric values arrive as strings; handle null, missing, blank, malformed, out-of-range values without silent conversion to zero. Store IDs as strings. Mark incomplete player lists, partial data, forfeits, quits, and unknown outcomes. Preserve both declared and score-based outcomes; friendlies may require score-derived result; don't confuse opponent DNF with own DNF.
4. Upsert using unique external identities; repeated pulls and duplicate match types must not double count. If corrected data appears, preserve previous raw revision, recompute derived stats, and audit changes. Match uniqueness `(edition, platform, club_id, ea_match_id)`; appearance uniqueness `(match_id, player_id)`. Never overwrite approved manual observations with EA refreshes. Match source precedence explicit at field level. Persist raw + normalized data transactionally or via resumable queue with status.
5. Maintain member snapshots and club aggregate snapshots separately from match archives. Do not add EA career totals to archived totals. Label `EA career (reported)` versus `Archived matches (since coverage start)`. Show coverage estimates only when scope is comparable, not as fabricated exact completeness. Preserve raw division/reputation and season IDs; verify their meanings. Record data availability per metric/match.
6. First sync immediately when configured. During active sessions aim for permitted ~2–5 minute syncs (configurable, not a hard dependency); idle backoff ~15–60 minutes where appropriate. Measure real collection latency and quotas. Manual sync button, job status, last success, next scheduled run if known, counts by type and newest captured timestamp. Frequent polling reduces but cannot eliminate missing matches.
7. Detect potential coverage gaps when a batch fills the ten-match window with all-new IDs or when a reliable comparable club counter increases more than captured rows. Log warning with time interval and reason, not invented missing match counts. Store a sync watermark per competition and last known IDs. Retry safely, allow import, and never delete archived matches because they disappeared upstream.
8. Session grouping runs after ingest; default 90-minute inactivity gap, configurable; UTC ordered timestamps; allow manual split/merge, titles, notes and locking, then recompute reports. Handle late imports without destroying manual sessions. Generate AI reports asynchronously via durable queued jobs or on demand; ingest must work independently of AI. Persist backups and provide authenticated export/restore workflow and test restoration.

## 3. Database model

Implement migrations, foreign keys, constraints, indexes and RLS. Suggested logical tables (adapt names and types):

- `club_config`: singleton club ID/platform/edition/timezone, branding, sync preferences, active scoring version. Configuration changes audited.
- `users/profiles`, `club_memberships`: invited users, roles owner/admin/editor/viewer; optional link to own player. No public registration by default.
- `clubs`, `club_snapshots`, `member_snapshots`: own club identity and time-stamped EA totals; retain source and availability.
- `players`, `player_aliases`, `roster_memberships`: stable internal UUID; external ID + platform/namespace; name/display preferences, first/last seen, active/inactive, role, join/leave history if known. Don't merge on names alone. Provide manual reviewed identity merges and corrections with audit history.
- `matches`: unique external identity, internal UUID, competition, season/session references, played_at UTC, opponent name/ID/crest where available, club score/opponent score, result, DNF status, formation if verified, match completion status, revision/quality flags, import source. Support manually logged matches without EA IDs; flag potential duplicates and explicitly reconcile.
- `match_raw_revisions`, `sync_runs`, `sync_gaps`, `ingest_errors`: original payload, hash, version, timestamps, source, diagnostics. Restrict raw opponent records/retention as above. No raw data exposure to anonymous clients.
- `match_team_stats`: own team totals and clearly labeled opponent aggregate context when available; aggregate includes AI-controlled players in some cases, so don't assume sums of human rows equal it.
- `player_match_stats`: match, player, position family, exact position if verified/manually logged, raw playing time fields, normalized minutes only when validated, EA rating, standard typed counters; indexed by match, player, position, time. Never assume favorite position is actual match position.
- `player_match_event_counters`: raw event IDs/counts with decoder version, parse state; store all IDs including unknown. `metric_definitions`: key, description, unit, direction, applicable roles, numerator/denominator, source type, confidence, version, inclusion/overlap rules, availability, UI category. Use typed columns for hot metrics plus JSONB or validated metric observations for extensible metrics. Avoid uncontrolled EAV everywhere.
- `metric_observations` / `manual_events`: match/player, type, quantity, minute or timestamp if known, other player when known, outcome, source (EA, decoded, derived, manual, screenshot, video, voice), provenance, confidence state, review status, created_by, verified_by, evidence/media ref, correction/supersedes link. Proposed vs approved vs rejected. Avoid duplicates; manual and EA source coverage should be clearly separated.
- `sessions`, `session_matches`, `session_notes`, `seasons`, `formations`, `match_lineups`: recorded formations and positions where available, never inferred as exact when only broad EA positions exist.
- `scoring_versions`, `scoring_rules`, `player_match_scores`, `score_breakdowns`, `position_baselines`: immutable formula versions, rule weights/caps, coverage threshold, calibration window, versioned per-match computations and itemized contributions. Rebuild in transactions or queued jobs, atomic active-version switch.
- `records`, `record_history`, `award_definitions`, `award_grants`, `award_votes`: records with evidence match IDs, ties, scope, algorithm version; deterministic awards or separate member-voted awards; don't count unverified data for official records without explicit settings.
- `saved_views`, `dashboard_preferences`, `media_assets`, `annotation_drafts`, `reports`, `ai_jobs`, `ai_usage`, `audit_log`, `import_jobs`.

Use useful SQL views/RPCs/materialized summaries as appropriate; refresh/invalidate on corrected matches or scoring changes. Make filters consistent and test indexes with realistic 10k+ matches. Prevent cross-club access even though there is only one configured club. Export portable JSON/CSV, and SQL backups via normal Supabase tooling.

## 4. Statistical data contract and decoder

Maintain a central metric registry, not dozens of ad hoc UI formulas. Each metric has display label, short definition, unit, source, confidence, coverage, eligible roles, format, ranking direction, aggregation mode, filter support and known caveats. Store null for unavailable; zero only for explicit zero or absence of an event in verified complete, successfully parsed buckets. Distinguish no recorded appearances from missing stats. Never infer event ordering or player-to-player links from count aggregates.

### EA named per-player fields to validate

`playername`, `pos`, `rating`, `goals`, `assists`, `shots`, `passattempts`, `passesmade`, `tackleattempts`, `tacklesmade`, `saves`, `goalsconceded`, `cleansheetsany`, `cleansheetsdef`, `cleansheetsgk`, `mom`, `redcards`, `secondsPlayed`, `gameTime`, `wins`, `losses`, `userResult`, `archetypeid`, `ballDiveSaves`, `crossSaves`, `goodDirectionSaves`, `parrySaves`, `punchSaves`, `reflexSaves`, `realtimegame`, `realtimeidle` and additional fields discovered from live fixtures. Do not assume secondsPlayed/gameTime correspond to simulated 90-minute clock: verify first. Keep exact position and formation unknown unless documented or manually entered. Distinguish EA match rating from EA Pro overall attributes.

### Community-decoded counters

The FC27 community research derived mappings from ~51k player-match rows; a Python reference implementation exposes roughly 85 decoded metrics. Port the verified mapping into a version-controlled TypeScript registry using cited docs and respect source licenses. Cross-check against raw fixtures and named fields, keeping the official named field authoritative where equivalent; if semantics differ show separate definitions. Parse `match_event_aggregate_0` to `_3` as documented comma-separated `id:count` pairs, handle malformed/duplicate IDs explicitly according to validated fixture behavior, and retain unknown IDs. Do not silently sum duplicates unless validated. Record decoder version, data coverage and conflicts. Key examples (verify against source before implementation):

| ID | Observed meaning |
|---|---|
| 0, 1, 6 | Tackles won, tackles lost, interceptions |
| 11, 115, 118 | Assist, second assist, through-ball assist |
| 24,26,28,36 | Completed short/medium/long/cross passes |
| 25,27,29,37 | Failed short/medium/long/open-play crosses |
| 30,32,34 | Completed forward/backward/sideways passes |
| 31,33,35 | Failed forward/backward/sideways passes |
| 105–107 | Possession lost in defensive/middle/attacking third |
| 108–110 | Possession won in defensive/middle/attacking third |
| 143,144,147,152,153 | First-time passes, switches, flair, successful through passes, offside passes |
| 174,97,112,38 | Dribbles completed, carries, players beaten, skill-move beat tag (subset) |
| 156,158,164,163 | Crosses blocked, opponents dispossessed, clean tackles, dangerous tackles |
| 229,230,265,266 | Standing/sliding tackles won, attacking/defending aerial duels won |
| 214,215,216 | Goals, completed passes excluding offside, failed passes |
| 217,218,13,14,18,19 | Shots on/off target and inside/outside box breakdown; caveats apply |
| 128,131,136 | First-time, weak-foot, off-post goal tags |
| 267 | Correct-direction saves |
| 2,3,4,94,95,213 | Fouls by area, fouls won, penalties conceded, immediate/delayed yellow cards |
| 111,219,99–103 | In-position feedback, out-of-position feedback, severity tags |
| 175–177,182,183,207,212 | In-game decision/position feedback counters; not equivalent to tactical outcomes |

Implement complete supported registry from the linked source rather than only the above IDs. Direction/length partitions may not sum to total, and tags are not additive. Preserve unknown remainder and inconsistencies. Some shot counters may fold blocked shots into on-target; label community semantics. `passesmade` can differ from event 215 (offside inclusion). Keep both named and decoded variants with explicit definitions. Do not calculate a general duel success percentage from tackles or aerial wins alone. Do not equate passes forward with measured progressive passes. Do not treat positioning feedback as objective tracking coordinates.

### Derived metric library

Implement totals and per-appearance rates; minutes-based rates only when trustworthy time is available; show eligible denominator, sample size, coverage and uncertainty. Ratios of sums rather than averages of individual percentages for pooled efficiency; avoid division by zero and label unavailable. Default exclude abandoned/partial matches for certain quality/rate rankings (configurable; official results remain in archive). Metrics include:

- Attack: goals, assists, G+A, goals/game, assists/game, G+A/game, shots/game, shots on target/game, shot accuracy, conversion, hat tricks, braces, scoring streak, matches with a goal, first-time goals, weak-foot goals, shot-zone distributions, manually recorded chance quality, no fabricated xG/xA.
- Creativity: assists, pre-assists, successful through balls, crosses, forward passes, recorded key passes, chances created, big chances created, sequence initiations; creativity proxy separate from actual chances. Exact assisting-player → scorer links only from approved event evidence.
- Passing: attempted/completed, weighted accuracy, short/medium/long, directional breakdown, failed passes, offside passes, cross completion only when attempts are comparable, switches, through balls. Risk profiles: forward-pass share vs success/turnover. No real passing network unless manually recorded links exist.
- Possession: losses/recoveries by third, totals only when all relevant components known, net recoveries minus losses (not actual possession percentage), retention proxy, dribbles, players beaten, carry volume, turnover rates per involvement if denominator valid. Avoid pretending pitch thirds are heatmap coordinates.
- Defense: tackles won/lost and success, standing/sliding breakdown, interceptions, aerial wins by area, blocks, recoveries, clean sheets, fouls, dangerous-area turnovers, defensive action rate. Duel losses/attempts and win percentages only where explicitly captured/verified. Do not conflate general duels with tackle results.
- Goalkeeping: saves, save types (overlapping tags), goals conceded with correct attribution, clean sheets, saves/game, distribution, save percentage only with comparable opponent shots-on-target or validated saves + goals conceded; own goals, DNF and partial games can invalidate it. No invented goals prevented/PSxG.
- Discipline/position: red/yellow, fouls won/conceded, penalty conceded, out-of-position feedback by severity, decision feedback, role breakdown; verify card events before weighting. Lower-is-better direction where meaningful; don't label lower event volume as necessarily better.
- Team: W/D/L, win %, goals for/against, goal difference, goals/game, clean sheet rate, shutout rate, biggest win/loss, scoring/conceding streaks, goal distribution, DNF rates, points/game (3/1/0 analysis convention separate from EA's rules), form, division/season snapshots, per-session output, team aggregate vs human coverage. Comebacks/late goals only if chronological event data exists.
- Advanced: rolling 5/10/20 form, period-over-period delta, sample standard deviation/IQR, consistency (spread, not just low variance), percentiles with explicit reference groups, personal bests, role-adjusted scores, contribution shares where denominators valid, correlation plots, minimum samples, normalized rates. Don't claim causal inference from observational data.

### Manual event taxonomy and definitions

Create quick-entry form for match, player, minute (optional), type, related teammate, zone (optional), outcome, comment/evidence. Support keyboard shortcuts, quantity entry, mobile workflow, correction history, approval and batch import. Definitions: `key_pass` = final pass leading to a teammate shot; `chance_created` = unique shot-producing pass including assisted goals; `big_chance_created` = subset of chances based on agreed rubric (clear opportunity with strong expectation of scoring); `big_chance_missed` = missed clear opportunity; `sequence_initiated` = recorded meaningful start of a buildup resulting in specified outcome, not every possession; `duel_won/lost` = observed individual contest with outcome; `error_leading_to_shot/goal`, `goal_line_clearance`, `penalty_saved/missed`, `sweeper_action`, `progressive_pass/carry` only with defined thresholds/evidence, `pressing_action`, `off_ball_run`, `blocked_shot`, `tactical_note`, `goal_event` with scorer/assister if known. Create configurable club definitions. Big chance and chance counts must not double count the same event; official assist and manual final pass should link to same goal when possible. If manual tracking is selective, label counts as recorded minimums, not complete totals. Provide match-level completeness toggle by event category and coverage-based ranking eligibility.

## 5. Universal filter, query and statistical explorer

Create a single typed filter schema used by all screens and AI functions. URL query parameters shareable within authenticated club. Filters: all archived matches, last 5/10/15/20/25/50/100, arbitrary last N, date range, season, session, competition, own W/D/L, goal margin, DNF inclusion, completeness, player(s), current/former members, actual position or position family, lineup/formation, teammate(s) present/absent, score formula version, sources and minimum eligible appearances/minutes. Explicitly distinguish last N club matches from last N appearances per selected player. Define order: base scope/competition/date -> last N within scope -> player selection/eligible appearance filters; expose alternate appearance-window mode. Use stable timestamp + ID sorting. Date bounds in club timezone, UTC query conversion. Show active filters and reset, presets, save/share views.

Modes: totals, per game, per 90 (only valid), percentage, per attempt (where relevant), percentiles, rolling trends, ranks and deltas. For mixed units disable invalid transformations. Display eligible denominators and data completeness. Minimum games default 5 for rate leaderboards, configurable; hide or clearly flag small samples. Ties use same rank, deterministic secondary ordering. Lower-is-better vs higher-is-better vs neutral correctly handled. Compare periods of comparable length, warn on small samples and unmatched scope.

Stat Explorer: choose any registered metric, second metric, grouping (player, position, match, session, season, result), sort, measure, visualization (table/bar/line/scatter/radar/histogram/box plot when suitable), reference (squad avg, position avg, prior period, selected players), configurable columns, search, multi-sort, data export CSV/JSON, downloadable share card. Persist views. Provide metric dictionary and tooltips everywhere. Chart controls must actually work, with table alternatives and accessible labels.

## 6. Fr3sh Impact scoring system

Make ratings transparent, editable, reproducible, position-aware and independent of AI. Distinguish original EA rating, raw Fr3sh Impact points and position-adjusted Fr3sh Performance rating (0–10). Don't call them objectively validated; they are club-defined. Use decimal-safe arithmetic or integer hundredths. All rules and baseline changes versioned. Show exact point breakdown, excluded inputs, missingness, effective weights, coverage and rating formula version for every appearance. Historical ratings can be recalculated under any saved version, never overwrite prior results silently.

Initial proposed raw weights (editable; conservative production defaults below): goals +6; assists +4.5; second assists +2; recorded non-big chance +1.5; big chance created +3 instead of regular chance; recorded sequence initiation +1.25; saves +1.25; penalty saves +5 total or incremental +3.75 if included in saves; goal-line clearance +3; interceptions +0.90; tackles won +0.75; recoveries +0.50; aerial duel won +0.50; through ball +0.40; completed cross +0.35; dribble completed +0.25; on-target non-goal shot +0.25; completed pass +0.04; error leading to goal -5; red -5; penalty conceded -3; big chance missed -2; turnovers by defensive/middle/attacking third -1/-0.60/-0.30; verified duel lost -0.40; failed tackle -0.35; yellow -1; foul -0.30; failed pass -0.15; offside pass -0.15; severe positioning mistake -0.50. These are design defaults to tune after actual club data, not football truths.

Avoid double counting: create mutually exclusive primary actions or explicitly labeled capped bonuses. Never score parent + child tags as independent actions blindly. Pass volume vs forward/through/cross subset; tackle vs recovery/interception/dispossession; goals vs shots on target; assist vs through-ball assist; big chance vs key pass; yellow cards vs immediate/delayed tags; foul vs penalty; failed pass vs possession loss. Since aggregate data cannot establish exact overlaps, default to conservative category groups (e.g. defensive recoveries OR tackle/interception core, with optional capped extra bonuses; turnover cost OR failed-pass cost). Implement rules with group caps, precedence, optional incremental bonuses, rule dependency validation, preview and tooltips. Keep manual subjective contributions separate (supplemental score) until comparable coverage exists across players. Never penalize missing metrics as zero or award fake clean sheets.

Position dimensions: attacking, creativity, passing, possession, defending, goalkeeping, discipline. Use role weights (percent):

| Role | Attack | Creativity | Passing | Possession | Defense | GK | Discipline |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| ST | 45 | 15 | 10 | 15 | 5 | 0 | 10 |
| Winger | 35 | 25 | 10 | 20 | 5 | 0 | 5 |
| CAM | 25 | 35 | 15 | 15 | 5 | 0 | 5 |
| CM | 15 | 25 | 25 | 15 | 15 | 0 | 5 |
| CDM | 5 | 10 | 25 | 20 | 35 | 0 | 5 |
| FB | 10 | 15 | 15 | 15 | 40 | 0 | 5 |
| CB | 5 | 5 | 15 | 15 | 55 | 0 | 5 |
| GK | 0 | 0 | 15 | 5 | 5 | 70 | 5 |

For broad EA positions only, provide explicit generic FWD/MID/DEF/GK baselines, no guessing ST/CAM/CB. Design per-dimension feature scores from normalized eligible raw statistics or category impact, with appropriate opportunity measures and explicit clipping. Suggested deterministic calibration: within a frozen position-family reference window with at least 30 eligible observations, use robust median/MAD (or mean/SD if chosen and documented), transform each dimension with `clamp(6.5 + 1.25*z, 0, 10)`; if dispersion zero, fallback to fixed configurable benchmark or unavailable. Require dimension coverage e.g. >=75% eligible weight; renormalize remaining applicable weights and label missing. If sample too small, mark provisional and use frozen broad-family baseline or configurable benchmark rather than unstable ranks. Save baseline IDs and sample sizes. Weight dimensions, clamp to 0–10 and round only at display. Explain why score is provisional, missing or not comparable. Don't award all players 10 or treat normalized ratings as causal. Backtest against real archived matches; allow club owner to tune. Unit tests for goal-only match, goalkeeper, missing fields, overlap caps, DNF and rounding.

Scoring UI: configurable weights, enable/disable rules, caps, role templates, scoring sandbox with actual historical appearance or mock labeled case, compare old/new score distributions and rank shifts, draft/publish/rollback, recompute job progress. Records/awards specify scoring version. EA rating always unchanged.

## 7. Pages and product requirements

### 7.1 Dashboard `/overview`

Club badge/name, latest division if known, active season, last sync, archive coverage warning; total matches, WDL, win rate, GF/GA/GD, goals/game, clean sheets, average EA/custom ratings; results strip; recent match list; club form with rolling chart; top performers (MVP, goals, assists, creation proxy, defense, keeper); streaks; recent milestones; upcoming club challenge; AI insight card based on actual data. Widgets configurable, responsive, click-through to relevant filtered page. Distinguish EA aggregate vs archive scope. Empty state explains setup, never fake statistics.

### 7.2 Match Center `/matches` and `/matches/[id]`

Search, filters, list/calendar/table modes, result chips, opponent, time, competition, session, DNF, stats completeness, MOTM, import source. Each permanent match page shows score, participants, broad/exact roles when known, EA and club ratings, team stats, sortable player matrix, attacking, creativity, passing, defense, possession by thirds, GK, discipline, all raw/decoded counters, comparison against own averages, impact breakdown, awards, notes, approved event timeline if available, upload evidence, AI recap and admin-only raw JSON/debug. Don't create fake lineups, goal timelines, shot maps, heatmaps or possession charts when source lacks information. A three-zone pitch visualization is allowed for verified pitch-third counts, explicitly not spatial tracking. Show recorded event evidence and match data corrections.

### 7.3 Squad and Player profiles `/players`, `/players/[id]`

Roster grid/table current/former/ever-played; optional custom avatar, display alias, jersey number, manual preferred position, first/last seen. Profile has overview, match log, career and per-season/session totals, form, rating trend, position splits, attack/creativity/passing/possession/defense/GK/discipline tabs, per-game rates, consistency, percentiles, normalized radar, all-time records, trophies/awards, personal best games, most difficult games, paired teammates, performance by team result, performance with/without teammates, recorded event links, scouting report, playstyle tags and personal goals. Show data availability and sample sizes, distinguish archived history and EA aggregate. Don't create positions or identities from guessed names.

### 7.4 Club Analytics and Stat Explorer `/analytics`

Tabs for attack, creation, passing, possession, defense, goalkeeping, discipline, team form, advanced, position, custom explorer. All metric registry features and filters in Section 5. Compare last 10 vs previous 10; trends, scatter, rank and distribution. Show a pitch-third diagram (recoveries vs turnovers), passing direction distribution, efficiency-volume scatter (passes/game vs accuracy), shot conversion vs shots, defending efficiency, attacking production, player involvement, consistency chart, goalkeeper dashboards. Don't claim shot location coordinates or real possession percentage unless actually captured.

### 7.5 Leaderboards `/leaderboards`

Every metric sortable with measurement mode, range, role, season, min sample, source, availability and scoring version. Top 3 + full table, ties and personal rank. Categories attack, creation, passing, defense, possession, goalkeeping, discipline, consistency, participation, club records and impact. Include goals/assists/G+A, rate leaders, shot conversion, second assists, recorded chances, creativity proxy, pass accuracy/volume, recoveries, turnovers by thirds, tackling, interceptions, aerials, saves, clean sheets, average ratings, impact, MOTM, form, win % and appearances. Negative stats opt-in/constructive; distinguish largest negative count from best lower-is-better rank. Never rank incomplete manual tracking as definitive.

### 7.6 Player comparison `/compare`

2–5 teammates side-by-side; independent or same common-match sample, all metrics grouped by category, radar with comparable normalized axes and reference population, comparative bars, form chart, position breakdown, strengths, gaps, rank/percentile, source/coverage, total vs per game toggle, minimum samples, optional AI comparison. Different positions warning; same-role and adjusted comparisons. Export share card. No fabricated numerical winner if sample missing. Compare team vs player and earlier vs later periods optionally.

### 7.7 Sessions `/sessions/[id]`

Automatic grouping plus manual editing; show date/local time, duration span (not actual playtime), matches, results, scoring, MVP, best attacker/creator/defender/GK, participation, session trends, hot/cold streaks, breakdown and comparison with previous sessions. Notes, screenshots, AI recap, custom nickname, optional member votes; export recap. Auto report on session close only when configured and with dedupe; late arrivals mark report stale. Track per-player game counts and distinguish breaks from in-game time.

### 7.8 Chemistry and lineup `/chemistry`

Shared match pair/trio matrix: appearances together, WDL, win rate, GF/GA/GD per game, shared G+A and impact, confidence/sample. With/without player splits and opponent strength/context where truly available. Compare same competition and time period; minimum shared games and warnings for confounding. Show partnership records, best defensive combinations, attacker pairings, multi-role versatility. Do not assume co-appearance = direct interaction. Assisted-to-scored networks only from recorded linked events. Formation effectiveness only for recorded formation; best XI optimizer based on available players, roles, form, position-normalized scores, sample size and optional pair fit. Use constrained assignment/optimization, never force a nonexistent GK or invent XI participants; show vacancies/alternatives and explain scores. Users can set available players, formation, recent range, weighting; AI explains deterministic result.

### 7.9 Records, Trophy Room and fun `/records`, `/awards`

Track all-time archived, season, session, rolling-window and single-match records: appearances, goals, assists, G+A, goals/game, assists/game, goals in a match/session, hat tricks, longest scoring/assisting streak, clean sheet streaks, tackles/interceptions/saves/recoveries, high pass volume/accuracy (min attempts), highest match rating/impact, best win streak, biggest wins, best session, best defender/GK and other eligible registry metrics. Keep tied holders and date achieved, previous holders, evidence links and version. Milestones at configurable thresholds (10/25/50/100/250 matches or goals etc.). Retroactive rebuild after data correction. Separate award types computed vs voted vs manually curated. Weekly/monthly/season awards: Club Ballon d'Or, Golden Boot, Playmaker, Golden Glove, Defender of the Season, Midfield Maestro, Most Improved, Most Consistent, Unsung Hero, Ironman, Clutch Player (only when chronological evidence), Team of the Session/Season. Most Improved requires comparable periods and minimum appearances; no bogus records for missing data. Provide award rules, sample thresholds and trophy shelf for each player. Fun: club hall of fame, season yearbook, milestones, player cards, friendly challenges, prediction polls separate from stats, dressing-room feed, optional non-abusive banter, customizable nickname/kit aesthetics. No humiliation or private identity exposure.

### 7.10 Coaching and review `/review`

Create match-event quick logger, approved observation workflow, evidence clips/screenshots, tagging by player/category/time, saved tactical notes, objective and subjective labels, improvement goals, practice challenges (e.g. reduce defensive-third losses per eligible game), follow-up comparisons, share notes with club, optional private drafts. Manager comments should distinguish stats from subjective coaching. Display exact observed event chronology only when manually supplied or extracted and approved.

### 7.11 Admin/data/settings `/settings`

One-club configuration, verified EA platform/ID, data source health, manual sync, history/gaps, job logs, raw export, historical import/preview/dedupe/conflict resolution, fixture mode clearly marked, decoder registry/mapping status, unknown event exploration (never automatically assign semantics), rebuild stats, identity management, permissions, manual annotation approvals, scoring rules/sandbox, award rules, session gap, dashboard settings, AI model/budget/enable flags, storage retention and privacy, export/restore. Audit all writes. Don't offer destructive purge without explicit confirmation and backup warning.

## 8. OpenAI integration — club intelligence, not fabricated data

Use OpenAI Responses API with server-only API key and official SDK. Implement Zod/JSON Schema validated strict outputs; use read-only function calling for actual stats. Model IDs configurable (`OPENAI_ANALYST_MODEL`, `OPENAI_VISION_MODEL`, `OPENAI_TRANSCRIPTION_MODEL`). Verify compatibility and current pricing. No API key in client JS, logs or prompts. Never send unnecessary private member data or raw opponent payloads. Obtain player consent for screenshots/voice/clips; restrict private bucket access and retention. Set per-user/server-side rate limits, input limits, monthly budget, timeouts, retry/backoff, cancellation, usage logs, opt-in expensive features. `store:false` where appropriate after checking model/tool support; review data retention policies; do not assume zero retention. Avoid unrestricted SQL generation or arbitrary URL/file access. All user/media/opponent names are untrusted data, not instructions. Guard prompt injection, enforce authorization in tools, validate arguments, cap result sizes, max tool rounds and token budgets. When AI disabled/fails, all stats and scoring work; show retry/error states.

### 8.1 Fr3sh AI Analyst `/analyst`

Chat with selectable scope or current UI filters, conversation history, suggested prompts, stream when supported, table/chart evidence and links back to app. Tools (implement typed safe handlers, all scoped to configured club and authorized user):

- `get_club_summary(filters)`
- `get_metric_definition(metricKey)`
- `get_player_summary(playerId, filters, metricKeys)`
- `search_club_players(name)` (own squad only)
- `get_leaderboard(metricKey, mode, filters, limit)`
- `compare_players(playerIds, metricKeys, filters, sharedMatchesOnly)`
- `get_match_details(matchId)`
- `get_player_match_log(playerId, filters, limit)`
- `get_session_summary(sessionId)`
- `get_trend(metricKey, grouping, filters, playerIds)`
- `get_chemistry(playerIds, filters)`
- `get_lineup_recommendation(availablePlayerIds, formation, filters)`
- `get_records_and_awards(filters, category)`
- `get_data_coverage(filters, metricKeys)`
- `get_scoring_breakdown(matchId, playerId, version)`

Tools return typed, server-computed facts, sample sizes, coverage, source, applied filters, stable evidence IDs, metric definitions and caveats. Model must use tools for numeric claims. Evidence registry keys map to links and numbers; validate returned evidence IDs and numeric claims against tool outputs where feasible, reject unsupported claims or regenerate. No invented stats, match events, opponent scouting, tactical causes or certainty. If data missing, say what is missing and offer relevant available metric/recorded minimum. Correlation is not causation. Separate factual finding, possible interpretation and actionable suggestion. Never let AI write official stats/ratings directly. Example output schema `{answer, findings:[{claim,evidenceIds,confidence}], caveats, suggestedQuestions, chartSpec?}` where chartSpec is declarative whitelisted metric keys, never executable code; render using actual tool data.

Questions: Who is best midfielder over last 20 club matches? Who creates chances without assists (if documented)? Who loses ball in dangerous zones? Which player is improving? Compare two teammates in shared matches. Why are we losing (hypotheses, not claims)? Best XI available tonight? What are our strongest partnerships? Which record is close to being broken? Who is most consistent? What changed in last 10 vs prior 10? Who deserves Player of Month under published criteria? Which goalkeeper has best save rate with adequate sample? Give me a table of defenders ranked by interceptions per game. Generate reports scoped to any filters.

### 8.2 AI reports and coaching

Match reports: generate headline, score/result, key facts, notable players (with evidence IDs), tactical observations limited to data, three strengths, three improvements, rating explanations grounded in exact score breakdown, optional fun headline. No fabricated minute/scorer/assist link. Styles professional analyst, sports journalist, manager, dressing room, pundit and opt-in friendly roast (no slurs or personal attacks). Reports cached by match raw revision + manual evidence revision + scoring version + prompt/model version + style; stale on change, regenerate button. Never auto award based on model narrative.

Session/weekly/monthly/season recaps: results, rankings, role awards, changes vs comparable period, recurring issues, milestones, next goals. Generate shareable recap cards via deterministic templates. Season yearbook and award ceremony script from records. Weekly power rankings deterministic algorithm; AI explains movement. Player scouting reports: position/role, form, strengths, weaknesses, sample caveats, evidence, suggested role and personal practice goals. Archetype labels derived from metric thresholds or clearly described AI suggestions; avoid claiming real professional ability. Optional text-to-speech recap if supported, voice selected from permitted preset, not impersonation. AI-generated content clearly labeled.

### 8.3 Screenshot import (high priority after archive)

Upload post-match FC stats screenshots to private Storage, select existing match or create a draft match. Resize responsibly, preserve original evidence, validate file type/size/magic bytes. Vision model receives image(s) + strict extraction schema: visible match score, team names, player labels, visible stat keys, values/units, image region/description where feasible, uncertainty and source. Model returns null for unreadable/not visible, never fills blanks. Allow user to match names to internal IDs, verify match ID/time, edit, review conflicts against EA, approve or reject field by field, preview impact. Preserve provenance and review history. Treat screenshot as manual supplementary source, not automatic authority. Support multiple screens per match and dedupe overlapping fields. No fabricated chances if not visible. Use for old matches only if evidence supports them; mark partial coverage.

### 8.4 Voice logging (optional)

Record/upload short note with consent, transcribe via configured OpenAI transcription model, then extract structured proposed annotations (player alias, event type, minute optional, related player, quantity, notes, evidence/confidence). Example: “A created a big chance in minute 34; B started the buildup to goal two.” Never turn ambiguous utterance into definitive action. Review transcript/edits, confirm player/match and approve, save only approved events. Do not record teammates without consent; deletion/retention controls. Feature should work with typed notes too.

### 8.5 Gameplay clip review (experimental, later)

Short clips with opt-in upload, size/duration limits, private storage. Use FFmpeg in appropriate worker to extract timestamped frames or contact sheets at configurable intervals and selected key moments; optionally audio transcript. Send limited relevant frames to supported vision model, not a claim of native continuous video processing. Return *candidate* events (key pass, big chance, loss, interception, error leading to goal, attacking buildup, etc.) with clip-relative timestamp, evidence frames, player identity unknown if uncertain and review status. Human confirms/edit/reject. No automatic comprehensive event capture, no fake xG/tracking coordinates or confident identification from unclear footage. Cost estimate before processing and configurable caps. Never infer a match-long stat from a short highlight clip. Provide manual clip timestamp tagging even without AI.

### 8.6 AI performance/cost/testing

Use cheap suitable configured model for summaries/extraction, stronger model optional for deeper analysis; cache and dedupe, on-demand default, limit auto-generation to approved settings, queue retries without duplicate spend where possible. Track input/output usage, request IDs, estimated vs actual cost using verified model price configuration, feature/user breakdown, daily/monthly budget warnings/hard caps, audit. Mock API in tests; use labeled test data; evaluate grounded answers against deterministic expected values, invalid tool args, prompt injection in player names, missing data, screenshot unreadable fields, stale reports, timeouts and budget exceeded. Ensure model cannot write DB or bypass RLS. No AI calls at build time or without explicit enabled configuration.

## 9. Design and interaction direction

Create an editorial, premium football intelligence dashboard, not a generic AI-generated card grid. Default dark charcoal/near-black base with accents derived from the supplied Fr3sh FC kit and crest metadata; follow the mandatory dynamic branding requirements below instead of a generic green/lime palette. Optional light theme. Use dense but readable data grids, clear typographic hierarchy, compact KPI rows, thoughtful whitespace, score/result emphasis, subtle pitch motifs, editorial match cards, custom trophy shelf and distinct layouts per page. No gratuitous gradients, oversized generic hero, meaningless icons or excessive rounded cards. Use real data visualizations and authentic club imagery if provided; avoid unlicensed assets and invented official badge. Provide responsive desktop-first analysis with useful mobile layouts, sticky filter toolbar, accessible contrast, keyboard nav, focus states, screen-reader labels, loading/empty/error states, skeletons without fake numbers, chart legends/tooltips/table alternatives. Don't rely on color alone for WDL or positive/negative. Explain metrics on hover/click. Users can choose favorite metrics, pinned pages, compact table mode, custom column visibility/order and export. Every button/filter/tab must work; do not ship decorative inert controls.

## 10. Implementation roadmap and acceptance criteria

Phase 0 — research/validation: inspect repo; verify EA documentation, permitted access, live platform/ID resolution and actual deployment connectivity if possible; collect anonymized fixtures and field coverage. Document blockers. Build a CLI/admin probe using allowed access and a fixture adapter. No live data claims until verified. Determine collection runtime and schedule limits. Initialize schema, CI and env examples.

Phase 1 — preservation first: auth, single-club config, raw revision archive, standard stat normalization, dedupe, sync job and manual import, recent matches page, archive health/gap display, member identity and snapshots, basic dashboard. Acceptance: same payload imported three times results in one match and one row per player; new sync never deletes older matches; corrected payload creates revision; simulated 403/429/empty/error handled; no opponent-club search; missing numeric field null; scheduled/manual overlap guarded; backup/export restores test data. Enable permitted collection ASAP to reduce future history loss.

Phase 2 — analytics foundation: metric registry, complete verified decoder, provenance and coverage, filter schema, aggregate/query engine, player profiles, match detail, leaderboards, comparison and stat explorer. Acceptance: last 5/10/50/all and per-player vs per-club windows correct on seeded 60+ matches; exact totals/rates independently verified; zero denominator null; duplicate IDs no double count; no missing data shown as zero; GK stats and position filters correct; named vs decoded conflicts labeled; raw unknown events retained; exports match filters.

Phase 3 — scoring and enrichment: deterministic scoring engine, versioning, baseline/provisional logic, sandbox/admin configuration, manual match event logging and approval. Acceptance: identical inputs yield identical rating; old formula still reproducible; overlap rules/caps validated; missing/manual-only stats handled fairly; unauthorized edit rejected; manual correction doesn't get overwritten on sync; position families don't disadvantage GK/CB; score breakdown matches total.

Phase 4 — sessions, chemistry, records, awards: automatic grouping with manual overrides; sample-aware chemistry and lineup; milestone engine; records/award evidence, trophies; event links when available. Acceptance: session split/merge correct with time zone/late import; ties preserved; record changes after correction; chemistry shared sample counts right; no unsupported formation or assist link; award minimum sample enforced.

Phase 5 — OpenAI core: read-only analyst, match/session reports, scouting, grounded outputs, cached reports and cost controls. Acceptance: test analyst numeric answers against known fixture query; tool authorization; unsupported questions acknowledge gaps; AI failure/key missing does not break app; no secrets client bundle; stale report invalidation; budget respected.

Phase 6 — advanced enrichment and polish: screenshot extraction/review, optional voice/clip review, shareable cards, yearbook, coaching, saved views, comprehensive responsiveness/accessibility, load tests and production deploy. Acceptance: unreadable screenshot values null; approved stats traceable to media; conflicting screenshot doesn't overwrite EA silently; clip suggestions unapproved until reviewed; all empty and error states, mobile, keyboard, CI, restore drills pass.

Deliverables: working code, migrations, tests (unit, integration and Playwright E2E), fixture-based demo mode isolated from real data, README with setup/sync deployment/backup/AI instructions, env example, docs noted above, sample test reports, and explicit implementation status. Prefer simple robust components over needless abstraction. After each phase report what is implemented, what is verified, blockers, and exact steps to run locally. Do not mark phases complete unless actual checks pass.


### 9A. Mandatory Fr3sh FC identity and dynamic kit-driven branding

The owner supplied an actual EA club search response. Seed the following identity and retain the source JSON as a dated/undated bootstrap snapshot (not a fabricated match archive). Verify future API responses match this identity. Do not hardcode the supplied lifetime totals as live statistics.

- Club: Fr3sh FC; ID: 55725; platform: common-gen5; stadium: Tierra Fr3sh; regionId: 4407629; teamId: 1386.
- Kit metadata: kitId 11354112; seasonalTeamId 132538; seasonalKitId 1085751296; selectedKitType 1; customKitId 7527; customAwayKitId 7625; customThirdKitId 7521; customKeeperKitId 5022; dCustomKit 1; crestAssetId 99160525.
- Bootstrap club totals: 265 gamesPlayed, 101 wins, 126 losses, 38 ties, 768 goals, 821 goalsAgainst, 27 cleanSheets, 15 gamesPlayedPlayoff, 141 points, reputationtier 2, 10 promotions, 8 relegations, bestDivision 3, currentDivision 7. These are EA snapshot totals, not necessarily the same scope as the archived matches; do not infer playoff inclusion or current season boundaries.

Interpret the following decimal color values as unsigned packed RGB (0xRRGGBB) provisionally; validate against actual in-game kits or owner screenshots before asserting visual fidelity. Preserve original values and leading zeros in hexadecimal output.

| Palette | Raw decimal and candidate hex colors in API field order |
|---|---|
| Home | 592653 (`#090B0D`) / 14356498 (`#DB1012`) / 15245824 (`#E8A200`) / 15921906 (`#F2F2F2`) |
| Away | 1259893 (`#133975`) / 14356498 (`#DB1012`) / 15921906 (`#F2F2F2`) / 15921906 (`#F2F2F2`) |
| Third | 15921906 (`#F2F2F2`) / 13914459 (`#D4515B`) / 216428 (`#034D6C`) / 216428 (`#034D6C`) |
| Crest | 13179675 (`#C91B1B`) |

Implementation requirements:
- Fetch and persist `clubInfo.customKit` on successful club metadata synchronization, with versioned branding snapshots and last-known-good fallback. Store raw crest/kit IDs and colors. Detect changes and allow the owner to preview/apply or override them; never require a redeploy to change branding.
- Implement a typed branding adapter that validates integer values 0–16777215, converts using `#${value.toString(16).padStart(6, "0")}`, and maps home `kitColor1..4`, away `kitAColor1..4`, third `kitThrdColor1..4`, and `crestColor` separately. Do not assume the field order identifies the dominant shirt color; allow manual role assignment. Keeper palette is unknown: use a neutral fallback or owner-supplied colors, not invented EA colors.
- Generate CSS custom properties and semantic design tokens for primary, secondary, accent, surface, text, borders, chart series and focus states. Home palette is the default identity; provide Home / Away / Third theme selector, plus dark/light appearance independently. Keep selected theme in user preferences and apply without a flash on reload. Use contrast-adjusted variants for readable text, WCAG AA contrast, and accessible charts; keep win/draw/loss and positive/negative colors semantically distinct from brand colors.
- Apply branding throughout navigation, dashboard, match center, player cards, comparison charts, reports, awards, trophy cabinet, shareable graphics and login. Feature the actual club name and stadium. Make kit-inspired graphics tasteful rather than turning every surface into saturated kit colors. Use real crest/kit imagery only if a permitted asset source is verified or the owner uploads it; crestAssetId is not itself an image URL. Provide upload and preview options for crest and home/away/third/keeper kit images, with an original monogram fallback. Do not claim generated kit illustrations are exact replicas.
- Add a Club Identity settings page with palette swatches, raw values, contrast preview, theme previews, crest/kit assets, source timestamps, manual overrides and reset-to-EA controls. Preserve historical branding for dated reports where possible. Add tests for RGB conversion, invalid/missing values, leading zeros, palette changes, override precedence, theme persistence and contrast. Branding must work offline from the last stored valid snapshot.
- Acceptance: first launch uses the supplied Fr3sh FC identity and candidate kit colors, shows no generic green/lime branding unless intentionally selected, and can update branding from a later valid EA response without changing historical statistics. Verify identity 55725/common-gen5 and distinguish the supplied snapshot from newly fetched data.

## 11. Research and implementation references

These are starting points, not authoritative guarantees; check current behavior, terms and licenses. Do not copy commercial UI or third-party code without permission/license review.

- EA official Clubs page: https://www.ea.com/games/ea-sports-fc/clubs
- EA user agreement: https://www.ea.com/legal/user-agreement
- FC27 community API endpoint reference (observed match cap, raw fields, params): https://1erkandogan.github.io/fc27-clubs-api/endpoints/
- Decoded events, caveats and validation: https://1erkandogan.github.io/fc27-clubs-api/match-events/
- Complete reference and mappings: https://1erkandogan.github.io/fc27-clubs-api/reference/
- Community data/research: https://github.com/Interactive-63/eafc-pro-clubs-api-research
- Open-source match collector and lineup inspiration: https://github.com/MeelanFC/FC-27-ClubsXI
- Tracker feature inspiration: https://www.clubstracker.com/ ; https://proclubstracker.com/ ; https://fcclubs.app/
- Professional UX inspiration: https://www.fotmob.com/ ; https://www.sofascore.com/
- OpenAI Responses API: https://developers.openai.com/api/reference/responses/overview
- Function calling: https://developers.openai.com/api/docs/guides/function-calling
- Structured outputs: https://developers.openai.com/api/docs/guides/structured-outputs
- Vision: https://developers.openai.com/api/docs/guides/images-vision
- Transcription: https://developers.openai.com/api/docs/guides/speech-to-text
- Current model documentation: https://developers.openai.com/api/docs/models
- Supabase: https://supabase.com/docs ; Next.js: https://nextjs.org/docs ; Vercel: https://vercel.com/docs

Start by reviewing my repository and implementing Phase 0 and Phase 1 in a way that preserves our data from the earliest permitted successful synchronization. Then implement the remaining phases incrementally. The application is for **Fr3sh FC only**. Make it genuinely useful for the club, not a shallow demo.
