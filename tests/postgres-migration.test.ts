import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { Client } from "pg";
import { importArchiveJson } from "../src/lib/archive-import";
import { createOwnerSession, setOwnerPassword } from "../src/lib/auth-core";
import { createDatabase } from "../src/lib/database-core";
import { migrateArchiveToPostgres, preparePostgresConnectionString } from "../src/lib/postgres-migration";
import { getTeamAnalytics } from "../src/lib/team-analytics";
import { getPlayerMetricLeaderboard } from "../src/lib/player-analytics";
import { readPostgresOverview, readPostgresPlayerAnalytics, readPostgresTeamAnalytics } from "../src/lib/postgres-read";
import { postgresOwnerLogin, postgresOwnerSessionValid, revokePostgresOwnerSession } from "../src/lib/postgres-auth";
import { importPostgresArchive } from "../src/lib/postgres-import";
import { collectHostedEaMatches, HostedCollectionStateError } from "../src/lib/hosted-ea-collection";
import { authorizedCronRequest, validCronSecret } from "../src/lib/hosted-collection-security";

test("connection setup rejects absent passwords and encodes a separately supplied password", () => {
  const url = "postgresql://postgres@example.test:5432/postgres?sslmode=require";
  assert.throws(() => preparePostgresConnectionString(url), /no database password/);
  assert.throws(() => preparePostgresConnectionString(url, ""), /password is empty/);
  assert.throws(
    () => preparePostgresConnectionString("postgresql://example.test/postgres", "secret"),
    /missing its database username/,
  );
  assert.throws(
    () => preparePostgresConnectionString("postgresql://postgres@example.test/postgres#fragment", "secret"),
    /# fragment/,
  );
  assert.throws(
    () => preparePostgresConnectionString("postgresql://postgres@example.test/postgres?password=secret", "secret"),
    /password query parameter/,
  );
  assert.throws(
    () => preparePostgresConnectionString("postgresql://postgres:[YOUR-PASSWORD]@example.test/postgres"),
    /placeholder/,
  );
  const password = "test?%3F@:#[]";
  const connectionString = preparePostgresConnectionString(url, password);
  const client = new Client({ connectionString });
  assert.equal(client.password, password);
  assert.equal(new URL(connectionString).searchParams.has("sslmode"), false);
});

async function setup() {
  const pg = new PGlite();
  await pg.exec("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;");
  await pg.exec(readFileSync("supabase/migrations/20261211000000_private_archive.sql", "utf8"));
  const sqlite = createDatabase(":memory:");
  const raw = JSON.stringify({
    formatVersion: 1,
    club: { edition: "FC27", platform: "common-gen5", clubId: "55725" },
    matches: [{
      matchId: "fixture-match",
      competition: "leagueMatch",
      ownScore: 2,
      opponentScore: 1,
      players: [{ playerId: "player-1", playerName: "Fixture Player" }],
      rawPayload: { eventCounters: "1:2,999:4" },
    }],
  }, null, 2);
  importArchiveJson(sqlite, raw, "fixture.json");
  createOwnerSession(sqlite);
  const query = (sql: string, values?: unknown[]) => pg.query<Record<string, unknown>>(sql, values);
  return { pg, sqlite, raw, query };
}

test("migrates and verifies a complete archive without copying sessions", async (context) => {
  const { pg, sqlite, raw, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  const counts = await migrateArchiveToPostgres(sqlite, query);
  assert.equal(counts.matches, 1);
  assert.equal(counts.player_match_stats, 1);
  assert.equal(counts.match_raw_revisions, 1);
  assert.equal(counts.raw_import_batches, 1);
  assert.equal(counts.owner_sessions, 0);
  assert.equal((await query("SELECT original_json FROM fr3sh.raw_import_batches")).rows[0].original_json, raw);
  assert.equal((await query("SELECT score_result FROM fr3sh.matches")).rows[0].score_result, "win");
  assert.equal((sqlite.prepare("SELECT count(*) AS n FROM owner_sessions").get() as { n: number }).n, 1);
  await assert.rejects(migrateArchiveToPostgres(sqlite, query), /not empty/);
  assert.equal((await query("SELECT count(*)::int AS n FROM fr3sh.matches")).rows[0].n, 1);
});

test("hosted read projections match the local analytics for migrated fixtures", async (context) => {
  const { pg, sqlite, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  await migrateArchiveToPostgres(sqlite, query);
  const typedQuery = <Row extends object>(sql: string, values?: unknown[]) => pg.query<Row>(sql, values);
  assert.deepEqual(await readPostgresTeamAnalytics(typedQuery, "all"), getTeamAnalytics(sqlite, "all"));
  assert.deepEqual(
    await readPostgresPlayerAnalytics(typedQuery, "5", "goals"),
    getPlayerMetricLeaderboard(sqlite, "5", "goals"),
  );
  const overview = await readPostgresOverview(typedQuery);
  assert.equal(overview.overall, null);
  assert.equal(overview.possibleCoverageGap, false);
});

test("hosted owner authentication preserves lockout and opaque session behavior", async (context) => {
  const { pg, sqlite, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  const password = "fixture-password-for-auth";
  await setOwnerPassword(sqlite, password);
  await migrateArchiveToPostgres(sqlite, query);
  const typedQuery = <Row extends object>(sql: string, values?: unknown[]) => pg.query<Row>(sql, values);
  const pool = {
    query: typedQuery,
    connect: async () => ({ query: typedQuery, release() {} }),
  };
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal((await postgresOwnerLogin(pool, "incorrect")).kind, "invalid");
  }
  assert.equal((await postgresOwnerLogin(pool, "incorrect")).kind, "locked");
  assert.equal((await postgresOwnerLogin(pool, password)).kind, "locked");
  await pg.exec("UPDATE fr3sh.auth_login_state SET locked_until = 1, window_started_at = 1");
  const login = await postgresOwnerLogin(pool, password);
  assert.equal(login.kind, "success");
  if (login.kind !== "success") throw new Error("Expected successful authentication.");
  assert.equal(await postgresOwnerSessionValid(pool, login.token), true);
  await revokePostgresOwnerSession(pool, login.token);
  assert.equal(await postgresOwnerSessionValid(pool, login.token), false);
});

test("hosted imports preserve originals and revisions while rejecting invalid batches atomically", async (context) => {
  const { pg, sqlite, raw, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  await migrateArchiveToPostgres(sqlite, query);
  const typedQuery = async <Row extends object>(sql: string, values?: unknown[]) => {
    const result = await pg.query<Row>(sql, values);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };
  const pool = { connect: async () => ({ query: typedQuery, release() {} }) };
  const repeated = await importPostgresArchive(pool, raw, "fixture.json");
  assert.equal(repeated.matchesUnchanged, 1);
  assert.equal(repeated.revisionsAdded, 0);
  assert.equal(repeated.rawBatchWasNew, false);

  const modified = raw.replace('"ownScore": 2', '"ownScore": 3');
  const updated = await importPostgresArchive(pool, modified, "fixture.json");
  assert.equal(updated.matchesUpdated, 1);
  assert.equal(updated.revisionsAdded, 1);
  assert.equal((await query("SELECT count(*)::int AS n FROM fr3sh.match_raw_revisions")).rows[0].n, 2);
  assert.equal((await query("SELECT original_json FROM fr3sh.raw_import_batches WHERE original_json = $1", [modified])).rows[0].original_json, modified);

  const invalid = raw.replace('"ownScore": 2', '"ownScore": -1');
  await assert.rejects(importPostgresArchive(pool, invalid), /non-negative/);
  assert.equal((await query("SELECT count(*)::int AS n FROM fr3sh.raw_import_batches")).rows[0].n, 2);
});

test("hosted imports preserve original EA events and separate overall snapshots", async (context) => {
  const { pg, sqlite, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  await migrateArchiveToPostgres(sqlite, query);
  const typedQuery = async <Row extends object>(sql: string, values?: unknown[]) => {
    const result = await pg.query<Row>(sql, values);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };
  const pool = { connect: async () => ({ query: typedQuery, release() {} }) };
  const ea = JSON.stringify([{
    matchId: "ea-fixture-1",
    timestamp: 1767579300,
    clubs: { "55725": { matchType: "1", goals: "2", goalsAgainst: "1" } },
    players: { "55725": { "000123": { playername: "Fixture Player", match_event_aggregate_0: "900:2,999:1" } } },
    aggregate: { "55725": { match_event_aggregate_2: "998:7" } },
  }], null, 2);
  assert.equal((await importPostgresArchive(pool, ea)).matchesInserted, 1);
  assert.equal((await query("SELECT is_complete FROM fr3sh.matches WHERE ea_match_id = $1", ["ea-fixture-1"])).rows[0].is_complete, null);
  assert.equal((await importPostgresArchive(pool, ea)).revisionsAdded, 0);
  const stored = await query("SELECT original_json FROM fr3sh.raw_import_batches WHERE original_json = $1", [ea]);
  assert.equal(stored.rows[0].original_json, ea);
  const revision = await typedQuery<{ raw_payload_json: string }>(
    "SELECT raw_payload_json FROM fr3sh.match_raw_revisions WHERE external_match_id = $1", ["ea-fixture-1"],
  );
  const payload = JSON.parse(revision.rows[0].raw_payload_json);
  assert.equal(payload.rawPayload.players["55725"]["000123"].match_event_aggregate_0, "900:2,999:1");
  assert.equal(payload.rawPayload.aggregate["55725"].match_event_aggregate_2, "998:7");
  const overall = ' [ { "clubId": "55725", "gamesPlayed": "42" } ] ';
  assert.equal((await importPostgresArchive(pool, overall)).clubSnapshotsInserted, 1);
  assert.equal((await query("SELECT count(*)::int AS n FROM fr3sh.matches")).rows[0].n, 2);
});

test("hosted collector gates activation, prevents overlap, and preserves original EA data idempotently", async (context) => {
  const { pg, sqlite, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  await migrateArchiveToPostgres(sqlite, query);
  const typedQuery = async <Row extends object>(sql: string, values?: unknown[]) => {
    const result = await pg.query<Row>(sql, values);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };
  const pool = { query: typedQuery, connect: async () => ({ query: typedQuery, release() {} }) };
  const info = '{ "55725": { "clubId": "55725", "name": "Fr3sh FC" } }';
  const matches = JSON.stringify([{
    matchId: "hosted-ea-fixture", timestamp: 1767579300,
    clubs: { "55725": { matchType: "1", goals: "2", goalsAgainst: "1" } },
    players: { "55725": { "123": { playername: "Fixture", match_event_aggregate_0: "900:2,999:1" } } },
    aggregate: { "55725": { match_event_aggregate_2: "998:7" } },
  }], null, 2);
  let requests = 0;
  const request: typeof fetch = async (input) => {
    requests++;
    return new Response(String(input).includes("clubs/info") ? info : matches);
  };
  await assert.rejects(collectHostedEaMatches(pool, "scheduled", "iad1", request), (error) =>
    error instanceof HostedCollectionStateError && error.reason === "disabled");
  assert.equal(requests, 0);

  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const firstRequest = new Promise<void>((resolve) => { started = resolve; });
  const slowRequest: typeof fetch = async (input, init) => {
    started();
    await gate;
    return request(input, init);
  };
  const initial = collectHostedEaMatches(pool, "start", "iad1", slowRequest);
  await firstRequest;
  await assert.rejects(collectHostedEaMatches(pool, "start", "iad1", request), (error) =>
    error instanceof HostedCollectionStateError && error.reason === "running");
  release();
  assert.equal((await initial).matches?.matchesInserted, 1);
  assert.equal(requests, 2);
  assert.equal((await query("SELECT original_json FROM fr3sh.raw_import_batches WHERE original_json = $1", [matches])).rows[0].original_json, matches);
  const revision = await typedQuery<{ source: string; raw_payload_json: string }>(
    "SELECT source, raw_payload_json FROM fr3sh.match_raw_revisions WHERE external_match_id = $1", ["hosted-ea-fixture"],
  );
  assert.equal(revision.rows[0].source, "ea_api");
  assert.equal(JSON.parse(revision.rows[0].raw_payload_json).rawPayload.aggregate["55725"].match_event_aggregate_2, "998:7");
  assert.equal((await query("SELECT source FROM fr3sh.player_match_stats WHERE raw_stats_json LIKE '%900:2,999:1%'")).rows[0].source, "ea_api");
  await assert.rejects(collectHostedEaMatches(pool, "scheduled", "sfo1", request), (error) =>
    error instanceof HostedCollectionStateError && error.reason === "region");
  assert.equal(requests, 2);
  const repeated = await collectHostedEaMatches(pool, "scheduled", "iad1", request);
  assert.equal(repeated.matches?.matchesUnchanged, 1);
  assert.equal(repeated.matches?.revisionsAdded, 0);
  assert.equal(repeated.matches?.rawBatchWasNew, false);
  assert.equal((await query("SELECT count(*)::int AS n FROM fr3sh.match_raw_revisions WHERE external_match_id = $1", ["hosted-ea-fixture"])).rows[0].n, 1);
  const full = JSON.stringify(Array.from({ length: 10 }, (_, index) => ({
    ...JSON.parse(matches)[0], matchId: `hosted-gap-${index}`,
  })));
  const fullRequest: typeof fetch = async (input) =>
    new Response(String(input).includes("clubs/info") ? info : full);
  const gap = await collectHostedEaMatches(pool, "scheduled", "iad1", fullRequest);
  assert.equal(gap.matches?.matchesInserted, 10);
  assert.equal(gap.possibleCoverageGap, true);
  assert.equal((await readPostgresOverview(typedQuery)).possibleCoverageGap, true);
  await query(
    `INSERT INTO fr3sh.sync_runs (id, source, status, started_at, item_counts_json)
     VALUES ('interrupted-fixture', 'ea_api', 'running', now(), $1)`,
    [JSON.stringify({ collector: "hosted-ea-v1", matchType: "leagueMatch" })],
  );
  await assert.rejects(collectHostedEaMatches(pool, "scheduled", "iad1", request), (error) =>
    error instanceof HostedCollectionStateError && error.reason === "running");
  assert.equal(requests, 4);
});

test("hosted collector preserves scoped raw JSON if normalization fails and pauses", async (context) => {
  const { pg, sqlite, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  await migrateArchiveToPostgres(sqlite, query);
  const typedQuery = async <Row extends object>(sql: string, values?: unknown[]) => {
    const result = await pg.query<Row>(sql, values);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };
  const pool = { query: typedQuery, connect: async () => ({ query: typedQuery, release() {} }) };
  const invalid = '[{"matchId":9007199254740993,"clubs":{"55725":{}}}]';
  let requests = 0;
  const request: typeof fetch = async (input) => {
    requests++;
    return new Response(String(input).includes("clubs/info")
      ? '{"55725":{"clubId":"55725","name":"Fr3sh FC"}}' : invalid);
  };
  await assert.rejects(collectHostedEaMatches(pool, "start", "iad1", request));
  assert.equal((await query("SELECT original_json FROM fr3sh.raw_import_batches WHERE original_json = $1", [invalid])).rows[0].original_json, invalid);
  await assert.rejects(collectHostedEaMatches(pool, "scheduled", "iad1", request), (error) =>
    error instanceof HostedCollectionStateError && error.reason === "paused");
  assert.equal(requests, 2);
});

test("hosted collector rejects a non-info response before requesting matches", async (context) => {
  const { pg, sqlite, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  await migrateArchiveToPostgres(sqlite, query);
  const typedQuery = async <Row extends object>(sql: string, values?: unknown[]) => {
    const result = await pg.query<Row>(sql, values);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  };
  const pool = { query: typedQuery, connect: async () => ({ query: typedQuery, release() {} }) };
  let requests = 0;
  const request: typeof fetch = async () => {
    requests++;
    return new Response('[{"clubId":"55725","gamesPlayed":"42"}]');
  };
  await assert.rejects(collectHostedEaMatches(pool, "start", "iad1", request), /Expected a matching EA club-info response/);
  assert.equal(requests, 1);
  assert.equal((await query("SELECT status FROM fr3sh.sync_runs WHERE id = 'hosted-ea-collection-control-v1'")).rows[0].status, "failed");
});

for (const status of [403, 429]) {
  test(`hosted collector persistently pauses after EA HTTP ${status}`, async (context) => {
    const { pg, sqlite, query } = await setup();
    context.after(async () => { sqlite.close(); await pg.close(); });
    await migrateArchiveToPostgres(sqlite, query);
    const typedQuery = async <Row extends object>(sql: string, values?: unknown[]) => {
      const result = await pg.query<Row>(sql, values);
      return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
    };
    const pool = { query: typedQuery, connect: async () => ({ query: typedQuery, release() {} }) };
    let requests = 0;
    if (status === 403) {
      const initial: typeof fetch = async (input) => new Response(String(input).includes("clubs/info")
        ? '{"55725":{"clubId":"55725","name":"Fr3sh FC"}}' : "[]");
      const empty = await collectHostedEaMatches(pool, "start", "iad1", initial);
      assert.equal(empty.receivedMatches, 0);
      assert.equal((await query("SELECT original_json FROM fr3sh.raw_import_batches WHERE original_json = '[]'")).rows[0].original_json, "[]");
    }
    const denied: typeof fetch = async () => {
      requests++;
      if (status === 429 && requests === 1) {
        return new Response('{"55725":{"clubId":"55725","name":"Fr3sh FC"}}');
      }
      return new Response("denied", { status, headers: { "Retry-After": "120" } });
    };
    await assert.rejects(collectHostedEaMatches(pool, status === 403 ? "scheduled" : "start", "iad1", denied), new RegExp(`HTTP ${status}`));
    await assert.rejects(collectHostedEaMatches(pool, "scheduled", "iad1", denied), (error) =>
      error instanceof HostedCollectionStateError && error.reason === "paused");
    await assert.rejects(collectHostedEaMatches(pool, "start", "iad1", denied), (error) =>
      error instanceof HostedCollectionStateError && error.reason === "paused");
    assert.equal(requests, status === 429 ? 2 : 1);
    assert.equal((await query("SELECT status FROM fr3sh.sync_runs WHERE id = 'hosted-ea-collection-control-v1'")).rows[0].status, "blocked");
    if (status === 429) {
      assert.equal((await query("SELECT count(*)::int AS n FROM fr3sh.club_snapshots WHERE source = 'ea_api'")).rows[0].n, 1);
    }
  });
}

test("scheduled collection requires a strong secret and exact bearer authorization", () => {
  const secret = "fixture-secret-with-at-least-32-characters";
  assert.equal(validCronSecret("short"), false);
  assert.equal(validCronSecret(secret), true);
  assert.equal(authorizedCronRequest(`Bearer ${secret}`, secret), true);
  assert.equal(authorizedCronRequest(`Bearer ${secret}x`, secret), false);
  assert.equal(authorizedCronRequest(null, secret), false);
});

test("completion correction only updates unambiguously unknown EA data", async (context) => {
  const { pg, sqlite, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  await migrateArchiveToPostgres(sqlite, query);
  await pg.exec(`
    UPDATE fr3sh.matches SET source='ea_api', is_complete=0;
    UPDATE fr3sh.match_raw_revisions SET source='ea_api', decoder_version='ea-clubs-matches-v1',
      raw_payload_json='{"isComplete":null}';
    INSERT INTO fr3sh.matches (id,edition,platform,club_id,competition,source,is_complete)
      VALUES ('manual','FC27','common-gen5','55725','leagueMatch','manual_entry',0);
    INSERT INTO fr3sh.matches (id,edition,platform,club_id,competition,source,is_complete)
      VALUES ('mixed','FC27','common-gen5','55725','leagueMatch','ea_api',0);
    INSERT INTO fr3sh.match_raw_revisions
      (id,match_id,edition,platform,club_id,source,payload_sha256,raw_payload_json,decoder_version,received_at)
      VALUES
      ('mixed-ea','mixed','FC27','common-gen5','55725','ea_api',repeat('a',64),'{"isComplete":null}','ea-clubs-matches-v1',now()),
      ('mixed-manual','mixed','FC27','common-gen5','55725','manual_import',repeat('b',64),'{"isComplete":false}','manual-json-v1',now());
  `);
  const sql = readFileSync("supabase/migrations/20261211001000_correct_unknown_ea_completion.sql", "utf8");
  await pg.exec(sql);
  await pg.exec(sql);
  assert.equal((await query("SELECT is_complete FROM fr3sh.matches WHERE ea_match_id = 'fixture-match'")).rows[0].is_complete, null);
  assert.equal((await query("SELECT is_complete FROM fr3sh.matches WHERE id = 'manual'")).rows[0].is_complete, 0);
  assert.equal((await query("SELECT is_complete FROM fr3sh.matches WHERE id = 'mixed'")).rows[0].is_complete, 0);
});

test("rolls back all destination writes if a later row violates a constraint", async (context) => {
  const { pg, sqlite, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  await pg.exec("ALTER TABLE fr3sh.matches ADD CONSTRAINT fixture_failure CHECK (own_score <> 2)");
  await assert.rejects(migrateArchiveToPostgres(sqlite, query), /fixture_failure/);
  assert.equal((await query("SELECT count(*)::int AS n FROM fr3sh.club_config")).rows[0].n, 0);
  assert.equal((await query("SELECT count(*)::int AS n FROM fr3sh.auth_login_state")).rows[0].n, 1);
});

test("rejects a damaged original payload before writing to Postgres", async (context) => {
  const { pg, sqlite, query } = await setup();
  context.after(async () => { sqlite.close(); await pg.close(); });
  sqlite.prepare("UPDATE raw_import_batches SET original_json = '{}'").run();
  await assert.rejects(migrateArchiveToPostgres(sqlite, query), /hash mismatch/);
  assert.equal((await query("SELECT count(*)::int AS n FROM fr3sh.club_config")).rows[0].n, 0);
});
