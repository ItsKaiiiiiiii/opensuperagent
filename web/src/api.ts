import { t as tr } from "./i18n";
export type TaskStatus =
  | "pending"
  | "active"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";
export interface WorkerDefinition {
  id: string;
  description: string;
  systemPrompt: string;
  model: string;
  tools: string[];
  cli?: { allowShell: boolean };
  skills: string[];
  modelSelection?: { providerId: string; model: string };
}
export interface Task {
  id: string;
  objective: string;
  definition: WorkerDefinition;
  originTriggerId: string;
  workspacePath: string;
  branch: string | null;
  status: TaskStatus;
  result: {
    outcome: string;
    notice: string;
    summary: string;
    artifacts?: string[];
  } | null;
  createdAt: string;
  updatedAt: string;
  source: string;
  runCount: number;
}
export interface JournalEvent {
  id: string;
  scope: string;
  kind: string;
  summary: string;
  payload: unknown;
  createdAt: string;
}
/** Channel platforms managed as multi-instance bots. */
export type MultiChannelType = "discord" | "telegram" | "dingtalk" | "dingtalk-dws";
export type ChannelInstanceInfo = {
  id: string;
  type: MultiChannelType;
  name: string;
  enabled: boolean;
  config: Record<string, unknown>;
  tokenConfigured?: boolean;
  clientSecretConfigured?: boolean;
  createdAt: string;
};

export type ChannelLiveStatus = {
  type: string;
  name: string;
  enabled: boolean;
  state: "disabled" | "connected" | "failed" | "idle";
  lastError: string | null;
  lastEventAt: string | null;
  receivedEvents: number;
  ignoredEvents: number;
};

export type ChatEntry = {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  status: string;
  tasks: { id: string; status: string; definition: string; objective: string }[];
};

export interface Skill {
  name: string;
  description: string;
  updatedAt: string;
}
export interface SkillDetail extends Skill {
  files: {
    path: string;
    content: string;
    truncated: boolean;
  }[];
}
export interface Source {
  id: string;
  configured: boolean;
  transport: string;
  receiveMode?: "websocket" | "webhook" | "polling";
  poll?: { lastSuccess: string | null; error: string | null };
  connectionState?: string;
  implemented?: boolean;
  count: number;
  lastAt: string | null;
}
export interface Run {
  id: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  inputs: {
    id: string;
    source: string;
    preview: string;
    steer: number;
    threadId?: string | null;
    createdAt?: string;
  }[];
  actions: {
    tool: string;
    toolCallId: string;
    result: unknown;
    createdAt: string;
  }[];
}
export interface RouterTrace extends Omit<Run, "actions"> {
  model?: { provider: string; model: string } | null;
  actions: (Run["actions"][number] & { args: Record<string, unknown> | null; replyText: string | null })[];
  journal: JournalEvent[];
}
export interface Overview {
  tasks: Task[];
  definitions: WorkerDefinition[];
  skills: Skill[];
  sources: Source[];
  router: {
    model: string;
    instructions: string;
    runs: Run[];
    queued: number;
    active: boolean;
    journal: JournalEvent[];
  };
  events: JournalEvent[];
  agent: string;
  generatedAt: string;
  stats: {
    total: number;
    active: number;
    open: number;
    completed: number;
    capacity: number;
    runs: number;
    messages: number;
  };
}
export interface InboundMessage {
  id: string;
  source: string;
  preview: string;
  status: string;
  threadId: string | null;
  actorId: string | null;
  externalId: string;
  createdAt: string;
  routes: {
    target: string;
    status: string;
    runId: string | null;
  }[];
}
export interface TaskFlow {
  task: Task;
  origin: InboundMessage | null;
  runs: Run[];
  routerRuns: Run[];
  journal: JournalEvent[];
  subscriptions: {
    threadId: string;
  }[];
  operations: {
    id: string;
    cmd: string;
    status: string;
    exitCode: number | null;
  }[];
  deliveries: {
    id: string;
    channel: string;
    target: string;
    content: string;
    status: string;
    createdAt: string;
  }[];
}
export interface SystemInfo {
  version?: string;
  repository?: string;
  dataRoot: string;
  listen: string;
  maxActiveTasks: number;
  activeTasks: number;
  openTasks: number;
  unknownOps: number;
  pendingDeliveries: number;
  definitions: number;
  skills: number;
  agent: string;
}
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export function getToken() {
  return localStorage.getItem("osa-token") ?? "";
}
export function setToken(token: string) {
  if (token) localStorage.setItem("osa-token", token);
  else localStorage.removeItem("osa-token");
}
async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new ApiError(
      res.status,
      body.error ||
        (res.status === 401
          ? tr("api.tokenRequired")
          : tr("api.requestFailed", { v0: res.status })),
    );
  }
  return res.json() as Promise<T>;
}
export interface ProviderConfig {
  id: string;
  name: string;
  protocol: "openai-compatible" | "anthropic";
  baseUrl: string;
  models: string[];
  maxTokens: number;
  apiKeyConfigured: boolean;
}
export interface ModelSelection {
  providerId: string;
  model: string;
}
export interface ModelRouting {
  router: ModelSelection | null;
  worker: ModelSelection | null;
  profiles: Record<string, ModelSelection>;
}
export interface RuntimeSettings {
  revision: number;
  providers: ProviderConfig[];
  routing: ModelRouting;
  adapters: Record<
    "github" | "feishu" | "webhook" | "discord" | "telegram",
    Record<string, string | boolean | string[]>
  >;
}
export interface FeishuConnectionStatus {
  mode: "websocket" | "webhook";
  enabled: boolean;
  state:
    | "disabled"
    | "webhook"
    | "idle"
    | "connecting"
    | "connected"
    | "reconnecting"
    | "failed";
  reconnectAttempts: number;
  lastConnectAt: string | null;
  lastError: string | null;
  lastEventAt: string | null;
  receivedEvents: number;
  ignoredEvents: number;
}
export interface SetupStatus {
  completed: boolean;
  skipped: string[];
  hasOwner: boolean;
  ready: boolean;
}
export const api = {
  setupStatus: () => req<SetupStatus>("/api/setup/status"),
  setupAccount: (account: { username: string; password: string }) =>
    req<{ token: string; expiresAt: string }>("/api/setup/account", {
      method: "POST",
      body: JSON.stringify(account),
    }),
  setupSkip: (step: string) =>
    req<{ completed: boolean; skipped: string[] }>("/api/setup/skip", {
      method: "POST",
      body: JSON.stringify({ step }),
    }),
  setupComplete: () =>
    req<{ completed: boolean }>("/api/setup/complete", {
      method: "POST",
      body: "{}",
    }),
  login: (credentials: { username: string; password: string }) =>
    req<{ token: string; expiresAt: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(credentials),
    }),
  logout: () => req<{ ok: boolean }>("/api/auth/logout", { method: "POST", body: "{}" }),
  authMe: () => req<{ owner: { username: string; createdAt: string } | null }>("/api/auth/me"),
  seedCatalog: () =>
    req<{
      definitions: { id: string; description: string; skills: string[] }[];
      skills: { name: string; description: string }[];
    }>("/api/seed/catalog"),
  importSeed: (selection: { definitions?: string[]; skills?: string[] }) =>
    req<{ definitions: string[]; skills: string[] }>("/api/seed/catalog", {
      method: "POST",
      body: JSON.stringify(selection),
    }),
  resolveDelivery: (id: string, status: "sent" | "failed") =>
    req(`/api/deliveries/${id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ status }),
    }),
  settings: () => req<RuntimeSettings>("/api/settings"),
  saveProvider: (
    provider: Omit<ProviderConfig, "apiKeyConfigured"> & {
      apiKey: string;
    },
  ) =>
    req<RuntimeSettings>("/api/settings/providers", {
      method: "PUT",
      body: JSON.stringify(provider),
    }),
  deleteProvider: (id: string) =>
    req<RuntimeSettings>(`/api/settings/providers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  saveRouting: (routing: ModelRouting) =>
    req<RuntimeSettings>("/api/settings/routing", {
      method: "PUT",
      body: JSON.stringify(routing),
    }),
  saveDefinition: (
    id: string,
    definition: Omit<WorkerDefinition, "id" | "modelSelection"> & {
      modelSelection?: { providerId: string; model: string } | null;
    },
  ) =>
    req<{ definitions: WorkerDefinition[] }>(
      `/api/definitions/${encodeURIComponent(id)}`,
      { method: "PUT", body: JSON.stringify(definition) },
    ),
  skillDetail: (name: string) =>
    req<SkillDetail>(`/api/skills/${encodeURIComponent(name)}`),
  saveSkill: (name: string, skill: { description: string; body: string }) =>
    req<{ skills: Skill[] }>(`/api/skills/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify(skill),
    }),
  deleteSkill: (name: string) =>
    req<{ skills: Skill[] }>(`/api/skills/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),
  deleteDefinition: (id: string) =>
    req<{ definitions: WorkerDefinition[] }>(
      `/api/definitions/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  probeProvider: (probe: {
    protocol: string;
    baseUrl: string;
    apiKey?: string;
    providerId?: string;
    model?: string;
    action: "models" | "test";
  }) =>
    req<{ models: string[] } & { ok?: boolean; latencyMs?: number; model?: string }>(
      "/api/settings/probe",
      { method: "POST", body: JSON.stringify(probe) },
    ),
  providerModels: (id: string) =>
    req<{
      models: string[];
    }>(`/api/settings/providers/${encodeURIComponent(id)}/models`, {
      method: "POST",
      body: "{}",
    }),
  testProvider: (id: string, model: string) =>
    req<{
      ok: boolean;
      latencyMs: number;
      model: string;
    }>(`/api/settings/providers/${encodeURIComponent(id)}/test`, {
      method: "POST",
      body: JSON.stringify({ model }),
    }),
  saveAdapter: (id: string, config: Record<string, unknown>) =>
    req<RuntimeSettings>(`/api/settings/adapters/${id}`, {
      method: "PUT",
      body: JSON.stringify(config),
    }),
  testAdapter: (id: string) =>
    req<{
      ok: boolean;
      latencyMs: number;
      chats?: {
        id: string;
        name: string;
      }[];
      hasMore?: boolean;
      warning?: string;
      detail?: string;
    }>(`/api/settings/adapters/${id}/test`, { method: "POST", body: "{}" }),
  overview: () => req<Overview>("/api/overview"),
  routerTrace: (id: string, signal?: AbortSignal) => req<RouterTrace>(`/api/router/runs/${encodeURIComponent(id)}`, { signal }),
  flow: (id: string) =>
    req<TaskFlow>(`/api/tasks/${encodeURIComponent(id)}/flow`),
  skill: (name: string) =>
    req<SkillDetail>(`/api/skills/${encodeURIComponent(name)}`),
  messages: (source = "", offset = 0) =>
    req<{
      total: number;
      messages: InboundMessage[];
    }>(`/api/messages?source=${encodeURIComponent(source)}&offset=${offset}`),
  feishuStatus: () =>
    req<FeishuConnectionStatus>("/api/settings/adapters/feishu/status"),
  channels: () =>
    req<{ channels: ChannelInstanceInfo[]; status: Record<string, ChannelLiveStatus> }>(
      "/api/channels",
    ),
  saveChannel: (
    id: string | null,
    input: {
      type: MultiChannelType;
      name: string;
      enabled: boolean;
      config: Record<string, unknown>;
    },
  ) =>
    req<ChannelInstanceInfo>(id ? `/api/channels/${id}` : "/api/channels", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(input),
    }),
  deleteChannel: (id: string) =>
    req<{ ok: boolean }>(`/api/channels/${id}`, { method: "DELETE" }),
  probeChannel: (
    type: MultiChannelType,
    creds: { token?: string; clientId?: string; clientSecret?: string },
  ) =>
    req<{ ok: boolean; detail: string; latencyMs: number }>("/api/channels/probe", {
      method: "POST",
      body: JSON.stringify({ type, ...creds }),
    }),
  testChannel: (id: string) =>
    req<{ ok: boolean; detail?: string; latencyMs: number }>(
      `/api/channels/${id}/test`,
      { method: "POST", body: "{}" },
    ),
  reconnectChannelInstance: (id: string) =>
    req<ChannelLiveStatus>(`/api/channels/${id}/reconnect`, {
      method: "POST",
      body: "{}",
    }),
  channelStatus: (id: "discord" | "telegram") =>
    req<{
      enabled: boolean;
      state: string;
      lastError: string | null;
      lastEventAt: string | null;
      receivedEvents: number;
      ignoredEvents: number;
    }>(`/api/settings/adapters/${id}/status`),
  reconnectChannel: (id: "discord" | "telegram") =>
    req<{ state: string }>(`/api/settings/adapters/${id}/reconnect`, {
      method: "POST",
      body: "{}",
    }),
  reconnectFeishu: () =>
    req<FeishuConnectionStatus>("/api/settings/adapters/feishu/reconnect", {
      method: "POST",
      body: "{}",
    }),
  consoleChat: (offset = 0) =>
    req<{ entries: ChatEntry[]; routerActive: boolean }>(
      `/api/console/chat?offset=${offset}`,
    ),
  createTask: (text: string) =>
    req("/api/tasks", { method: "POST", body: JSON.stringify({ text }) }),
  routerMessage: (text: string) =>
    req("/api/router/messages", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  message: (id: string, text: string, steer = false) =>
    req(`/api/tasks/${id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, steer }),
    }),
  stop: (id: string) =>
    req(`/api/tasks/${id}/stop`, { method: "POST", body: "{}" }),
  system: () => req<SystemInfo>("/api/system"),
};
// Polling also covers state changes without journal events and authenticated deployments.
export function subscribeEvents(
  onEvent: () => void,
  onState: (connected: boolean) => void,
): () => void {
  const token = getToken();
  const es = new EventSource(
    token ? `/api/events?token=${encodeURIComponent(token)}` : "/api/events",
  );
  es.addEventListener("ready", () => {
    onState(true);
    onEvent();
  });
  es.addEventListener("journal", onEvent);
  es.addEventListener("tasks", onEvent);
  es.onerror = () => onState(false);
  return () => es.close();
}
