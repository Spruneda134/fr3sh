# Data recovery and preservation

## Current state

The application initializes a local SQLite archive at `data/fr3sh-fc.sqlite` on the first `npm run db:init` or dashboard request. Manual imports retain the exact uploaded JSON and append match revisions; the bootstrap seed contains identity metadata only and does not fabricate match history. Do not assume the owner's lifetime totals can recover match history.

## Required archive policy

- Preserve original authorized payloads before parsing and retain changed payloads as immutable revisions.
- Never delete archived matches because a later EA response omits them.
- Identify an EA match by `(edition, platform, club ID, EA match ID)` and an appearance by `(match ID, player ID)`.
- Record content hashes, source, received time, decoder version, import/sync job, and sanitized diagnostics.
- Keep manually approved facts from being overwritten by later EA refreshes. Record corrections and their provenance.
- Keep opponent context limited to matches involving Fr3sh FC; do not build a searchable opponent roster.

## Backup and restore runbook

Run `npm run db:backup` to create a transaction-consistent SQLite backup in `backups/`. Configure `BACKUP_DIRECTORY` to select another destination. Copy backups to owner-controlled storage on a separate device before enabling production ingest; a backup on the same disk is not disaster recovery. SQLite uses WAL mode; do not copy only the main database file while the app is running.

## Safe restore

Restore into a new path; this command never overwrites an existing destination:

```bash
npm run db:restore -- "backups/fr3sh-fc-<timestamp>.sqlite" "data/restored.sqlite"
```

The restore command checks SQLite integrity, foreign keys, archive schema compatibility, and every stored raw-payload hash. It restores through SQLite's backup API, applies supported schema migrations to the copy, compares archived row counts and raw-data digests, and revokes sessions in the restored copy. Review the printed counts before switching `DATABASE_PATH`; stop the app before changing its active database. Keep the original backup and active database until the restored copy has been checked.

After the first real collection, a new local backup was restored to a temporary separate copy and passed verification at schema version 3, including 10 matches, 6 players, 10 raw revisions, and 2 import batches. The temporary restore copy was removed; the local backup remains. Automated round-trip tests also verify raw payload hashes.

After the club-overall collection, a later local backup was restored and checked with 10 matches, 6 players, 10 revisions, and 3 import batches. It remains on the same device and is not an off-device backup.

Off-device backup scheduling is not configured. An owner-operated recovery from off-device storage remains to be rehearsed.
