import { t as tr, useLocale } from "../i18n";
import { useEffect, useState, type FormEvent } from "react";
import { FloppyDiskIcon, BooksIcon } from "@phosphor-icons/react";
import { api } from "../api";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

type Draft = {
  name: string;
  description: string;
  body: string;
};

export function SkillEditor({
  skill,
  open,
  onOpenChange,
  onSaved,
}: {
  /** Null creates a new skill; otherwise the skill name to edit. */
  skill: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  useLocale();
  const editing = skill != null;
  const [draft, setDraft] = useState<Draft>({ name: "", description: "", body: "" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError("");
    setDraft({ name: skill ?? "", description: "", body: "" });
    if (!skill) return;
    setLoading(true);
    api
      .skillDetail(skill)
      .then((detail) => {
        const skillMd = detail.files.find((f) => f.path === "SKILL.md");
        // Strip the frontmatter; it is rebuilt from name/description on save.
        const body = (skillMd?.content ?? "")
          .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
          .replace(/^\n+/, "");
        setDraft({ name: detail.name, description: detail.description, body });
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, skill]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.saveSkill(draft.name.trim(), {
        description: draft.description.trim(),
        body: draft.body,
      });
      onOpenChange(false);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="worker-editor">
        <DialogHeader>
          <DialogTitle>
            <BooksIcon size={18} />
            {editing ? tr("skills.editTitle") : tr("skills.createTitle")}
          </DialogTitle>
          <DialogDescription>{tr("skills.editorBody")}</DialogDescription>
        </DialogHeader>
        {loading ? (
          <div className="loading-state">{tr("shell.loading")}</div>
        ) : (
          <form className="settings-form" onSubmit={save}>
            {error && <div className="error-banner">{error}</div>}
            <label>
              {tr("skills.field.name")}
              <small>{tr("skills.field.nameHint")}</small>
              <input
                required
                maxLength={80}
                pattern="[a-zA-Z0-9_-]+"
                disabled={editing}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              {tr("skills.field.description")}
              <small>{tr("skills.field.descriptionHint")}</small>
              <input
                required
                maxLength={2000}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </label>
            <label>
              {tr("skills.field.body")}
              <small>{tr("skills.field.bodyHint")}</small>
              <textarea
                rows={12}
                value={draft.body}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                placeholder={tr("skills.field.bodyPlaceholder")}
              />
            </label>
            <div className="dialog-actions">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {tr("shell.cancel")}
              </Button>
              <Button type="submit" disabled={busy}>
                <FloppyDiskIcon />
                {busy ? tr("common.saving") : tr("skills.save")}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
