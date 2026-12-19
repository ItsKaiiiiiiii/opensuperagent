import { t as tr, useLocale } from "../i18n";
import { useCallback, useEffect, useState } from "react";
import { api, type Overview, type InboundMessage } from "../api";
import { ChannelDialog } from "../components/ChannelDialog";
import { AdapterConfigDialog, type AdapterId } from "../components/AdapterSettings";
import type { ChannelInstanceInfo, ChannelLiveStatus, MultiChannelType } from "../api";

/** Channel platforms managed as multi-instance bots. */
const MULTI: MultiChannelType[] = ["discord", "telegram", "dingtalk", "dingtalk-dws"];
import type { Selection } from "../components/Details";
import {
  PlusIcon,
  ArrowUpRightIcon,
  ArrowRightIcon,
  ArrowsSplitIcon,
  RobotIcon,
} from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import {
  PageHeading,
  SectionTitle,
  EmptyState,
  SourceIcon,
} from "../components/shared";
import { sourceName, sourceStatus, shortId, time } from "../lib/presentation";
export function ConnectionsPage({
  data,
  onSelect,
  onTask,
}: {
  data: Overview;
  onSelect: (selection: Selection) => void;
  onTask: (id: string) => void;
}) {
  useLocale();
  const [source, setSource] = useState("");
  const [messages, setMessages] = useState<InboundMessage[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const [loadedKey, setLoadedKey] = useState("");
  const [instances, setInstances] = useState<ChannelInstanceInfo[]>([]);
  const [liveStatus, setLiveStatus] = useState<Record<string, ChannelLiveStatus>>({});
  const [dialog, setDialog] = useState<{
    open: boolean;
    existing: ChannelInstanceInfo | null;
    type: MultiChannelType | null;
  }>({ open: false, existing: null, type: null });
  const [singletonDialog, setSingletonDialog] = useState<AdapterId | null>(null);
  const singletons: AdapterId[] = ["github", "feishu", "webhook"];
  const loadChannels = useCallback(() => {
    void api
      .channels()
      .then((r) => {
        setInstances(r.channels);
        setLiveStatus(r.status);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    loadChannels();
    const timer = setInterval(loadChannels, 5000);
    return () => clearInterval(timer);
  }, [loadChannels]);
  const loading = loadedKey !== `${source}:${offset}`;
  useEffect(() => {
    let cancelled = false;
    api
      .messages(source, offset)
      .then((r) => {
        if (!cancelled) {
          setMessages(r.messages);
          setTotal(r.total);
          setError("");
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(`${source}:${offset}`);
      });
    return () => {
      cancelled = true;
    };
  }, [source, offset, data.generatedAt]);
  return (
    <>
      <PageHeading
        eyebrow="MESSAGE CONNECTIONS"
        title={tr("connections.title")}
        description={tr(
          "connections.description",
        )}
      />
      <div className="connections-grid">
        {data.sources.map((s) => {
          const multi = MULTI.includes(s.id as MultiChannelType);
          const Tag = (multi ? "div" : "button") as "button";
          return (
          <Tag
            className={`connection-card ${multi ? "management" : ""} ${s.transport === "available" ? "available" : ""}`}
            key={s.id}
            onClick={() => {
              if (singletons.includes(s.id as AdapterId)) {
                setSingletonDialog(s.id as AdapterId);
              } else if (!multi) {
                onSelect({ kind: "source", id: s.id });
              }
            }}
          >
            <div>
              <span className={`object-icon source-${s.id}`}>
                <SourceIcon source={s.id} size={25} />
              </span>
              {multi ? (
                <span
                  className="card-add"
                  role="button"
                  title={tr("channels.add")}
                  onClick={(e) => {
                    e.stopPropagation();
                    setDialog({ open: true, existing: null, type: s.id as MultiChannelType });
                  }}
                >
                  <PlusIcon size={13} />
                </span>
              ) : (
                <ArrowUpRightIcon size={17} />
              )}
            </div>
            <h2>{sourceName(s.id) ?? s.id}</h2>
            <p>
              {s.id === "console"
                ? tr("connections.consoleDesc")
                : s.id === "feishu"
                  ? tr("connections.feishuDesc")
                  : s.id === "github"
                    ? tr("connections.githubDesc")
                    : s.id === "webhook"
                      ? tr("connections.webhookDesc")
                      : s.id === "dingtalk"
                        ? tr("connections.dingtalkDesc")
                        : s.id === "dingtalk-dws"
                          ? tr("connections.dingtalkDwsDesc")
                          : tr("connections.otherDesc")}
            </p>
            {multi ? (
              <div className="card-instances">
                {!instances.some((i) => i.type === s.id) ? (
                  <p className="card-empty-hint">{tr("channels.emptyHintShort")}</p>
                ) : (
                  instances
                    .filter((i) => i.type === s.id)
                    .map((instance) => {
                      const live = liveStatus[instance.id];
                      return (
                        <div
                          className="card-instance"
                          key={instance.id}
                          role="button"
                          tabIndex={0}
                          title={live?.lastError ?? ""}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDialog({ open: true, existing: instance, type: null });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.stopPropagation();
                              setDialog({ open: true, existing: instance, type: null });
                            }
                          }}
                        >
                          <i className={`state-dot ${live?.state === "connected" ? "running" : ""}`} />
                          <span className="card-instance-name">{instance.name}</span>
                          <span className="card-instance-state">
                            {live ? tr(`channels.state.${live.state}`) : tr("channels.state.idle")}
                          </span>
                        </div>
                      );
                    })
                )}
              </div>
            ) : (
              <div className="connection-status">
                <span>
                  <i
                    className={`state-dot ${s.transport === "available" ? "running" : ""}`}
                  />
                  {sourceStatus(s)}
                </span>
                <span>
                  {s.count}
                  {" "}{tr("connections.countEvents")}
                </span>
              </div>
            )}
          </Tag>
          );
        })}
      </div>
      <AdapterConfigDialog
        id={singletonDialog}
        open={singletonDialog !== null}
        onClose={() => setSingletonDialog(null)}
      />
      <ChannelDialog
        open={dialog.open}
        existing={dialog.existing}
        presetType={dialog.type}
        onClose={() => setDialog((d) => ({ ...d, open: false }))}
        onSaved={loadChannels}
        onDeleted={loadChannels}
      />
      <section className="panel messages-panel">
        <SectionTitle
          title={tr("connections.inbox")}
          meta={tr("connections.inboxMeta")}
        />
        <div className="tab-bar message-tabs">
          <button
            className={!source ? "active" : ""}
            onClick={() => {
              setSource("");
              setOffset(0);
            }}
          >
            {tr("common.allSources")}{" "}
          </button>
          {data.sources.map((s) => (
            <button
              className={source === s.id ? "active" : ""}
              key={s.id}
              onClick={() => {
                setSource(s.id);
                setOffset(0);
              }}
            >
              <SourceIcon source={s.id} size={15} />
              {sourceName(s.id) ?? s.id}
            </button>
          ))}
        </div>
        {error && <div className="error-banner">{error}</div>}
        {!messages.length ? (
          <EmptyState
            title={loading ? tr("connections.loading") : tr("connections.emptySource")}
          >
            {tr("connections.emptyHint")}{" "}
          </EmptyState>
        ) : (
          <div className="message-list">
            {messages.map((m) => (
              <div className="message-row" key={m.id}>
                <span className={`message-avatar source-${m.source}`}>
                  <SourceIcon source={m.source} size={20} />
                </span>
                <div className="message-body">
                  <div className="message-meta">
                    <b>{sourceName(m.source) ?? m.source}</b>
                    <span>{m.actorId ?? tr("connections.externalSender")}</span>
                    <time>{time(m.createdAt, true)}</time>
                  </div>
                  <p>{m.preview}</p>
                  <div className="message-route">
                    <code title={m.threadId ?? m.externalId}>
                      {m.threadId ?? m.externalId}
                    </code>
                    <ArrowRightIcon size={13} />
                    {!m.routes.length ? (
                      <span className="tag">
                        {m.status === "ignored" ? tr("connections.ignored") : tr("connections.unassigned")}
                      </span>
                    ) : (
                      m.routes.map((route) =>
                        route.target === "router" ? (
                          <span className="tag orange" key={route.target}>
                            <ArrowsSplitIcon size={12} />
                            Router
                          </span>
                        ) : (
                          <button
                            className="tag clickable"
                            key={route.target}
                            onClick={() => onTask(route.target)}
                          >
                            <RobotIcon size={12} />
                            Task #{shortId(route.target)}
                            <ArrowUpRightIcon size={11} />
                          </button>
                        ),
                      )
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="list-footer">
          {offset + (messages.length ? 1 : 0)}–{offset + messages.length} /{" "}
          {total}
          {" "}{tr("connections.countMessages")}{" "}
          <div className="pagination">
            <Button
              variant="outline"
              size="sm"
              disabled={!offset}
              onClick={() => setOffset(Math.max(0, offset - 100))}
            >
              {tr("connections.prevPage")}{" "}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={offset + messages.length >= total}
              onClick={() => setOffset(offset + 100)}
            >
              {tr("connections.nextPage")}{" "}
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
