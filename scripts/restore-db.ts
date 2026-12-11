import { restoreDatabaseBackup } from "../src/lib/database-recovery";

async function main() {
  const [, , backupFile, destinationFile, ...unexpectedArguments] = process.argv;
  if (!backupFile || !destinationFile || unexpectedArguments.length > 0) {
    throw new Error(
      "Usage: npm run db:restore -- <backup.sqlite> <new-destination.sqlite>",
    );
  }

  const result = await restoreDatabaseBackup(backupFile, destinationFile);
  console.log(`Restored archive to a new database: ${destinationFile}`);
  console.log(`Schema version: ${result.schemaVersion}`);
  console.log(
    `Verified ${result.matches} matches, ${result.players} players, ` +
      `${result.rawRevisions} raw revisions, and ${result.importBatches} import batches.`,
  );
  console.log("Saved owner sessions were revoked; sign in again after switching to this copy.");
}

void main();
