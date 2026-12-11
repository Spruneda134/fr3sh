import { importArchiveJson, ImportValidationError, MAX_IMPORT_BYTES } from "@/lib/archive-import";
import { isCurrentOwnerAuthenticated } from "@/lib/auth";
import { getDatabase } from "@/lib/database";
import { isSameOrigin } from "@/lib/request-security";
import { getPostgres, isPostgresConfigured } from "@/lib/postgres";
import { importPostgresArchive } from "@/lib/postgres-import";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return Response.json({ error: "Same-origin requests only." }, { status: 403 });
  }

  if (!(await isCurrentOwnerAuthenticated())) {
    return Response.json({ error: "Sign in to import archive data." }, { status: 401 });
  }

  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return Response.json(
      { error: "Upload must use application/json." },
      { status: 415 },
    );
  }

  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_IMPORT_BYTES) {
    return Response.json({ error: "Import file exceeds the 10 MB limit." }, { status: 413 });
  }

  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_IMPORT_BYTES) {
    return Response.json({ error: "Import file exceeds the 10 MB limit." }, { status: 413 });
  }

  let originalJson: string;
  try {
    originalJson = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) {
      return Response.json({ error: "Import must be valid UTF-8 JSON." }, { status: 400 });
    }
    throw error;
  }

  try {
    const filename = request.headers.get("x-import-filename") ?? undefined;
    const result = isPostgresConfigured()
      ? await importPostgresArchive(getPostgres(), originalJson, filename)
      : importArchiveJson(getDatabase(), originalJson, filename);
    return Response.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof ImportValidationError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    console.error(
      "Archive import transaction failed",
      error instanceof Error ? error.message : "Unknown error",
    );
    return Response.json(
      { error: "Import failed; no partial archive changes were committed." },
      { status: 500 },
    );
  }
}
