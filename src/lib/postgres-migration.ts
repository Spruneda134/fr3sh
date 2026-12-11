import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { CURRENT_SCHEMA_VERSION } from "./database-core";

type Row = Record<string, unknown>;
type Query = (sql: string, values?: unknown[]) => Promise<{ rows: Row[] }>;

const TABLES = [
  "schema_migrations",
  "club_config",
  "sync_runs",
  "matches",
  "players",
  "player_match_stats",
  "raw_import_batches",
  "match_raw_revisions",
  "club_snapshots",
  "member_snapshots",
  "owner_credentials",
  "owner_sessions",
  "auth_login_state",
] as const;

export function preparePostgresConnectionString(connectionString: string, password?: string) {
  const url = new URL(connectionString);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new Error("FR3SH_POSTGRES_URL must be a PostgreSQL connection string.");
  }
  if (url.hash) {
    throw new Error("The connection string contains a # fragment. Copy the original Supabase string and enter the password separately.");
  }
  if (!url.hostname) {
    throw new Error("The connection string is missing its database host. Copy it from Supabase Connect.");
  }
  if (!url.username) {
    throw new Error("The connection string is missing its database username. Copy the complete string from Supabase Connect.");
  }
  if (url.searchParams.has("password")) {
    throw new Error("Remove the password query parameter and enter the password at the separate prompt.");
  }
  if (password !== undefined) {
    if (!password) throw new Error("The database password is empty.");
    url.password = encodeURIComponent(password);
  } else if (!url.password) {
    throw new Error("The connection string has no database password. Enter it separately when prompted.");
  } else {
    let decodedPassword: string;
    try {
      decodedPassword = decodeURIComponent(url.password);
    } catch {
      throw new Error("The database password in the connection string must be URL-encoded.");
    }
    if (/^\[YOUR(?:-DATABASE)?-PASSWORD\]$/i.test(decodedPassword)) {
      throw new Error("Replace the database password placeholder or enter the password separately.");
    }
  }
  const sslMode = url.searchParams.get("sslmode");
  if ((sslMode && !["require", "verify-full"].includes(sslMode)) ||
      ["ssl", "sslcert", "sslkey", "sslrootcert"].some((key) => url.searchParams.has(key))) {
    throw new Error("This script requires verified TLS; remove incompatible SSL parameters from the URL.");
  }
  url.searchParams.delete("sslmode");
  return url.toString();
}

function quote(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function validateSource(database: Database.Database) {
  const integrity = database.pragma("integrity_check") as { integrity_check: string }[];
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
    throw new Error("SQLite integrity check failed.");
  }
  const foreignKeyViolations = database.pragma("foreign_key_check") as unknown[];
  if (foreignKeyViolations.length !== 0) {
    throw new Error("SQLite contains foreign-key violations.");
  }
  const versions = database.prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all() as { version: number }[];
  if (versions.map((row) => row.version).join(",") !==
      Array.from({ length: CURRENT_SCHEMA_VERSION }, (_, i) => i + 1).join(",")) {
    throw new Error("SQLite schema version is unsupported. Back up and update the local archive first.");
  }
  const club = database.prepare(
    "SELECT ea_club_id, platform FROM club_config WHERE singleton = 1",
  ).get() as { ea_club_id: string; platform: string } | undefined;
  if (club?.ea_club_id !== "55725" || club.platform !== "common-gen5") {
    throw new Error("SQLite archive does not match the configured Fr3sh FC club.");
  }

  for (const [table, hashColumn, jsonColumn] of [
    ["raw_import_batches", "content_sha256", "original_json"],
    ["match_raw_revisions", "payload_sha256", "raw_payload_json"],
  ]) {
    const rows = database.prepare(
      `SELECT ${quote(hashColumn)} AS hash, ${quote(jsonColumn)} AS payload FROM ${quote(table)}`,
    ).iterate() as Iterable<{ hash: string; payload: string }>;
    for (const row of rows) {
      if (createHash("sha256").update(row.payload, "utf8").digest("hex") !== row.hash) {
        throw new Error(`SQLite raw payload hash mismatch in ${table}.`);
      }
    }
  }
}

function sameValue(source: unknown, destination: unknown, dataType: string) {
  if (source === null) return destination === null;
  if (dataType === "timestamp with time zone") {
    if (typeof source !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(source)) {
      return false;
    }
    const sourceTime = Date.parse(source);
    const targetTime = destination instanceof Date
      ? destination.getTime()
      : typeof destination === "string" ? Date.parse(destination) : NaN;
    return Number.isFinite(sourceTime) && sourceTime === targetTime;
  }
  if (dataType === "bigint") {
    return typeof source === "number" && Number.isSafeInteger(source) &&
      String(source) === String(destination);
  }
  return source === destination;
}

/**
 * Copies a consistent SQLite snapshot to an empty Postgres schema in one
 * transaction. Existing browser sessions are deliberately not transferred.
 */
export async function migrateArchiveToPostgres(
  database: Database.Database,
  query: Query,
): Promise<Record<string, number>> {
  database.exec("BEGIN");
  let postgresTransaction = false;
  try {
    validateSource(database);
    await query("BEGIN");
    postgresTransaction = true;
    await query(`LOCK TABLE ${TABLES.map((table) => `fr3sh.${quote(table)}`).join(", ")} IN ACCESS EXCLUSIVE MODE`);

    for (const table of TABLES) {
      const { rows } = await query(`SELECT count(*)::text AS count FROM fr3sh.${quote(table)}`);
      const expected = table === "auth_login_state" ? "1" : "0";
      if (rows[0]?.count !== expected) {
        throw new Error(`Destination ${table} is not empty; migration will not overwrite data.`);
      }
    }
    const state = await query(
      "SELECT failed_attempts, window_started_at, locked_until FROM fr3sh.auth_login_state WHERE singleton = 1",
    );
    if (state.rows.length !== 1 || state.rows[0].failed_attempts !== 0 ||
        state.rows[0].window_started_at !== null || state.rows[0].locked_until !== null) {
      throw new Error("Destination authentication state is not the original empty seed.");
    }
    await query("DELETE FROM fr3sh.auth_login_state");

    const counts: Record<string, number> = {};
    for (const table of TABLES) {
      if (table === "owner_sessions") {
        counts[table] = 0;
        continue;
      }
      const sqliteColumns = database.pragma(`table_xinfo(${quote(table)})`) as {
        name: string; hidden: number;
      }[];
      const destinationColumns = await query(
        `SELECT column_name, data_type, is_generated FROM information_schema.columns
         WHERE table_schema = 'fr3sh' AND table_name = $1`,
        [table],
      );
      const metadata = new Map(destinationColumns.rows.map((row) => [
        String(row.column_name),
        { dataType: String(row.data_type), generated: row.is_generated !== "NEVER" },
      ]));
      if (sqliteColumns.length !== metadata.size || sqliteColumns.some((column) =>
        !metadata.has(column.name) || metadata.get(column.name)?.generated !== (column.hidden !== 0))) {
        throw new Error(`Source and destination columns differ for ${table}.`);
      }
      const writableColumns = sqliteColumns.filter((column) => column.hidden === 0);
      const returning = sqliteColumns.map((column) => quote(column.name)).join(", ");
      const insert = `INSERT INTO fr3sh.${quote(table)} (${writableColumns.map((column) => quote(column.name)).join(", ")})
        VALUES (${writableColumns.map((_, index) => `$${index + 1}`).join(", ")}) RETURNING ${returning}`;
      const rows = database.prepare(`SELECT ${returning} FROM ${quote(table)}`).iterate() as Iterable<Row>;
      let count = 0;
      for (const row of rows) {
        const values = writableColumns.map((column) => row[column.name]);
        const inserted = await query(insert, values);
        const result = inserted.rows[0];
        if (!result || sqliteColumns.some((column) =>
          !sameValue(row[column.name], result[column.name], metadata.get(column.name)!.dataType))) {
          throw new Error(`Postgres verification failed for a row in ${table}.`);
        }
        count += 1;
      }
      const actual = await query(`SELECT count(*)::text AS count FROM fr3sh.${quote(table)}`);
      if (actual.rows[0]?.count !== String(count)) {
        throw new Error(`Postgres row-count verification failed for ${table}.`);
      }
      counts[table] = count;
    }
    await query("COMMIT");
    postgresTransaction = false;
    return counts;
  } catch (error) {
    if (postgresTransaction) {
      try {
        await query("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], "Migration failed and Postgres rollback could not be confirmed.");
      }
    }
    throw error;
  } finally {
    database.exec("ROLLBACK");
  }
}
