# Fr3sh FC — Club Intelligence

Private, single-club analytics and match archive for Fr3sh FC. The app uses a local SQLite database and needs no hosted database account. The dashboard reads its archive summary from SQLite and does not show bootstrap lifetime totals as live match statistics.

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

The authenticated `/analytics` page currently reports score-derived team results, score coverage, goals for/against, clean sheets, recent matches, and exploratory aggregations of selected raw player fields. Its last-5/10/20/50 windows count club matches before excluding unscored fixtures from score-based rates. Player-field semantics remain unverified and are labeled accordingly.

Run checks:

```bash
npm test
npm run lint
npm run build
```

## Data and setup status

- `npm run db:init` creates the local SQLite schema and seeds the single-club identity. The dashboard reads match summaries from this database.
- `npm run db:backup` writes a consistent SQLite backup under `backups/` (or `BACKUP_DIRECTORY`). Keep another copy off this machine for disaster recovery.
- `.env.example` documents the local database path and future server-side configuration. No database URL, account, or credential is needed.
- This configuration is for a single Node.js host with a persistent local disk. Do not deploy it to Vercel/serverless storage or run multiple app instances against ephemeral disk; the archive file must remain on durable storage.
- The app uses one local owner account and binds to loopback. Keep it on localhost; this is not multi-user authentication or a supported public deployment.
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
