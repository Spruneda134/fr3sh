import assert from "node:assert/strict";
import test from "node:test";
import {
  clearFailedLogins,
  createOwnerSession,
  getLoginRetryAfterSeconds,
  hasOwnerCredential,
  isValidOwnerSession,
  recordFailedLogin,
  setOwnerPassword,
  verifyOwnerPassword,
} from "../src/lib/auth-core";
import { createDatabase } from "../src/lib/database-core";

test("owner password, expiring sessions, and password reset work locally", async (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const password = "test-only-owner-password-012345";

  assert.equal(hasOwnerCredential(database), false);
  await setOwnerPassword(database, password);
  assert.equal(hasOwnerCredential(database), true);
  assert.equal(await verifyOwnerPassword(database, password), true);
  assert.equal(await verifyOwnerPassword(database, "wrong-test-password"), false);
  await assert.rejects(
    setOwnerPassword(database, "short", true),
    /16 to 256 characters/,
  );

  const now = 1_800_000_000_000;
  const session = createOwnerSession(database, now);
  assert.equal(isValidOwnerSession(database, session.token, now), true);
  assert.equal(isValidOwnerSession(database, session.token, session.expiresAt), false);

  await setOwnerPassword(database, "replacement-test-password-987654", true);
  assert.equal(isValidOwnerSession(database, session.token, now), false);
  assert.equal(
    await verifyOwnerPassword(database, "replacement-test-password-987654"),
    true,
  );
});

test("owner sign-in attempts lock and can be reset", (context) => {
  const database = createDatabase(":memory:");
  context.after(() => database.close());
  const now = 1_800_000_000_000;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    assert.equal(recordFailedLogin(database, now + attempt * 1000), 0);
  }
  const lockDuration = recordFailedLogin(database, now + 4000);

  assert.equal(lockDuration, 900);
  assert.ok(getLoginRetryAfterSeconds(database, now + 5000) > 0);
  assert.equal(getLoginRetryAfterSeconds(database, now + 904_000), 0);
  clearFailedLogins(database);
  assert.equal(getLoginRetryAfterSeconds(database, now + 5000), 0);
});
