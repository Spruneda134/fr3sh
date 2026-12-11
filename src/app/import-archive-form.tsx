"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";

type ImportResponse = {
  error?: string;
  matchesInserted?: number;
  matchesUpdated?: number;
  matchesUnchanged?: number;
  revisionsAdded?: number;
  appearancesInserted?: number;
  clubSnapshotsInserted?: number;
};

export default function ImportArchiveForm({ maxBytes = 10 * 1024 * 1024 }: { maxBytes?: number }) {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  async function submitImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage("");
    setSuccessMessage("");

    if (!file) {
      setErrorMessage("Choose a JSON import file first.");
      return;
    }

    if (file.size > maxBytes) {
      setErrorMessage(`Import file exceeds the ${maxBytes / (1024 * 1024)} MiB limit.`);
      return;
    }

    setBusy(true);
    try {
      const response = await fetch("/api/import", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Import-Filename": file.name,
        },
        body: file,
      });
      const result = (await response.json()) as ImportResponse;
      if (!response.ok) {
        throw new Error(result.error || `Import failed with HTTP ${response.status}.`);
      }

      setSuccessMessage(
        `Imported: ${result.matchesInserted ?? 0} new matches, ` +
          `${result.matchesUpdated ?? 0} updated, ` +
          `${result.matchesUnchanged ?? 0} unchanged; ` +
          `${result.revisionsAdded ?? 0} raw revisions and ` +
          `${result.appearancesInserted ?? 0} new appearances, ` +
          `${result.clubSnapshotsInserted ?? 0} new club-info snapshots recorded.`,
      );
      setFile(null);
      if (fileInput.current) {
        fileInput.current.value = "";
      }
      router.refresh();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "The import request failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="import-control">
      <form className="import-form" onSubmit={submitImport}>
        <label className="import-file-label" htmlFor="archive-json">
          Select an authorized EA matches or club-info response, or archive manifest
          {" "}({maxBytes / (1024 * 1024)} MiB maximum)
        </label>
        <input
          accept=".json,application/json"
          id="archive-json"
          ref={fileInput}
          onChange={(event) => {
            setFile(event.currentTarget.files?.[0] ?? null);
            setErrorMessage("");
            setSuccessMessage("");
          }}
          type="file"
        />
        <div className="import-actions">
          <button className="import-button" disabled={!file || busy} type="submit">
            {busy ? "Importing…" : "Import archive JSON"}
          </button>
          <a className="template-link" download href="/import-template.json">
            Download format template
          </a>
        </div>
      </form>
      {errorMessage && (
        <p className="import-feedback error" role="alert">
          {errorMessage}
        </p>
      )}
      {successMessage && (
        <p className="import-feedback success" role="status">
          {successMessage}
        </p>
      )}
    </div>
  );
}
