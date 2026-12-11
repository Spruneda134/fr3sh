import { collectEaOverallStats } from "../src/lib/ea-collection";
import { createDatabase, resolveDatabasePath } from "../src/lib/database-core";

async function main() {
  if (process.argv.length !== 2) throw new Error("Usage: npm run ea:collect-overall");
  const databasePath = resolveDatabasePath();
  console.log(`Collecting into local archive: ${databasePath}`);
  const database = createDatabase(databasePath);
  try {
    const result = await collectEaOverallStats(database);
    console.log(JSON.stringify(result, null, 2));
    console.log("EA-reported totals do not reconstruct individual matches; edition and coverage are unverified.");
  } finally {
    database.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "EA overall-stats collection failed.");
  process.exitCode = 1;
});
