import "server-only";
import { createDatabase, resolveDatabasePath } from "./database-core";

import type { ArchiveDatabase } from "./database-core";

const globalForArchive = globalThis as typeof globalThis & {
  fr3shArchiveDatabase?: ArchiveDatabase;
};

export function getDatabase(): ArchiveDatabase {
  if (!globalForArchive.fr3shArchiveDatabase) {
    globalForArchive.fr3shArchiveDatabase = createDatabase(resolveDatabasePath());
  }

  return globalForArchive.fr3shArchiveDatabase;
}
