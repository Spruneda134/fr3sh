import { clubIdentity } from "./club-identity";
import { readUtf8Limited } from "./read-response";

type DiagnosticResult = {
  outcome: "verified-identity" | "matches-response" | "empty" | "blocked" | "rate-limited" | "http-error" | "redirect" | "invalid-response" | "network-error";
  status?: number;
  contentType?: string;
  retryAfter?: string;
  matchCount?: number;
  message: string;
};

const INFO_URL = "https://proclubs.ea.com/api/fc/clubs/info?platform=common-gen5&clubIds=55725";
const MATCHES_URL = "https://proclubs.ea.com/api/fc/clubs/matches?platform=common-gen5&clubIds=55725&matchType=leagueMatch&maxResultCount=10";
const MAX_RESPONSE_BYTES = 1024 * 1024;

export async function diagnoseEaConnectivity(
  request: typeof fetch = fetch,
  endpoint: "info" | "matches" = "info",
): Promise<DiagnosticResult> {
  let response: Response;
  try {
    response = await request(endpoint === "info" ? INFO_URL : MATCHES_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error
      ? ` (${error.cause.message})`
      : "";
    return {
      outcome: "network-error",
      message: `${error instanceof Error ? `${error.name}: ${error.message}` : "Unknown network error"}${cause}`,
    };
  }
  const base = {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "not provided",
    retryAfter: response.headers.get("retry-after") ?? undefined,
  };
  if (response.status === 403) {
    return { ...base, outcome: "blocked", message: "This request was denied with HTTP 403. The reason is not established; do not retry by bypassing access controls." };
  }
  if (response.status === 429) {
    return { ...base, outcome: "rate-limited", message: "HTTP 429: stop and honor Retry-After before any later request." };
  }
  if (response.status >= 300 && response.status < 400) {
    return { ...base, outcome: "redirect", message: "Unexpected redirect; it was not followed." };
  }
  if (!response.ok) {
    return { ...base, outcome: "http-error", message: `EA returned HTTP ${response.status}; no data was imported.` };
  }
  try {
    const input: unknown = JSON.parse(await readUtf8Limited(response, MAX_RESPONSE_BYTES));
    if (endpoint === "matches") {
      if (input === null || (Array.isArray(input) && input.length === 0)) {
        return { ...base, outcome: "empty", matchCount: 0, message: "The match endpoint returned no records. This does not establish archive completeness or identity." };
      }
      if (!Array.isArray(input) || input.length > 10 || !input.every((match: unknown) =>
        typeof match === "object" && match !== null && !Array.isArray(match) &&
        typeof (match as Record<string, unknown>).clubs === "object" &&
        (match as Record<string, unknown>).clubs !== null &&
        Object.hasOwn((match as Record<string, object>).clubs, clubIdentity.id)
      )) {
        throw new Error("Expected up to 10 match objects containing the configured club.");
      }
      return {
        ...base,
        outcome: "matches-response",
        matchCount: input.length,
        message: "A match response contains the configured club ID. Edition, field semantics, permission, and historical completeness remain unverified.",
      };
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("Expected an object keyed by club ID.");
    }
    const club = (input as Record<string, unknown>)[clubIdentity.id];
    if (!club || typeof club !== "object" || Array.isArray(club)) {
      throw new Error(`Response does not contain club ${clubIdentity.id}.`);
    }
    const details = club as Record<string, unknown>;
    const id = details.clubId;
    if (
      (typeof id !== "string" && !(typeof id === "number" && Number.isSafeInteger(id))) ||
      String(id) !== clubIdentity.id ||
      details.name !== clubIdentity.name
    ) {
      throw new Error("Club ID or name does not match the configured identity.");
    }
    return {
      ...base,
      outcome: "verified-identity",
      message: "The club-info response matches the configured club ID and name for this requested platform. Match access, edition, permission, and future access remain unverified.",
    };
  } catch (error) {
    return {
      ...base,
      outcome: "invalid-response",
      message: error instanceof Error ? error.message : "Invalid response.",
    };
  }
}
