import { createHash, timingSafeEqual } from "node:crypto";

export function validCronSecret(secret: string | undefined): secret is string {
  return typeof secret === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(secret);
}

export function authorizedCronRequest(authorization: string | null, secret: string): boolean {
  if (!authorization || authorization.length > 256 || !validCronSecret(secret)) return false;
  const expected = createHash("sha256").update(`Bearer ${secret}`).digest();
  const actual = createHash("sha256").update(authorization).digest();
  return timingSafeEqual(expected, actual);
}

export function productionRegion(): string | null {
  const region = process.env.VERCEL_REGION;
  return process.env.VERCEL_ENV === "production" && region && /^[a-z0-9-]{1,64}$/.test(region)
    ? region
    : null;
}
