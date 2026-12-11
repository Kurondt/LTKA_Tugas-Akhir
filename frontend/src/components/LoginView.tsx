import { useState } from "react";
import { login } from "../api";
import type { User } from "../api";

interface LoginViewProps {
  onSuccess: (user: User) => void;
  initialNotice?: string;
}

export function LoginView({ onSuccess, initialNotice }: LoginViewProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | undefined>(initialNotice);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = username.trim();
    if (!trimmed || !password) {
      setError("Enter both username and password.");
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      const result = await login(trimmed, password);
      onSuccess(result.user);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not sign in. Try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="login-shell">
      <main className="login-card" aria-label="Verifier sign in">
        <div className="login-brand">
          <svg
            className="brand-icon"
            viewBox="517 186 374 377"
            aria-hidden="true"
          >
            <image href="/sentinel.png" width="1408" height="768" />
          </svg>
          <div>
            <h1>
              Senti<span className="login-brand-accent">nel</span>
            </h1>
            <p className="case-meta">Medical claim verification workspace</p>
          </div>
        </div>

        {error && (
          <div className="inline-error" role="alert">
            {error}
          </div>
        )}

        <form className="form-stack" onSubmit={(e) => void handleSubmit(e)}>
          <div className="field">
            <label htmlFor="login-username">Username</label>
            <input
              id="login-username"
              name="username"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <button
            type="submit"
            className="button primary full-width"
            disabled={submitting}
          >
            {submitting ? "Signing in…" : "Sign in"}
          </button>
        </form>
      </main>
    </div>
  );
}
