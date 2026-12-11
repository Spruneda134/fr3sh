import "server-only";
import { Pool } from "pg";
import { rootCertificates } from "node:tls";
import { preparePostgresConnectionString } from "./postgres-migration";

const globalForPostgres = globalThis as typeof globalThis & { fr3shPostgres?: Pool };

export function isPostgresConfigured() {
  if (process.env.FR3SH_POSTGRES_URL) return true;
  if (process.env.VERCEL) {
    throw new Error("FR3SH_POSTGRES_URL is required on Vercel; SQLite is not persistent there.");
  }
  return false;
}

export function getPostgres() {
  if (!globalForPostgres.fr3shPostgres) {
    const url = process.env.FR3SH_POSTGRES_URL;
    if (!url) throw new Error("FR3SH_POSTGRES_URL is required.");
    globalForPostgres.fr3shPostgres = new Pool({
      connectionString: preparePostgresConnectionString(url, process.env.FR3SH_POSTGRES_PASSWORD),
      ssl: {
        rejectUnauthorized: true,
        ...(process.env.FR3SH_POSTGRES_CA
          ? { ca: [...rootCertificates, process.env.FR3SH_POSTGRES_CA] }
          : {}),
      },
      max: 1,
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 10_000,
    });
  }
  return globalForPostgres.fr3shPostgres;
}
