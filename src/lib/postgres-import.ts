import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  getImportDocument,
  ImportValidationError,
  matchRevisionJson,
  MAX_IMPORT_BYTES,
  parseScore,
  safeFilename,
  type ImportSummary,
} from "./archive-import";
import { isSafeJson } from "./match-providers";

type Query = <Row extends object>(sql: string, values?: unknown[]) =>
  Promise<{ rows: Row[]; rowCount: number | null }>;
type ImportPool = { connect(): Promise<{ query: Query; release(): void }> };

export async function importPostgresArchive(
  pool: ImportPool,
  originalJson: string,
  filename?: string,
  source: "manual_import" | "ea_api" = "manual_import",
  expectedEndpoint?: "clubs/info",
): Promise<ImportSummary> {
  if (Buffer.byteLength(originalJson, "utf8") > MAX_IMPORT_BYTES) {
    throw new ImportValidationError("Import file exceeds the 10 MB limit.");
  }
  let input: unknown;
  try {
    input = JSON.parse(originalJson);
  } catch (error) {
    if (error instanceof SyntaxError) throw new ImportValidationError(`Invalid JSON: ${error.message}`);
    throw error;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(55725)");
    const configResult = await client.query<{
      club_name: string; ea_club_id: string; platform: string; game_edition: string;
    }>("SELECT club_name, ea_club_id, platform, game_edition FROM fr3sh.club_config WHERE singleton = 1");
    const config = configResult.rows[0];
    if (!config) throw new Error("The Fr3sh FC club configuration is missing.");

    let snapshot: { endpoint: "clubs/info" | "clubs/overallStats"; values: unknown } | undefined;
    if (typeof input === "object" && input !== null && !Array.isArray(input) &&
        Object.hasOwn(input, config.ea_club_id)) {
      const parsed = z.object({
        name: z.string().trim().min(1),
        clubId: z.union([z.string(), z.number().int().safe()]),
      }).passthrough().safeParse((input as Record<string, unknown>)[config.ea_club_id]);
      if (!parsed.success || String(parsed.data.clubId) !== config.ea_club_id) {
        throw new ImportValidationError(`EA club-info response must contain the configured club ID ${config.ea_club_id}.`);
      }
      if (parsed.data.name !== config.club_name) {
        throw new ImportValidationError("EA club-info name does not match the configured club; verify identity before importing.");
      }
      snapshot = { endpoint: "clubs/info", values: parsed.data };
    } else if (Array.isArray(input) && input.length > 0 && typeof input[0] === "object" &&
        input[0] !== null && !Array.isArray(input[0]) && Object.hasOwn(input[0], "clubId") &&
        !Object.hasOwn(input[0], "clubs")) {
      const parsed = z.array(z.object({
        clubId: z.union([z.string().min(1), z.number().int().safe()]),
      }).passthrough()).length(1).safeParse(input);
      if (!parsed.success || String(parsed.data[0].clubId) !== config.ea_club_id) {
        throw new ImportValidationError("EA overall-stats response must contain exactly the configured club.");
      }
      snapshot = { endpoint: "clubs/overallStats", values: parsed.data[0] };
    }
    if (snapshot && !isSafeJson(input)) {
      throw new ImportValidationError("EA response contains an unsafe JSON number; export large identifiers as strings to prevent precision loss.");
    }
    if (expectedEndpoint === "clubs/info" && snapshot?.endpoint !== "clubs/info") {
      throw new ImportValidationError("Expected a matching EA club-info response.");
    }

    const contentHash = createHash("sha256").update(originalJson, "utf8").digest("hex");
    const now = new Date().toISOString();
    const runId = randomUUID();
    const batchId = randomUUID();
    const batch = await client.query(
      `INSERT INTO fr3sh.raw_import_batches (id, content_sha256, source_filename, original_json, received_at)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (content_sha256) DO NOTHING`,
      [batchId, contentHash, safeFilename(filename), originalJson, now],
    );
    const storedBatch = await client.query<{ id: string }>(
      "SELECT id FROM fr3sh.raw_import_batches WHERE content_sha256 = $1", [contentHash],
    );
    if (!storedBatch.rows[0]) throw new Error("The raw import batch was not persisted.");
    const summary: ImportSummary = {
      runId, batchId: storedBatch.rows[0].id, matchesInserted: 0, matchesUpdated: 0,
      matchesUnchanged: 0, revisionsAdded: 0, appearancesInserted: 0,
      appearancesUpdated: 0, rawBatchWasNew: batch.rowCount === 1, clubSnapshotsInserted: 0,
    };

    if (snapshot) {
      const result = await client.query(
        `INSERT INTO fr3sh.club_snapshots (id, source, captured_at, snapshot_values_json, availability_json)
         VALUES ($1, $5, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [
          snapshot.endpoint === "clubs/info" ? `ea-info:${contentHash}` : randomUUID(),
          now,
          JSON.stringify(snapshot.values),
          JSON.stringify({ endpoint: snapshot.endpoint, rawBatchId: summary.batchId, editionPlatform: "assigned-from-local-configuration" }),
          source,
        ],
      );
      summary.clubSnapshotsInserted = result.rowCount ?? 0;
      await client.query(
        `INSERT INTO fr3sh.sync_runs (id, source, status, started_at, completed_at, item_counts_json)
         VALUES ($1, $4, 'succeeded', $2, $2, $3)`,
        [runId, now, JSON.stringify(summary), source],
      );
    } else {
      const { document, providerId } = getImportDocument(originalJson, {
        edition: config.game_edition, platform: config.platform, clubId: config.ea_club_id,
      });
      if (source === "ea_api" && providerId !== "ea-clubs-matches-v1") {
        throw new ImportValidationError("EA API source requires an original EA matches response.");
      }
      if (document.club.clubId !== config.ea_club_id || document.club.platform !== config.platform ||
          document.club.edition !== config.game_edition) {
        throw new ImportValidationError(`Import identity must match ${config.game_edition}/${config.platform}/${config.ea_club_id}.`);
      }
      await client.query(
        "INSERT INTO fr3sh.sync_runs (id, source, status, started_at) VALUES ($1, $3, 'running', $2)",
        [runId, now, source],
      );
      for (const match of document.matches) {
        const playedAt = match.playedAt ? new Date(match.playedAt).toISOString() : null;
        const identity = [document.club.edition, document.club.platform, document.club.clubId, match.matchId];
        const old = await client.query<{ id: string; is_abandoned: number }>(
          "SELECT id, is_abandoned FROM fr3sh.matches WHERE edition = $1 AND platform = $2 AND club_id = $3 AND ea_match_id = $4",
          identity,
        );
        const previous = old.rows[0];
        const matchId = previous?.id ?? randomUUID();
        const preserveAbandoned = providerId === "ea-clubs-matches-v1" && previous?.is_abandoned === 1;
        const quality = JSON.stringify({
          playerListComplete: match.playersComplete ?? null,
          normalizedStats: false,
          ...(providerId === "ea-clubs-matches-v1" ? {
            abandonmentState: preserveAbandoned ? "previously-marked-abandoned" : "unknown",
            editionPlatform: "assigned-from-local-configuration",
            competitionMapping: "community-observed-unverified",
          } : {}),
        });
        const written = await client.query(
          `INSERT INTO fr3sh.matches AS target (
            id, edition, platform, club_id, ea_match_id, competition, season_id, played_at,
            opponent_name, own_score, opponent_score, declared_result, source, is_complete,
            is_abandoned, data_quality_json
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$16,$13,$14,$15)
          ON CONFLICT (edition, platform, club_id, ea_match_id) WHERE ea_match_id IS NOT NULL
          DO UPDATE SET competition = excluded.competition, season_id = excluded.season_id,
            played_at = excluded.played_at, opponent_name = excluded.opponent_name,
            own_score = excluded.own_score, opponent_score = excluded.opponent_score,
            declared_result = excluded.declared_result, source = excluded.source,
            is_complete = excluded.is_complete, is_abandoned = excluded.is_abandoned,
            data_quality_json = excluded.data_quality_json, updated_at = excluded.updated_at
          WHERE target.source <> 'manual_entry' AND (
            target.competition IS DISTINCT FROM excluded.competition OR
            target.season_id IS DISTINCT FROM excluded.season_id OR
            target.played_at IS DISTINCT FROM excluded.played_at OR
            target.opponent_name IS DISTINCT FROM excluded.opponent_name OR
            target.own_score IS DISTINCT FROM excluded.own_score OR
            target.opponent_score IS DISTINCT FROM excluded.opponent_score OR
            target.declared_result IS DISTINCT FROM excluded.declared_result OR
            target.source IS DISTINCT FROM excluded.source OR
            target.is_complete IS DISTINCT FROM excluded.is_complete OR
            target.is_abandoned IS DISTINCT FROM excluded.is_abandoned OR
            target.data_quality_json IS DISTINCT FROM excluded.data_quality_json)`,
          [
            matchId, ...identity, match.competition, match.seasonId ?? null, playedAt,
            match.opponentName ?? null, parseScore(match.ownScore, `${match.matchId}.ownScore`),
            parseScore(match.opponentScore, `${match.matchId}.opponentScore`),
            match.declaredResult ?? null, match.isComplete == null ? null : Number(match.isComplete),
            preserveAbandoned ? 1 : Number(match.isAbandoned), quality, source,
          ],
        );
        if (!previous) summary.matchesInserted++;
        else if (written.rowCount) summary.matchesUpdated++;
        else summary.matchesUnchanged++;
        const revision = matchRevisionJson(match);
        const revisionWrite = await client.query(
          `INSERT INTO fr3sh.match_raw_revisions (
            id, match_id, sync_run_id, edition, platform, club_id, external_match_id,
            source, payload_sha256, raw_payload_json, decoder_version, received_at, import_batch_id
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$13,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
          [
            randomUUID(), matchId, runId, ...identity, createHash("sha256").update(revision, "utf8").digest("hex"),
            revision, providerId, now, summary.batchId, source,
          ],
        );
        summary.revisionsAdded += revisionWrite.rowCount ?? 0;
        const namespace = `${document.club.edition}:${document.club.platform}`;
        for (const player of match.players) {
          const existing = await client.query<{ id: string }>(
            "SELECT id FROM fr3sh.players WHERE external_namespace = $1 AND external_player_id = $2",
            [namespace, player.playerId],
          );
          const playerId = existing.rows[0]?.id ?? randomUUID();
          await client.query(
            `INSERT INTO fr3sh.players AS target (id, external_namespace, external_player_id, display_name, first_seen_at, last_seen_at)
             VALUES ($1,$2,$3,$4,$5,$5)
             ON CONFLICT (external_namespace, external_player_id) DO UPDATE SET
               display_name = excluded.display_name,
               first_seen_at = CASE WHEN excluded.first_seen_at IS NULL THEN target.first_seen_at
                 WHEN target.first_seen_at IS NULL OR excluded.first_seen_at < target.first_seen_at THEN excluded.first_seen_at ELSE target.first_seen_at END,
               last_seen_at = CASE WHEN excluded.last_seen_at IS NULL THEN target.last_seen_at
                 WHEN target.last_seen_at IS NULL OR excluded.last_seen_at > target.last_seen_at THEN excluded.last_seen_at ELSE target.last_seen_at END,
               updated_at = excluded.updated_at
             WHERE target.display_name IS DISTINCT FROM excluded.display_name
               OR target.first_seen_at IS DISTINCT FROM excluded.first_seen_at
               OR target.last_seen_at IS DISTINCT FROM excluded.last_seen_at`,
            [playerId, namespace, player.playerId, player.playerName, playedAt],
          );
          const appearance = await client.query<{ source: string }>(
            "SELECT source FROM fr3sh.player_match_stats WHERE match_id = $1 AND player_id = $2", [matchId, playerId],
          );
          const appearanceWrite = await client.query(
            `INSERT INTO fr3sh.player_match_stats AS target
             (match_id, player_id, raw_stats_json, normalized_stats_json, source, availability_json)
             VALUES ($1,$2,$3,'{}',$5,$4)
             ON CONFLICT (match_id, player_id) DO UPDATE SET raw_stats_json = excluded.raw_stats_json,
               source = excluded.source, availability_json = excluded.availability_json, updated_at = excluded.updated_at
             WHERE target.source <> 'manual_entry' AND (
               target.raw_stats_json IS DISTINCT FROM excluded.raw_stats_json OR
               target.source IS DISTINCT FROM excluded.source OR target.availability_json IS DISTINCT FROM excluded.availability_json)`,
            [matchId, playerId, JSON.stringify(player.rawStats), JSON.stringify({ rawStats: "present", normalizedStats: "not-decoded" }), source],
          );
          if (!appearance.rows[0]) summary.appearancesInserted++;
          else if (appearanceWrite.rowCount) summary.appearancesUpdated++;
        }
      }
      const newest = document.matches.reduce<string | null>((latest, match) => {
        const played = match.playedAt ? new Date(match.playedAt).toISOString() : null;
        return played && (!latest || played > latest) ? played : latest;
      }, null);
      await client.query(
        `UPDATE fr3sh.sync_runs SET status = 'succeeded', completed_at = $1, newest_match_at = $2,
         item_counts_json = $3 WHERE id = $4`,
        [now, newest, JSON.stringify(summary), runId],
      );
    }
    await client.query("COMMIT");
    return summary;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Archive import failed and rollback could not be confirmed.");
    }
    throw error;
  } finally {
    client.release();
  }
}
