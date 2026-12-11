import assert from "node:assert/strict";
import test from "node:test";
import { createDatabase } from "../src/lib/database-core";
import {
  getTeamAnalytics,
  teamAnalyticsWindowSchema,
} from "../src/lib/team-analytics";

function insertMatch(
  database: ReturnType<typeof createDatabase>,
  match: {
    id: string;
    playedAt: string | null;
    ownScore: number | null;
    opponentScore: number | null;
    abandoned?: boolean;
  },
) {
  database
    .prepare(
      `INSERT INTO matches (
        id, edition, platform, club_id, competition, played_at,
        own_score, opponent_score, source, is_abandoned
      ) VALUES (?, 'FC27', 'common-gen5', '55725', 'leagueMatch', ?, ?, ?, 'manual_entry', ?)`,
    )
    .run(
      match.id,
      match.playedAt,
      match.ownScore,
      match.opponentScore,
      match.abandoned ? 1 : 0,
    );
}

test("team analytics use score coverage and stable last-club-match windows", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  insertMatch(database, {
    id: "oldest-loss",
    playedAt: "2026-01-31T10:00:00.000Z",
    ownScore: 0,
    opponentScore: 1,
  });
  insertMatch(database, {
    id: "older-win",
    playedAt: "2026-02-01T10:00:00.000Z",
    ownScore: 2,
    opponentScore: 0,
  });
  insertMatch(database, {
    id: "draw",
    playedAt: "2026-02-02T10:00:00.000Z",
    ownScore: 1,
    opponentScore: 1,
  });
  insertMatch(database, {
    id: "loss",
    playedAt: "2026-02-03T10:00:00.000Z",
    ownScore: 0,
    opponentScore: 3,
  });
  insertMatch(database, {
    id: "missing-score",
    playedAt: "2026-02-04T10:00:00.000Z",
    ownScore: null,
    opponentScore: null,
  });
  insertMatch(database, {
    id: "abandoned-win",
    playedAt: "2026-02-05T10:00:00.000Z",
    ownScore: 1,
    opponentScore: 0,
    abandoned: true,
  });

  const allMatches = getTeamAnalytics(database, "all");
  assert.deepEqual(
    {
      matches: allMatches.matches,
      scoredMatches: allMatches.scoredMatches,
      wins: allMatches.wins,
      draws: allMatches.draws,
      losses: allMatches.losses,
      goalsFor: allMatches.goalsFor,
      goalsAgainst: allMatches.goalsAgainst,
      goalDifference: allMatches.goalDifference,
      goalsForPerScoredMatch: allMatches.goalsForPerScoredMatch,
      winRatePercent: allMatches.winRatePercent,
      cleanSheets: allMatches.cleanSheets,
    },
    {
      matches: 6,
      scoredMatches: 5,
      wins: 2,
      draws: 1,
      losses: 2,
      goalsFor: 4,
      goalsAgainst: 5,
      goalDifference: -1,
      goalsForPerScoredMatch: 0.8,
      winRatePercent: 40,
      cleanSheets: 2,
    },
  );
  assert.deepEqual(
    allMatches.recentMatches.slice(0, 3).map((match) => match.id),
    ["abandoned-win", "missing-score", "loss"],
  );

  const lastFive = getTeamAnalytics(database, "5");
  assert.equal(lastFive.matches, 5);
  assert.equal(lastFive.losses, 1);
  assert.equal(lastFive.goalsAgainst, 4);
  const lastTen = getTeamAnalytics(database, "10");
  assert.equal(lastTen.matches, 6);
});

test("empty and partially scored windows keep unavailable rates null", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const empty = getTeamAnalytics(database, "all");
  assert.equal(empty.matches, 0);
  assert.equal(empty.goalsFor, null);
  assert.equal(empty.goalsForPerScoredMatch, null);
  assert.equal(empty.winRatePercent, null);

  insertMatch(database, {
    id: "one-score",
    playedAt: null,
    ownScore: 0,
    opponentScore: null,
  });
  const partial = getTeamAnalytics(database, "all");
  assert.equal(partial.matches, 1);
  assert.equal(partial.scoredMatches, 0);
  assert.equal(partial.goalsFor, null);
  assert.equal(partial.winRatePercent, null);
});

test("analytics window filters reject unsupported values", () => {
  assert.equal(teamAnalyticsWindowSchema.safeParse("20").success, true);
  assert.equal(teamAnalyticsWindowSchema.safeParse("7").success, false);
  assert.equal(teamAnalyticsWindowSchema.safeParse(["5", "10"]).success, false);
});
