import { createHash, randomUUID } from "node:crypto";
import {
  EaCollectionError,
  fetchEaResponse,
  parseEaMatches,
  type EaCollectionResult,
} from "./ea-collection";
import { importPostgresArchive } from "./postgres-import";

type Query = <Row extends object>(sql: string, values?: unknown[]) =>
  Promise<{ rows: Row[]; rowCount: number | null }>;
type Pool = {
  query: Query;
  connect(): Promise<{ query: Query; release(): void }>;
};

const CONTROL_ID = "hosted-ea-collection-control-v1";
const COLLECTOR = "hosted-ea-v1";

export class HostedCollectionStateError extends Error {
  constructor(readonly reason: "disabled" | "paused" | "running" | "region", message: string) {
    super(message);
    this.name = "HostedCollectionStateError";
  }
}

async function beginCollection(pool: Pool, mode: "start" | "scheduled", region: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(55726)");
    const control = await client.query<{ status: string; item_counts_json: string }>(
      "SELECT status, item_counts_json FROM fr3sh.sync_runs WHERE id = $1 FOR UPDATE",
      [CONTROL_ID],
    );
    const current = control.rows[0];
    if (!current && mode === "scheduled") {
      throw new HostedCollectionStateError("disabled", "Hosted EA collection has not been enabled.");
    }
    if (current?.status === "blocked" || current?.status === "failed") {
      throw new HostedCollectionStateError("paused", "Hosted EA collection is paused; investigate the last failure before resuming.");
    }
    if (current && !["pending", "succeeded"].includes(current.status)) {
      throw new Error("Hosted EA collection control has an invalid state.");
    }
    if (mode === "start" && current?.status === "succeeded") {
      throw new HostedCollectionStateError("disabled", "Hosted EA collection is already enabled.");
    }
    if (mode === "scheduled") {
      if (current?.status !== "succeeded") {
        throw new HostedCollectionStateError("disabled", "Hosted EA collection has not been enabled.");
      }
      const settings: unknown = JSON.parse(current.item_counts_json);
      if (typeof settings !== "object" || settings === null || Array.isArray(settings) ||
          (settings as Record<string, unknown>).region !== region) {
        throw new HostedCollectionStateError("region", "The current region has not been verified for EA collection.");
      }
    }
    const running = await client.query(
      `SELECT id FROM fr3sh.sync_runs WHERE source = 'ea_api' AND status = 'running'
       AND item_counts_json::jsonb ->> 'collector' = $1 LIMIT 1`,
      [COLLECTOR],
    );
    if (running.rows.length) {
      throw new HostedCollectionStateError("running", "A hosted EA collection is already running or needs recovery.");
    }
    if (!current) {
      await client.query(
        `INSERT INTO fr3sh.sync_runs (id, source, status, started_at, item_counts_json)
         VALUES ($1, 'ea_api', 'pending', $2, $3)`,
        [CONTROL_ID, new Date().toISOString(), JSON.stringify({ collectorControl: COLLECTOR })],
      );
    }
    const config = await client.query<{ club_name: string; ea_club_id: string; platform: string }>(
      "SELECT club_name, ea_club_id, platform FROM fr3sh.club_config WHERE singleton = 1",
    );
    if (!config.rows[0]) throw new Error("The Fr3sh FC club configuration is missing.");
    const runId = randomUUID();
    await client.query(
      `INSERT INTO fr3sh.sync_runs (id, source, status, started_at, item_counts_json)
       VALUES ($1, 'ea_api', 'running', $2, $3)`,
      [runId, new Date().toISOString(), JSON.stringify({ collector: COLLECTOR, matchType: "leagueMatch", region })],
    );
    await client.query("COMMIT");
    return { runId, club: config.rows[0] };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Could not confirm rollback while starting EA collection.");
    }
    throw error;
  } finally {
    client.release();
  }
}

async function finishCollection(
  pool: Pool,
  runId: string,
  status: "succeeded" | "failed" | "blocked",
  region: string,
  details: Record<string, unknown>,
  errorMessage: string | null,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(55726)");
    const updated = await client.query(
      `UPDATE fr3sh.sync_runs SET status = $1, completed_at = $2,
       item_counts_json = $3, sanitized_error = $4
       WHERE id = $5 AND source = 'ea_api' AND status = 'running'`,
      [status, new Date().toISOString(), JSON.stringify({ collector: COLLECTOR, matchType: "leagueMatch", region, ...details }), errorMessage, runId],
    );
    if (updated.rowCount !== 1) throw new Error("Hosted EA collection run state changed unexpectedly.");
    const control = await client.query(
      `UPDATE fr3sh.sync_runs SET status = $1, completed_at = $2,
       item_counts_json = $3, sanitized_error = $4 WHERE id = $5`,
      [status, new Date().toISOString(), JSON.stringify({ collectorControl: COLLECTOR, region }), errorMessage, CONTROL_ID],
    );
    if (control.rowCount !== 1) throw new Error("Hosted EA collection control is missing.");
    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Could not confirm rollback while recording EA collection.");
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function collectHostedEaMatches(
  pool: Pool,
  mode: "start" | "scheduled",
  region: string,
  request: typeof fetch = fetch,
): Promise<EaCollectionResult> {
  if (!region || region.length > 64 || !/^[a-z0-9-]+$/.test(region)) {
    throw new Error("A valid hosted deployment region is required.");
  }
  const { runId, club } = await beginCollection(pool, mode, region);
  let infoArchived = false;
  let matchesArchived = false;
  try {
    const infoRaw = await fetchEaResponse(
      "clubs/info", new URLSearchParams({ platform: club.platform, clubIds: club.ea_club_id }), request,
    );
    await importPostgresArchive(pool, infoRaw, "ea-clubs-info.json", "ea_api", "clubs/info");
    infoArchived = true;
    const matchRaw = await fetchEaResponse(
      "clubs/matches",
      new URLSearchParams({
        platform: club.platform, clubIds: club.ea_club_id, matchType: "leagueMatch", maxResultCount: "10",
      }),
      request,
    );
    const matches = parseEaMatches(matchRaw, club.ea_club_id);
    const hash = createHash("sha256").update(matchRaw, "utf8").digest("hex");
    const raw = await pool.query(
      `INSERT INTO fr3sh.raw_import_batches (id, content_sha256, source_filename, original_json, received_at)
       VALUES ($1, $2, 'ea-leagueMatch.json', $3, $4) ON CONFLICT (content_sha256) DO NOTHING`,
      [randomUUID(), hash, matchRaw, new Date().toISOString()],
    );
    matchesArchived = true;
    const summary = matches.length > 0
      ? await importPostgresArchive(pool, matchRaw, "ea-leagueMatch.json", "ea_api")
      : null;
    if (summary) summary.rawBatchWasNew = raw.rowCount === 1;
    const result: EaCollectionResult = {
      runId, matchType: "leagueMatch", receivedMatches: matches.length, matches: summary,
      possibleCoverageGap: matches.length === 10 && summary?.matchesInserted === 10,
    };
    await finishCollection(pool, runId, "succeeded", region, { ...result, infoArchived, matchesArchived }, null);
    return result;
  } catch (error) {
    const blocked = error instanceof EaCollectionError && (error.status === 403 || error.status === 429);
    const message = error instanceof EaCollectionError
      ? error.message.slice(0, 1000)
      : "Response validation or archive persistence failed; inspect server logs.";
    try {
      await finishCollection(pool, runId, blocked ? "blocked" : "failed", region, {
        infoArchived, matchesArchived,
        ...(error instanceof EaCollectionError && error.status ? { httpStatus: error.status } : {}),
        ...(error instanceof EaCollectionError && error.retryAfter ? { retryAfter: error.retryAfter } : {}),
      }, message);
    } catch (recordError) {
      throw new AggregateError([error, recordError], "EA collection failed and its failure could not be recorded.");
    }
    throw error;
  }
}
