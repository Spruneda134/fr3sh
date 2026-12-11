# Fr3sh FC — Club Intelligence

Single-club analytics and match archive for Fr3sh FC. Local development uses SQLite; a hosted deployment can use the private Postgres archive. Hosted dashboards are public, while owner sign-in protects imports. Bootstrap lifetime totals are not presented as archived match statistics.

## Local development

Requirements: Node.js 22 or newer and npm.

```bash
npm install
npm run db:init
npm run auth:setup
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).
`npm run auth:setup` prints a generated owner password once. Save it in a password manager before closing the terminal. Use `npm run auth:reset` to replace it and revoke current sessions.

The database defaults to `data/fr3sh-fc.sqlite`. Override it with `DATABASE_PATH` in `.env.local`; relative paths resolve inside `data/`, while absolute paths are also accepted. SQLite and its WAL files are excluded from Git.

After signing in, the Overview accepts authorized original EA `clubs/info` and `clubs/matches` JSON responses as well as a validated manifest; see [docs/IMPORT_FORMAT.md](./docs/IMPORT_FORMAT.md) for supported shapes and preservation behavior. The starter template contains no sample match data. The local owner session is required for dashboard data and imports.

To check permitted EA connectivity from this machine, run `npm run ea:diagnose`. After a successful info check, `npm run ea:diagnose -- matches` checks league matches separately. Each makes one read-only request and does not import data; stop on 403 or 429. See [docs/EA_API.md](./docs/EA_API.md) for what the result can and cannot establish.

After confirming permission and the source edition, `npm run ea:collect` checks club identity and imports up to 10 recent league matches into the local archive. It stops on 403/429 and does not schedule future collections. For other match types, interrupted-run recovery, custom database paths, and limitations, see [docs/EA_API.md](./docs/EA_API.md).

The `/analytics` page reports score-derived team results, score coverage, goals for/against, clean sheets, recent matches, and exploratory aggregations of selected raw player fields. Its last-5/10/20/50 windows count club matches before excluding unscored fixtures from score-based rates. Player-field semantics remain unverified and are labeled accordingly.

## Hosted Postgres deployment

The Supabase SQL script and migration procedure are documented in [data recovery](./docs/DATA_RECOVERY.md). After the archive is migrated, configure the following **server-side** environment variables in the hosting dashboard:

- `FR3SH_POSTGRES_URL`: the private **transaction pooler** PostgreSQL connection string from Supabase Connect. Copy the complete string, including the pooler hostname and username; the direct database endpoint may not be reachable from Vercel.
- `FR3SH_POSTGRES_PASSWORD`: the database password as plain text in the hosting dashboard's secret environment configuration. The app inserts and URL-encodes it, so the connection string may retain its password placeholder. Alternatively, omit this variable and include the URL-encoded password in the connection string.
- `FR3SH_POSTGRES_CA`: the complete CA certificate downloaded from the project's Supabase Database Settings, including its PEM header and footer. TLS certificate and hostname verification remain enabled.

Never use a `NEXT_PUBLIC_` prefix, commit these values, or paste credentials into chat. Configure the variables for the intended deployment environment and redeploy. Vercel refuses to fall back to ephemeral SQLite if the URL is missing. Hosted dashboards are public and include club player names, selected player-field aggregates, and match opponent names; raw response batches, owner credentials, and sessions are not exposed publicly. Sign in with the owner password that was migrated from SQLite to use imports. Existing sessions are not migrated.

### Automatic hosted league collection

The collector is disabled until the owner explicitly starts it. After confirming the intended EA use is permitted and the configured edition and platform are correct:

1. Deploy these changes on Vercel Pro. The included cron runs every 15 minutes; Vercel Hobby does not support this frequency.
2. Set a random `CRON_SECRET` in Vercel for **Production** (32–128 letters, digits, `_` or `-`). For example, generate one privately with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Never share or commit it. Redeploy after setting it, and enable Vercel system environment variables so the runtime can identify its region.
3. Sign in as owner on the production site. Under **Collection status**, select **Start automatic collection**. This checks club identity, saves a recent league response, and enables the schedule only if both requests and the archive writes succeed.
4. Check the displayed status and Vercel logs after the first scheduled run. The production region's EA access has not yet been verified. A 403, 429, or other failure pauses collection; see [EA collection recovery](./docs/EA_API.md#hosted-collection-and-recovery) before taking further action.

Only the most recent 10 league matches are requested per run; friendlies, playoffs and older missing matches are not automatically collected. The original response and encoded event fields are retained, but historical completeness and event meanings remain unverified. Local `ea:collect` still writes SQLite, not Postgres. Keep independent backups of both databases. Vercel uploads are limited to 4 MiB by this app to stay below the platform's default request limit. Do not rerun the initial migration against a populated destination.

Run checks:

```bash
npm test
npm run lint
npm run build
```

## Data and setup status

- `npm run db:init` creates the local SQLite schema and seeds the single-club identity. The dashboard reads match summaries from this database.
- `npm run db:backup` writes a consistent SQLite backup under `backups/` (or `BACKUP_DIRECTORY`). Keep another copy off this machine for disaster recovery.
- `.env.example` documents local SQLite and optional server-only Postgres configuration.
- SQLite requires a single Node.js host with durable local storage; it is not suitable for Vercel/serverless storage.
- The hosted app uses a single migrated owner account; it is not multi-user authentication. Local `auth:reset` changes only SQLite, not the hosted password.
- EA Clubs is undocumented. Verify permission, exact identity, schema, and runtime access before enabling sync. A 403 must remain blocked; never evade access controls.
- The supplied club identity, kit metadata, palette, and aggregate totals are bootstrap information only. Palette interpretation is provisional; no live statistics or match rows are fabricated.

See [docs/ROADMAP.md](./docs/ROADMAP.md) for verified, blocked, and future work. The product requirements and research starting points are in `fr3sh-fc-copilot-master-prompt.md`.

## Documentation

- [Architecture](./docs/ARCHITECTURE.md)
- [EA API status](./docs/EA_API.md)
- [Statistical data contract](./docs/STAT_DICTIONARY.md)
- [Scoring](./docs/SCORING.md)
- [AI analyst](./docs/AI.md)
- [Roadmap](./docs/ROADMAP.md)
- [Data recovery](./docs/DATA_RECOVERY.md)
