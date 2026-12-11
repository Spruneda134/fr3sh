import assert from "node:assert/strict";
import test from "node:test";
import { createDatabase } from "../src/lib/database-core";
import { importArchiveJson } from "../src/lib/archive-import";
import {
  getPlayerMetricLeaderboard,
  playerMetricKeySchema,
} from "../src/lib/player-analytics";

test("raw-field leaderboards preserve coverage and exclude explicitly abandoned matches", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  importArchiveJson(
    database,
    JSON.stringify({
      formatVersion: 1,
      club: { edition: "FC27", platform: "common-gen5", clubId: "55725" },
      matches: [
        {
          matchId: "player-metric-1",
          competition: "leagueMatch",
          playedAt: "2026-03-01T10:00:00Z",
          players: [
            {
              playerId: "player-a",
              playerName: "Player A",
              rawStats: { goals: "2", assists: "0", rating: "8.5" },
            },
            {
              playerId: "player-b",
              playerName: "Player B",
              rawStats: { goals: "1", rating: 7 },
            },
            {
              playerId: "player-c",
              playerName: "Player C",
              rawStats: { goals: "1" },
            },
          ],
          rawPayload: { fixture: "player-metric-1" },
        },
        {
          matchId: "player-metric-2",
          competition: "leagueMatch",
          playedAt: "2026-03-02T10:00:00Z",
          players: [
            {
              playerId: "player-a",
              playerName: "Player A",
              rawStats: { goals: "1", assists: null, rating: "9.5" },
            },
            {
              playerId: "player-b",
              playerName: "Player B",
              rawStats: { goals: "not-a-number", rating: "" },
            },
          ],
          rawPayload: { fixture: "player-metric-2" },
        },
        {
          matchId: "player-metric-abandoned",
          competition: "friendlyMatch",
          playedAt: "2026-03-03T10:00:00Z",
          isAbandoned: true,
          players: [
            {
              playerId: "player-a",
              playerName: "Player A",
              rawStats: { goals: "100", rating: "10" },
            },
          ],
          rawPayload: { fixture: "player-metric-abandoned" },
        },
      ],
    }),
  );

  const goals = getPlayerMetricLeaderboard(database, "5", "goals");
  assert.equal(goals.appearancesInScope, 5);
  assert.deepEqual(
    goals.players.map((player) => ({
      name: player.displayName,
      value: player.value,
      appearances: player.appearances,
      eligible: player.eligibleAppearances,
      unavailable: player.unavailableAppearances,
      invalid: player.invalidValues,
      coverage: player.coveragePercent,
      rank: player.rank,
    })),
    [
      {
        name: "Player A",
        value: 3,
        appearances: 2,
        eligible: 2,
        unavailable: 0,
        invalid: 0,
        coverage: 100,
        rank: 1,
      },
      {
        name: "Player B",
        value: 1,
        appearances: 2,
        eligible: 1,
        unavailable: 1,
        invalid: 1,
        coverage: 50,
        rank: 2,
      },
      {
        name: "Player C",
        value: 1,
        appearances: 1,
        eligible: 1,
        unavailable: 0,
        invalid: 0,
        coverage: 100,
        rank: 2,
      },
    ],
  );

  const ratings = getPlayerMetricLeaderboard(database, "all", "rating");
  assert.equal(ratings.players[0].value, 9);
  assert.equal(ratings.players[0].eligibleAppearances, 2);
  assert.equal(ratings.players[0].rank, null);
  assert.equal(ratings.players[1].value, 7);
  assert.equal(ratings.players[1].rank, null);
  assert.equal(ratings.players[1].invalidValues, 0);
});

test("explicit zero is eligible while a missing field remains unavailable", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  importArchiveJson(
    database,
    JSON.stringify({
      formatVersion: 1,
      club: { edition: "FC27", platform: "common-gen5", clubId: "55725" },
      matches: [
        {
          matchId: "zero-vs-missing",
          competition: "leagueMatch",
          players: [
            {
              playerId: "zero-player",
              playerName: "Zero Player",
              rawStats: { assists: 0 },
            },
            {
              playerId: "missing-player",
              playerName: "Missing Player",
              rawStats: { goals: 0 },
            },
          ],
          rawPayload: { fixture: true },
        },
      ],
    }),
  );

  const assists = getPlayerMetricLeaderboard(database, "all", "assists");
  assert.equal(assists.players[0].value, 0);
  assert.equal(assists.players[0].eligibleAppearances, 1);
  assert.equal(assists.players[1].value, null);
  assert.equal(assists.players[1].unavailableAppearances, 1);
});

test("only explicitly registered raw fields can be queried", () => {
  assert.equal(playerMetricKeySchema.safeParse("goals").success, true);
  assert.equal(playerMetricKeySchema.safeParse("match_event_aggregate_0").success, false);
  assert.equal(playerMetricKeySchema.safeParse("secondsPlayed").success, false);
});
