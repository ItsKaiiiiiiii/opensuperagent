import { t as tr, useLocale } from "../i18n";
import { useEffect, useState, type FormEvent } from "react";
import {
  CheckCircleIcon,
  CircleNotchIcon,
  FloppyDiskIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { api, type ChannelInstanceInfo } from "../api";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { SourceIcon } from "./shared";

type Draft = {
  type: "discord" | "telegram";
  name: string;
  enabled: boolean;
  token: string;
  targets: string; // channels/chats allowlist, newline separated
  actors: string;
  answerAll: boolean;
};

function draftFrom(existing: ChannelInstanceInfo | null, preset?: "discord" | "telegram" | null): Draft {
  const cfg = (existing?.config ?? {}) as {
    token?: string;
    channels?: string[];
    chats?: string[];
    actors?: string[];
    answerAll?: boolean;
  };
  return {
    type: existing?.type ?? preset ?? "discord",
    name: existing?.name ?? "",
    enabled: existing?.enabled ?? true,
    token: "",
    targets: (existing?.type === "discord" ? cfg.channels : cfg.chats)?.join("\n") ?? "",
    actors: cfg.actors?.join("\n") ?? "",
    answerAll: !!cfg.answerAll,
  };
}

export function ChannelDialog({
  open,
  existing,
  presetType,
  onClose,
  onSaved,
  onDeleted,
}: {
  open: boolean;
  /** null = creating a new channel */
  existing: ChannelInstanceInfo | null;
  /** When adding from a typed card, preselect + lock the platform. */
  presetType?: "discord" | "telegram" | null;
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  useLocale();
  const [draft, setDraft] = useState<Draft>(() => draftFrom(existing, presetType));
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(draftFrom(existing, presetType));
    setError("");
    setNotice("");
    setConfirming(false);
  }, [open, existing, presetType]);

  const isEdit = !!existing;
  const targetLabel =
    draft.type === "discord"
      ? tr("adapter.field.discordChannels")
      : tr("adapter.field.telegramChats");

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (!draft.name.trim() || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const config: Record<string, unknown> = {
        token: draft.token,
        actors: draft.actors.split(/[\n,]/).map((v) => v.trim()).filter(Boolean),
      };
      const targets = draft.targets.split(/[\n,]/).map((v) => v.trim()).filter(Boolean);
      if (draft.type === "discord") {
        config.channels = targets;
        config.answerAll = draft.answerAll;
      } else {
        config.chats = targets;
      }
      await api.saveChannel(existing?.id ?? null, {
        type: draft.type,
        name: draft.name.trim(),
        enabled: draft.enabled,
        config,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setTesting(true);
    setError("");
    setNotice("");
    try {
      if (isEdit && !draft.token) {
        // Edit without re-entering the token: test the stored credential.
        const r = await api.testChannel(existing!.id);
        setNotice(`${tr("channels.testOk")} ${r.detail ?? ""} (${r.latencyMs}ms)`);
      } else {
        if (!draft.token.trim()) throw new Error(tr("channels.tokenRequired"));
        const r = await api.probeChannel(draft.type, draft.token.trim());
        if (!r.ok) throw new Error(r.detail);
        setNotice(`${tr("channels.testOk")} ${r.detail} (${r.latencyMs}ms)`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  }

  async function remove() {
    if (!existing) return;
    setBusy(true);
    setError("");
    try {
      await api.deleteChannel(existing.id);
      onDeleted();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="worker-editor">
        <DialogHeader>
          <div className={`object-icon source-${draft.type}`}>
            <SourceIcon source={draft.type} size={22} />
          </div>
          <DialogTitle>
            {isEdit ? tr("channels.editTitle") : tr("channels.createTitle")}
          </DialogTitle>
          <DialogDescription>{tr("channels.dialogBody")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void save(e)}>
          {!isEdit && (
            <label>
              {tr("channels.field.type")}
              <select
                disabled={!!presetType}
                aria-label={tr("channels.field.type")}
                value={draft.type}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, type: e.target.value as Draft["type"] }))
                }
              >
                <option value="discord">Discord</option>
                <option value="telegram">Telegram</option>
              </select>
            </label>
          )}
          <label>
            {tr("channels.field.name")}
            <input
              aria-label={tr("channels.field.name")}
              required
              maxLength={60}
              placeholder={tr(draft.type === "discord" ? "channels.nameDiscord" : "channels.nameTelegram")}
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            />
          </label>
          <label>
            Bot Token
            {isEdit && (
              <small>
                {existing!.tokenConfigured
                  ? tr("channels.tokenSaved")
                  : tr("common.notConfigured")}
              </small>
            )}
            <input
              type="password"
              aria-label="channel bot token"
              autoComplete="new-password"
              required={!isEdit}
              placeholder={isEdit ? tr("channels.tokenKeep") : tr("channels.tokenPlaceholder")}
              value={draft.token}
              onChange={(e) => setDraft((d) => ({ ...d, token: e.target.value }))}
            />
            <small>
              {tr(draft.type === "discord" ? "adapter.field.discordTokenHelp" : "adapter.field.telegramTokenHelp")}
            </small>
          </label>
          <label>
            {targetLabel}
            <textarea
              aria-label={targetLabel}
              rows={2}
              placeholder={tr("channels.targetsPlaceholder")}
              value={draft.targets}
              onChange={(e) => setDraft((d) => ({ ...d, targets: e.target.value }))}
            />
            <small>{tr("channels.targetsHint")}</small>
          </label>
          <label>
            {tr("channels.field.actors")}
            <textarea
              aria-label={tr("channels.field.actors")}
              rows={2}
              value={draft.actors}
              onChange={(e) => setDraft((d) => ({ ...d, actors: e.target.value }))}
            />
            <small>{tr("adapter.field.actorsHelp")}</small>
          </label>
          {draft.type === "discord" && (
            <label className="enable-adapter">
              <input
                type="checkbox"
                aria-label={tr("adapter.discordAnswerAll")}
                checked={draft.answerAll}
                onChange={(e) => setDraft((d) => ({ ...d, answerAll: e.target.checked }))}
              />
              <span>
                <b>{tr("adapter.discordAnswerAll")}</b>
                <small>{tr("adapter.discordAnswerAllHint")}</small>
              </span>
            </label>
          )}
          <label className="enable-adapter">
            <input
              type="checkbox"
              aria-label={tr("common.enable")}
              checked={draft.enabled}
              onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))}
            />
            <span>
              <b>{tr("channels.enableNow")}</b>
              <small>{tr("channels.enableHint")}</small>
            </span>
          </label>
          {error && <p className="error-banner">{error}</p>}
          {notice && (
            <p className="save-notice">
              <CheckCircleIcon size={15} />
              {notice}
            </p>
          )}
          <div className="dialog-actions">
            {isEdit &&
              (confirming ? (
                <>
                  <Button type="button" variant="destructive" disabled={busy} onClick={() => void remove()}>
                    <TrashIcon size={15} />
                    {tr("channels.deleteConfirm")}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
                    {tr("shell.cancel")}
                  </Button>
                </>
              ) : (
                <Button type="button" variant="ghost" className="danger" disabled={busy} onClick={() => setConfirming(true)}>
                  <TrashIcon size={15} />
                  {tr("skills.delete")}
                </Button>
              ))}
            <span className="dialog-actions-spacer" />
            <Button type="button" variant="outline" disabled={testing || busy || (!isEdit && !draft.token.trim())} onClick={() => void test()}>
              {testing ? <CircleNotchIcon className="spin" size={15} /> : null}
              {tr("channels.test")}
            </Button>
            <Button type="submit" disabled={busy || !draft.name.trim() || (!isEdit && !draft.token.trim())}>
              {busy ? <CircleNotchIcon className="spin" size={15} /> : <FloppyDiskIcon size={15} />}
              {tr("workers.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
