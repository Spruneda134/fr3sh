import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDatabase } from "../src/lib/database-core";
import { restoreDatabaseBackup } from "../src/lib/database-recovery";
import { createOwnerSession } from "../src/lib/auth-core";
import { importArchiveJson } from "../src/lib/archive-import";

test("SQLite initializes the single-club identity once and persists it", (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "fr3sh-fc-db-"));
  const databasePath = path.join(directory, "archive.sqlite");
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const first = createDatabase(databasePath);
  const seededClub = first
    .prepare("SELECT club_name, ea_club_id, platform, bootstrap_snapshot_json FROM club_config")
    .get() as {
    club_name: string;
    ea_club_id: string;
    platform: string;
    bootstrap_snapshot_json: string;
  };
  first.close();

  const second = createDatabase(databasePath);
  const seedCount = second
    .prepare("SELECT COUNT(*) AS count FROM club_config")
    .get() as { count: number };
  const snapshot = JSON.parse(seededClub.bootstrap_snapshot_json) as {
    eaAggregateSnapshot: { gamesPlayed: number; scope: string };
  };

  assert.equal(seededClub.club_name, "Fr3sh FC");
  assert.equal(seededClub.ea_club_id, "55725");
  assert.equal(seededClub.platform, "common-gen5");
  assert.equal(seedCount.count, 1);
  assert.equal(snapshot.eaAggregateSnapshot.gamesPlayed, 265);
  assert.match(snapshot.eaAggregateSnapshot.scope, /not an archived-match total/);
  second.close();
});

test("SQLite enforces match identity and one appearance per player", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const insertMatch = database.prepare(
    `INSERT INTO matches (
      id, edition, platform, club_id, ea_match_id, competition, source
    ) VALUES (?, 'FC27', 'common-gen5', '55725', 'match-1', 'leagueMatch', 'ea_api')`,
  );
  const insertPlayer = database.prepare(
    `INSERT INTO players (id, external_namespace, external_player_id, display_name)
     VALUES ('player-1', 'common-gen5', 'player-1', 'Player One')`,
  );
  const insertAppearance = database.prepare(
    `INSERT INTO player_match_stats (match_id, player_id, source)
     VALUES ('match-row-1', 'player-1', 'ea_api')`,
  );

  insertMatch.run("match-row-1");
  insertPlayer.run();
  insertAppearance.run();

  assert.throws(() => insertMatch.run("match-row-2"), /UNIQUE constraint failed/);
  assert.throws(() => insertAppearance.run(), /UNIQUE constraint failed/);
});

test("SQLite backups can be reopened without losing archived rows", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "fr3sh-fc-backup-"));
  const databasePath = path.join(directory, "archive.sqlite");
  const backupPath = path.join(directory, "backup.sqlite");
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const database = createDatabase(databasePath);
  database
    .prepare(
      `INSERT INTO matches (
        id, edition, platform, club_id, ea_match_id, competition,
        own_score, opponent_score, source
      ) VALUES ('match-row-1', 'FC27', 'common-gen5', '55725', 'match-1',
        'leagueMatch', 2, 1, 'ea_api')`,
    )
    .run();
  await database.backup(backupPath);
  database.close();

  const restored = createDatabase(backupPath);
  const match = restored
    .prepare("SELECT own_score, opponent_score, score_result FROM matches")
    .get() as {
    own_score: number;
    opponent_score: number;
    score_result: string;
  };

  assert.deepEqual(match, {
    own_score: 2,
    opponent_score: 1,
    score_result: "win",
  });
  restored.close();
});

test("restore migrates a backup, preserves raw imports, and revokes sessions", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "fr3sh-fc-restore-"));
  const databasePath = path.join(directory, "archive.sqlite");
  const backupPath = path.join(directory, "backup.sqlite");
  const restoredPath = path.join(directory, "restored.sqlite");
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const database = createDatabase(databasePath);
  importArchiveJson(
    database,
    JSON.stringify({
      formatVersion: 1,
      club: { edition: "FC27", platform: "common-gen5", clubId: "55725" },
      matches: [
        {
          matchId: "restore-match-1",
          competition: "leagueMatch",
          ownScore: 2,
          opponentScore: 1,
          players: [{ playerId: "0000123", playerName: "Restore Player" }],
          rawPayload: { fixture: "restore-drill" },
        },
      ],
    }),
    "restore-test.json",
  );
  createOwnerSession(database);
  await database.backup(backupPath);
  database.close();

  const result = await restoreDatabaseBackup(backupPath, restoredPath);
  const restored = createDatabase(restoredPath);
  const archiveRows = restored
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM matches) AS matches,
        (SELECT COUNT(*) FROM players) AS players,
        (SELECT COUNT(*) FROM player_match_stats) AS appearances,
        (SELECT COUNT(*) FROM match_raw_revisions) AS revisions,
        (SELECT COUNT(*) FROM raw_import_batches) AS batches,
        (SELECT COUNT(*) FROM owner_sessions) AS sessions`,
    )
    .get() as {
    matches: number;
    players: number;
    appearances: number;
    revisions: number;
    batches: number;
    sessions: number;
  };
  const revision = restored
    .prepare("SELECT payload_sha256, raw_payload_json FROM match_raw_revisions")
    .get() as { payload_sha256: string; raw_payload_json: string };
  const integrity = restored.pragma("integrity_check") as {
    integrity_check: string;
  }[];
  const foreignKeyViolations = restored.pragma("foreign_key_check") as unknown[];

  assert.deepEqual(result, {
    schemaVersion: 3,
    matches: 1,
    players: 1,
    rawRevisions: 1,
    importBatches: 1,
  });
  assert.deepEqual(archiveRows, {
    matches: 1,
    players: 1,
    appearances: 1,
    revisions: 1,
    batches: 1,
    sessions: 0,
  });
  assert.equal(
    createHash("sha256").update(revision.raw_payload_json, "utf8").digest("hex"),
    revision.payload_sha256,
  );
  assert.deepEqual(integrity, [{ integrity_check: "ok" }]);
  assert.deepEqual(foreignKeyViolations, []);
  restored.close();
});

test("restore refuses to overwrite an existing destination", async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "fr3sh-fc-restore-safe-"));
  const databasePath = path.join(directory, "archive.sqlite");
  const backupPath = path.join(directory, "backup.sqlite");
  const destinationPath = path.join(directory, "existing.sqlite");
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const database = createDatabase(databasePath);
  await database.backup(backupPath);
  database.close();
  writeFileSync(destinationPath, "keep-existing-file");

  await assert.rejects(
    restoreDatabaseBackup(backupPath, destinationPath),
    /destination already exists/,
  );
  assert.equal(readFileSync(destinationPath, "utf8"), "keep-existing-file");
});
