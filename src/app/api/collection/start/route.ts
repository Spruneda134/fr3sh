import { isCurrentOwnerAuthenticated } from "@/lib/auth";
import { EaCollectionError } from "@/lib/ea-collection";
import { collectHostedEaMatches, HostedCollectionStateError } from "@/lib/hosted-ea-collection";
import { productionRegion, validCronSecret } from "@/lib/hosted-collection-security";
import { getPostgres, isPostgresConfigured } from "@/lib/postgres";
import { isSameOrigin } from "@/lib/request-security";

export const maxDuration = 300;

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Same-origin requests only." }, { status: 403 });
  if (!(await isCurrentOwnerAuthenticated())) return Response.json({ error: "Owner sign-in required." }, { status: 401 });
  const region = productionRegion();
  if (!region || !isPostgresConfigured() || !validCronSecret(process.env.CRON_SECRET)) {
    return Response.json({
      error: "Production region, hosted database, and a valid CRON_SECRET are required. See the hosted collection setup.",
    }, { status: 503 });
  }
  try {
    const result = await collectHostedEaMatches(getPostgres(), "start", region);
    return Response.json({ receivedMatches: result.receivedMatches });
  } catch (error) {
    if (error instanceof HostedCollectionStateError) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    console.error("Hosted EA collection failed", error);
    return Response.json({
      error: error instanceof EaCollectionError
        ? `${error.message} Collection is paused.`
        : "Collection failed and is paused; inspect server logs before recovery.",
    }, { status: 502 });
  }
}
