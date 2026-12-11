import { z } from "zod";
import {
  clearFailedLogins,
  createOwnerSession,
  getLoginRetryAfterSeconds,
  hasOwnerCredential,
  OWNER_SESSION_COOKIE,
  recordFailedLogin,
  verifyOwnerPassword,
} from "@/lib/auth-core";
import { getDatabase } from "@/lib/database";
import { isSameOrigin } from "@/lib/request-security";
import { cookies } from "next/headers";
import { getPostgres, isPostgresConfigured } from "@/lib/postgres";
import { postgresOwnerLogin } from "@/lib/postgres-auth";

const MAX_LOGIN_BYTES = 4096;
const loginSchema = z
  .object({ password: z.string().min(1).max(256) })
  .strict();

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return Response.json({ error: "Same-origin requests only." }, { status: 403 });
  }

  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return Response.json({ error: "Login must use application/json." }, { status: 415 });
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_LOGIN_BYTES) {
    return Response.json({ error: "Login request is too large." }, { status: 413 });
  }

  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_LOGIN_BYTES) {
    return Response.json({ error: "Login request is too large." }, { status: 413 });
  }

  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) {
      return Response.json({ error: "Login request must be valid UTF-8 JSON." }, { status: 400 });
    }
    throw error;
  }

  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) {
    return Response.json({ error: "Enter a valid owner password." }, { status: 400 });
  }

  if (isPostgresConfigured()) {
    const result = await postgresOwnerLogin(getPostgres(), parsed.data.password);
    if (result.kind === "unconfigured") {
      return Response.json({ error: "Owner login is not configured in the hosted archive." }, { status: 409 });
    }
    if (result.kind === "locked") {
      return Response.json(
        { error: "Too many failed sign-in attempts. Try again later." },
        { status: 429, headers: { "Retry-After": String(result.retryAfter) } },
      );
    }
    if (result.kind === "invalid") {
      return Response.json({ error: "Invalid owner password." }, { status: 401 });
    }
    const cookieStore = await cookies();
    cookieStore.set(OWNER_SESSION_COOKIE, result.token, {
      expires: new Date(result.expiresAt), httpOnly: true, maxAge: 12 * 60 * 60,
      path: "/", sameSite: "strict", secure: new URL(request.url).protocol === "https:",
    });
    return Response.json({ authenticated: true });
  }

  const database = getDatabase();
  if (!hasOwnerCredential(database)) {
    return Response.json(
      { error: "Owner login is not configured. Run npm run auth:setup locally." },
      { status: 409 },
    );
  }

  const retryAfterSeconds = getLoginRetryAfterSeconds(database);
  if (retryAfterSeconds > 0) {
    return Response.json(
      { error: "Too many failed sign-in attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
    );
  }

  try {
    const validPassword = await verifyOwnerPassword(database, parsed.data.password);
    if (!validPassword) {
      const lockDuration = recordFailedLogin(database);
      if (lockDuration > 0) {
        return Response.json(
          { error: "Too many failed sign-in attempts. Try again later." },
          { status: 429, headers: { "Retry-After": String(lockDuration) } },
        );
      }
      return Response.json({ error: "Invalid owner password." }, { status: 401 });
    }

    clearFailedLogins(database);
    const session = createOwnerSession(database);
    const cookieStore = await cookies();
    cookieStore.set(OWNER_SESSION_COOKIE, session.token, {
      expires: new Date(session.expiresAt),
      httpOnly: true,
      maxAge: 12 * 60 * 60,
      path: "/",
      sameSite: "strict",
      secure: new URL(request.url).protocol === "https:",
    });

    return Response.json({ authenticated: true });
  } catch (error) {
    console.error(
      "Owner sign-in failed",
      error instanceof Error ? error.message : "Unknown error",
    );
    return Response.json({ error: "Sign-in failed; check the local server logs." }, { status: 500 });
  }
}
