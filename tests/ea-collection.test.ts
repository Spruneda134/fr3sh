import assert from "node:assert/strict";
import test from "node:test";
import { createDatabase } from "../src/lib/database-core";
import { collectEaMatches, collectEaOverallStats, EaCollectionError, hasPossibleEaCoverageGap, recoverInterruptedEaCollection } from "../src/lib/ea-collection";
import { getTeamAnalytics } from "../src/lib/team-analytics";
import { getLatestEaOverallStats } from "../src/lib/club-overall";

const syntheticInfo = JSON.stringify({ "55725": { clubId: 55725, name: "Fr3sh FC", fixture: true } });
const syntheticMatches = JSON.stringify([{
  matchId: "synthetic-collection-1",
  timestamp: 1767579300,
  clubs: {
    "55725": { matchType: "1", goals: "3", goalsAgainst: "1" },
    "fixture-opponent": { details: { name: "Synthetic Opponent" } },
  },
  players: {
    "55725": { "0001": { playername: "Synthetic Player", goals: "2", match_event_aggregate_0: "999:4" } },
  },
}]);

function response(body: string, status = 200, headers?: Record<string, string>) {
  return new Response(body, { status, headers: { "content-type": "application/json", ...headers } });
}

test("collection archives untouched EA responses and repeated runs do not duplicate matches", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const urls: string[] = [];
  const request: typeof fetch = async (url) => {
    urls.push(String(url));
    return response(String(url).includes("clubs/info") ? syntheticInfo : syntheticMatches);
  };
  const first = await collectEaMatches(database, "leagueMatch", request);
  const second = await collectEaMatches(database, "leagueMatch", request);
  assert.equal(first.receivedMatches, 1);
  assert.equal(first.matches?.matchesInserted, 1);
  assert.equal(second.matches?.matchesUnchanged, 1);
  assert.equal(second.matches?.revisionsAdded, 0);
  assert.equal(urls.length, 4);
  assert.match(urls[1], /matchType=leagueMatch/);
  const batches = database.prepare("SELECT original_json FROM raw_import_batches ORDER BY original_json").all() as { original_json: string }[];
  assert.deepEqual(new Set(batches.map((row) => row.original_json)), new Set([syntheticInfo, syntheticMatches]));
  const match = database.prepare("SELECT source, data_quality_json FROM matches").get() as { source: string; data_quality_json: string };
  const stats = database.prepare("SELECT raw_stats_json, source FROM player_match_stats").get() as { raw_stats_json: string; source: string };
  assert.equal(match.source, "ea_api");
  assert.equal(stats.source, "ea_api");
  assert.equal(JSON.parse(stats.raw_stats_json).match_event_aggregate_0, "999:4");
  assert.equal(JSON.parse(match.data_quality_json).abandonmentState, "unknown");
  assert.equal(getTeamAnalytics(database, "all").wins, 1);
});

test("collection stops on 403 and 429, retains successful info, and records blocked runs", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  for (const status of [403, 429]) {
    let calls = 0;
    const request: typeof fetch = async () => {
      calls += 1;
      return calls === 1 ? response(syntheticInfo) : response("blocked", status, { "retry-after": "120" });
    };
    await assert.rejects(
      collectEaMatches(database, "leagueMatch", request),
      (error: unknown) => error instanceof EaCollectionError && error.status === status && error.retryAfter === "120",
    );
    assert.equal(calls, 2);
  }
  const runs = database.prepare(
    "SELECT status, item_counts_json FROM sync_runs WHERE source = 'ea_api' AND status = 'blocked'",
  ).all() as { status: string; item_counts_json: string }[];
  assert.equal(runs.length, 2);
  assert.equal(JSON.parse(runs[0].item_counts_json).infoArchived, true);
  assert.equal((database.prepare("SELECT COUNT(*) AS count FROM matches").get() as { count: number }).count, 0);
});

test("collection does not request matches after an info endpoint denial", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  let calls = 0;
  const request: typeof fetch = async () => {
    calls += 1;
    return response("denied", 403);
  };
  await assert.rejects(collectEaMatches(database, "leagueMatch", request), /HTTP 403/);
  assert.equal(calls, 1);
});

test("collection rejects identity mismatches before requesting matches", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  let calls = 0;
  const request: typeof fetch = async () => {
    calls += 1;
    return response(JSON.stringify({ "55725": { clubId: "55725", name: "Other Club" } }));
  };
  await assert.rejects(collectEaMatches(database, "leagueMatch", request), /name does not match/);
  assert.equal(calls, 1);
  assert.equal((database.prepare("SELECT COUNT(*) AS count FROM matches").get() as { count: number }).count, 0);
});

test("collection preserves scoped raw responses if detailed match validation fails", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const invalid = JSON.stringify([{ matchId: "bad", clubs: { "55725": { goals: "bad" } } }]);
  const request: typeof fetch = async (url) => response(String(url).includes("clubs/info") ? syntheticInfo : invalid);
  await assert.rejects(collectEaMatches(database, "leagueMatch", request), /ownScore/);
  const raw = database.prepare("SELECT original_json FROM raw_import_batches WHERE original_json = ?").get(invalid);
  assert.ok(raw);
  const run = database.prepare("SELECT item_counts_json FROM sync_runs WHERE status = 'failed'").get() as { item_counts_json: string };
  assert.equal(JSON.parse(run.item_counts_json).matchesArchived, true);
  assert.equal((database.prepare("SELECT COUNT(*) AS count FROM matches").get() as { count: number }).count, 0);
});

test("empty responses are preserved and concurrent collection is rejected", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  let resolveFirst: ((value: Response) => void) | undefined;
  const request: typeof fetch = async (url) => {
    if (String(url).includes("clubs/info")) {
      return new Promise<Response>((resolve) => { resolveFirst = resolve; });
    }
    return response("[]");
  };
  const pending = collectEaMatches(database, "friendlyMatch", request);
  await assert.rejects(collectEaMatches(database, "leagueMatch", request), /already running or was interrupted/);
  assert.ok(resolveFirst);
  resolveFirst(response(syntheticInfo));
  const result = await pending;
  assert.equal(result.receivedMatches, 0);
  assert.equal(result.matches, null);
  assert.ok(database.prepare("SELECT 1 FROM raw_import_batches WHERE original_json = '[]'").get());
});

test("interrupted collection recovery refuses live processes and clears only the specified stale run", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  database.prepare(
    `INSERT INTO sync_runs (id, source, status, started_at, item_counts_json)
     VALUES ('interrupted-test', 'ea_api', 'running', '2026-01-01T00:00:00Z', ?)`,
  ).run(JSON.stringify({ processId: 123, matchType: "leagueMatch" }));
  assert.throws(() => recoverInterruptedEaCollection(database, "interrupted-test", () => true), /still running/);
  recoverInterruptedEaCollection(database, "interrupted-test", () => false);
  const run = database.prepare("SELECT status FROM sync_runs WHERE id = 'interrupted-test'").get() as { status: string };
  assert.equal(run.status, "failed");
  assert.throws(() => recoverInterruptedEaCollection(database, "interrupted-test", () => false), /No matching/);
});

test("a full all-new response signals a possible gap without inventing a missing count", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const base = JSON.parse(syntheticMatches)[0];
  const full = JSON.stringify(Array.from({ length: 10 }, (_, index) => ({
    ...base,
    matchId: `synthetic-gap-${index}`,
  })));
  const request: typeof fetch = async (url) => response(String(url).includes("clubs/info") ? syntheticInfo : full);
  assert.equal(hasPossibleEaCoverageGap(database), false);
  const first = await collectEaMatches(database, "leagueMatch", request);
  const second = await collectEaMatches(database, "leagueMatch", request);
  assert.equal(first.possibleCoverageGap, true);
  assert.equal(second.possibleCoverageGap, false);
  assert.equal(first.matches?.matchesInserted, 10);
  assert.equal(second.matches?.matchesUnchanged, 10);
  assert.equal(hasPossibleEaCoverageGap(database), true);
});

test("overall collection preserves EA-reported totals separately without creating matches", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const overall = JSON.stringify([{ clubId: "55725", gamesPlayed: "30", wins: "12", ties: "0", losses: "bad", unknownField: "kept" }]);
  const urls: string[] = [];
  const request: typeof fetch = async (url) => {
    urls.push(String(url));
    return response(String(url).includes("clubs/info") ? syntheticInfo : overall);
  };
  const first = await collectEaOverallStats(database, request);
  const second = await collectEaOverallStats(database, request);
  assert.equal(first.snapshot.clubSnapshotsInserted, 1);
  assert.equal(second.snapshot.clubSnapshotsInserted, 1);
  assert.equal(second.snapshot.rawBatchWasNew, false);
  assert.equal(urls.length, 4);
  assert.match(urls[1], /clubs\/overallStats/);
  assert.ok(database.prepare("SELECT 1 FROM raw_import_batches WHERE original_json = ?").get(overall));
  assert.equal((database.prepare("SELECT COUNT(*) AS count FROM matches").get() as { count: number }).count, 0);
  const totals = getLatestEaOverallStats(database);
  assert.equal(totals?.gamesPlayed, 30);
  assert.equal(totals?.ties, 0);
  assert.equal(totals?.losses, null);
  assert.equal(totals?.goals, null);
});

test("the most recent overall observation is shown even when a prior response recurs", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const values = ["30", "31", "30"];
  const request: typeof fetch = async (url) => response(
    String(url).includes("clubs/info")
      ? syntheticInfo
      : JSON.stringify([{ clubId: "55725", gamesPlayed: values.shift() }]),
  );
  await collectEaOverallStats(database, request);
  await collectEaOverallStats(database, request);
  await collectEaOverallStats(database, request);
  assert.equal(getLatestEaOverallStats(database)?.gamesPlayed, 30);
});

test("overall collection stops on denial or a wrong club", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  let calls = 0;
  const denied: typeof fetch = async () => {
    calls += 1;
    return calls === 1 ? response(syntheticInfo) : response("blocked", 403);
  };
  await assert.rejects(collectEaOverallStats(database, denied), /HTTP 403/);
  assert.equal(calls, 2);
  const wrong: typeof fetch = async (url) => response(
    String(url).includes("clubs/info") ? syntheticInfo : JSON.stringify([{ clubId: "999" }]),
  );
  await assert.rejects(collectEaOverallStats(database, wrong), /configured club/);
  assert.equal((database.prepare("SELECT COUNT(*) AS count FROM club_snapshots WHERE json_extract(availability_json, '$.endpoint') = 'clubs/overallStats'").get() as { count: number }).count, 0);
});
