# EA Clubs API and collection status

## Status and observed access

EA's Clubs API is undocumented and is not treated as a supported public contract. On 2026-12-10, a PowerShell `Invoke-WebRequest` GET from the development execution environment to `clubs/matches` with `platform=common-gen5`, `clubIds=55725`, `maxResultCount=10`, and each of `leagueMatch`, `friendlyMatch`, and `playoffMatch` returned HTTP 403. The precise denial reason and response body were not established. This does **not** prove universal inaccessibility, an account restriction, or that the user's browser cannot access EA. The owner reports successfully viewing club information in a browser; the precise URL and response have not been independently checked here.

On 2026-12-11, the owner reported running the diagnostics locally: the Node club-info diagnostic reported HTTP 200, `application/json`, and a matching club ID and name; the Node league-match diagnostic reported HTTP 200 and 10 match objects containing the configured club. These are owner-reported results, not raw payloads inspected here. They do not establish edition, permission, the cause of the earlier 403s, other match types, historic completeness, or future availability.

The owner subsequently ran the local league collector successfully. A read-only archive check confirmed 10 match rows, 54 player appearances, 10 raw match revisions, and both original response batches. All 216 values across the four encoded event-counter keys in the 54 appearance records matched the saved match payloads; their meaning has not been validated. The own-club goals-against field agreed with the opponent goals field in all 10 matches, a consistency check rather than proof of semantics. All 10 matches were new, so a possible history gap is recorded. This does not establish how many matches, if any, are missing.

On 2026-12-11, the local Node collector also successfully fetched `clubs/overallStats` after checking club identity. EA's response was saved as an exact raw batch and a separate club snapshot. This supplies aggregate fields, not missing match records. Its edition, competition scope, and overlap with playoff totals are not independently verified.

The current app had no live EA transport at the time of those requests: this was a standalone probe, not a failure of an implemented sync. The request used standard PowerShell with an `Accept: application/json` header, not browser cookies or a browser transport. Differences in endpoint, client, network or EA's edge policy are possible causes, **not confirmed explanations**. EA's [user agreement](https://www.ea.com/legal/user-agreement) limits use and extraction of data unless authorized or permitted by law; a successful request alone does not establish permission.

## Local diagnostic

From the project directory, after confirming the request is permitted:

```powershell
npm run ea:diagnose
```

This makes one read-only Node `fetch` request to `clubs/info` for `55725/common-gen5` with a 15-second timeout. It sends no EA credentials, does not follow redirects, retry, or write archive data. It reports HTTP status, content type, `Retry-After` when supplied, network errors, and whether the returned club ID and name match. Only after a permitted, successful info diagnostic, optionally check the separate league-match endpoint:

```powershell
npm run ea:diagnose -- matches
```

This is a separate one-request check, not an import. An empty response is distinct from an error and does not prove complete coverage. Stop on 403 or 429 and honor any `Retry-After`. For comparison, record the browser endpoint URL without credentials or cookies, the diagnostic endpoint and sanitized status; never share passwords, cookies, or private player records in diagnostic output. A matching club-info result verifies only the returned name and ID for the requested platform, not the edition, match endpoint, permission, or ongoing access.

## Local collection

After confirming that collection is permitted and the configured edition and platform match the response source, run from the project directory:

```powershell
npm run ea:collect
```

This checks the configured club ID and name using `clubs/info`, then makes one `leagueMatch` request with a maximum of 10 results, using the same standard Node transport as the diagnostic. It does not send credentials, follow redirects, imitate another client, or retry. A 403 stops collection; a 429 stops collection and reports `Retry-After` if provided. Manual collection of another match type is explicit:

```powershell
npm run ea:collect -- friendlyMatch
npm run ea:collect -- playoffMatch
```

Each invocation is independent, so do not run the next one after a denial or before the specified retry period. This local command does not schedule future collections. The command displays its destination SQLite path: CLI tools use the `DATABASE_PATH` **process environment variable** or the default `data\fr3sh-fc.sqlite`; they do not automatically load `.env.local`. If the app uses a custom path from `.env.local`, set the same value in the terminal before running the collector.

To capture EA-reported club overall totals separately, when permitted:

```powershell
npm run ea:collect-overall
```

This performs the same identity check, then makes one `clubs/overallStats` request and archives its original response and club snapshot. Identical original batches are deduplicated, while each successful observation receives its own timestamped snapshot. It uses the same overlap guard, timeout, and stop-on-denial behavior as match collection. The dashboard labels these totals separately from archived matches; they cannot restore missing match details or establish archive completeness.

The identity response is archived after identity validation. Each club-scoped, valid-JSON match response is archived verbatim before detailed normalization; if normalization fails, the raw batch is retained and the run is marked failed. A successful empty response is retained but creates no matches. Successful imports mark their source `ea_api`, deduplicate match IDs, retain original raw match and encoded event fields, and update the dashboard. No direct response data or player names are printed. A full batch of 10 entirely new matches produces a possible-gap warning, not a missing-match count. The dashboard retains that warning even after later successful collections. It cannot retrieve history that the endpoint no longer returns.

Overlapping EA collections are rejected. If a collector was interrupted, first ensure its process is no longer running, then use the exact run ID printed by the next collection attempt:

```powershell
npm run ea:recover -- <interrupted-run-id>
```

Recovery refuses a process that still exists and leaves saved raw data intact. If a PID was reused, it may conservatively refuse; do not terminate an unrelated process. Back up regularly using `npm run db:backup` and keep an off-device copy.

## Hosted collection and recovery

The hosted collector is separate from the local SQLite commands. Follow the [hosted setup](../README.md#automatic-hosted-league-collection) and confirm permission before starting it. Its first owner-initiated run checks the configured identity and requests recent league matches from the production region. Only a fully successful run enables Vercel's 15-minute schedule in that same region; a different region does not make an EA request. Each scheduled run makes one info request followed by one league request, without redirects or retries. The schedule requires Vercel Pro and a private `CRON_SECRET`; deployment alone does not enable EA requests.

The collector stores original club-scoped JSON before match normalization, along with raw revisions and encoded event fields. An empty successful response is retained. A PostgreSQL advisory lock and a persistent running record prevent overlapping runs, including across deployments. If a function is interrupted, the running record conservatively prevents new runs; there is no automatic stale-lock expiry. Any failure pauses further collection. In particular, HTTP 403 or 429 blocks it persistently, even if a later cron invocation runs. Check server logs and honor `Retry-After`; never bypass a denial or retry until access is explicitly permitted.

After investigating and resolving a failure, an owner can reset the control state in the private Supabase SQL Editor. For a 403, do not reset unless EA access is explicitly permitted; for a 429, first wait at least the reported `Retry-After` and confirm collection is permitted. For an interrupted run, first verify in Vercel logs that the function has stopped and no denial or rate limit was received. Wait at least 10 minutes from its start; the configured maximum function duration is five minutes. If the outcome is uncertain, leave collection paused. The following transaction does not delete archived data and refuses to reset while a recent hosted run is active:

```sql
begin;
select pg_advisory_xact_lock(55726);
update fr3sh.sync_runs
set status = 'failed', completed_at = now(),
    sanitized_error = 'Interrupted hosted collection reviewed by owner.'
where source = 'ea_api' and status = 'running'
  and item_counts_json::jsonb ->> 'collector' = 'hosted-ea-v1'
  and started_at < now() - interval '10 minutes';
update fr3sh.sync_runs
set status = 'pending', completed_at = null, sanitized_error = null,
    item_counts_json = '{"collectorControl":"hosted-ea-v1"}'
where id = 'hosted-ea-collection-control-v1'
  and status in ('pending', 'succeeded', 'failed', 'blocked')
  and not exists (
    select 1 from fr3sh.sync_runs
    where source = 'ea_api' and status = 'running'
      and item_counts_json::jsonb ->> 'collector' = 'hosted-ea-v1'
  )
returning status;
commit;
```

Confirm the second update returned `pending`, then sign in and start collection again. It rechecks identity and match access in the current production region before enabling the schedule. The hosted path and production-region EA connectivity have not yet been verified live. Vercel scheduling is best-effort; skipped runs, unavailable services, the ten-match cap, and unsupported match types can leave gaps. Monitor status and maintain independent backups.

## Community research and compatibility

- [fc27-clubs-api endpoint reference](https://1erkandogan.github.io/fc27-clubs-api/endpoints/) and [Python HTTP implementation](https://github.com/1erkandogan/fc27-clubs-api/blob/main/src/fc_clubs_api/_http.py) report club-info as an object keyed by club ID, and match responses as arrays with `clubs`, `players`, and `aggregate` keyed by club ID. Per-player `match_event_aggregate_*` strings contain encoded event counters. The authors report a ten-match limit, default five, no pagination, and `null` or `[]` for empty matches; these are observations, not EA guarantees.
- [proclubs-sdk client](https://github.com/alex-jordan547/proclubs-sdk/blob/main/src/client.ts) uses typed endpoint wrappers, validation and an injectable transport; its [schemas](https://github.com/alex-jordan547/proclubs-sdk/blob/main/src/schemas.ts) accept unknown fields and nullable match club details. Its [FC 27 compatibility notes](https://github.com/alex-jordan547/proclubs-sdk/blob/main/docs/guides/fc27-api-changes.mdx) report platform changes, possible club-ID reuse and no edition selector. A stored ID and URL alone do not prove edition or identity.
- [EA FC Pro Clubs API Research](https://github.com/Interactive-63/eafc-pro-clubs-api-research) documents raw endpoints and community event hypotheses with differing confidence. These mappings are not official and have not been validated against this club. No event decoder or community table is copied into the application.
- The Python project and SDK describe client-dependent access behavior; the SDK uses a browser-profile transport by default. We have **not** established that this explains our 403 and do not imitate a browser or use that transport to evade restrictions. Both projects are MIT-licensed; no license was found for the research repository. The diagnostic uses built-in Node fetch and stops at access denial.

The original importer accepted only a project-specific mapped manifest, not the raw response shapes described above; there was no EA collection client. The current importer accepts raw `clubs/info` and nonempty `clubs/matches` JSON as well as that manifest. The opt-in local collector has archived one real league response; the hosted scheduler has not yet been verified live. Other EA response types, official event decoding, and verification of response edition/platform remain unverified or unimplemented. See [IMPORT_FORMAT.md](./IMPORT_FORMAT.md) for precise import rules and limitations.

Before enabling collection:

1. Review EA's current user agreement and confirm the intended use is permitted.
2. Use an authorized client/runtime and verify the returned club exactly matches Fr3sh FC, club ID `55725`, platform `common-gen5`.
3. Do not evade access controls, rotate proxies, or work around 403 responses. Honor 429 and `Retry-After`.
4. Record sanitized request status, response hash, timestamp, and decoder version. Never store EA login credentials.
5. Verify match identity, timestamps, fields, coverage, and repeated-pull behavior against real responses before presenting data.

Observed routes to investigate, not working guarantees:

| Route | Observed parameters | Intended use |
|---|---|---|
| `/allTimeLeaderboard/search` | `clubName`, optional `maxResultCount` | One-time exact identity verification |
| `/currentSeasonLeaderboard/search` | `clubName` | Optional season data |
| `/clubs/info` | `clubIds` | Club metadata and kits |
| `/clubs/overallStats` | `clubIds` | Club aggregate snapshots |
| `/members/stats` | `clubId` | Current member snapshots |
| `/members/career/stats` | `clubId` | EA-reported career totals |
| `/clubs/matches` | `clubIds`, `matchType`, `maxResultCount` | Recent match responses |
| `/club/playoffAchievements` | `clubId` | Optional playoff information |

Community reports describe separate `leagueMatch`, `friendlyMatch`, and `playoffMatch` queries and a small recent-match cap. These behaviors must be independently verified; aggregate totals cannot reconstruct historical match rows. When automated collection is not permitted or available, use authorized exports, evidence-backed imports, or manual history with explicit source and confidence.

## Bootstrap snapshot

The owner supplied club identity, kit metadata, and lifetime aggregate totals in the project brief. These values are retained as a bootstrap snapshot only. They are not a live response, do not establish archived coverage, and must not be added to archived-match totals. Candidate palette RGB interpretation is provisional; refer to `docs/ROADMAP.md` for current implementation status.

## Research references

- [EA Clubs](https://www.ea.com/games/ea-sports-fc/clubs)
- [EA User Agreement](https://www.ea.com/legal/user-agreement)
- [FC 27 community endpoint observations](https://1erkandogan.github.io/fc27-clubs-api/endpoints/)
- [Community event mapping notes](https://1erkandogan.github.io/fc27-clubs-api/match-events/)

The community references are observations, not EA guarantees. Review licensing and attribution before porting any third-party mappings or code.
