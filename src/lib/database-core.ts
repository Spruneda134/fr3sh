import Database from "better-sqlite3";
import { mkdirSync, chmodSync } from "node:fs";
import path from "node:path";
import { clubBootstrapSnapshot, clubIdentity } from "./club-identity";

const INITIAL_SCHEMA_VERSION = 1;
const RAW_IMPORT_SCHEMA_VERSION = 2;
export const CURRENT_SCHEMA_VERSION = 3;

const schema = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS club_config (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    club_name TEXT NOT NULL,
    ea_club_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    game_edition TEXT NOT NULL,
    stadium TEXT NOT NULL,
    timezone TEXT NOT NULL,
    bootstrap_snapshot_json TEXT NOT NULL CHECK (json_valid(bootstrap_snapshot_json)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS sync_runs (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('ea_api', 'manual_import')),
    status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'succeeded', 'partial', 'failed', 'blocked')),
    started_at TEXT NOT NULL,
    completed_at TEXT,
    newest_match_at TEXT,
    item_counts_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(item_counts_json)),
    sanitized_error TEXT
  );

  CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY,
    edition TEXT NOT NULL,
    platform TEXT NOT NULL,
    club_id TEXT NOT NULL,
    ea_match_id TEXT,
    competition TEXT NOT NULL,
    season_id TEXT,
    played_at TEXT,
    opponent_name TEXT,
    own_score INTEGER CHECK (own_score IS NULL OR own_score >= 0),
    opponent_score INTEGER CHECK (opponent_score IS NULL OR opponent_score >= 0),
    declared_result TEXT CHECK (declared_result IS NULL OR declared_result IN ('win', 'draw', 'loss', 'unknown')),
    score_result TEXT GENERATED ALWAYS AS (
      CASE
        WHEN own_score IS NULL OR opponent_score IS NULL THEN NULL
        WHEN own_score > opponent_score THEN 'win'
        WHEN own_score = opponent_score THEN 'draw'
        ELSE 'loss'
      END
    ) STORED,
    source TEXT NOT NULL CHECK (source IN ('ea_api', 'manual_import', 'manual_entry')),
    is_complete INTEGER CHECK (is_complete IS NULL OR is_complete IN (0, 1)),
    is_abandoned INTEGER NOT NULL DEFAULT 0 CHECK (is_abandoned IN (0, 1)),
    data_quality_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data_quality_json)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE UNIQUE INDEX IF NOT EXISTS matches_external_identity_uq
    ON matches (edition, platform, club_id, ea_match_id)
    WHERE ea_match_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS matches_played_at_idx ON matches (played_at DESC, id);
  CREATE INDEX IF NOT EXISTS matches_competition_played_at_idx
    ON matches (competition, played_at DESC);

  CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    external_namespace TEXT NOT NULL,
    external_player_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    preferred_name TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    first_seen_at TEXT,
    last_seen_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (external_namespace, external_player_id)
  );

  CREATE TABLE IF NOT EXISTS player_match_stats (
    match_id TEXT NOT NULL REFERENCES matches (id) ON DELETE RESTRICT,
    player_id TEXT NOT NULL REFERENCES players (id) ON DELETE RESTRICT,
    raw_stats_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(raw_stats_json)),
    normalized_stats_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(normalized_stats_json)),
    source TEXT NOT NULL CHECK (source IN ('ea_api', 'manual_import', 'manual_entry')),
    availability_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(availability_json)),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (match_id, player_id)
  );

  CREATE TABLE IF NOT EXISTS match_raw_revisions (
    id TEXT PRIMARY KEY,
    match_id TEXT REFERENCES matches (id) ON DELETE RESTRICT,
    sync_run_id TEXT REFERENCES sync_runs (id) ON DELETE SET NULL,
    edition TEXT NOT NULL,
    platform TEXT NOT NULL,
    club_id TEXT NOT NULL,
    external_match_id TEXT,
    source TEXT NOT NULL CHECK (source IN ('ea_api', 'manual_import')),
    payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
    raw_payload_json TEXT NOT NULL CHECK (json_valid(raw_payload_json)),
    decoder_version TEXT NOT NULL,
    received_at TEXT NOT NULL
  );

  CREATE UNIQUE INDEX IF NOT EXISTS match_raw_revisions_match_hash_uq
    ON match_raw_revisions (match_id, payload_sha256)
    WHERE match_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS match_raw_revisions_received_at_idx
    ON match_raw_revisions (received_at DESC);

  CREATE TABLE IF NOT EXISTS club_snapshots (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('ea_api', 'manual_import')),
    captured_at TEXT NOT NULL,
    snapshot_values_json TEXT NOT NULL CHECK (json_valid(snapshot_values_json)),
    availability_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(availability_json)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS member_snapshots (
    id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL REFERENCES players (id) ON DELETE RESTRICT,
    source TEXT NOT NULL CHECK (source IN ('ea_api', 'manual_import')),
    captured_at TEXT NOT NULL,
    scope TEXT NOT NULL CHECK (scope IN ('current_member', 'ea_career_reported')),
    snapshot_values_json TEXT NOT NULL CHECK (json_valid(snapshot_values_json)),
    availability_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(availability_json)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (player_id, source, captured_at, scope)
  );

  CREATE INDEX IF NOT EXISTS member_snapshots_player_captured_idx
    ON member_snapshots (player_id, captured_at DESC);
`;

const rawImportSchema = `
  CREATE TABLE raw_import_batches (
    id TEXT PRIMARY KEY,
    content_sha256 TEXT NOT NULL UNIQUE
      CHECK (
        length(content_sha256) = 64
        AND content_sha256 NOT GLOB '*[^0-9a-f]*'
      ),
    source_filename TEXT,
    original_json TEXT NOT NULL CHECK (json_valid(original_json)),
    received_at TEXT NOT NULL
  );

  ALTER TABLE match_raw_revisions
    ADD COLUMN import_batch_id TEXT
    REFERENCES raw_import_batches (id) ON DELETE RESTRICT;
`;

const ownerAuthSchema = `
  CREATE TABLE owner_credentials (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE owner_sessions (
    token_hash TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX owner_sessions_expiry_idx ON owner_sessions (expires_at);

  CREATE TABLE auth_login_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    window_started_at INTEGER,
    locked_until INTEGER
  );
  INSERT INTO auth_login_state (singleton) VALUES (1);
`;

export type ArchiveDatabase = InstanceType<typeof Database>;

export function resolveDatabasePath(databasePath = process.env.DATABASE_PATH) {
  if (!databasePath) {
    return path.join(process.cwd(), "data", "fr3sh-fc.sqlite");
  }

  return path.isAbsolute(databasePath)
    ? databasePath
    : path.join(process.cwd(), "data", databasePath);
}

export function createDatabase(databasePath: string): ArchiveDatabase {
  if (databasePath !== ":memory:") {
    const directory = path.dirname(databasePath);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
      chmodSync(directory, 0o700);
    }
  }

  const database = new Database(databasePath);
  try {
    database.pragma("foreign_keys = ON");
    database.pragma("busy_timeout = 5000");
    database.pragma("journal_mode = WAL");
    database.pragma("synchronous = FULL");
    database.pragma("secure_delete = ON");
    database.exec(schema);

    const initialize = database.transaction(() => {
      const appliedVersions = new Set(
        (
          database
            .prepare("SELECT version FROM schema_migrations")
            .all() as { version: number }[]
        ).map(({ version }) => version),
      );
      if (!appliedVersions.has(INITIAL_SCHEMA_VERSION)) {
        database
          .prepare("INSERT INTO schema_migrations (version) VALUES (?)")
          .run(INITIAL_SCHEMA_VERSION);
      }
      if (!appliedVersions.has(RAW_IMPORT_SCHEMA_VERSION)) {
        database.exec(rawImportSchema);
        database
          .prepare("INSERT INTO schema_migrations (version) VALUES (?)")
          .run(RAW_IMPORT_SCHEMA_VERSION);
      }
      if (!appliedVersions.has(CURRENT_SCHEMA_VERSION)) {
        database.exec(ownerAuthSchema);
        database
          .prepare("INSERT INTO schema_migrations (version) VALUES (?)")
          .run(CURRENT_SCHEMA_VERSION);
      }
      database
        .prepare(
          `INSERT OR IGNORE INTO club_config (
            singleton, club_name, ea_club_id, platform, game_edition, stadium,
            timezone, bootstrap_snapshot_json
          ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          clubIdentity.name,
          clubIdentity.id,
          clubIdentity.platform,
          clubIdentity.edition,
          clubIdentity.stadium,
          "America/Chicago",
          JSON.stringify(clubBootstrapSnapshot),
        );
    });
    initialize();

    if (databasePath !== ":memory:" && process.platform !== "win32") {
      chmodSync(databasePath, 0o600);
    }
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
