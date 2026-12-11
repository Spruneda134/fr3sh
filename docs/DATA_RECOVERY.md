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

## Copying the archive to the private Postgres schema

The Supabase SQL Editor script creates an empty `fr3sh` schema. The following
one-time migration copies the local archive to that schema. The application must
also be configured and redeployed as described in the README; migration alone
does not update the deployed site. Do not run the schema script again if it has
already succeeded.

1. Stop local collection/imports, run `npm run db:backup`, and keep the backup
   on separate owner-controlled storage. Run `npm install` after pulling these changes.
2. In Supabase, obtain a private PostgreSQL connection string for the project,
   using the connection pooler if the direct endpoint is not reachable. The
   database role must own or be permitted to lock, read and write the `fr3sh`
   tables. Do not use an anon key or put credentials in chat, source control,
   or a `NEXT_PUBLIC_` variable. The script enforces certificate-verified TLS.
3. In a trusted PowerShell terminal in the project directory, enter the copied
   URL and the actual database password at the separate hidden prompts. Leave
   the URL's password placeholder unchanged; the script inserts and URL-encodes
   the password. Do not paste either value into chat.

   ```powershell
   $url = Read-Host "Paste the Supabase connection string" -AsSecureString
   $password = Read-Host "Enter the database password" -AsSecureString
   $urlPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($url)
   $passwordPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($password)
   try {
     $env:FR3SH_POSTGRES_URL = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($urlPtr)
     $env:FR3SH_POSTGRES_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPtr)
     npm run db:migrate-postgres
   } finally {
     Remove-Item Env:\FR3SH_POSTGRES_URL, Env:\FR3SH_POSTGRES_PASSWORD -ErrorAction SilentlyContinue
     [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($urlPtr)
     [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPtr)
   }
   ```

`DATABASE_PATH` selects the local source if it is not the default
`data\fr3sh-fc.sqlite`. The command opens SQLite read-only, checks its integrity,
club identity and raw hashes, and uses one Postgres transaction. It refuses to
overwrite a populated destination and verifies inserted values and row counts.
Original JSON is preserved; owner credentials are copied but existing browser
sessions are deliberately not copied. The source remains in place. If the
connection fails during commit, inspect the destination before retrying; do not
delete or overwrite data to force a rerun. A successful migration does not
recover older matches that were never collected.

The original EA importer incorrectly stored an unknown `is_complete` value as
zero. New imports preserve it as null. After migrating an affected archive, run
`supabase/migrations/20261211001000_correct_unknown_ea_completion.sql` in the
Supabase SQL Editor to correct only matches whose retained EA revisions
unambiguously report the unknown state. The original JSON is unchanged. Older
SQLite archives are not modified by this Postgres correction and may still
contain the incorrect derived value.

### Certificate verification failure

If the connection fails with `self-signed certificate in certificate chain`,
download the project's CA certificate from Supabase **Database Settings > SSL
Configuration > Download Certificate**. Before launching the migration, set
`NODE_EXTRA_CA_CERTS` to the downloaded certificate's absolute path. Node reads
this variable at process startup and adds the certificate to its trusted CAs;
the migration still verifies the certificate and hostname. Only trust a
certificate obtained directly from the project's Supabase dashboard. If the
error persists, investigate the certificate chain or network interception; do
not disable TLS verification.
