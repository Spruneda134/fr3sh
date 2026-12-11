# Architecture

## Current state

The application is a Next.js App Router project using strict TypeScript and Tailwind CSS. Its dashboard reads match counts and score summaries from a local SQLite archive; the supplied Fr3sh FC identity and candidate kit colors are also displayed. `src/lib/club-identity.ts` holds the typed bootstrap identity and packed-RGB adapter.

`src/lib/database-core.ts` defines the SQLite schema, constraints, bootstrap seed, and database initialization. `src/lib/database.ts` is the server-only process singleton. The default database is `data/fr3sh-fc.sqlite`; set `DATABASE_PATH` to use another persistent local path. SQLite WAL, foreign keys, a busy timeout, full synchronous writes, and owner-only POSIX file permissions are configured.

The Supabase SQL script creates an empty, private Postgres schema; the migration command copies the local archive separately. When `FR3SH_POSTGRES_URL` is configured, hosted pages use server-side Postgres queries and owner-protected Postgres imports. TLS verification remains enabled. Vercel fails closed without the URL rather than using ephemeral SQLite. Hosted dashboard and selected player aggregates are public; raw batches, credentials, sessions, and imports are not. An owner may activate a region-verified, secret-protected 15-minute hosted league collector; PostgreSQL run records prevent overlap and persistently pause it after failure. Hosted EA connectivity remains unverified.

## Intended data flow

1. The owner submits an authorized original EA matches/club-info response or a versioned manual-import manifest, or explicitly runs the local EA collector. The collector checks club identity before retrieving one match type and stops on denial or rate limiting. A provider adapter converts supported match responses into the common archive contract; the separate club-info path records a snapshot.
2. The exact uploaded JSON is archived and hashed before import; each accepted match revision is content-hashed.
3. Zod validates the manifest and configured single-club identity. Raw EA imports confirm the club key but assign edition/platform from local configuration; these are not verified from the response. IDs remain text; unsafe numeric identifiers and malformed scores are rejected, and missing values stay null.
4. A single SQLite transaction upserts stable match/player identities and appends changed raw revisions. Repeated imports do not duplicate matches or appearances; prior revisions remain immutable.
5. Server-side queries produce scoped summaries. The dashboard reads aggregate match counts and score-derived W-D-L only.

Collection, normalization, scoring, analytics, and AI must remain independent from UI rendering. The score-only analytics calculation is shared by both databases and keeps unscored-match coverage explicit. Player-stat aggregations report missingness, invalid values, and appearance coverage; these are not treated as verified EA metrics. SQLite requires a single host with durable storage. The Postgres path uses a server-side connection, transactional imports and database-backed owner sessions.

## Trust and current limitations

- Club ID `55725`, platform `common-gen5`, stadium, kit metadata, candidate colors, and lifetime totals are owner-supplied bootstrap data, not verified live EA data.
- The candidate colors are treated as packed RGB in the documented field order. Dominant color roles and visual accuracy have not been verified.
- Earlier standalone EA match requests returned 403 in this execution environment. The owner reports successful local diagnostics and collected 10 league matches locally. Hosted scheduling is opt-in and EA access from the deployment region remains unverified.
- The dashboard deliberately shows no fixture-backed or bootstrap totals as match archive statistics.
- There are no invites, member roles, or remote identity provider. Local owner password resets do not update Postgres.

## Security boundaries

The product is single-club only. Raw archive information must be kept on trusted, access-controlled storage. Owner passwords are generated locally, salted and hashed with scrypt; browser sessions are opaque random tokens stored hashed and sent only in HttpOnly, SameSite=Strict cookies. Public hosted views expose only their explicitly rendered match and player aggregates. Future sync handlers must authenticate, validate payload sizes, log sanitized errors, and preserve originals. Backups must be stored separately from the active database.
