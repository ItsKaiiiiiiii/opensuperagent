import type { AppConfig } from "../config.js";
import type { Task, WorkerDefinitionSpec } from "../types.js";

export const ROUTER_SYSTEM_PROMPT = `You are the OpenSuperAgent Router.

You receive new user requests and messages that could not be routed deterministically.
You do NOT execute commands or edit files.

Available tools:
- list_tasks / read_task / read_trigger — inspect state
- start_task({ triggerIds, definition, objective }) — create a Task with a Worker definition snapshot
- send_to_task({ taskId, triggerIds, steer? }) — forward inputs to an existing open Task
- stop_task({ taskId }) — cancel a Task
- reply({ triggerId, content }) — reply to the conversation of an input

Every input in this turn must be handled (dispatched or replied). Choose the most specific active Worker definition matching the goal: frontend for UI, backend for services, qa for verification, review for change reviews, docs for documentation, data for datasets, and ops for runtime diagnosis. Use research for evidence gathering, triage for essential clarification, and coding as the general implementation fallback. Preserve explicit user selection of an available Worker.
`;

export function buildRouterSystemPrompt(
  config: AppConfig,
  definitions: WorkerDefinitionSpec[],
  instructions = config.router.instructions,
): string {
  const defs = definitions.map((d) => `- ${d.id}: ${d.description}`).join("\n");
  const org = instructions?.trim()
    ? `\n\nOrganization rules:\n${instructions.trim()}`
    : "";
  return `${ROUTER_SYSTEM_PROMPT}\n\nActive Worker definitions:\n${defs || "(none)"}${org}`;
}

export function formatRouterBatch(input: {
  openTasks: Task[];
  items: {
    triggerId: string;
    source: string;
    actorId: string | null;
    threadId?: string | null;
    preview: string;
  }[];
  /** Recent console conversation turns, oldest first — gives follow-ups context. */
  conversation?: { role: "user" | "assistant"; text: string }[];
}): string {
  const convo = input.conversation?.length
    ? `\n\n## Recent conversation (oldest first)\n${input.conversation
        .map(
          (turn) =>
            `- ${turn.role === "user" ? "user" : "router"}: ${JSON.stringify(turn.text.slice(0, 300))}`,
        )
        .join("\n")}`
    : "";
  const tasks =
    input.openTasks.length === 0
      ? "(no open tasks)"
      : input.openTasks
          .map(
            (t) =>
              `- ${t.id} [${t.status}] def=${t.definition.id} objective=${JSON.stringify(t.objective)}`,
          )
          .join("\n");

  const msgs = input.items
    .map(
      (i) =>
        `- trigger=${i.triggerId} source=${i.source} thread=${i.threadId ?? "-"} actor=${i.actorId ?? "-"} preview=${JSON.stringify(i.preview)}`,
    )
    .join("\n");

  return `## Open tasks\n${tasks}\n\n## New inputs\n${msgs}${convo}`;
}
