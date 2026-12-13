import { t as tr, useLocale } from "../i18n";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  ArrowDownIcon,
  ArrowsSplitIcon,
  CircleNotchIcon,
  PaperPlaneTiltIcon,
  RobotIcon,
  UserIcon,
} from "@phosphor-icons/react";
import { api, type ChatEntry, type Overview } from "../api";
import { Markdown } from "../components/Markdown";
import { Button } from "../components/ui/button";

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString() +
        " " +
        d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const SUGGESTIONS = [
  "console.suggestion1",
  "console.suggestion2",
  "console.suggestion3",
] as const;

export function ConsolePage({
  data,
  onTask,
  onChanged,
}: {
  data: Overview;
  onTask: (id: string) => void;
  onChanged: () => void;
}) {
  useLocale();
  // data is part of the page contract; the router model label comes from it.
  void data;
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [routerActive, setRouterActive] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stick, setStick] = useState(true);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const loadedOnce = useRef(false);

  const load = useCallback(async () => {
    try {
      const r = await api.consoleChat();
      setEntries(r.entries);
      setRouterActive(r.routerActive);
    } catch {
      /* transient */
    }
  }, []);

  useEffect(() => {
    void load().then(() => {
      loadedOnce.current = true;
      scrollToBottom(true);
    });
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  function scrollToBottom(force = false) {
    const el = scrollerRef.current;
    if (!el || (!stick && !force)) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }

  useEffect(() => {
    if (stick) scrollToBottom(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries.length]);

  function onScroll() {
    const el = scrollerRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setStick(nearBottom);
  }

  function autoGrow(el: HTMLTextAreaElement) {
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 180) + "px";
  }

  async function send() {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.createTask(text);
      setDraft("");
      if (inputRef.current) {
        inputRef.current.style.height = "auto";
      }
      setStick(true);
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  const empty = entries.length === 0;
  // Show the typing indicator only while the latest user message has no
  // follow-up activity yet — a failure or task completion produces a
  // visible reply, so the indicator must not outlive it.
  const lastEntry = entries[entries.length - 1];
  const waiting =
    busy ||
    (lastEntry?.role === "user" &&
      lastEntry.tasks.length === 0 &&
      lastEntry.status !== "failed" &&
      routerActive);

  return (
    <div className="console-page">
      <div className="console-scroller" ref={scrollerRef} onScroll={onScroll}>
        {empty && (
          <div className="console-empty">
            <div className="object-icon orange">
              <ArrowsSplitIcon size={26} />
            </div>
            <h2>{tr("console.emptyTitle")}</h2>
            <p className="muted">{tr("console.emptyBody")}</p>
            <div className="console-suggestions">
              {SUGGESTIONS.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setDraft(tr(key));
                    inputRef.current?.focus();
                  }}
                >
                  {tr(key)}
                </button>
              ))}
            </div>
          </div>
        )}
        <ol className="console-timeline">
          {entries.map((entry) => (
            <li key={entry.id} className={`console-msg ${entry.role}`}>
              <span className={`console-avatar ${entry.role}`}>
                {entry.role === "assistant" ? (
                  <ArrowsSplitIcon size={16} weight="bold" />
                ) : (
                  <UserIcon size={15} weight="bold" />
                )}
              </span>
              <div className="console-bubble-wrap">
                <div className="console-bubble">
                  {entry.role === "assistant" ? (
                    <Markdown>{entry.text}</Markdown>
                  ) : (
                    <p>{entry.text}</p>
                  )}
                </div>
                {entry.tasks.length > 0 && (
                  <div className="console-task-chips">
                    {entry.tasks.map((task) => (
                      <button
                        key={task.id}
                        type="button"
                        className={`console-task-chip st-${task.status}`}
                        onClick={() => onTask(task.id)}
                        title={task.objective}
                      >
                        <RobotIcon size={13} />
                        <span className="chip-def">{task.definition}</span>
                        <span className={`dot st-${task.status}`} />
                        {tr(`status.${task.status}`)}
                      </button>
                    ))}
                  </div>
                )}
                <time>{dayLabel(entry.createdAt)}</time>
              </div>
            </li>
          ))}
          {waiting && !empty && (
            <li className="console-msg assistant pending">
              <span className="console-avatar assistant">
                <ArrowsSplitIcon size={16} weight="bold" />
              </span>
              <div className="console-bubble-wrap">
                <div className="console-bubble typing">
                  <CircleNotchIcon className="spin" size={15} />
                  {tr("console.thinking")}
                </div>
              </div>
            </li>
          )}
        </ol>
      </div>
      {!stick && (
        <button
          type="button"
          className="console-jump-bottom"
          onClick={() => {
            setStick(true);
            scrollToBottom(true);
          }}
          aria-label={tr("console.jumpBottom")}
        >
          <ArrowDownIcon size={16} />
        </button>
      )}
      {error && <p className="error-banner">{error}</p>}
      <div className="console-composer">
        <textarea
          ref={inputRef}
          value={draft}
          rows={1}
          placeholder={tr("console.placeholder")}
          aria-label={tr("console.placeholder")}
          onChange={(e) => {
            setDraft(e.target.value);
            autoGrow(e.target);
          }}
          onKeyDown={onKey}
        />
        <Button
          type="button"
          disabled={busy || !draft.trim()}
          onClick={() => void send()}
          aria-label={tr("console.send")}
          title={tr("console.sendHint")}
        >
          {busy ? (
            <CircleNotchIcon className="spin" size={17} />
          ) : (
            <PaperPlaneTiltIcon size={17} />
          )}
        </Button>
      </div>
    </div>
  );
}
