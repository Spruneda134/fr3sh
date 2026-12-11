import { createHash, randomBytes } from "node:crypto";
import { OWNER_SESSION_TTL_MS, verifyOwnerCredential, type OwnerCredential } from "./auth-core";

type Query = <Row extends object>(sql: string, values?: unknown[]) => Promise<{ rows: Row[] }>;
type AuthPool = {
  connect(): Promise<{ query: Query; release(): void }>;
  query: Query;
};

type LoginResult =
  | { kind: "unconfigured" }
  | { kind: "invalid" }
  | { kind: "locked"; retryAfter: number }
  | { kind: "success"; token: string; expiresAt: number };

export async function postgresOwnerLogin(pool: AuthPool, password: string): Promise<LoginResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const stateResult = await client.query<{
      failed_attempts: number;
      window_started_at: string | null;
      locked_until: string | null;
    }>("SELECT failed_attempts, window_started_at, locked_until FROM fr3sh.auth_login_state WHERE singleton = 1 FOR UPDATE");
    const state = stateResult.rows[0];
    if (!state) throw new Error("Owner authentication schema is not initialized.");
    const now = Date.now();
    const lockedUntil = state.locked_until === null ? null : Number(state.locked_until);
    if (lockedUntil !== null && lockedUntil > now) {
      await client.query("COMMIT");
      return { kind: "locked", retryAfter: Math.ceil((lockedUntil - now) / 1000) };
    }
    const credentials = await client.query<OwnerCredential>(
      "SELECT password_salt, password_hash FROM fr3sh.owner_credentials WHERE singleton = 1",
    );
    const credential = credentials.rows[0];
    if (!credential) {
      await client.query("COMMIT");
      return { kind: "unconfigured" };
    }
    if (!(await verifyOwnerCredential(credential, password))) {
      const start = state.window_started_at === null ? null : Number(state.window_started_at);
      const withinWindow = start !== null && now - start < 15 * 60 * 1000;
      const attempts = withinWindow ? state.failed_attempts + 1 : 1;
      const lock = attempts >= 5 ? now + 15 * 60 * 1000 : null;
      await client.query(
        "UPDATE fr3sh.auth_login_state SET failed_attempts = $1, window_started_at = $2, locked_until = $3 WHERE singleton = 1",
        [attempts, withinWindow ? start : now, lock],
      );
      await client.query("COMMIT");
      return lock ? { kind: "locked", retryAfter: 15 * 60 } : { kind: "invalid" };
    }
    const token = randomBytes(32).toString("base64url");
    const hash = createHash("sha256").update(token).digest("hex");
    const expiresAt = now + OWNER_SESSION_TTL_MS;
    await client.query("DELETE FROM fr3sh.owner_sessions WHERE expires_at <= $1", [now]);
    await client.query(
      "INSERT INTO fr3sh.owner_sessions (token_hash, created_at, expires_at) VALUES ($1, $2, $3)",
      [hash, now, expiresAt],
    );
    await client.query(
      "UPDATE fr3sh.auth_login_state SET failed_attempts = 0, window_started_at = NULL, locked_until = NULL WHERE singleton = 1",
    );
    await client.query("COMMIT");
    return { kind: "success", token, expiresAt };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Owner login failed and rollback could not be confirmed.");
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function postgresOwnerSessionValid(pool: AuthPool, token: string | undefined) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const hash = createHash("sha256").update(token).digest("hex");
  const result = await pool.query(
    "SELECT 1 FROM fr3sh.owner_sessions WHERE token_hash = $1 AND expires_at > $2",
    [hash, Date.now()],
  );
  return result.rows.length > 0;
}

export async function revokePostgresOwnerSession(pool: AuthPool, token: string | undefined) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
  const hash = createHash("sha256").update(token).digest("hex");
  await pool.query("DELETE FROM fr3sh.owner_sessions WHERE token_hash = $1", [hash]);
}
