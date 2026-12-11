import {
  calculateTeamAnalytics,
  type MatchRow,
  type TeamAnalyticsWindow,
} from "./team-analytics";
import {
  calculatePlayerMetricLeaderboard,
  type AppearanceRow,
  type PlayerMetricKey,
} from "./player-analytics";
import { parseOverallStats } from "./club-overall";

type Query = <Row extends object>(text: string, values?: unknown[]) => Promise<{ rows: Row[] }>;

function timestamp(value: Date | string | null): string | null {
  return value instanceof Date ? value.toISOString() : value;
}

export async function readPostgresTeamAnalytics(query: Query, window: TeamAnalyticsWindow) {
  const [matches, config] = await Promise.all([
    query<Omit<MatchRow, "played_at"> & { played_at: Date | string | null }>(
      `SELECT id, played_at, competition, opponent_name, own_score, opponent_score, score_result
       FROM fr3sh.matches ORDER BY played_at DESC NULLS LAST, id DESC LIMIT $1`,
      [window === "all" ? null : Number(window)],
    ),
    query<{ timezone: string }>("SELECT timezone FROM fr3sh.club_config WHERE singleton = 1"),
  ]);
  if (!config.rows[0]) throw new Error("The Fr3sh FC club configuration is missing.");
  return calculateTeamAnalytics(
    matches.rows.map((row) => ({ ...row, played_at: timestamp(row.played_at) })),
    window,
    config.rows[0].timezone,
  );
}

export async function readPostgresPlayerAnalytics(
  query: Query,
  window: TeamAnalyticsWindow,
  key: PlayerMetricKey,
) {
  const result = await query<AppearanceRow>(
    `WITH scoped_matches AS (
       SELECT id, is_abandoned FROM fr3sh.matches
       ORDER BY played_at DESC NULLS LAST, id DESC LIMIT $1
     )
     SELECT player.id AS player_id, player.display_name, stats.raw_stats_json
     FROM scoped_matches AS match
     JOIN fr3sh.player_match_stats AS stats ON stats.match_id = match.id
     JOIN fr3sh.players AS player ON player.id = stats.player_id
     WHERE match.is_abandoned = 0
     ORDER BY lower(player.display_name), player.id, match.id`,
    [window === "all" ? null : Number(window)],
  );
  return calculatePlayerMetricLeaderboard(result.rows, window, key);
}

export async function readPostgresOverview(query: Query) {
  const [overall, latest, success, gap] = await Promise.all([
    query<{ captured_at: Date | string; snapshot_values_json: string }>(
      `SELECT captured_at, snapshot_values_json FROM fr3sh.club_snapshots
       WHERE availability_json::jsonb ->> 'endpoint' = 'clubs/overallStats'
       ORDER BY captured_at DESC, created_at DESC, id DESC LIMIT 1`,
    ),
    query<{ status: string }>(
      `SELECT status FROM fr3sh.sync_runs
       WHERE source = 'ea_api' AND item_counts_json::jsonb ->> 'matchType' IS NOT NULL
       ORDER BY started_at DESC, id DESC LIMIT 1`,
    ),
    query<{ completed_at: Date | string }>(
      `SELECT completed_at FROM fr3sh.sync_runs
       WHERE source = 'ea_api' AND status = 'succeeded' AND completed_at IS NOT NULL
         AND item_counts_json::jsonb ->> 'receivedMatches' IS NOT NULL
       ORDER BY completed_at DESC, id DESC LIMIT 1`,
    ),
    query<{ found: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM fr3sh.sync_runs
       WHERE source = 'ea_api' AND status = 'succeeded'
         AND item_counts_json::jsonb ->> 'possibleCoverageGap' IN ('true', '1')) AS found`,
    ),
  ]);
  const snapshot = overall.rows[0];
  return {
    overall: parseOverallStats(snapshot
      ? { ...snapshot, captured_at: timestamp(snapshot.captured_at)! }
      : undefined),
    latestStatus: latest.rows[0]?.status,
    lastSuccess: timestamp(success.rows[0]?.completed_at ?? null),
    possibleCoverageGap: gap.rows[0]?.found === true,
  };
}
