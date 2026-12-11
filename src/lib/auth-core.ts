import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import type { ArchiveDatabase } from "./database-core";

const PASSWORD_HASH_BYTES = 64;
const SESSION_TOKEN_BYTES = 32;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
export const OWNER_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const OWNER_SESSION_COOKIE = "fr3sh_owner_session";

export type OwnerCredential = {
  password_salt: string;
  password_hash: string;
};

type LoginState = {
  failed_attempts: number;
  window_started_at: number | null;
  locked_until: number | null;
};

function derivePasswordHash(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(
      password,
      salt,
      PASSWORD_HASH_BYTES,
      { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, derivedKey) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

export function generateOwnerPassword() {
  return randomBytes(24).toString("base64url");
}

export function hasOwnerCredential(database: ArchiveDatabase) {
  return Boolean(
    database
      .prepare("SELECT 1 FROM owner_credentials WHERE singleton = 1")
      .get(),
  );
}

export async function setOwnerPassword(
  database: ArchiveDatabase,
  password: string,
  replace = false,
) {
  if (password.length < 16 || password.length > 256) {
    throw new Error("Owner passwords must contain 16 to 256 characters.");
  }

  const salt = randomBytes(16);
  const passwordHash = await derivePasswordHash(password, salt);
  const saveCredential = database.transaction(() => {
    const alreadyConfigured = hasOwnerCredential(database);
    if (alreadyConfigured && !replace) {
      throw new Error("Owner authentication is already configured.");
    }

    database
      .prepare(
        `INSERT INTO owner_credentials (
          singleton, password_salt, password_hash
        ) VALUES (1, ?, ?)
        ON CONFLICT (singleton) DO UPDATE SET
          password_salt = excluded.password_salt,
          password_hash = excluded.password_hash,
          created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      )
      .run(salt.toString("base64"), passwordHash.toString("base64"));
    database.prepare("DELETE FROM owner_sessions").run();
    database
      .prepare(
        `UPDATE auth_login_state
         SET failed_attempts = 0, window_started_at = NULL, locked_until = NULL
         WHERE singleton = 1`,
      )
      .run();
  });
  saveCredential.immediate();
}

export async function verifyOwnerPassword(
  database: ArchiveDatabase,
  password: string,
) {
  const credential = database
    .prepare(
      "SELECT password_salt, password_hash FROM owner_credentials WHERE singleton = 1",
    )
    .get() as OwnerCredential | undefined;
  if (!credential) {
    return false;
  }

  return verifyOwnerCredential(credential, password);
}

export async function verifyOwnerCredential(credential: OwnerCredential, password: string) {
  const salt = Buffer.from(credential.password_salt, "base64");
  const expectedHash = Buffer.from(credential.password_hash, "base64");
  if (salt.length !== 16 || expectedHash.length !== PASSWORD_HASH_BYTES) {
    throw new Error("Stored owner credential is invalid; run auth:reset to repair it.");
  }

  const candidateHash = await derivePasswordHash(password, salt);
  return timingSafeEqual(candidateHash, expectedHash);
}

function getLoginState(database: ArchiveDatabase) {
  const state = database
    .prepare(
      `SELECT failed_attempts, window_started_at, locked_until
       FROM auth_login_state WHERE singleton = 1`,
    )
    .get() as LoginState | undefined;
  if (!state) {
    throw new Error("Owner authentication schema is not initialized.");
  }
  return state;
}

export function getLoginRetryAfterSeconds(
  database: ArchiveDatabase,
  now = Date.now(),
) {
  const lockedUntil = getLoginState(database).locked_until;
  return lockedUntil && lockedUntil > now
    ? Math.ceil((lockedUntil - now) / 1000)
    : 0;
}

export function recordFailedLogin(
  database: ArchiveDatabase,
  now = Date.now(),
) {
  const update = database.transaction(() => {
    const state = getLoginState(database);
    if (state.locked_until && state.locked_until > now) {
      return Math.ceil((state.locked_until - now) / 1000);
    }

    const withinWindow =
      state.window_started_at !== null &&
      now - state.window_started_at < LOGIN_WINDOW_MS;
    const failedAttempts = withinWindow ? state.failed_attempts + 1 : 1;
    const windowStartedAt = withinWindow ? state.window_started_at : now;
    const lockedUntil =
      failedAttempts >= MAX_FAILED_ATTEMPTS ? now + LOGIN_LOCK_MS : null;

    database
      .prepare(
        `UPDATE auth_login_state
         SET failed_attempts = ?, window_started_at = ?, locked_until = ?
         WHERE singleton = 1`,
      )
      .run(failedAttempts, windowStartedAt, lockedUntil);

    return lockedUntil ? Math.ceil((lockedUntil - now) / 1000) : 0;
  });
  return update.immediate();
}

export function clearFailedLogins(database: ArchiveDatabase) {
  database
    .prepare(
      `UPDATE auth_login_state
       SET failed_attempts = 0, window_started_at = NULL, locked_until = NULL
       WHERE singleton = 1`,
    )
    .run();
}

export function createOwnerSession(database: ArchiveDatabase, now = Date.now()) {
  const token = randomBytes(SESSION_TOKEN_BYTES).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = now + OWNER_SESSION_TTL_MS;
  const createSession = database.transaction(() => {
    database.prepare("DELETE FROM owner_sessions WHERE expires_at <= ?").run(now);
    database
      .prepare(
        "INSERT INTO owner_sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)",
      )
      .run(tokenHash, now, expiresAt);
  });
  createSession.immediate();
  return { token, expiresAt };
}

export function isValidOwnerSession(
  database: ArchiveDatabase,
  token: string | undefined,
  now = Date.now(),
) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return false;
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");
  return Boolean(
    database
      .prepare(
        "SELECT 1 FROM owner_sessions WHERE token_hash = ? AND expires_at > ?",
      )
      .get(tokenHash, now),
  );
}

export function revokeOwnerSession(
  database: ArchiveDatabase,
  token: string | undefined,
) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return;
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");
  database.prepare("DELETE FROM owner_sessions WHERE token_hash = ?").run(tokenHash);
}
