import { createHash, randomUUID } from "node:crypto";
import { importArchiveJson, importEaOverallStats, MAX_IMPORT_BYTES, type ImportSummary } from "./archive-import";
import type { ArchiveDatabase } from "./database-core";
import { readUtf8Limited } from "./read-response";

export const EA_MATCH_TYPES = ["leagueMatch", "friendlyMatch", "playoffMatch"] as const;
export type EaMatchType = (typeof EA_MATCH_TYPES)[number];

export class EaCollectionError extends Error {
  constructor(message: string, readonly status?: number, readonly retryAfter?: string) {
    super(message);
    this.name = "EaCollectionError";
  }
}

type ClubConfig = {
  club_name: string;
  ea_club_id: string;
  platform: string;
};

export type EaCollectionResult = {
  runId: string;
  matchType: EaMatchType;
  receivedMatches: number;
  matches: ImportSummary | null;
  possibleCoverageGap: boolean;
};

export function hasPossibleEaCoverageGap(database: ArchiveDatabase): boolean {
  return Boolean(database.prepare(
    `SELECT 1 FROM sync_runs
     WHERE source = 'ea_api' AND status = 'succeeded'
       AND json_extract(item_counts_json, '$.possibleCoverageGap') = 1
     LIMIT 1`,
  ).get());
}

function startCollection(database: ArchiveDatabase, kind: EaMatchType | "overallStats"): string {
  return database.transaction(() => {
    const active = database.prepare(
      "SELECT id, started_at FROM sync_runs WHERE source = 'ea_api' AND status = 'running' LIMIT 1",
    ).get() as { id: string; started_at: string } | undefined;
    if (active) {
      throw new EaCollectionError(
        `An EA collection is already running or was interrupted (run ${active.id}, started ${active.started_at}). See the EA recovery instructions.`,
      );
    }
    const runId = randomUUID();
    database.prepare(
      `INSERT INTO sync_runs (id, source, status, started_at, item_counts_json)
       VALUES (?, 'ea_api', 'running', ?, ?)`,
    ).run(runId, new Date().toISOString(), JSON.stringify({
      ...(kind === "overallStats" ? { kind } : { matchType: kind }),
      processId: process.pid,
    }));
    return runId;
  }).immediate();
}

function processIsRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false;
    }
    if (error instanceof Error && "code" in error && error.code === "EPERM") {
      return true;
    }
    throw error;
  }
}

export function recoverInterruptedEaCollection(
  database: ArchiveDatabase,
  runId: string,
  isProcessRunning: (pid: number) => boolean = processIsRunning,
): void {
  database.transaction(() => {
    const row = database.prepare(
      "SELECT item_counts_json FROM sync_runs WHERE id = ? AND source = 'ea_api' AND status = 'running'",
    ).get(runId) as { item_counts_json: string } | undefined;
    if (!row) throw new EaCollectionError("No matching running EA collection was found.");
    const details: unknown = JSON.parse(row.item_counts_json);
    if (typeof details !== "object" || details === null || Array.isArray(details)) {
      throw new EaCollectionError("The collection lock has invalid process metadata.");
    }
    const processId = (details as Record<string, unknown>).processId;
    if (typeof processId !== "number" || !Number.isSafeInteger(processId) || processId <= 0) {
      throw new EaCollectionError("The collection lock has invalid process metadata.");
    }
    if (isProcessRunning(processId)) {
      throw new EaCollectionError(`Process ${processId} is still running; the collection lock was not cleared.`);
    }
    database.prepare(
      `UPDATE sync_runs SET status = 'failed', completed_at = ?, sanitized_error = ?
       WHERE id = ? AND source = 'ea_api' AND status = 'running'`,
    ).run(new Date().toISOString(), "Interrupted collection explicitly recovered after its process exited.", runId);
  }).immediate();
}

export async function fetchEaResponse(
  endpoint: "clubs/info" | "clubs/matches" | "clubs/overallStats",
  params: URLSearchParams,
  request: typeof fetch,
): Promise<string> {
  const url = new URL(`https://proclubs.ea.com/api/fc/${endpoint}`);
  url.search = params.toString();
  let response: Response;
  try {
    response = await request(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error
      ? ` (${error.cause.message})`
      : "";
    throw new EaCollectionError(`${endpoint}: ${error instanceof Error ? error.message : "network request failed"}${cause}`);
  }
  if (!response.ok) {
    const retryAfter = response.headers.get("retry-after") ?? undefined;
    throw new EaCollectionError(
      `${endpoint}: HTTP ${response.status}${retryAfter ? `; Retry-After: ${retryAfter}` : ""}. No retry was attempted.`,
      response.status,
      retryAfter,
    );
  }
  return readUtf8Limited(response, MAX_IMPORT_BYTES);
}

export async function collectEaOverallStats(
  database: ArchiveDatabase,
  request: typeof fetch = fetch,
): Promise<{ runId: string; snapshot: ImportSummary }> {
  const club = database.prepare(
    "SELECT club_name, ea_club_id, platform FROM club_config WHERE singleton = 1",
  ).get() as ClubConfig | undefined;
  if (!club) throw new EaCollectionError("The configured club is missing.");

  const runId = startCollection(database, "overallStats");
  let infoArchived = false;
  try {
    const params = new URLSearchParams({ platform: club.platform, clubIds: club.ea_club_id });
    const infoRaw = await fetchEaResponse("clubs/info", params, request);
    importArchiveJson(database, infoRaw, "ea-clubs-info.json", "ea_api");
    infoArchived = true;
    const overallRaw = await fetchEaResponse("clubs/overallStats", params, request);
    const snapshot = importEaOverallStats(database, overallRaw, "ea-clubs-overall-stats.json", "ea_api");
    const result = { runId, snapshot };
    database.prepare(
      `UPDATE sync_runs SET status = 'succeeded', completed_at = ?, item_counts_json = ?
       WHERE id = ? AND status = 'running'`,
    ).run(new Date().toISOString(), JSON.stringify({ kind: "overallStats", ...result }), runId);
    return result;
  } catch (error) {
    const status = error instanceof EaCollectionError &&
      (error.status === 403 || error.status === 429) ? "blocked" : "failed";
    const message = error instanceof EaCollectionError
      ? error.message
      : "Response validation or archive persistence failed; inspect the local command output.";
    database.prepare(
      `UPDATE sync_runs SET status = ?, completed_at = ?, sanitized_error = ?, item_counts_json = ?
       WHERE id = ? AND status = 'running'`,
    ).run(status, new Date().toISOString(), message.slice(0, 1000),
      JSON.stringify({ kind: "overallStats", infoArchived }), runId);
    throw error;
  }
}

function saveRawBatch(database: ArchiveDatabase, raw: string, filename: string): boolean {
  const hash = createHash("sha256").update(raw, "utf8").digest("hex");
  const result = database.prepare(
    `INSERT OR IGNORE INTO raw_import_batches
     (id, content_sha256, source_filename, original_json, received_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(randomUUID(), hash, filename, raw, new Date().toISOString());
  return result.changes === 1;
}

export function parseEaMatches(raw: string, clubId: string): unknown[] {
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new EaCollectionError("clubs/matches returned invalid JSON.");
    }
    throw error;
  }
  if (input === null) return [];
  if (!Array.isArray(input) || input.length > 10) {
    throw new EaCollectionError("clubs/matches returned an unexpected response shape or more than 10 matches.");
  }
  for (const match of input) {
    if (typeof match !== "object" || match === null || Array.isArray(match)) {
      throw new EaCollectionError("clubs/matches returned an invalid match object.");
    }
    const clubs: unknown = (match as Record<string, unknown>).clubs;
    if (typeof clubs !== "object" || clubs === null || Array.isArray(clubs) || !Object.hasOwn(clubs, clubId)) {
      throw new EaCollectionError("A returned match does not contain the configured club.");
    }
  }
  return input;
}

export async function collectEaMatches(
  database: ArchiveDatabase,
  matchType: EaMatchType,
  request: typeof fetch = fetch,
): Promise<EaCollectionResult> {
  if (!EA_MATCH_TYPES.includes(matchType)) {
    throw new EaCollectionError("Unsupported match type.");
  }
  const club = database.prepare(
    "SELECT club_name, ea_club_id, platform FROM club_config WHERE singleton = 1",
  ).get() as ClubConfig | undefined;
  if (!club) throw new EaCollectionError("The configured club is missing.");

  const runId = startCollection(database, matchType);
  let infoArchived = false;
  let matchesArchived = false;
  try {
    const infoRaw = await fetchEaResponse(
      "clubs/info",
      new URLSearchParams({ platform: club.platform, clubIds: club.ea_club_id }),
      request,
    );
    importArchiveJson(database, infoRaw, "ea-clubs-info.json", "ea_api");
    infoArchived = true;

    const matchRaw = await fetchEaResponse(
      "clubs/matches",
      new URLSearchParams({
        platform: club.platform,
        clubIds: club.ea_club_id,
        matchType,
        maxResultCount: "10",
      }),
      request,
    );
    const matches = parseEaMatches(matchRaw, club.ea_club_id);
    const rawBatchWasNew = saveRawBatch(database, matchRaw, `ea-${matchType}.json`);
    matchesArchived = true;
    const summary = matches.length > 0
      ? importArchiveJson(database, matchRaw, `ea-${matchType}.json`, "ea_api")
      : null;
    if (summary) summary.rawBatchWasNew = rawBatchWasNew;
    const result: EaCollectionResult = {
      runId,
      matchType,
      receivedMatches: matches.length,
      matches: summary,
      possibleCoverageGap: matches.length === 10 && summary?.matchesInserted === 10,
    };
    database.prepare(
      `UPDATE sync_runs SET status = 'succeeded', completed_at = ?, item_counts_json = ?
       WHERE id = ? AND status = 'running'`,
    ).run(new Date().toISOString(), JSON.stringify(result), runId);
    return result;
  } catch (error) {
    const status = error instanceof EaCollectionError &&
      (error.status === 403 || error.status === 429) ? "blocked" : "failed";
    const message = error instanceof EaCollectionError
      ? error.message
      : "Response validation or archive persistence failed; inspect the local command output.";
    database.prepare(
      `UPDATE sync_runs SET status = ?, completed_at = ?, sanitized_error = ?, item_counts_json = ?
       WHERE id = ? AND status = 'running'`,
    ).run(status, new Date().toISOString(), message.slice(0, 1000),
      JSON.stringify({ matchType, infoArchived, matchesArchived }), runId);
    throw error;
  }
}
