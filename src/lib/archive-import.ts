import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { ArchiveDatabase } from "./database-core";
import { isSafeJson, matchImportProviders } from "./match-providers";

const scoreInputSchema = z.union([z.number(), z.string()]).nullable().optional();

const playerSchema = z
  .object({
    playerId: z.string().trim().min(1).max(128),
    playerName: z.string().trim().min(1).max(128),
    rawStats: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

const matchSchema = z
  .object({
    matchId: z.string().trim().min(1).max(256),
    competition: z.string().trim().min(1).max(80),
    seasonId: z.string().trim().min(1).max(128).nullable().optional(),
    playedAt: z.string().datetime({ offset: true }).nullable().optional(),
    opponentName: z.string().trim().min(1).max(128).nullable().optional(),
    ownScore: scoreInputSchema,
    opponentScore: scoreInputSchema,
    declaredResult: z.enum(["win", "draw", "loss", "unknown"]).nullable().optional(),
    isComplete: z.boolean().nullable().optional(),
    isAbandoned: z.boolean().default(false),
    playersComplete: z.boolean().nullable().optional(),
    players: z.array(playerSchema).max(40).default([]),
    rawPayload: z.unknown().refine((value) => value !== undefined, {
      message: "rawPayload is required",
    }),
  })
  .strict();

const importSchema = z
  .object({
    formatVersion: z.literal(1),
    club: z
      .object({
        edition: z.string().trim().min(1).max(32),
        platform: z.string().trim().min(1).max(64),
        clubId: z.string().trim().min(1).max(128),
      })
      .strict(),
    matches: z.array(matchSchema).min(1).max(500),
  })
  .strict();

export type ImportDocument = z.infer<typeof importSchema>;
type ImportedMatch = ImportDocument["matches"][number];
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

export class ImportValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportValidationError";
  }
}

export type ImportSummary = {
  runId: string;
  batchId: string;
  matchesInserted: number;
  matchesUpdated: number;
  matchesUnchanged: number;
  revisionsAdded: number;
  appearancesInserted: number;
  appearancesUpdated: number;
  rawBatchWasNew: boolean;
  clubSnapshotsInserted: number;
};

function importClubInfo(
  database: ArchiveDatabase,
  originalJson: string,
  sourceFilename: string | undefined,
  clubId: string,
  input: Record<string, unknown>,
  source: "manual_import" | "ea_api",
): ImportSummary {
  const parsed = z.object({
    name: z.string().trim().min(1),
    clubId: z.union([z.string(), z.number().int().safe()]),
  }).passthrough().safeParse(input[clubId]);
  if (!parsed.success || String(parsed.data.clubId) !== clubId) {
    throw new ImportValidationError(`EA club-info response must contain the configured club ID ${clubId}.`);
  }
  const configured = database.prepare("SELECT club_name FROM club_config WHERE singleton = 1").get() as { club_name: string };
  if (parsed.data.name !== configured.club_name) {
    throw new ImportValidationError("EA club-info name does not match the configured club; verify identity before importing.");
  }
  if (!isSafeJson(input)) {
    throw new ImportValidationError("EA response contains an unsafe JSON number; export large identifiers as strings to prevent precision loss.");
  }
  return importEaClubSnapshot(database, originalJson, sourceFilename, parsed.data, "clubs/info", source);
}

function importEaClubSnapshot(
  database: ArchiveDatabase,
  originalJson: string,
  sourceFilename: string | undefined,
  snapshotValues: unknown,
  endpoint: "clubs/info" | "clubs/overallStats",
  source: "manual_import" | "ea_api",
): ImportSummary {
  const contentHash = createHash("sha256").update(originalJson, "utf8").digest("hex");
  const receivedAt = new Date().toISOString();
  const runId = randomUUID();
  const batchId = randomUUID();
  const applyImport = database.transaction(() => {
    const batch = database.prepare(
      `INSERT OR IGNORE INTO raw_import_batches
       (id, content_sha256, source_filename, original_json, received_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(batchId, contentHash, safeFilename(sourceFilename), originalJson, receivedAt);
    const storedBatch = database.prepare("SELECT id FROM raw_import_batches WHERE content_sha256 = ?").get(contentHash) as { id: string };
    const snapshot = database.prepare(
      `INSERT OR IGNORE INTO club_snapshots
       (id, source, captured_at, snapshot_values_json, availability_json)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      endpoint === "clubs/info" ? `ea-info:${contentHash}` : randomUUID(),
      source,
      receivedAt,
      JSON.stringify(snapshotValues),
      JSON.stringify({ endpoint, rawBatchId: storedBatch.id, editionPlatform: "assigned-from-local-configuration" }),
    );
    const summary: ImportSummary = {
      runId, batchId: storedBatch.id, matchesInserted: 0, matchesUpdated: 0,
      matchesUnchanged: 0, revisionsAdded: 0, appearancesInserted: 0,
      appearancesUpdated: 0, rawBatchWasNew: batch.changes === 1,
      clubSnapshotsInserted: snapshot.changes,
    };
    database.prepare(
      `INSERT INTO sync_runs (id, source, status, started_at, completed_at, item_counts_json)
       VALUES (?, ?, 'succeeded', ?, ?, ?)`,
    ).run(runId, source, receivedAt, receivedAt, JSON.stringify(summary));
    return summary;
  });
  return applyImport.immediate();
}

export function importEaOverallStats(
  database: ArchiveDatabase,
  originalJson: string,
  sourceFilename?: string,
  source: "manual_import" | "ea_api" = "manual_import",
): ImportSummary {
  if (Buffer.byteLength(originalJson, "utf8") > MAX_IMPORT_BYTES) {
    throw new ImportValidationError("Import file exceeds the 10 MB limit.");
  }
  let input: unknown;
  try {
    input = JSON.parse(originalJson);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ImportValidationError(`Invalid JSON: ${error.message}`);
    }
    throw error;
  }
  const parsed = z.array(z.object({
    clubId: z.union([z.string().min(1), z.number().int().safe()]),
  }).passthrough()).length(1).safeParse(input);
  const configured = database.prepare("SELECT ea_club_id FROM club_config WHERE singleton = 1")
    .get() as { ea_club_id: string } | undefined;
  if (!configured) throw new ImportValidationError("The configured club is missing.");
  if (!parsed.success || String(parsed.data[0].clubId) !== configured.ea_club_id) {
    throw new ImportValidationError("EA overall-stats response must contain exactly the configured club.");
  }
  if (!isSafeJson(input)) {
    throw new ImportValidationError("EA response contains an unsafe JSON number; export large identifiers as strings to prevent precision loss.");
  }
  return importEaClubSnapshot(database, originalJson, sourceFilename, parsed.data[0], "clubs/overallStats", source);
}

export function parseScore(value: string | number | null | undefined, field: string) {
  if (value === undefined || value === null) {
    return null;
  }

  const text = typeof value === "number" ? String(value) : value.trim();
  if (!/^(0|[1-9]\d*)$/.test(text)) {
    throw new ImportValidationError(
      `${field} must be a non-negative whole number or null.`,
    );
  }

  const score = Number(text);
  if (!Number.isSafeInteger(score)) {
    throw new ImportValidationError(`${field} exceeds the safe integer range.`);
  }
  return score;
}

export function getImportDocument(
  originalJson: string,
  club: { edition: string; platform: string; clubId: string },
): { document: ImportDocument; providerId: string } {
  let input: unknown;
  try {
    input = JSON.parse(originalJson);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ImportValidationError(`Invalid JSON: ${error.message}`);
    }
    throw error;
  }

  const provider = matchImportProviders.find((candidate) => candidate.accepts(input));
  if (provider) {
    try {
      input = provider.toManifest(input, club);
    } catch (error) {
      if (error instanceof Error) {
        throw new ImportValidationError(`${provider.id}: ${error.message}`);
      }
      throw error;
    }
  }
  const parsed = importSchema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "document"}: ${issue.message}`)
      .join("; ");
    throw new ImportValidationError(details);
  }

  const seenMatchIds = new Set<string>();
  for (const [index, match] of parsed.data.matches.entries()) {
    if (seenMatchIds.has(match.matchId)) {
      throw new ImportValidationError(
        `matches.${index}.matchId duplicates another match in this import.`,
      );
    }
    seenMatchIds.add(match.matchId);
    const playerIds = new Set<string>();
    for (const player of match.players) {
      if (playerIds.has(player.playerId)) {
        throw new ImportValidationError(
          `Match ${match.matchId} contains duplicate player ID ${player.playerId}.`,
        );
      }
      playerIds.add(player.playerId);
    }
    parseScore(match.ownScore, `matches.${index}.ownScore`);
    parseScore(match.opponentScore, `matches.${index}.opponentScore`);
  }

  return { document: parsed.data, providerId: provider?.id ?? "manual-json-v1" };
}

export function matchRevisionJson(match: ImportedMatch) {
  return JSON.stringify(match);
}

export function safeFilename(filename: string | undefined) {
  if (!filename) {
    return null;
  }
  return path.basename(filename).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 255);
}

export function importArchiveJson(
  database: ArchiveDatabase,
  originalJson: string,
  sourceFilename?: string,
  source: "manual_import" | "ea_api" = "manual_import",
): ImportSummary {
  if (Buffer.byteLength(originalJson, "utf8") > MAX_IMPORT_BYTES) {
    throw new ImportValidationError("Import file exceeds the 10 MB limit.");
  }

  const clubConfig = database
    .prepare(
      "SELECT ea_club_id, platform, game_edition FROM club_config WHERE singleton = 1",
    )
    .get() as
    | { ea_club_id: string; platform: string; game_edition: string }
    | undefined;

  if (!clubConfig) {
    throw new Error("The local Fr3sh FC club configuration is missing.");
  }
  let input: unknown;
  try {
    input = JSON.parse(originalJson);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ImportValidationError(`Invalid JSON: ${error.message}`);
    }
    throw error;
  }
  if (
    typeof input === "object" && input !== null && !Array.isArray(input) &&
    Object.hasOwn(input, clubConfig.ea_club_id)
  ) {
    return importClubInfo(database, originalJson, sourceFilename, clubConfig.ea_club_id, input as Record<string, unknown>, source);
  }
  if (Array.isArray(input) && input.length > 0 && typeof input[0] === "object" &&
      input[0] !== null && !Array.isArray(input[0]) && Object.hasOwn(input[0], "clubId") &&
      !Object.hasOwn(input[0], "clubs")) {
    return importEaOverallStats(database, originalJson, sourceFilename, source);
  }
  const { document, providerId } = getImportDocument(originalJson, {
    edition: clubConfig.game_edition,
    platform: clubConfig.platform,
    clubId: clubConfig.ea_club_id,
  });
  if (source === "ea_api" && providerId !== "ea-clubs-matches-v1") {
    throw new ImportValidationError("EA API source requires an original EA matches response.");
  }
  if (
    document.club.clubId !== clubConfig.ea_club_id ||
    document.club.platform !== clubConfig.platform ||
    document.club.edition !== clubConfig.game_edition
  ) {
    throw new ImportValidationError(
      `Import identity must match ${clubConfig.game_edition}/${clubConfig.platform}/${clubConfig.ea_club_id}.`,
    );
  }

  const contentHash = createHash("sha256").update(originalJson, "utf8").digest("hex");
  const receivedAt = new Date().toISOString();
  const batchId = randomUUID();
  const runId = randomUUID();
  const summary: ImportSummary = {
    runId,
    batchId,
    matchesInserted: 0,
    matchesUpdated: 0,
    matchesUnchanged: 0,
    revisionsAdded: 0,
    appearancesInserted: 0,
    appearancesUpdated: 0,
    rawBatchWasNew: false,
    clubSnapshotsInserted: 0,
  };

  const applyImport = database.transaction(() => {
    database
      .prepare(
        `INSERT INTO sync_runs (id, source, status, started_at)
         VALUES (?, ?, 'running', ?)`,
      )
      .run(runId, source, receivedAt);

    const batchInsert = database
      .prepare(
        `INSERT OR IGNORE INTO raw_import_batches (
          id, content_sha256, source_filename, original_json, received_at
        ) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        batchId,
        contentHash,
        safeFilename(sourceFilename),
        originalJson,
        receivedAt,
      );
    summary.rawBatchWasNew = batchInsert.changes === 1;

    const storedBatch = database
      .prepare("SELECT id FROM raw_import_batches WHERE content_sha256 = ?")
      .get(contentHash) as { id: string } | undefined;
    if (!storedBatch) {
      throw new Error("The raw import batch was not persisted.");
    }
    summary.batchId = storedBatch.id;

    const findMatch = database.prepare(
      `SELECT id, source, is_abandoned FROM matches
       WHERE edition = ? AND platform = ? AND club_id = ? AND ea_match_id = ?`,
    );
    const upsertMatch = database.prepare(
      `INSERT INTO matches (
        id, edition, platform, club_id, ea_match_id, competition, season_id,
        played_at, opponent_name, own_score, opponent_score, declared_result,
        source, is_complete, is_abandoned, data_quality_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (edition, platform, club_id, ea_match_id)
        WHERE ea_match_id IS NOT NULL
      DO UPDATE SET
        competition = excluded.competition,
        season_id = excluded.season_id,
        played_at = excluded.played_at,
        opponent_name = excluded.opponent_name,
        own_score = excluded.own_score,
        opponent_score = excluded.opponent_score,
        declared_result = excluded.declared_result,
        source = excluded.source,
        is_complete = excluded.is_complete,
        is_abandoned = excluded.is_abandoned,
        data_quality_json = excluded.data_quality_json,
        updated_at = excluded.updated_at
      WHERE matches.source != 'manual_entry'
        AND (
          matches.competition IS NOT excluded.competition
          OR matches.season_id IS NOT excluded.season_id
          OR matches.played_at IS NOT excluded.played_at
          OR matches.opponent_name IS NOT excluded.opponent_name
          OR matches.own_score IS NOT excluded.own_score
          OR matches.opponent_score IS NOT excluded.opponent_score
          OR matches.declared_result IS NOT excluded.declared_result
          OR matches.source IS NOT excluded.source
          OR matches.is_complete IS NOT excluded.is_complete
          OR matches.is_abandoned IS NOT excluded.is_abandoned
          OR matches.data_quality_json IS NOT excluded.data_quality_json
        )`,
    );
    const getMatchId = database.prepare(
      `SELECT id FROM matches
       WHERE edition = ? AND platform = ? AND club_id = ? AND ea_match_id = ?`,
    );
    const insertRevision = database.prepare(
      `INSERT OR IGNORE INTO match_raw_revisions (
        id, match_id, sync_run_id, edition, platform, club_id, external_match_id,
        source, payload_sha256, raw_payload_json, decoder_version, received_at,
        import_batch_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const findPlayer = database.prepare(
      `SELECT id FROM players
       WHERE external_namespace = ? AND external_player_id = ?`,
    );
    const upsertPlayer = database.prepare(
      `INSERT INTO players (
        id, external_namespace, external_player_id, display_name,
        first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (external_namespace, external_player_id)
      DO UPDATE SET
        display_name = excluded.display_name,
        first_seen_at = CASE
          WHEN excluded.first_seen_at IS NULL THEN players.first_seen_at
          WHEN players.first_seen_at IS NULL OR excluded.first_seen_at < players.first_seen_at
            THEN excluded.first_seen_at
          ELSE players.first_seen_at
        END,
        last_seen_at = CASE
          WHEN excluded.last_seen_at IS NULL THEN players.last_seen_at
          WHEN players.last_seen_at IS NULL OR excluded.last_seen_at > players.last_seen_at
            THEN excluded.last_seen_at
          ELSE players.last_seen_at
        END,
        updated_at = excluded.updated_at
      WHERE players.display_name IS NOT excluded.display_name
        OR players.first_seen_at IS NOT excluded.first_seen_at
        OR players.last_seen_at IS NOT excluded.last_seen_at`,
    );
    const upsertAppearance = database.prepare(
      `INSERT INTO player_match_stats (
        match_id, player_id, raw_stats_json, normalized_stats_json,
        source, availability_json
      ) VALUES (?, ?, ?, '{}', ?, ?)
      ON CONFLICT (match_id, player_id)
      DO UPDATE SET
        raw_stats_json = excluded.raw_stats_json,
        source = excluded.source,
        availability_json = excluded.availability_json,
        updated_at = excluded.updated_at
      WHERE player_match_stats.source != 'manual_entry'
        AND (
          player_match_stats.raw_stats_json IS NOT excluded.raw_stats_json
          OR player_match_stats.source IS NOT excluded.source
          OR player_match_stats.availability_json IS NOT excluded.availability_json
        )`,
    );

    for (const match of document.matches) {
      const playedAt = match.playedAt
        ? new Date(match.playedAt).toISOString()
        : null;
      const previousMatch = findMatch.get(
        document.club.edition,
        document.club.platform,
        document.club.clubId,
        match.matchId,
      ) as { id: string; source: string; is_abandoned: number } | undefined;
      const matchId = previousMatch?.id ?? randomUUID();
      const preserveAbandoned = providerId === "ea-clubs-matches-v1" &&
        previousMatch?.is_abandoned === 1;
      const dataQuality = JSON.stringify({
        playerListComplete: match.playersComplete ?? null,
        normalizedStats: false,
        ...(providerId === "ea-clubs-matches-v1"
          ? {
              abandonmentState: preserveAbandoned ? "previously-marked-abandoned" : "unknown",
              editionPlatform: "assigned-from-local-configuration",
              competitionMapping: "community-observed-unverified",
            }
          : {}),
      });
      const matchWrite = upsertMatch.run(
        matchId,
        document.club.edition,
        document.club.platform,
        document.club.clubId,
        match.matchId,
        match.competition,
        match.seasonId ?? null,
        playedAt,
        match.opponentName ?? null,
        parseScore(match.ownScore, `${match.matchId}.ownScore`),
        parseScore(match.opponentScore, `${match.matchId}.opponentScore`),
        match.declaredResult ?? null,
        source,
        match.isComplete == null ? null : Number(match.isComplete),
        preserveAbandoned ? 1 : Number(match.isAbandoned),
        dataQuality,
      );
      const storedMatch = getMatchId.get(
        document.club.edition,
        document.club.platform,
        document.club.clubId,
        match.matchId,
      ) as { id: string } | undefined;
      if (!storedMatch) {
        throw new Error(`Imported match ${match.matchId} was not persisted.`);
      }

      const revisionJson = matchRevisionJson(match);
      const revisionHash = createHash("sha256")
        .update(revisionJson, "utf8")
        .digest("hex");
      const revisionWrite = insertRevision.run(
        randomUUID(),
        storedMatch.id,
        runId,
        document.club.edition,
        document.club.platform,
        document.club.clubId,
        match.matchId,
        source,
        revisionHash,
        revisionJson,
        providerId,
        receivedAt,
        summary.batchId,
      );
      summary.revisionsAdded += revisionWrite.changes;

      if (!previousMatch) {
        summary.matchesInserted += 1;
      } else if (matchWrite.changes > 0) {
        summary.matchesUpdated += 1;
      } else {
        summary.matchesUnchanged += 1;
      }

      const namespace = `${document.club.edition}:${document.club.platform}`;
      for (const player of match.players) {
        const existingPlayer = findPlayer.get(namespace, player.playerId) as
          | { id: string }
          | undefined;
        const playerId = existingPlayer?.id ?? randomUUID();
        upsertPlayer.run(
          playerId,
          namespace,
          player.playerId,
          player.playerName,
          playedAt,
          playedAt,
        );
        const previousAppearance = database
          .prepare(
            "SELECT source FROM player_match_stats WHERE match_id = ? AND player_id = ?",
          )
          .get(storedMatch.id, playerId) as { source: string } | undefined;
        const availability = JSON.stringify({
          rawStats: "present",
          normalizedStats: "not-decoded",
        });
        const appearanceWrite = upsertAppearance.run(
          storedMatch.id,
          playerId,
          JSON.stringify(player.rawStats),
          source,
          availability,
        );
        if (!previousAppearance) {
          summary.appearancesInserted += 1;
        } else if (appearanceWrite.changes > 0) {
          summary.appearancesUpdated += 1;
        }
      }
    }

    const newestMatchAt = document.matches.reduce<string | null>(
      (newest, match) => {
        const timestamp = match.playedAt
          ? new Date(match.playedAt).toISOString()
          : null;
        return timestamp && (!newest || timestamp > newest) ? timestamp : newest;
      },
      null,
    );
    database
      .prepare(
        `UPDATE sync_runs
         SET status = 'succeeded', completed_at = ?, newest_match_at = ?,
             item_counts_json = ?
         WHERE id = ?`,
      )
      .run(receivedAt, newestMatchAt, JSON.stringify(summary), runId);

    return summary;
  });

  return applyImport.immediate();
}
