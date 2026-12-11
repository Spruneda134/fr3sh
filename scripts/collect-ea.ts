import { collectEaMatches, EA_MATCH_TYPES, type EaMatchType } from "../src/lib/ea-collection";
import { createDatabase, resolveDatabasePath } from "../src/lib/database-core";

async function main() {
  const matchType = process.argv[2] ?? "leagueMatch";
  if (
    process.argv.length > 3 ||
    !EA_MATCH_TYPES.some((candidate) => candidate === matchType)
  ) {
    throw new Error("Usage: npm run ea:collect -- [leagueMatch|friendlyMatch|playoffMatch]");
  }
  const databasePath = resolveDatabasePath();
  console.log(`Collecting into local archive: ${databasePath}`);
  const database = createDatabase(databasePath);
  try {
    const result = await collectEaMatches(database, matchType as EaMatchType);
    console.log(JSON.stringify(result, null, 2));
    console.log("EA response edition and historic completeness are not verified.");
    if (result.possibleCoverageGap) {
      console.warn("Possible coverage gap: all 10 returned matches were new. Older matches may not be retrievable.");
    }
  } finally {
    database.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "EA collection failed.");
  console.error("Previously archived successful responses remain saved. Check the recorded run status.");
  process.exitCode = 1;
});
