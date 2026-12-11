import "server-only";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { getDatabase } from "./database";
import {
  hasOwnerCredential,
  isValidOwnerSession,
  OWNER_SESSION_COOKIE,
} from "./auth-core";

export async function isCurrentOwnerAuthenticated() {
  const token = (await cookies()).get(OWNER_SESSION_COOKIE)?.value;
  return isValidOwnerSession(getDatabase(), token);
}

export async function getOwnerAuthStatus() {
  await connection();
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
