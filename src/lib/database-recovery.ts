import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import Database from "better-sqlite3";
import path from "node:path";
import {
  createDatabase,
  CURRENT_SCHEMA_VERSION,
} from "./database-core";

type ArchiveSnapshot = {
  schemaVersion: number;
  tableCounts: Record<string, number>;
  rawRevisionDigest: string;
  importBatchDigest: string;
};

export type RestoreSummary = {
  schemaVersion: number;
  matches: number;
  players: number;
  rawRevisions: number;
  importBatches: number;
};

const COUNTED_TABLES = [
  "club_config",
  "matches",
  "players",
  "player_match_stats",
  "club_snapshots",
  "member_snapshots",
  "match_raw_revisions",
  "raw_import_batches",
  "owner_credentials",
];

function hasTable(database: Database.Database, tableName: string) {
  return Boolean(
    database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName),
  );
}

function getTableCount(database: Database.Database, tableName: string) {
  if (!hasTable(database, tableName)) {
    return 0;
  }
  const result = database.prepare(`SELECT COUNT(*) AS count FROM "${tableName}"`).get() as {
    count: number;
  };
  return result.count;
}

function digestRows(
  database: Database.Database,
  tableName: string,
  columns: string[],
) {
  if (!hasTable(database, tableName)) {
    return `0:${createHash("sha256").digest("hex")}`;
  }

  const digest = createHash("sha256");
  let count = 0;
  const query = `SELECT ${columns.map((column) => `"${column}"`).join(", ")}
    FROM "${tableName}" ORDER BY "${columns[0]}"`;
  const rows = database.prepare(query).iterate() as Iterable<Record<string, string>>;
  for (const row of rows) {
    const values = columns.map((column) => row[column]);
    const [expectedHash, rawJson] = values;
    const actualHash = createHash("sha256").update(rawJson, "utf8").digest("hex");
    if (actualHash !== expectedHash) {
      throw new Error(`Backup contains a raw payload hash mismatch in ${tableName}.`);
    }
    digest.update(JSON.stringify(values)).update("\n");
    count += 1;
  }
  return `${count}:${digest.digest("hex")}`;
}

function inspectArchive(database: Database.Database): ArchiveSnapshot {
  const integrity = database.pragma("integrity_check") as {
    integrity_check: string;
  }[];
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
    throw new Error("Database integrity check failed.");
  }

  const foreignKeyViolations = database.pragma("foreign_key_check") as unknown[];
  if (foreignKeyViolations.length > 0) {
    throw new Error("Database contains foreign-key violations.");
  }

  for (const requiredTable of [
    "schema_migrations",
    "club_config",
    "matches",
    "match_raw_revisions",
  ]) {
    if (!hasTable(database, requiredTable)) {
      throw new Error("File is not a recognized Fr3sh FC archive backup.");
    }
  }

  const migration = database
    .prepare("SELECT MAX(version) AS version FROM schema_migrations")
    .get() as { version: number | null };
  if (
    migration.version === null ||
    migration.version < 1 ||
    migration.version > CURRENT_SCHEMA_VERSION
  ) {
    throw new Error("Backup uses an unsupported database schema version.");
  }

  const tableCounts: Record<string, number> = {};
  for (const table of COUNTED_TABLES) {
    tableCounts[table] = getTableCount(database, table);
  }

  return {
    schemaVersion: migration.version,
    tableCounts,
    rawRevisionDigest: digestRows(database, "match_raw_revisions", [
      "payload_sha256",
      "raw_payload_json",
    ]),
    importBatchDigest: digestRows(database, "raw_import_batches", [
      "content_sha256",
      "original_json",
    ]),
  };
}

function removeSqliteFiles(databasePath: string) {
  for (const suffix of ["", "-wal", "-shm"]) {
    const filePath = `${databasePath}${suffix}`;
    if (existsSync(filePath)) {
      rmSync(filePath);
    }
  }
}

function assertSameArchive(source: ArchiveSnapshot, restored: ArchiveSnapshot) {
  if (
    JSON.stringify(source.tableCounts) !== JSON.stringify(restored.tableCounts) ||
    source.rawRevisionDigest !== restored.rawRevisionDigest ||
    source.importBatchDigest !== restored.importBatchDigest
  ) {
    throw new Error("Restored archive verification did not match the backup.");
  }
}

export async function restoreDatabaseBackup(
  backupFile: string,
  destinationFile: string,
): Promise<RestoreSummary> {
  const backupPath = path.resolve(backupFile);
  const destinationPath = path.resolve(destinationFile);
  const samePath =
    process.platform === "win32"
      ? backupPath.toLowerCase() === destinationPath.toLowerCase()
      : backupPath === destinationPath;
  if (samePath) {
    throw new Error("Backup and destination paths must be different.");
  }
  if (!existsSync(backupPath) || !statSync(backupPath).isFile()) {
    throw new Error("Backup file does not exist.");
  }
  if (existsSync(destinationPath)) {
    throw new Error("Restore destination already exists; choose a new path.");
  }

  const destinationDirectory = path.dirname(destinationPath);
  mkdirSync(destinationDirectory, { recursive: true, mode: 0o700 });
  const temporaryPath = path.join(
    destinationDirectory,
    `.${path.basename(destinationPath)}.${randomUUID()}.restore`,
  );
  let source: Database.Database | undefined;
  let restored: ReturnType<typeof createDatabase> | undefined;

  try {
    source = new Database(backupPath, { readonly: true, fileMustExist: true });
    const sourceSnapshot = inspectArchive(source);
    await source.backup(temporaryPath);
    source.close();
    source = undefined;

    restored = createDatabase(temporaryPath);
    const restoredSnapshot = inspectArchive(restored);
    assertSameArchive(sourceSnapshot, restoredSnapshot);

    if (hasTable(restored, "owner_sessions")) {
      restored.prepare("DELETE FROM owner_sessions").run();
    }
    if (hasTable(restored, "auth_login_state")) {
      restored
        .prepare(
          `UPDATE auth_login_state
           SET failed_attempts = 0, window_started_at = NULL, locked_until = NULL`,
        )
        .run();
    }

    const checkpoint = restored.pragma("wal_checkpoint(TRUNCATE)") as {
      busy: number;
    }[];
    if (checkpoint[0]?.busy) {
      throw new Error("Could not checkpoint the restored database.");
    }
    restored.close();
    restored = undefined;
    if (existsSync(`${temporaryPath}-wal`)) {
      rmSync(`${temporaryPath}-wal`);
    }
    if (existsSync(`${temporaryPath}-shm`)) {
      rmSync(`${temporaryPath}-shm`);
    }

    if (existsSync(destinationPath)) {
      throw new Error("Restore destination appeared during the operation.");
    }
    renameSync(temporaryPath, destinationPath);
    if (process.platform !== "win32") {
      chmodSync(destinationPath, 0o600);
    }

    return {
      schemaVersion: restoredSnapshot.schemaVersion,
      matches: restoredSnapshot.tableCounts.matches,
      players: restoredSnapshot.tableCounts.players,
      rawRevisions: restoredSnapshot.tableCounts.match_raw_revisions,
      importBatches: restoredSnapshot.tableCounts.raw_import_batches,
    };
  } finally {
    source?.close();
    restored?.close();
    removeSqliteFiles(temporaryPath);
  }
}
