import { t as tr, useLocale } from "../i18n";
import { useEffect, useState } from "react";
import {
  api,
  setToken,
  type Overview,
  type SystemInfo,
} from "../api";
import {
  CpuIcon,
  ShieldCheckIcon,
  ArrowUpRightIcon,
} from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import { PageHeading } from "../components/shared";
export function SystemPage({ data }: { data: Overview }) {
  useLocale();
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    api
      .system()
      .then((r) => {
        if (!cancelled) {
          setInfo(r);
          setError("");
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [data.generatedAt]);
  return (
    <>
      <PageHeading
        eyebrow="SYSTEM"
        title={tr("system.title")}
        description={tr(
          "system.description",
        )}
      />
      <div className="settings-grid">
          <section className="panel settings-panel">
            <h2>
              <CpuIcon />
              {tr("system.instance")}{" "}
            </h2>
            {error && <div className="error-banner">{error}</div>}
            <dl>
              <dt>{tr("system.runMode")}</dt>
              <dd>
                {data.agent === "llm"
                  ? tr("system.modeLlm")
                  : tr("system.modeUnconfigured")}
              </dd>
              <dt>{tr("system.listen")}</dt>
              <dd>{info?.listen ?? tr("system.loading")}</dd>
              <dt>{tr("system.dataDir")}</dt>
              <dd>
                <code>{info?.dataRoot ?? tr("system.loading")}</code>
              </dd>
              <dt>{tr("system.capacity")}</dt>
              <dd>
                {data.stats.active} / {data.stats.capacity}
              </dd>
              <dt>Worker / Skills</dt>
              <dd>
                {data.definitions.length} / {data.skills.length}
              </dd>
            </dl>
          </section>
          <section className="panel settings-panel">
            <h2>
              <ShieldCheckIcon />
              {tr("system.connection")}{" "}
            </h2>
            <p className="muted">
              {tr("system.tokenNote")}
            </p>
            <Button
              variant="outline"
              onClick={() => {
                void api
                  .logout()
                  .catch(() => undefined)
                  .finally(() => {
                    setToken("");
                    location.reload();
                  });
              }}
            >
              {tr("system.logout")}{" "}
              <ArrowUpRightIcon />
            </Button>
            <dl>
              <dt>{tr("system.unknownOps")}</dt>
              <dd>{info?.unknownOps ?? 0}</dd>
              <dt>{tr("system.pendingDeliveries")}</dt>
              <dd>{info?.pendingDeliveries ?? 0}</dd>
              <dt>{tr("system.externalChannels")}</dt>
              <dd>{tr("system.seeConnections")}</dd>
            </dl>
          </section>
        </div>
    </>
  );
}
