"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

export function OwnerLoginForm() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage("");
    setBusy(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(result.error || `Sign-in failed with HTTP ${response.status}.`);
      }

      setPassword("");
      router.refresh();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "The sign-in request failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="owner-login-form" onSubmit={submitLogin}>
      <label htmlFor="owner-password">Owner password</label>
      <input
        autoComplete="current-password"
        autoFocus
        id="owner-password"
        maxLength={256}
        onChange={(event) => setPassword(event.currentTarget.value)}
        required
        type="password"
        value={password}
      />
      {errorMessage && (
        <p className="auth-error" role="alert">
          {errorMessage}
        </p>
      )}
      <button className="import-button" disabled={busy || !password} type="submit">
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

export function OwnerLogoutButton() {
  const router = useRouter();
  const [errorMessage, setErrorMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function logout() {
    setErrorMessage("");
    setBusy(true);
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(result.error || `Sign-out failed with HTTP ${response.status}.`);
      }
      router.refresh();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "The sign-out request failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="logout-control">
      {errorMessage && <span className="logout-error" role="alert">{errorMessage}</span>}
      <button className="logout-button" disabled={busy} onClick={logout} type="button">
        {busy ? "Signing out…" : "Sign out"}
      </button>
    </div>
  );
}
