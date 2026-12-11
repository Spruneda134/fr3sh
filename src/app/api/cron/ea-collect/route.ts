import { connection } from "next/server";
import { collectHostedEaMatches, HostedCollectionStateError } from "@/lib/hosted-ea-collection";
import { authorizedCronRequest, productionRegion, validCronSecret } from "@/lib/hosted-collection-security";
import { getPostgres } from "@/lib/postgres";

export const maxDuration = 300;

export async function GET(request: Request) {
  await connection();
  const secret = process.env.CRON_SECRET;
  if (!validCronSecret(secret)) return Response.json({ error: "Cron is not configured." }, { status: 503 });
  if (!authorizedCronRequest(request.headers.get("authorization"), secret)) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }
  const region = productionRegion();
  if (!region) return Response.json({ error: "Production region unavailable." }, { status: 503 });
  try {
    const result = await collectHostedEaMatches(getPostgres(), "scheduled", region);
    return Response.json({ receivedMatches: result.receivedMatches }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof HostedCollectionStateError) {
      return Response.json({ status: error.reason }, { headers: { "Cache-Control": "no-store" } });
    }
    console.error("Scheduled EA collection failed", error);
    return Response.json({ error: "EA collection failed; it has been paused or requires recovery." }, { status: 502 });
  }
}
