import { t as tr, useLocale } from "../i18n";
import { useState, type FormEvent } from "react";
import { KeyIcon, RocketLaunchIcon } from "@phosphor-icons/react";
import { api, setToken } from "../api";
import { Button } from "./ui/button";

export function LoginScreen({ onLogin }: { onLogin: () => void }) {
  useLocale();
  const [draft, setDraft] = useState({ username: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const session = await api.login({
        username: draft.username.trim(),
        password: draft.password,
      });
      setToken(session.token);
      onLogin();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setup-screen">
      <form className="login-card settings-form" onSubmit={submit}>
        <div className="setup-brand login-brand">
          <RocketLaunchIcon size={24} />
          <strong>OpenSuperAgent</strong>
        </div>
        <h2>
          <KeyIcon size={18} />
          {tr("login.title")}
        </h2>
        {error && <div className="error-banner">{error}</div>}
        <label>
          {tr("login.username")}
          <input
            required
            autoComplete="username"
            autoFocus
            value={draft.username}
            onChange={(e) => setDraft({ ...draft, username: e.target.value })}
          />
        </label>
        <label>
          {tr("login.password")}
          <input
            required
            type="password"
            autoComplete="current-password"
            value={draft.password}
            onChange={(e) => setDraft({ ...draft, password: e.target.value })}
          />
        </label>
        <Button type="submit" disabled={busy}>
          {busy ? tr("login.signingIn") : tr("login.signIn")}
        </Button>
      </form>
    </div>
  );
}
