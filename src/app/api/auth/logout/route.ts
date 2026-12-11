import {
  OWNER_SESSION_COOKIE,
  revokeOwnerSession,
} from "@/lib/auth-core";
import { getDatabase } from "@/lib/database";
import { isSameOrigin } from "@/lib/request-security";
import { cookies } from "next/headers";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return Response.json({ error: "Same-origin requests only." }, { status: 403 });
  }

  const cookieStore = await cookies();
  const token = cookieStore.get(OWNER_SESSION_COOKIE)?.value;
  revokeOwnerSession(getDatabase(), token);
  cookieStore.delete(OWNER_SESSION_COOKIE);

  return Response.json({ authenticated: false });
}
