import { t as tr, useLocale } from "../i18n";
import { useState, type FormEvent } from "react";
import {
  PlusIcon,
  CpuIcon,
  CheckCircleIcon,
  ArrowClockwiseIcon,
  LightningIcon,
  FloppyDiskIcon,
  TrashIcon,
  KeyIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  api,
  type RuntimeSettings,
  type ProviderConfig,
  type ModelRouting,
  type ModelSelection,
} from "../api";
import { invalidateSettings } from "../lib/modelref";
import { PROVIDER_PRESETS } from "../lib/presets";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
type Props = {
  settings: RuntimeSettings;
  profiles: string[];
  onSaved: (settings: RuntimeSettings) => void;
};
export function ModelSettings({ settings, profiles, onSaved }: Props) {
  useLocale();
  const handleSaved = (next: RuntimeSettings) => {
    invalidateSettings();
    onSaved(next);
  };
  const [selected, setSelected] = useState(settings.providers[0]?.id ?? "new");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const choose = (id: string) => {
    setSavedNotice(null);
    setSelected(id);
  };
  return (
    <div className="model-settings">
      <div className="settings-explainer">
        <KeyIcon size={18} />
        <span>
          {tr("model.explainer")}{" "}
        </span>
      </div>
      <section className="panel provider-section">
        <div className="section-title">
          <div>
            <h2>{tr("model.sectionTitle")}</h2>
            <span>
              {settings.providers.length}
              {" "}{tr("model.countProviders")}
            </span>
          </div>
          <Button variant="outline" onClick={() => choose("new")}>
            <PlusIcon />
            {tr("model.addProvider")}{" "}
          </Button>
        </div>
        <div className="provider-layout">
          <div className="provider-list">
            {settings.providers.map((p) => {
              const usages = providerUsageLabels(settings.routing, p.id);
              let host = "";
              try {
                host = new URL(p.baseUrl).host;
              } catch {
                host = p.baseUrl;
              }
              return (
                <button
                  className={selected === p.id ? "active" : ""}
                  key={p.id}
                  onClick={() => choose(p.id)}
                >
                  <span className="provider-item-icon">
                    <CpuIcon size={17} />
                  </span>
                  <span className="provider-item-body">
                    <span className="provider-item-top">
                      <strong>{p.name}</strong>
                      {p.apiKeyConfigured ? (
                        <KeyIcon
                          size={11}
                          className="provider-key-ok"
                          aria-label={tr("model.keyConfigured")}
                        />
                      ) : (
                        <span className="provider-key-missing">
                          {tr("model.noKey")}
                        </span>
                      )}
                    </span>
                    <small className="provider-host" title={p.baseUrl}>
                      {host}
                      {" · "}
                      {p.models.length
                        ? tr("model.countModels", { v0: p.models.length })
                        : tr("model.noModels")}
                    </small>
                    {usages.length > 0 && (
                      <span className="provider-usage-row">
                        {usages.map((label) => (
                          <span className="model-usage" key={label}>
                            {label}
                          </span>
                        ))}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
            {!settings.providers.length && (
              <p className="muted">
                {tr("model.emptyProviders")}{" "}
              </p>
            )}
          </div>
          <ProviderEditor
            key={selected}
            provider={settings.providers.find((p) => p.id === selected)}
            routing={settings.routing}
            initialNotice={savedNotice}
            onSaved={(s, id, notice) => {
              handleSaved(s);
              setSavedNotice(notice ?? null);
              setSelected(id);
            }}
          />
        </div>
      </section>
      <RoutingEditor
        settings={settings}
        profiles={profiles}
        onSaved={handleSaved}
      />
    </div>
  );
}
const presets = PROVIDER_PRESETS.map((p) => ({
  name: p.name,
  url: p.baseUrl,
  protocol: p.protocol,
}))
function providerUsageLabels(routing: ModelRouting, providerId: string): string[] {
  const labels: string[] = [];
  if (routing.router?.providerId === providerId) labels.push(tr("model.usageRouter"));
  if (routing.worker?.providerId === providerId) labels.push(tr("model.usageWorker"));
  for (const [profile, selection] of Object.entries(routing.profiles)) {
    if (selection.providerId === providerId) labels.push(profile);
  }
  return labels;
}
function providerSelections(routing: ModelRouting, providerId: string) {
  return [routing.router, routing.worker, ...Object.values(routing.profiles)].filter(
    (selection): selection is ModelSelection =>
      !!selection && selection.providerId === providerId,
  );
}
function usagesFor(
  routing: ModelRouting,
  providerId: string,
  model: string,
): string[] {
  const labels: string[] = [];
  if (routing.router?.providerId === providerId && routing.router.model === model)
    labels.push(tr("model.usageRouter"));
  if (routing.worker?.providerId === providerId && routing.worker.model === model)
    labels.push(tr("model.usageWorker"));
  for (const [profile, selection] of Object.entries(routing.profiles)) {
    if (selection.providerId === providerId && selection.model === model)
      labels.push(profile);
  }
  return labels;
}
function ProviderEditor({
  provider,
  routing,
  initialNotice,
  onSaved,
}: {
  provider?: ProviderConfig;
  routing: ModelRouting;
  initialNotice?: string | null;
  onSaved: (s: RuntimeSettings, id: string, notice?: string) => void;
}) {
  useLocale();
  const [editing, setEditing] = useState(!provider);
  const [draft, setDraft] = useState(() => ({
    id: provider?.id ?? `provider-${Date.now().toString(36)}`,
    name: provider?.name ?? "",
    protocol: provider?.protocol ?? "openai-compatible",
    baseUrl: provider?.baseUrl ?? "",
    apiKey: "",
    models: provider?.models ?? [],
    maxTokens: provider?.maxTokens ?? 8192,
  }));
  const [pendingModel, setPendingModel] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [savedId, setSavedId] = useState(provider?.id ?? "");
  const [testModel, setTestModel] = useState(provider?.models[0] ?? "");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<{
    text: string;
    error?: boolean;
  } | null>(initialNotice ? { text: initialNotice } : null);
  const missingRoutes = provider
    ? [
        ...new Set(
          providerSelections(routing, provider.id).map((selection) => selection.model),
        ),
      ].filter((model) => !draft.models.includes(model))
    : [];
  function attachModel() {
    const incoming = pendingModel
      .split(/[\n,]/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (!incoming.length) return;
    const novel = incoming.filter((model) => !draft.models.includes(model));
    if (!novel.length) {
      setNotice({ text: tr("model.alreadyAttached"), error: true });
      return;
    }
    setDraft((current) => ({
      ...current,
      models: [...current.models, ...novel],
    }));
    setPendingModel("");
    setNotice(null);
  }
  const patch = (key: string, value: string | number) =>
    setDraft((d) => ({ ...d, [key]: value }));
  async function action(kind: string, e?: FormEvent) {
    e?.preventDefault();
    setBusy(kind);
    setNotice(null);
    try {
      if (kind === "save") {
        if (!/^[A-Za-z0-9_-]{1,60}$/.test(draft.id)) {
          setNotice({ text: tr("model.idInvalid"), error: true });
          return;
        }
        let s = await api.saveProvider({
          ...draft,
          protocol: draft.protocol as ProviderConfig["protocol"],
          models: draft.models,
        });
        // First-time setup: a saved provider with models fills the empty
        // routing slots so the system becomes usable without a second step.
        const firstModel = draft.models[0];
        const needsRouter = !s.routing.router?.model;
        const needsWorker = !s.routing.worker?.model;
        let routed = false;
        if (firstModel && (needsRouter || needsWorker)) {
          s = await api.saveRouting({
            ...s.routing,
            router: needsRouter
              ? { providerId: draft.id, model: firstModel }
              : s.routing.router,
            worker: needsWorker
              ? { providerId: draft.id, model: firstModel }
              : s.routing.worker,
          });
          routed = true;
        }
        setDraft((d) => ({ ...d, apiKey: "" }));
        setSavedId(draft.id);
        const savedText = routed
          ? `${tr("model.saved")} ${tr("model.routingAutoFilled")}`
          : tr("model.saved");
        onSaved(s, draft.id, savedText);
        setNotice({ text: savedText });
        setEditing(false);
      }
      if (kind === "models") {
        const r = await api.probeProvider({
          protocol: draft.protocol,
          baseUrl: draft.baseUrl,
          apiKey: draft.apiKey,
          providerId: provider?.id ?? "",
          action: "models",
        });
        setDraft((d) => ({
          ...d,
          models: [...new Set([...d.models, ...r.models])],
        }));
        if (!testModel) setTestModel(r.models[0] ?? "");
        setNotice({
          text: tr("model.modelsFound", {
            v0: r.models.length,
          }),
        });
      }
      if (kind === "test") {
        const r = await api.probeProvider({
          protocol: editing ? draft.protocol : provider!.protocol,
          baseUrl: editing ? draft.baseUrl : provider!.baseUrl,
          apiKey: editing ? draft.apiKey : "",
          providerId: provider?.id ?? "",
          model: testModel,
          action: "test",
        });
        setNotice({
          text: tr("model.testOk", {
            v0: r.model,
            v1: r.latencyMs,
          }),
        });
      }
      if (kind === "delete") {
        const s = await api.deleteProvider(savedId);
        setConfirmDelete(false);
        onSaved(s, s.providers[0]?.id ?? "new");
      }
    } catch (e) {
      if (kind === "delete") setConfirmDelete(false);
      setNotice({
        text: e instanceof Error ? e.message : String(e),
        error: true,
      });
    } finally {
      setBusy("");
    }
  }

  const testRow = (
    <div className="provider-test">
      <input
        aria-label={tr("model.testModelId")}
        placeholder={tr("model.testPlaceholder")}
        list={provider ? `test-models-${provider.id}` : undefined}
        value={testModel}
        onChange={(e) => setTestModel(e.target.value)}
      />
      {provider && (
        <datalist id={`test-models-${provider.id}`}>
          {(editing ? draft.models : provider.models).map((m) => (
            <option value={m} key={m} />
          ))}
        </datalist>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={
          !!busy ||
          !(editing ? draft.baseUrl.trim() : provider?.baseUrl) ||
          !testModel.trim()
        }
        onClick={() => void action("test")}
      >
        <LightningIcon />
        {busy === "test" ? tr("model.testing") : tr("model.test")}
      </Button>
    </div>
  );

  if (provider && !editing) {
    // Saved providers start read-only: inspect first, edit deliberately.
    let host = provider.baseUrl;
    try {
      host = new URL(provider.baseUrl).host;
    } catch {
      /* keep the raw value */
    }
    return (
      <div className="provider-editor provider-view">
        <div className="form-heading">
          <div className="provider-view-title">
            <h3>{provider.name}</h3>
            <span className="provider-view-sub">
              {host}
              {" · "}
              {provider.protocol === "anthropic" ? "Anthropic Messages" : "OpenAI Compatible"}
              {" · "}
              {provider.apiKeyConfigured ? tr("model.keyConfigured") : tr("model.noKey")}
            </span>
          </div>
          <span className="provider-view-actions">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setNotice(null);
                setEditing(true);
              }}
            >
              {tr("model.edit")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="danger-button"
              disabled={!!busy}
              onClick={() => setConfirmDelete(true)}
              aria-label={tr("model.delete")}
            >
              <TrashIcon />
            </Button>
          </span>
        </div>
        <dl className="provider-facts">
          <div>
            <dt>Provider ID</dt>
            <dd>
              <code>{provider.id}</code>
            </dd>
          </div>
          <div>
            <dt>{tr("model.protocol")}</dt>
            <dd>
              {provider.protocol === "anthropic"
                ? "Anthropic Messages"
                : "OpenAI Compatible"}
            </dd>
          </div>
          <div>
            <dt>Base URL</dt>
            <dd title={provider.baseUrl}>
              <code>{host}</code>
            </dd>
          </div>
          <div>
            <dt>API Key</dt>
            <dd>
              {provider.apiKeyConfigured ? (
                <span className="key-status">
                  <KeyIcon size={12} />
                  {tr("model.keyConfigured")}
                </span>
              ) : (
                <span className="provider-key-missing">{tr("model.noKey")}</span>
              )}
            </dd>
          </div>
          <div>
            <dt>{tr("model.maxTokens")}</dt>
            <dd>{provider.maxTokens}</dd>
          </div>
        </dl>
        <div className="attached-models-field">
          <span className="provider-section-label">
            {tr("model.modelList")} · {provider.models.length}
          </span>
          {provider.models.length === 0 ? (
            <p className="muted">{tr("model.emptyAttached")}</p>
          ) : (
            <ul className="attached-models">
              {provider.models.map((model) => (
                <li key={model}>
                  <code>{model}</code>
                  {usagesFor(routing, provider.id, model).map((label) => (
                    <span className="model-usage" key={label}>
                      {label}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="provider-test-block">
          <span className="provider-section-label">{tr("model.testSection")}</span>
          {testRow}
          <small className="muted">{tr("model.testNote")}</small>
        </div>
        {notice && (
          <div
            className={notice.error ? "error-banner" : "save-notice"}
            role={notice.error ? "alert" : "status"}
          >
            {!notice.error && <CheckCircleIcon size={15} />} {notice.text}
          </div>
        )}
        <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{tr("model.deleteTitle")}</DialogTitle>
              <DialogDescription>
                {tr("model.deleteBody", { v0: provider.name || provider.id })}
              </DialogDescription>
            </DialogHeader>
            <div className="dialog-actions">
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmDelete(false)}
              >
                {tr("shell.cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={!!busy}
                onClick={() => void action("delete")}
              >
                {tr("model.delete")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  return (
    <form
      className="provider-editor settings-form"
      onSubmit={(e) => void action("save", e)}
    >
      <div className="form-heading">
        <h3>{provider ? tr("model.editProvider") : tr("model.newProvider")}</h3>
        {provider && (
          <span className="key-status">
            <KeyIcon size={12} />
            {provider.apiKeyConfigured ? tr("model.keyConfigured") : tr("model.noKey")}
          </span>
        )}
      </div>
      {!provider && (
        <label>
          {tr("model.quickSetup")}{" "}
          <select
            aria-label={tr("model.preset")}
            defaultValue="0"
            onChange={(e) => {
              const p = presets[Number(e.target.value)]!;
              setDraft((d) => ({
                ...d,
                name: p.name,
                baseUrl: p.url,
                protocol: p.protocol,
              }));
            }}
          >
            {presets.map((p, i) => (
              <option key={p.name} value={i}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="form-columns">
        <label>
          {tr("model.name")}{" "}
          <input
            aria-label={tr("model.providerName")}
            value={draft.name}
            onChange={(e) => patch("name", e.target.value)}
            required
            placeholder={tr("model.namePlaceholder")}
          />
        </label>
        <label>
          Provider ID
          <input
            aria-label="Provider ID"
            value={draft.id}
            onChange={(e) => patch("id", e.target.value)}
            required
            readOnly={!!provider}
          />
        </label>
      </div>
      <div className="form-columns">
        <label>
          {tr("model.protocol")}{" "}
          <select
            aria-label={tr("model.protocolAria")}
            value={draft.protocol}
            onChange={(e) => patch("protocol", e.target.value)}
          >
            <option value="openai-compatible">OpenAI Compatible</option>
            <option value="anthropic">Anthropic Messages</option>
          </select>
        </label>
        <label>
          {tr("model.maxTokens")}{" "}
          <input
            aria-label={tr("model.maxTokens")}
            type="number"
            min="64"
            max="262144"
            value={draft.maxTokens}
            onChange={(e) => patch("maxTokens", Number(e.target.value))}
            required
          />
        </label>
      </div>
      <label>
        Base URL
        <input
          type="url"
          aria-label="Provider Base URL"
          value={draft.baseUrl}
          onChange={(e) => patch("baseUrl", e.target.value)}
          required
          placeholder="https://api.example.com/v1"
        />
        <small>
          {tr("model.baseUrlHelp")}
        </small>
      </label>
      <label>
        API Key
        <input
          type="password"
          aria-label="Provider API Key"
          value={draft.apiKey}
          onChange={(e) => patch("apiKey", e.target.value)}
          autoComplete="new-password"
          placeholder={
            provider?.apiKeyConfigured
              ? tr("model.apiKeyKeep")
              : tr("model.apiKeyPlaceholder")
          }
          title={
            provider?.apiKeyConfigured
              ? tr("model.apiKeyKeep")
              : tr("model.apiKeyPlaceholder")
          }
        />
      </label>
      <div className="attached-models-field">
        <span>{tr("model.modelList")}</span>
        {draft.models.length === 0 ? (
          <p className="muted">{tr("model.emptyAttached")}</p>
        ) : (
          <ul className="attached-models" aria-label={tr("model.modelList")}>
            {draft.models.map((model) => (
              <li key={model}>
                <code>{model}</code>
                {provider &&
                  usagesFor(routing, provider.id, model).map((label) => (
                    <span className="model-usage" key={label}>
                      {label}
                    </span>
                  ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={tr("model.removeModel", { v0: model })}
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      models: current.models.filter((item) => item !== model),
                    }))
                  }
                >
                  <XIcon />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {missingRoutes.length > 0 && (
          <small>
            {tr("model.stillRouted", { v0: missingRoutes.join(", ") })}
          </small>
        )}
        <div className="attach-row">
          <input
            aria-label={tr("model.attachPlaceholder")}
            placeholder={tr("model.attachPlaceholder")}
            value={pendingModel}
            onChange={(e) => setPendingModel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                attachModel();
              }
            }}
          />
          <Button type="button" variant="outline" onClick={attachModel}>
            <PlusIcon />
            {tr("model.attach")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!!busy || !draft.baseUrl.trim()}
            title={tr("model.probeHint")}
            onClick={() => void action("models")}
          >
            <ArrowClockwiseIcon className={busy === "models" ? "spin" : ""} />
            {tr("model.loadModels")}{" "}
          </Button>
        </div>
      </div>
      {testRow}
      <small className="muted">
        {tr("model.testNote")}{" "}
      </small>
      {notice && (
        <div
          className={notice.error ? "error-banner" : "save-notice"}
          role={notice.error ? "alert" : "status"}
        >
          {!notice.error && <CheckCircleIcon size={15} />} {notice.text}
        </div>
      )}
      <div className="form-action-row provider-save-row">
        {provider && (
          <Button
            type="button"
            variant="outline"
            disabled={!!busy}
            onClick={() => {
              setDraft((d) => ({
                ...d,
                name: provider.name,
                protocol: provider.protocol,
                baseUrl: provider.baseUrl,
                apiKey: "",
                models: provider.models,
                maxTokens: provider.maxTokens,
              }));
              setNotice(null);
              setEditing(false);
            }}
          >
            {tr("shell.cancel")}
          </Button>
        )}
        <Button type="submit" disabled={!!busy}>
          <FloppyDiskIcon />
          {busy === "save" ? tr("common.saving") : tr("model.save")}
        </Button>
      </div>
    </form>
  );
}
function ModelPicker({
  label,
  value,
  providers,
  onChange,
  optional = false,
  inheritFrom = null,
}: {
  label: string;
  value: ModelSelection | null;
  providers: ProviderConfig[];
  onChange: (v: ModelSelection | null) => void;
  optional?: boolean;
  /** The default this slot falls back to when left unset. */
  inheritFrom?: ModelSelection | null;
}) {
  useLocale();
  const listId = `models-${label.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  const provider = providers.find((p) => p.id === value?.providerId);
  const effective = value ?? inheritFrom;
  const brokenProvider = !!value && !provider;
  const brokenModel =
    !!value && !!provider && value.model !== "" && !provider.models.includes(value.model);
  return (
    <div className="model-picker">
      <div className="model-picker-role">
        <strong>{tr(label)}</strong>
        {effective?.model ? (
          <small className="model-picker-effective">
            {value ? "" : `${tr("model.inheritsAs")} `}
            {effective.providerId}/{effective.model}
          </small>
        ) : (
          <small className="model-picker-effective broken">
            {tr("model.unresolved")}
          </small>
        )}
      </div>
      <label>
        {tr("model.providerField")}
        <select
          aria-label={`${tr(label)} Provider`}
          value={value?.providerId ?? ""}
          onChange={(e) => {
            const p = providers.find((p) => p.id === e.target.value);
            onChange(p ? { providerId: p.id, model: p.models[0] ?? "" } : null);
          }}
        >
          <option value="">
            {optional ? tr("model.inheritWorker") : tr("model.selectProvider")}
          </option>
          {providers.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name} ({p.id})
            </option>
          ))}
          {brokenProvider && (
            <option value={value!.providerId}>{value!.providerId}</option>
          )}
        </select>
      </label>
      <label>
        {tr("model.modelId")}{" "}
        <input
          aria-label={tr("model.modelOf", { v0: label })}
          list={listId}
          value={value?.model ?? ""}
          disabled={!value}
          onChange={(e) =>
            value && onChange({ ...value, model: e.target.value })
          }
          placeholder={tr("model.modelPlaceholder")}
        />
        <datalist id={listId}>
          {provider?.models.map((m) => (
            <option value={m} key={m} />
          ))}
        </datalist>
      </label>
      {(brokenProvider || brokenModel) && (
        <small className="model-picker-warning" role="alert">
          {brokenProvider
            ? tr("model.warnMissingProvider", { v0: value!.providerId })
            : tr("model.warnMissingModel", { v0: value!.model, v1: value!.providerId })}
        </small>
      )}
    </div>
  );
}
function RoutingEditor({ settings, profiles, onSaved }: Props) {
  useLocale();
  const configured = !!settings.routing.router?.model && !!settings.routing.worker?.model;
  const [editing, setEditing] = useState(!configured);
  const [routing, setRouting] = useState<ModelRouting>(settings.routing);
  // Sync from props during render (React-endorsed alternative to effects):
  // a provider save/delete upstream replaces the routing object.
  const [prevRouting, setPrevRouting] = useState(settings.routing);
  if (prevRouting !== settings.routing) {
    setPrevRouting(settings.routing);
    setRouting(settings.routing);
    if (!configured) setEditing(true);
  }
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  if (!editing) {
    // Saved routing starts read-only: inspect the resolution first.
    const rows: { label: string; selection: ModelSelection | null; inherited: boolean }[] = [
      { label: "Router", selection: settings.routing.router, inherited: false },
      { label: tr("model.defaultWorker"), selection: settings.routing.worker, inherited: false },
      ...profiles.map((profile) => ({
        label: profile,
        selection: settings.routing.profiles[profile] ?? settings.routing.worker,
        inherited: !settings.routing.profiles[profile],
      })),
    ];
    return (
      <section className="panel settings-panel model-routing">
        <div className="section-title">
          <div>
            <h2>
              <CpuIcon />
              {tr("model.routing")}{" "}
            </h2>
            <span>{tr("model.routingNote")}</span>
          </div>
          <Button
            variant="outline"
            onClick={() => {
              setNotice("");
              setError("");
              setEditing(true);
            }}
          >
            {tr("model.edit")}
          </Button>
        </div>
        <dl className="routing-facts">
          {rows.map((row) => {
            const broken =
              row.selection != null &&
              !settings.providers.some(
                (p) =>
                  p.id === row.selection!.providerId &&
                  p.models.includes(row.selection!.model),
              );
            return (
              <div key={row.label}>
                <dt>{tr(row.label)}</dt>
                <dd>
                  {row.selection?.model ? (
                    <>
                      <code>
                        {row.selection.providerId}/{row.selection.model}
                      </code>
                      {row.inherited && (
                        <span className="routing-inherited">
                          {tr("model.inheritedTag")}
                        </span>
                      )}
                      {broken && (
                        <span className="routing-broken">
                          {tr("model.brokenTag")}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="routing-broken">{tr("model.unresolved")}</span>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
        {notice && (
          <div className="save-notice" role="status">
            {notice}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="panel settings-panel model-routing">
      <h2>
        <CpuIcon />
        {tr("model.routing")}{" "}
      </h2>
      <p className="muted">
        {tr("model.routingNote")}{" "}
      </p>
      <form
        className="settings-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            const s = await api.saveRouting(routing);
            onSaved(s);
            setNotice(tr("model.routingSaved"));
            setEditing(false);
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <ModelPicker
          label="Router"
          providers={settings.providers}
          value={routing.router}
          onChange={(v) => setRouting((r) => ({ ...r, router: v }))}
        />
        <ModelPicker
          label={tr("model.defaultWorker")}
          providers={settings.providers}
          value={routing.worker}
          onChange={(v) => setRouting((r) => ({ ...r, worker: v }))}
        />
        {profiles.map((profile) => (
          <ModelPicker
            key={profile}
            label={profile}
            optional
            inheritFrom={routing.worker}
            providers={settings.providers}
            value={routing.profiles[profile] ?? null}
            onChange={(v) =>
              setRouting((r) => {
                const profiles = { ...r.profiles };
                if (v) profiles[profile] = v;
                else delete profiles[profile];
                return { ...r, profiles };
              })
            }
          />
        ))}
        {error && (
          <div role="alert" className="error-banner">
            {error}
          </div>
        )}
        <div className="form-action-row provider-save-row">
          {configured && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setRouting(settings.routing);
                setError("");
                setEditing(false);
              }}
            >
              {tr("shell.cancel")}
            </Button>
          )}
          <Button
            disabled={busy || !routing.router?.model || !routing.worker?.model}
            type="submit"
          >
            <FloppyDiskIcon />
            {tr("model.routingSave")}{" "}
          </Button>
        </div>
      </form>
    </section>
  );
}
