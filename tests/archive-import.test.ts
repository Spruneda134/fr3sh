import assert from "node:assert/strict";
import test from "node:test";
import { createDatabase } from "../src/lib/database-core";
import {
  importArchiveJson,
  ImportValidationError,
} from "../src/lib/archive-import";
import { getTeamAnalytics } from "../src/lib/team-analytics";
import { getPlayerMetricLeaderboard } from "../src/lib/player-analytics";

function importDocument(
  matchOverrides: Record<string, unknown> = {},
  clubOverrides: Record<string, string> = {},
) {
  return {
    formatVersion: 1,
    club: {
      edition: "FC27",
      platform: "common-gen5",
      clubId: "55725",
      ...clubOverrides,
    },
    matches: [
      {
        matchId: "fixture-match-001",
        competition: "leagueMatch",
        playedAt: "2026-01-05T02:15:00Z",
        opponentName: "Fixture Opponent",
        ownScore: "2",
        opponentScore: 1,
        declaredResult: null,
        isComplete: true,
        isAbandoned: false,
        playersComplete: true,
        players: [
          {
            playerId: "0000123",
            playerName: "Fixture Player",
            rawStats: { goals: "1", assists: null },
          },
        ],
        rawPayload: {
          fixture: true,
          match_event_aggregate_0: "99:1",
        },
        ...matchOverrides,
      },
    ],
  };
}

test("three identical imports preserve one match, appearance, and raw revision", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const originalJson = JSON.stringify(importDocument());

  const first = importArchiveJson(database, originalJson, "authorized-export.json");
  const second = importArchiveJson(database, originalJson, "authorized-export.json");
  const third = importArchiveJson(database, originalJson, "authorized-export.json");

  assert.equal(first.matchesInserted, 1);
  assert.equal(first.appearancesInserted, 1);
  assert.equal(first.revisionsAdded, 1);
  assert.equal(first.rawBatchWasNew, true);
  assert.equal(second.matchesUnchanged, 1);
  assert.equal(second.appearancesInserted, 0);
  assert.equal(second.revisionsAdded, 0);
  assert.equal(second.rawBatchWasNew, false);
  assert.equal(third.matchesUnchanged, 1);
  assert.equal(third.revisionsAdded, 0);

  const counts = database
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM matches) AS matches,
        (SELECT COUNT(*) FROM player_match_stats) AS appearances,
        (SELECT COUNT(*) FROM match_raw_revisions) AS revisions,
        (SELECT COUNT(*) FROM raw_import_batches) AS batches,
        (SELECT COUNT(*) FROM sync_runs) AS runs`,
    )
    .get() as {
    matches: number;
    appearances: number;
    revisions: number;
    batches: number;
    runs: number;
  };
  const storedPayload = database
    .prepare("SELECT original_json FROM raw_import_batches")
    .get() as { original_json: string };
  const player = database
    .prepare("SELECT external_player_id FROM players")
    .get() as { external_player_id: string };

  assert.deepEqual(counts, {
    matches: 1,
    appearances: 1,
    revisions: 1,
    batches: 1,
    runs: 3,
  });
  assert.equal(storedPayload.original_json, originalJson);
  assert.equal(player.external_player_id, "0000123");
});

test("original EA overall-stats imports retain totals without inventing match rows", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const raw = ' [ { "clubId": "55725", "gamesPlayed": "42", "extra": "preserved" } ] ';
  const result = importArchiveJson(database, raw, "overall.json");
  assert.equal(result.clubSnapshotsInserted, 1);
  assert.equal(result.matchesInserted, 0);
  assert.equal((database.prepare("SELECT original_json FROM raw_import_batches").get() as { original_json: string }).original_json, raw);
  assert.throws(() => importArchiveJson(database, '[{"clubId":"999","gamesPlayed":"42"}]'), /configured club/);
  assert.equal((database.prepare("SELECT COUNT(*) AS count FROM matches").get() as { count: number }).count, 0);
});

test("corrected payload appends a raw revision and updates the same match", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());

  importArchiveJson(database, JSON.stringify(importDocument()));
  const corrected = importDocument({
    ownScore: 3,
    rawPayload: { fixture: true, corrected: true },
  });
  const summary = importArchiveJson(database, JSON.stringify(corrected));
  const counts = database
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM matches) AS matches,
        (SELECT COUNT(*) FROM match_raw_revisions) AS revisions,
        (SELECT COUNT(*) FROM player_match_stats) AS appearances`,
    )
    .get() as { matches: number; revisions: number; appearances: number };
  const score = database
    .prepare("SELECT own_score FROM matches WHERE ea_match_id = 'fixture-match-001'")
    .get() as { own_score: number };

  assert.equal(summary.matchesUpdated, 1);
  assert.equal(summary.revisionsAdded, 1);
  assert.deepEqual(counts, { matches: 1, revisions: 2, appearances: 1 });
  assert.equal(score.own_score, 3);
});

test("identity mismatch and malformed score reject the whole import", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());

  const wrongIdentity = importDocument({}, { clubId: "99999" });
  assert.throws(
    () => importArchiveJson(database, JSON.stringify(wrongIdentity)),
    ImportValidationError,
  );

  const malformedScore = importDocument({ ownScore: " " });
  assert.throws(
    () => importArchiveJson(database, JSON.stringify(malformedScore)),
    ImportValidationError,
  );

  const counts = database
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM matches) AS matches,
        (SELECT COUNT(*) FROM raw_import_batches) AS batches,
        (SELECT COUNT(*) FROM sync_runs) AS runs`,
    )
    .get() as { matches: number; batches: number; runs: number };
  assert.deepEqual(counts, { matches: 0, batches: 0, runs: 0 });
});

function syntheticEaResponse() {
  return [{
    matchId: "test-match-001",
    timestamp: 1767579300,
    clubs: {
      "55725": { matchType: "1", goals: "2", goalsAgainst: "1" },
      "fixture-opponent": { details: { name: "Synthetic Opponent" } },
    },
    players: {
      "55725": {
        "000123": {
          playername: "Synthetic Player",
          goals: "1",
          match_event_aggregate_0: "900:2,999:1",
          match_event_aggregate_3: "",
          unknown_field: { fixture: true },
        },
      },
      "fixture-opponent": { "test-opponent-player": { playername: "Synthetic Opponent Player" } },
    },
    aggregate: { "55725": { match_event_aggregate_2: "998:7" } },
    unknown_match_field: "kept",
  }];
}

test("original EA-shaped responses retain their exact batch and raw events and feed analytics", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const fixture = syntheticEaResponse();
  const original = JSON.stringify(fixture, null, 2);
  const first = importArchiveJson(database, original, "synthetic-ea.json");
  const second = importArchiveJson(database, original);
  assert.equal(first.matchesInserted, 1);
  assert.equal(first.appearancesInserted, 1);
  assert.equal((database.prepare("SELECT is_complete FROM matches").get() as { is_complete: number | null }).is_complete, null);
  assert.equal(second.revisionsAdded, 0);
  assert.equal(second.matchesUnchanged, 1);
  const batch = database.prepare("SELECT original_json FROM raw_import_batches").get() as { original_json: string };
  assert.equal(batch.original_json, original);
  const revision = database.prepare("SELECT raw_payload_json, decoder_version FROM match_raw_revisions").get() as { raw_payload_json: string; decoder_version: string };
  assert.deepEqual(JSON.parse(revision.raw_payload_json).rawPayload, fixture[0]);
  assert.equal(revision.decoder_version, "ea-clubs-matches-v1");
  const appearance = database.prepare("SELECT raw_stats_json FROM player_match_stats").get() as { raw_stats_json: string };
  assert.equal(JSON.parse(appearance.raw_stats_json).match_event_aggregate_0, "900:2,999:1");
  assert.equal((database.prepare("SELECT COUNT(*) AS count FROM players").get() as { count: number }).count, 1);
  const team = getTeamAnalytics(database, "all");
  assert.equal(team.wins, 1);
  assert.equal(team.goalsFor, 2);
  const players = getPlayerMetricLeaderboard(database, "all", "goals");
  assert.equal(players.players[0].value, 1);
  assert.equal(players.players[0].coveragePercent, 100);
});

test("EA-shaped imports reject wrong club and unsafe numeric values without partial writes", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const wrongClub = syntheticEaResponse();
  delete (wrongClub[0].clubs as Record<string, unknown>)["55725"];
  assert.throws(() => importArchiveJson(database, JSON.stringify(wrongClub)), /does not contain configured club/);
  const unsafe = syntheticEaResponse();
  Object.assign(unsafe[0], { unknownNumber: Number.MAX_SAFE_INTEGER + 1 });
  assert.throws(() => importArchiveJson(database, JSON.stringify(unsafe)), /unsafe JSON number/);
  assert.throws(() => importArchiveJson(database, "[]"), /Unsupported EA/);
  assert.equal((database.prepare("SELECT COUNT(*) AS count FROM raw_import_batches").get() as { count: number }).count, 0);
});

test("EA-shaped imports preserve unknown scores, players and missing opponent details", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const fixture = syntheticEaResponse();
  Object.assign(fixture[0].clubs["55725"], { goals: null, goalsAgainst: null, matchType: "99" });
  Object.assign(fixture[0].clubs["fixture-opponent"], { details: null });
  Object.assign(fixture[0].players["55725"]["000123"], { playername: "", goals: null });
  importArchiveJson(database, JSON.stringify(fixture));
  const row = database.prepare("SELECT own_score, opponent_name, competition, data_quality_json FROM matches").get() as {
    own_score: number | null; opponent_name: string | null; competition: string; data_quality_json: string;
  };
  assert.equal(row.own_score, null);
  assert.equal(row.opponent_name, null);
  assert.equal(row.competition, "unknown");
  assert.equal(JSON.parse(row.data_quality_json).abandonmentState, "unknown");
  assert.equal(getPlayerMetricLeaderboard(database, "all", "goals").players[0].value, null);
});

test("EA club-info imports retain a separate deduplicated raw snapshot without inventing match data", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const original = JSON.stringify({
    "55725": { clubId: 55725, name: "Fr3sh FC", customKit: { fixture: "not-real" }, unknown: "kept" },
  }, null, 2);
  const first = importArchiveJson(database, original);
  const second = importArchiveJson(database, original);
  assert.equal(first.clubSnapshotsInserted, 1);
  assert.equal(second.clubSnapshotsInserted, 0);
  assert.equal((database.prepare("SELECT COUNT(*) AS count FROM matches").get() as { count: number }).count, 0);
  assert.equal((database.prepare("SELECT original_json FROM raw_import_batches").get() as { original_json: string }).original_json, original);
  const snapshot = database.prepare("SELECT snapshot_values_json FROM club_snapshots").get() as { snapshot_values_json: string };
  assert.equal(JSON.parse(snapshot.snapshot_values_json).unknown, "kept");
  assert.throws(() => importArchiveJson(database, JSON.stringify({
    "55725": { clubId: "55725", name: "Different Club" },
  })), /name does not match/);
});

test("EA-shaped imports do not erase an existing explicit abandoned-match flag", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  importArchiveJson(database, JSON.stringify(importDocument({
    matchId: "test-match-001",
    isAbandoned: true,
  })));
  importArchiveJson(database, JSON.stringify(syntheticEaResponse()));
  const match = database.prepare("SELECT is_abandoned, data_quality_json FROM matches").get() as {
    is_abandoned: number; data_quality_json: string;
  };
  assert.equal(match.is_abandoned, 1);
  assert.equal(JSON.parse(match.data_quality_json).abandonmentState, "previously-marked-abandoned");
  assert.equal(getPlayerMetricLeaderboard(database, "all", "goals").players.length, 0);
});
