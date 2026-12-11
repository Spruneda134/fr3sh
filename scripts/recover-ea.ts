import { recoverInterruptedEaCollection } from "../src/lib/ea-collection";
import { createDatabase, resolveDatabasePath } from "../src/lib/database-core";

if (process.argv.length !== 3 || !process.argv[2]) {
  console.error("Usage: npm run ea:recover -- <interrupted-run-id>");
  process.exitCode = 1;
} else {
  const database = createDatabase(resolveDatabasePath());
  try {
    recoverInterruptedEaCollection(database, process.argv[2]);
    console.log("Interrupted EA collection marked failed; archived responses were retained.");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Could not recover the interrupted collection.");
    process.exitCode = 1;
  } finally {
    database.close();
  }
}
