import { useState } from "react";
import { login } from "../api";
import type { User } from "../api";
import { useToast } from "../toast";

interface LoginViewProps {
  onSuccess: (user: User) => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const notify = useToast();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = username.trim();
    if (!trimmed || !password) {
      notify("Enter both username and password.", "error");
      return;
    }
    setSubmitting(true);
    try {
      const result = await login(trimmed, password);
      onSuccess(result.user);
      notify("Signed in.", "success");
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Could not sign in. Try again.",
        "error",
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

        <form
          className="form-stack"
          noValidate
          onSubmit={(e) => void handleSubmit(e)}
        >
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
