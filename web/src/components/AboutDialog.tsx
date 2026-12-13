import { t as tr, useLocale } from "../i18n";
import { useEffect, useState } from "react";
import { GithubLogoIcon, InfoIcon, CpuIcon, PackageIcon } from "@phosphor-icons/react";
import { api, type SystemInfo } from "../api";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

export function AboutDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  useLocale();
  const [info, setInfo] = useState<SystemInfo | null>(null);
  useEffect(() => {
    if (!open) return;
    void api.system().then(setInfo).catch(() => setInfo(null));
  }, [open]);
  const repo = info?.repository ?? "https://github.com/thefullgc/opensuperagent";
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="about-dialog">
        <DialogHeader>
          <div className="object-icon about-icon">
            <InfoIcon size={22} />
          </div>
          <DialogTitle>{tr("about.title")}</DialogTitle>
          <DialogDescription>{tr("about.description")}</DialogDescription>
        </DialogHeader>
        <dl className="about-facts">
          <div>
            <dt>
              <PackageIcon size={13} />
              {tr("about.version")}
            </dt>
            <dd>
              <code>v{info?.version ?? "-"}</code>
            </dd>
          </div>
          <div>
            <dt>
              <GithubLogoIcon size={13} />
              GitHub
            </dt>
            <dd>
              <a href={repo} target="_blank" rel="noreferrer">
                {repo.replace("https://github.com/", "")}
              </a>
            </dd>
          </div>
          <div>
            <dt>
              <CpuIcon size={13} />
              {tr("about.runtime")}
            </dt>
            <dd>
              {info ? (
                <>
                  {info.agent} · {info.listen}
                </>
              ) : (
                "…"
              )}
            </dd>
          </div>
        </dl>
        <p className="about-footnote">{tr("about.footnote")}</p>
      </DialogContent>
    </Dialog>
  );
}
