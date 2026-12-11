import { z } from "zod";
import type { ArchiveDatabase } from "./database-core";

export const TEAM_ANALYTICS_WINDOWS = ["all", "5", "10", "20", "50"] as const;
export const teamAnalyticsWindowSchema = z.enum(TEAM_ANALYTICS_WINDOWS);
export type TeamAnalyticsWindow = z.infer<typeof teamAnalyticsWindowSchema>;

type MatchResult = "win" | "draw" | "loss" | null;

export type MatchRow = {
  id: string;
  played_at: string | null;
  competition: string;
  opponent_name: string | null;
  own_score: number | null;
  opponent_score: number | null;
  score_result: MatchResult;
};

export type RecentTeamMatch = {
  id: string;
  playedAt: string | null;
  competition: string;
  opponentName: string | null;
  ownScore: number | null;
  opponentScore: number | null;
  result: MatchResult;
};

export type TeamAnalytics = {
  window: TeamAnalyticsWindow;
  timezone: string;
  matches: number;
  scoredMatches: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number | null;
  goalsAgainst: number | null;
  goalDifference: number | null;
  goalsForPerScoredMatch: number | null;
  winRatePercent: number | null;
  cleanSheets: number;
  recentMatches: RecentTeamMatch[];
};

export function getTeamAnalytics(
  database: ArchiveDatabase,
  window: TeamAnalyticsWindow,
): TeamAnalytics {
  const limit = window === "all" ? -1 : Number(window);
  const rows = database
    .prepare(
      `SELECT
        id, played_at, competition, opponent_name, own_score, opponent_score,
        score_result
      FROM matches
      ORDER BY (played_at IS NULL) ASC, played_at DESC, id DESC
      LIMIT ?`,
    )
    .iterate(limit) as Iterable<MatchRow>;

  const config = database
    .prepare("SELECT timezone FROM club_config WHERE singleton = 1")
    .get() as { timezone: string } | undefined;
  if (!config) {
    throw new Error("The Fr3sh FC club configuration is missing.");
  }
  return calculateTeamAnalytics(rows, window, config.timezone);
}

export function calculateTeamAnalytics(
  rows: Iterable<MatchRow>,
  window: TeamAnalyticsWindow,
  timezone: string,
): TeamAnalytics {
  let matches = 0;
  let scoredMatches = 0;
  let wins = 0;
  let draws = 0;
  let losses = 0;
  let goalsFor = 0;
  let goalsAgainst = 0;
  let cleanSheets = 0;
  const recentMatches: RecentTeamMatch[] = [];

  for (const row of rows) {
    matches += 1;
    if (recentMatches.length < 8) {
      recentMatches.push({
        id: row.id,
        playedAt: row.played_at,
        competition: row.competition,
        opponentName: row.opponent_name,
        ownScore: row.own_score,
        opponentScore: row.opponent_score,
        result: row.score_result,
      });
    }

    if (row.own_score === null || row.opponent_score === null) {
      continue;
    }

    scoredMatches += 1;
    goalsFor += row.own_score;
    goalsAgainst += row.opponent_score;
    if (row.opponent_score === 0) {
      cleanSheets += 1;
    }

    if (row.score_result === "win") {
      wins += 1;
    } else if (row.score_result === "draw") {
      draws += 1;
    } else if (row.score_result === "loss") {
      losses += 1;
    }
  }

  return {
    window,
    timezone,
    matches,
    scoredMatches,
    wins,
    draws,
    losses,
    goalsFor: scoredMatches === 0 ? null : goalsFor,
    goalsAgainst: scoredMatches === 0 ? null : goalsAgainst,
    goalDifference: scoredMatches === 0 ? null : goalsFor - goalsAgainst,
    goalsForPerScoredMatch:
      scoredMatches === 0 ? null : goalsFor / scoredMatches,
    winRatePercent: scoredMatches === 0 ? null : (wins / scoredMatches) * 100,
    cleanSheets,
    recentMatches,
  };
}
