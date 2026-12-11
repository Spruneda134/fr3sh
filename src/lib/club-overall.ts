import type { ArchiveDatabase } from "./database-core";

export type OverallStats = {
  capturedAt: string;
  gamesPlayed: number | null;
  wins: number | null;
  losses: number | null;
  ties: number | null;
  goals: number | null;
  goalsAgainst: number | null;
  gamesPlayedPlayoff: number | null;
};

function count(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (!/^(0|[1-9]\d*)$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function getLatestEaOverallStats(database: ArchiveDatabase): OverallStats | null {
  const row = database.prepare(
    `SELECT captured_at, snapshot_values_json FROM club_snapshots
     WHERE json_extract(availability_json, '$.endpoint') = 'clubs/overallStats'
     ORDER BY captured_at DESC, rowid DESC LIMIT 1`,
  ).get() as { captured_at: string; snapshot_values_json: string } | undefined;
  return parseOverallStats(row);
}

export function parseOverallStats(
  row: { captured_at: string; snapshot_values_json: string } | undefined,
): OverallStats | null {
  if (!row) return null;
  const values: unknown = JSON.parse(row.snapshot_values_json);
  if (typeof values !== "object" || values === null || Array.isArray(values)) {
    throw new Error("Stored EA overall-stats snapshot is invalid.");
  }
  const stats = values as Record<string, unknown>;
  return {
    capturedAt: row.captured_at,
    gamesPlayed: count(stats.gamesPlayed),
    wins: count(stats.wins),
    losses: count(stats.losses),
    ties: count(stats.ties),
    goals: count(stats.goals),
    goalsAgainst: count(stats.goalsAgainst),
    gamesPlayedPlayoff: count(stats.gamesPlayedPlayoff),
  };
}
