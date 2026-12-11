import { z } from "zod";
import type { ArchiveDatabase } from "./database-core";
import type { TeamAnalyticsWindow } from "./team-analytics";

type PlayerMetricDefinition = {
  key: string;
  label: string;
  aggregation: "sum" | "mean";
  numericFormat: "count" | "decimal";
  minimumRankSample: number;
};

export const PLAYER_METRICS = [
  { key: "goals", label: "Goals field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "assists", label: "Assists field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "shots", label: "Shots field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "passattempts", label: "Pass attempts field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "passesmade", label: "Passes made field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "tackleattempts", label: "Tackle attempts field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "tacklesmade", label: "Tackles made field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "saves", label: "Saves field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "goalsconceded", label: "Goals conceded field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "redcards", label: "Red cards field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "mom", label: "MOTM field", aggregation: "sum", numericFormat: "count", minimumRankSample: 1 },
  { key: "rating", label: "Rating field", aggregation: "mean", numericFormat: "decimal", minimumRankSample: 5 },
] as const satisfies readonly PlayerMetricDefinition[];

const playerMetricKeys = PLAYER_METRICS.map((metric) => metric.key) as [
  (typeof PLAYER_METRICS)[number]["key"],
  ...((typeof PLAYER_METRICS)[number]["key"])[],
];

export const playerMetricKeySchema = z.enum(playerMetricKeys);
export type PlayerMetricKey = z.infer<typeof playerMetricKeySchema>;

export type PlayerMetricRow = {
  playerId: string;
  displayName: string;
  appearances: number;
  eligibleAppearances: number;
  unavailableAppearances: number;
  invalidValues: number;
  coveragePercent: number | null;
  value: number | null;
  rank: number | null;
};

export type PlayerMetricLeaderboard = {
  key: PlayerMetricKey;
  label: string;
  aggregation: "sum" | "mean";
  minimumRankSample: number;
  window: TeamAnalyticsWindow;
  appearancesInScope: number;
  playersInScope: number;
  players: PlayerMetricRow[];
};

export type AppearanceRow = {
  player_id: string;
  display_name: string;
  raw_stats_json: string;
};

type MutablePlayerMetric = {
  playerId: string;
  displayName: string;
  appearances: number;
  eligibleAppearances: number;
  unavailableAppearances: number;
  invalidValues: number;
  sum: number;
};

function parseMetricValue(
  value: unknown,
  numericFormat: PlayerMetricDefinition["numericFormat"],
): { value: number | null; invalid: boolean } {
  if (value === null || value === undefined) {
    return { value: null, invalid: false };
  }
  if (typeof value !== "number" && typeof value !== "string") {
    return { value: null, invalid: true };
  }

  const text = typeof value === "number" ? String(value) : value.trim();
  if (text === "") {
    return { value: null, invalid: false };
  }
  const pattern =
    numericFormat === "count"
      ? /^(0|[1-9]\d*)$/
      : /^(0|[1-9]\d*)(\.\d+)?$/;
  if (!pattern.test(text)) {
    return { value: null, invalid: true };
  }

  const parsed = Number(text);
  if (
    !Number.isFinite(parsed) ||
    parsed < 0 ||
    (numericFormat === "count" && !Number.isSafeInteger(parsed))
  ) {
    return { value: null, invalid: true };
  }
  return { value: parsed, invalid: false };
}

export function getPlayerMetricLeaderboard(
  database: ArchiveDatabase,
  window: TeamAnalyticsWindow,
  key: PlayerMetricKey,
): PlayerMetricLeaderboard {
  const limit = window === "all" ? -1 : Number(window);
  const rows = database
    .prepare(
      `WITH scoped_matches AS (
        SELECT id, is_abandoned FROM matches
        ORDER BY (played_at IS NULL) ASC, played_at DESC, id DESC
        LIMIT ?
      )
      SELECT player.id AS player_id, player.display_name, stats.raw_stats_json
        FROM scoped_matches AS match
      JOIN player_match_stats AS stats ON stats.match_id = match.id
      JOIN players AS player ON player.id = stats.player_id
        WHERE match.is_abandoned = 0
      ORDER BY player.display_name COLLATE NOCASE, player.id, match.id`,
    )
    .iterate(limit) as Iterable<AppearanceRow>;

  return calculatePlayerMetricLeaderboard(rows, window, key);
}

export function calculatePlayerMetricLeaderboard(
  rows: Iterable<AppearanceRow>,
  window: TeamAnalyticsWindow,
  key: PlayerMetricKey,
): PlayerMetricLeaderboard {
  const metric = PLAYER_METRICS.find((item) => item.key === key);
  if (!metric) {
    throw new Error(`Unsupported player metric: ${key}`);
  }

  const playerMetrics = new Map<string, MutablePlayerMetric>();
  let appearancesInScope = 0;
  for (const row of rows) {
    appearancesInScope += 1;
    let playerMetric = playerMetrics.get(row.player_id);
    if (!playerMetric) {
      playerMetric = {
        playerId: row.player_id,
        displayName: row.display_name,
        appearances: 0,
        eligibleAppearances: 0,
        unavailableAppearances: 0,
        invalidValues: 0,
        sum: 0,
      };
      playerMetrics.set(row.player_id, playerMetric);
    }

    playerMetric.appearances += 1;
    const rawStats: unknown = JSON.parse(row.raw_stats_json);
    if (typeof rawStats !== "object" || rawStats === null || Array.isArray(rawStats)) {
      throw new Error(`Imported raw stats for ${row.display_name} are not an object.`);
    }
    const parsed = parseMetricValue(
      (rawStats as Record<string, unknown>)[metric.key],
      metric.numericFormat,
    );
    if (parsed.value === null) {
      playerMetric.unavailableAppearances += 1;
      if (parsed.invalid) {
        playerMetric.invalidValues += 1;
      }
      continue;
    }

    playerMetric.eligibleAppearances += 1;
    const nextSum = playerMetric.sum + parsed.value;
    if (
      !Number.isFinite(nextSum) ||
      (metric.numericFormat === "count" && !Number.isSafeInteger(nextSum))
    ) {
      throw new Error(`Imported ${metric.key} values exceed the safe numeric range.`);
    }
    playerMetric.sum = nextSum;
  }

  const sortedPlayers = [...playerMetrics.values()].sort((left, right) => {
    const leftIsRankable = left.eligibleAppearances >= metric.minimumRankSample;
    const rightIsRankable = right.eligibleAppearances >= metric.minimumRankSample;
    if (leftIsRankable !== rightIsRankable) {
      return leftIsRankable ? -1 : 1;
    }

    const leftValue =
      left.eligibleAppearances === 0
        ? null
        : metric.aggregation === "mean"
          ? left.sum / left.eligibleAppearances
          : left.sum;
    const rightValue =
      right.eligibleAppearances === 0
        ? null
        : metric.aggregation === "mean"
          ? right.sum / right.eligibleAppearances
          : right.sum;
    if (leftValue === null) {
      return rightValue === null
        ? left.displayName.localeCompare(right.displayName)
        : 1;
    }
    if (rightValue === null) {
      return -1;
    }
    return (
      rightValue - leftValue ||
      left.displayName.localeCompare(right.displayName) ||
      left.playerId.localeCompare(right.playerId)
    );
  });

  let previousValue: number | null = null;
  let currentRank = 0;
  let rankablePlayers = 0;
  const players = sortedPlayers.map((player) => {
    const value =
      player.eligibleAppearances === 0
        ? null
        : metric.aggregation === "mean"
          ? player.sum / player.eligibleAppearances
          : player.sum;
    const isRankable =
      value !== null && player.eligibleAppearances >= metric.minimumRankSample;
    if (isRankable) {
      rankablePlayers += 1;
    }
    if (isRankable && value !== previousValue) {
      currentRank = rankablePlayers;
    }
    if (isRankable) {
      previousValue = value;
    }

    return {
      playerId: player.playerId,
      displayName: player.displayName,
      appearances: player.appearances,
      eligibleAppearances: player.eligibleAppearances,
      unavailableAppearances: player.unavailableAppearances,
      invalidValues: player.invalidValues,
      coveragePercent:
        player.appearances === 0
          ? null
          : (player.eligibleAppearances / player.appearances) * 100,
      value,
      rank: isRankable ? currentRank : null,
    };
  });

  return {
    key,
    label: metric.label,
    aggregation: metric.aggregation,
    minimumRankSample: metric.minimumRankSample,
    window,
    appearancesInScope,
    playersInScope: playerMetrics.size,
    players: players.slice(0, 25),
  };
}
