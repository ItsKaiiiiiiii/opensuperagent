import { t as tr, useLocale } from "../i18n";
import { useEffect, useState, type FormEvent } from "react";
import { FloppyDiskIcon, RobotIcon } from "@phosphor-icons/react";
import {
  api,
  type RuntimeSettings,
  type WorkerDefinition,
} from "../api";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const WORKER_TOOLS = ["_read", "_write", "_edit", "_skill"];
const TOOL_LABELS: Record<string, string> = {
  _read: "workers.toolRead",
  _write: "workers.toolWrite",
  _edit: "workers.toolEdit",
  _skill: "workers.toolSkill",
};

type Draft = {
  id: string;
  description: string;
  systemPrompt: string;
  /** Either a routing profile (worker) or a pinned provider/model ref. */
  modelChoice: string;
  tools: string[];
  skills: string[];
  allowShell: boolean;
};

function choiceOf(definition: WorkerDefinition | null): string {
  if (definition?.modelSelection)
    return `${definition.modelSelection.providerId}/${definition.modelSelection.model}`;
  return definition?.model ?? "worker";
}

function draftFrom(definition: WorkerDefinition | null): Draft {
  return {
    id: definition?.id ?? "",
    description: definition?.description ?? "",
    systemPrompt: definition?.systemPrompt ?? "",
    modelChoice: choiceOf(definition),
    tools: [...(definition?.tools ?? ["_read", "_write", "_edit", "_skill"])],
    skills: [...(definition?.skills ?? [])],
    allowShell: definition?.cli?.allowShell ?? false,
  };
}

/** `provider/model` pins a concrete model; anything else is a routing profile. */
function parseChoice(choice: string): {
  model: string;
  modelSelection: { providerId: string; model: string } | null;
} {
  const slash = choice.indexOf("/");
  if (slash > 0)
    return {
      model: "worker",
      modelSelection: {
        providerId: choice.slice(0, slash),
        model: choice.slice(slash + 1),
      },
    };
  return { model: choice, modelSelection: null };
}

export function WorkerEditor({
  definition,
  skills,
  skillDescriptions = {},
  profiles = [],
  open,
  onOpenChange,
  onSaved,
}: {
  /** Null creates a new worker. */
  definition: WorkerDefinition | null;
  skills: string[];
  /** Skill name → description, shown next to each skill option. */
  skillDescriptions?: Record<string, string>;
  /** Known routing profiles, offered as suggestions for the model field. */
  profiles?: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  useLocale();
  const editing = definition != null;
  const [draft, setDraft] = useState<Draft>(() => draftFrom(definition));
  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [toolFilter, setToolFilter] = useState("");
  const [skillFilter, setSkillFilter] = useState("");

  useEffect(() => {
    if (open) {
      setDraft(draftFrom(definition));
      setError("");
      void api.settings().then(setSettings).catch(() => setSettings(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const skillChoices = [...new Set([...skills, ...draft.skills])];

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (!draft.tools.length)
        throw new Error(tr("workers.error.toolsRequired"));
      const { model, modelSelection } = parseChoice(draft.modelChoice);
      await api.saveDefinition(draft.id.trim(), {
        description: draft.description.trim(),
        systemPrompt: draft.systemPrompt,
        model,
        tools: draft.tools,
        skills: draft.skills,
        cli: { allowShell: draft.allowShell },
        modelSelection,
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
            <RobotIcon size={18} />
            {editing ? tr("workers.editTitle") : tr("workers.createTitle")}
          </DialogTitle>
          <DialogDescription>{tr("workers.editorBody")}</DialogDescription>
        </DialogHeader>
        <form className="settings-form" onSubmit={save}>
          {error && <div className="error-banner">{error}</div>}
          <label>
            {tr("workers.field.id")}
            <small>{tr("workers.field.idHint")}</small>
            <input
              required
              maxLength={60}
              pattern="[a-zA-Z0-9_-]+"
              disabled={editing}
              value={draft.id}
              onChange={(e) => setDraft({ ...draft, id: e.target.value })}
            />
          </label>
          <label>
            {tr("workers.field.description")}
            <small>{tr("workers.field.descriptionHint")}</small>
            <input
              required
              maxLength={2000}
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </label>
          <label>
            {tr("workers.field.systemPrompt")}
            <small>{tr("workers.field.systemPromptHint")}</small>
            <textarea
              required
              rows={8}
              value={draft.systemPrompt}
              onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
            />
          </label>
          <div className="form-columns">
            <label>
              {tr("workers.field.model")}
              <select
                value={draft.modelChoice}
                onChange={(e) => setDraft({ ...draft, modelChoice: e.target.value })}
              >
                <optgroup label={tr("workers.modelGroupProfiles")}>
                  {[...new Set(["worker", ...profiles])].map((profile) => (
                    <option key={profile} value={profile}>
                      {profile}
                    </option>
                  ))}
                </optgroup>
                <optgroup label={tr("workers.modelGroupPinned")}>
                  {(settings?.providers ?? []).flatMap((provider) =>
                    provider.models.map((model) => (
                      <option
                        key={`${provider.id}/${model}`}
                        value={`${provider.id}/${model}`}
                      >
                        {provider.id}/{model}
                      </option>
                    )),
                  )}
                </optgroup>
                {![...new Set(["worker", ...profiles])].includes(draft.modelChoice) &&
                  !(settings?.providers ?? []).some((provider) =>
                    provider.models.some(
                      (model) => `${provider.id}/${model}` === draft.modelChoice,
                    ),
                  ) && (
                    <option value={draft.modelChoice}>{draft.modelChoice}</option>
                  )}
              </select>
            </label>
            <label>
              {tr("workers.field.allowShell")}
              <select
                value={draft.allowShell ? "true" : "false"}
                onChange={(e) =>
                  setDraft({ ...draft, allowShell: e.target.value === "true" })
                }
              >
                <option value="false">{tr("workers.shellOff")}</option>
                <option value="true">{tr("workers.shellOn")}</option>
              </select>
            </label>
          </div>
          <fieldset className="agent-checks">
            <legend>{tr("workers.field.tools")}</legend>
            <input
              className="check-filter"
              type="search"
              placeholder={tr("workers.filterTools")}
              aria-label={tr("workers.filterTools")}
              value={toolFilter}
              onChange={(e) => setToolFilter(e.target.value)}
            />
            <div className="check-list">
              {WORKER_TOOLS.filter((tool) =>
                `${tool} ${tr(TOOL_LABELS[tool] ?? tool)}`
                  .toLowerCase()
                  .includes(toolFilter.toLowerCase()),
              ).map((tool) => (
                <label key={tool} className="check-row">
                  <input
                    type="checkbox"
                    checked={draft.tools.includes(tool)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        tools: e.target.checked
                          ? [...draft.tools, tool]
                          : draft.tools.filter((name) => name !== tool),
                      })
                    }
                  />
                  <code>{tool}</code>
                  <small>{tr(TOOL_LABELS[tool] ?? tool)}</small>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="agent-checks">
            <legend>{tr("workers.field.skills")}</legend>
            {skillChoices.length > 4 && (
              <input
                className="check-filter"
                type="search"
                placeholder={tr("workers.filterSkills")}
                aria-label={tr("workers.filterSkills")}
                value={skillFilter}
                onChange={(e) => setSkillFilter(e.target.value)}
              />
            )}
            <div className="check-list">
              {skillChoices
                .filter((skill) =>
                  skill.toLowerCase().includes(skillFilter.toLowerCase()),
                )
                .map((skill) => (
                  <label key={skill} className="check-row">
                    <input
                      type="checkbox"
                      checked={draft.skills.includes(skill)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          skills: e.target.checked
                            ? [...draft.skills, skill]
                            : draft.skills.filter((name) => name !== skill),
                        })
                      }
                    />
                    <span className="check-name">{skill}</span>
                    {skillDescriptions[skill] && (
                      <small>{tr(skillDescriptions[skill])}</small>
                    )}
                  </label>
                ))}
            </div>
            {!skillChoices.length && <p className="muted">{tr("workers.noSkills")}</p>}
          </fieldset>
          <div className="dialog-actions">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {tr("shell.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              <FloppyDiskIcon />
              {busy ? tr("common.saving") : tr("workers.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
