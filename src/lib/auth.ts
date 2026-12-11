import "server-only";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { getDatabase } from "./database";
import {
  hasOwnerCredential,
  isValidOwnerSession,
  OWNER_SESSION_COOKIE,
} from "./auth-core";
import { getPostgres, isPostgresConfigured } from "./postgres";
import { postgresOwnerSessionValid } from "./postgres-auth";

export async function isCurrentOwnerAuthenticated() {
  const token = (await cookies()).get(OWNER_SESSION_COOKIE)?.value;
  if (isPostgresConfigured()) return postgresOwnerSessionValid(getPostgres(), token);
  return isValidOwnerSession(getDatabase(), token);
}

export async function getOwnerAuthStatus() {
  await connection();
  if (isPostgresConfigured()) {
    const result = await getPostgres().query("SELECT 1 FROM fr3sh.owner_credentials WHERE singleton = 1");
    const configured = result.rows.length > 0;
    return { configured, authenticated: configured && await isCurrentOwnerAuthenticated() };
  }
  const database = getDatabase();
  const configured = hasOwnerCredential(database);
  if (!configured) {
    return { configured: false, authenticated: false };
  }

  return {
    configured: true,
    authenticated: await isCurrentOwnerAuthenticated(),
  };
}

export function requireOwnerSession(token: string | undefined) {
  return isValidOwnerSession(getDatabase(), token);
}
