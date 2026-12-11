import { z } from "zod";

export type MatchProviderContext = {
  edition: string;
  platform: string;
  clubId: string;
};

export interface MatchImportProvider {
  id: string;
  accepts(input: unknown): boolean;
  toManifest(input: unknown, context: MatchProviderContext): unknown;
}

const objectSchema = z.record(z.string(), z.unknown());
const eaMatchSchema = z.object({
  matchId: z.union([z.string().min(1).max(256), z.number().int().safe()]),
  timestamp: z.union([z.number(), z.string()]).nullish(),
  clubs: z.record(z.string(), objectSchema),
  players: z.record(z.string(), z.record(z.string(), objectSchema)).optional(),
}).passthrough();

export function isSafeJson(value: unknown): boolean {
  if (typeof value === "number") {
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  }
  if (Array.isArray(value)) {
    return value.every(isSafeJson);
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).every(isSafeJson);
  }
  return true;
}

function timestampToIso(value: string | number | null | undefined): string | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  const text = String(value);
  if (!/^\d+$/.test(text)) {
    throw new Error("EA match timestamp must be non-negative Unix seconds or null.");
  }
  const seconds = Number(text);
  const date = new Date(seconds * 1000);
  if (!Number.isSafeInteger(seconds) || Number.isNaN(date.getTime())) {
    throw new Error("EA match timestamp is outside the supported range.");
  }
  return date.toISOString();
}

const eaMatchProvider: MatchImportProvider = {
  id: "ea-clubs-matches-v1",
  accepts: Array.isArray,
  toManifest(input, context) {
    if (!isSafeJson(input)) {
      throw new Error("EA response contains an unsafe JSON number; export large identifiers as strings to prevent precision loss.");
    }
    const parsed = z.array(eaMatchSchema).min(1).max(500).safeParse(input);
    if (!parsed.success) {
      throw new Error(`Unsupported EA clubs/matches response: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
    }
    const matches = parsed.data.map((match, index) => {
      const ownClub = match.clubs[context.clubId];
      if (!ownClub) {
        throw new Error(`Match ${index + 1} does not contain configured club ${context.clubId}.`);
      }
      const others = Object.entries(match.clubs).filter(([id]) => id !== context.clubId);
      if (others.length > 1) {
        throw new Error(`Match ${match.matchId} contains more than one opponent; opponent mapping is ambiguous.`);
      }
      const opponent = others[0]?.[1];
      const details = objectSchema.safeParse(opponent?.details);
      const name = details.success && typeof details.data.name === "string" && details.data.name.trim()
        ? details.data.name
        : null;
      const ownPlayers = match.players?.[context.clubId] ?? {};
      const matchType = String(ownClub.matchType ?? "");
      const competition = matchType === "1" ? "leagueMatch" : matchType === "5" ? "friendlyMatch" : "unknown";
      return {
        matchId: String(match.matchId),
        competition,
        playedAt: timestampToIso(match.timestamp),
        opponentName: name,
        ownScore: ownClub.goals ?? null,
        opponentScore: ownClub.goalsAgainst ?? null,
        isComplete: null,
        playersComplete: null,
        players: Object.entries(ownPlayers).map(([playerId, stats]) => ({
          playerId,
          playerName: typeof stats.playername === "string" && stats.playername.trim()
            ? stats.playername
            : `Player ID ${playerId}`,
          rawStats: stats,
        })),
        rawPayload: match,
      };
    });
    return { formatVersion: 1, club: context, matches };
  },
};

export const matchImportProviders: readonly MatchImportProvider[] = [eaMatchProvider];
