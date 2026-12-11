"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function HostedCollectionControl({ status, running }: { status: string | null; running: boolean }) {
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const router = useRouter();

  async function start() {
    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/collection/start", { method: "POST" });
      const result: { error?: string; receivedMatches?: number } = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Unable to start collection.");
      setMessage(`Collection enabled. EA returned ${result.receivedMatches} recent league matches.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to start collection.");
    } finally {
      setPending(false);
      router.refresh();
    }
  }

  return (
    <div>
      {status === "blocked" || status === "failed" ? (
        <p>Automatic collection is paused. Investigate the failure before recovery; see the hosted collection documentation.</p>
      ) : running ? (
        <p>Collection is running or needs recovery. Check server logs and the hosted collection documentation.</p>
      ) : status === "succeeded" ? (
        <p>Automatic league collection is enabled every 15 minutes in the verified region.</p>
      ) : (
        <>
          <p>After confirming EA permits collection, start checks access from this production region and enables collection every 15 minutes. Only recent league matches are collected.</p>
          <button className="import-button" type="button" disabled={pending} onClick={start}>
            {pending ? "Checking and saving…" : "Start automatic collection"}
          </button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
