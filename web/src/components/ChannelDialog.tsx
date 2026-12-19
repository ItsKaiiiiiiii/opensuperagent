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
  type: "discord" | "telegram" | "dingtalk" | "dingtalk-dws";
  name: string;
  enabled: boolean;
  token: string;
  clientId: string;
  clientSecret: string;
  listenKind: "at-me" | "sender" | "group" | "all-direct" | "all-group";
  listenTarget: string;
  selfId: string;
  targets: string; // channels/chats allowlist, newline separated
  actors: string;
  answerAll: boolean;
};

function draftFrom(existing: ChannelInstanceInfo | null, preset?: Draft["type"] | null): Draft {
  const cfg = (existing?.config ?? {}) as {
    token?: string;
    clientId?: string;
    channels?: string[];
    chats?: string[];
    actors?: string[];
    answerAll?: boolean;
    listen?: { kind?: Draft["listenKind"]; target?: string };
    selfOpenDingtalkId?: string;
  };
  return {
    type: existing?.type ?? preset ?? "discord",
    name: existing?.name ?? "",
    enabled: existing?.enabled ?? true,
    token: "",
    clientId: cfg.clientId ?? "",
    clientSecret: "",
    listenKind: cfg.listen?.kind ?? "at-me",
    listenTarget: cfg.listen?.target ?? "",
    selfId: cfg.selfOpenDingtalkId ?? "",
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
  presetType?: Draft["type"] | null;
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
  const isDingtalk = draft.type === "dingtalk";
  const isDws = draft.type === "dingtalk-dws";
  const targetLabel =
    draft.type === "discord"
      ? tr("adapter.field.discordChannels")
      : draft.type === "telegram"
        ? tr("adapter.field.telegramChats")
        : tr("adapter.field.dingtalkChats");
  /** Whether the draft carries every credential the platform needs. */
  const credsComplete = () =>
    isDws
      ? true
      : isDingtalk
        ? !!draft.clientId.trim() && !!draft.clientSecret.trim()
        : !!draft.token.trim();

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (!draft.name.trim() || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const targets = draft.targets.split(/[\n,]/).map((v) => v.trim()).filter(Boolean);
      const actors = draft.actors.split(/[\n,]/).map((v) => v.trim()).filter(Boolean);
      const config: Record<string, unknown> = isDingtalk
        ? {
            clientId: draft.clientId.trim(),
            clientSecret: draft.clientSecret,
            chats: targets,
            actors,
          }
        : isDws
          ? {
              listen: {
                kind: draft.listenKind,
                ...(draft.listenTarget.trim()
                  ? { target: draft.listenTarget.trim() }
                  : {}),
              },
              ...(draft.selfId.trim()
                ? { selfOpenDingtalkId: draft.selfId.trim() }
                : {}),
              chats: targets,
              actors,
            }
          : {
              token: draft.token,
              actors,
            };
      if (draft.type === "discord") {
        config.channels = targets;
        config.answerAll = draft.answerAll;
      } else if (!isDingtalk && !isDws) {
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
      if (isEdit && (isDws || !credsComplete())) {
        // dws has no probeable credentials, and edits without re-entering a
        // secret test the stored credential either way.
        const r = await api.testChannel(existing!.id);
        setNotice(`${tr("channels.testOk")} ${r.detail ?? ""} (${r.latencyMs}ms)`);
      } else {
        if (!credsComplete()) throw new Error(tr("channels.tokenRequired"));
        const r = await api.probeChannel(
          draft.type,
          isDingtalk
            ? { clientId: draft.clientId.trim(), clientSecret: draft.clientSecret.trim() }
            : { token: draft.token.trim() },
        );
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
        <form className="settings-form" onSubmit={(e) => void save(e)}>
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
                <option value="dingtalk">DingTalk (钉钉)</option>
                <option value="dingtalk-dws">DingTalk via dws (本地 dws)</option>
              </select>
            </label>
          )}
          <label>
            {tr("channels.field.name")}
            <input
              aria-label={tr("channels.field.name")}
              required
              maxLength={60}
              placeholder={tr(
                draft.type === "discord"
                  ? "channels.nameDiscord"
                  : draft.type === "telegram"
                    ? "channels.nameTelegram"
                    : draft.type === "dingtalk"
                      ? "channels.nameDingtalk"
                      : "channels.nameDingtalkDws",
              )}
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            />
          </label>
          {isDws ? (
            <>
              <label>
                {tr("channels.dwsListenKind")}
                <select
                  aria-label={tr("channels.dwsListenKind")}
                  value={draft.listenKind}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      listenKind: e.target.value as Draft["listenKind"],
                    }))
                  }
                >
                  <option value="at-me">@我（群内）</option>
                  <option value="sender">指定人（单聊）</option>
                  <option value="group">指定群</option>
                  <option value="all-direct">全部单聊</option>
                  <option value="all-group">全部群消息</option>
                </select>
                <small>{tr("channels.dwsListenKindHelp")}</small>
              </label>
              {(draft.listenKind === "sender" || draft.listenKind === "group") && (
                <label>
                  {tr("channels.dwsListenTarget")}
                  <input
                    aria-label={tr("channels.dwsListenTarget")}
                    maxLength={200}
                    placeholder={tr("channels.dwsListenTargetPlaceholder")}
                    value={draft.listenTarget}
                    onChange={(e) =>
                      setDraft((d) => ({ ...d, listenTarget: e.target.value }))
                    }
                  />
                  <small>{tr("channels.dwsListenTargetHelp")}</small>
                </label>
              )}
              <label>
                {tr("channels.dwsSelfId")}
                <input
                  aria-label={tr("channels.dwsSelfId")}
                  maxLength={200}
                  placeholder={tr("channels.dwsSelfIdPlaceholder")}
                  value={draft.selfId}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, selfId: e.target.value }))
                  }
                />
                <small>{tr("channels.dwsSelfIdHelp")}</small>
              </label>
              <p className="save-notice">{tr("channels.dwsNoCredsHint")}</p>
            </>
          ) : isDingtalk ? (
            <>
              <label>
                {tr("adapter.field.dingtalkClientId")}
                {isEdit && (
                  <small>
                    {existing!.clientSecretConfigured
                      ? tr("channels.tokenSaved")
                      : tr("common.notConfigured")}
                  </small>
                )}
                <input
                  aria-label="dingtalk client id"
                  autoComplete="off"
                  required={!isEdit}
                  placeholder={tr("adapter.field.dingtalkClientIdPlaceholder")}
                  value={draft.clientId}
                  onChange={(e) => setDraft((d) => ({ ...d, clientId: e.target.value }))}
                />
                <small>{tr("adapter.field.dingtalkClientIdHelp")}</small>
              </label>
              <label>
                {tr("adapter.field.dingtalkClientSecret")}
                {isEdit && (
                  <small>
                    {existing!.clientSecretConfigured
                      ? tr("channels.tokenSaved")
                      : tr("common.notConfigured")}
                  </small>
                )}
                <input
                  type="password"
                  aria-label="dingtalk client secret"
                  autoComplete="new-password"
                  required={!isEdit}
                  placeholder={isEdit ? tr("channels.tokenKeep") : tr("channels.tokenPlaceholder")}
                  value={draft.clientSecret}
                  onChange={(e) => setDraft((d) => ({ ...d, clientSecret: e.target.value }))}
                />
                <small>{tr("adapter.field.dingtalkClientSecretHelp")}</small>
              </label>
            </>
          ) : (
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
          )}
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
            <Button type="button" variant="outline" disabled={testing || busy || (!isEdit && !credsComplete())} onClick={() => void test()}>
              {testing ? <CircleNotchIcon className="spin" size={15} /> : null}
              {tr("channels.test")}
            </Button>
            <Button type="submit" disabled={busy || !draft.name.trim() || (!isEdit && !credsComplete())}>
              {busy ? <CircleNotchIcon className="spin" size={15} /> : <FloppyDiskIcon size={15} />}
              {tr("workers.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
