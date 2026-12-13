/**
 * The `todos_complete` tool.
 *
 * It proposes marking a todo as done.
 *
 * Like `todos_create`, it cannot change the user's list — the app keeps its
 * todos in React memory, with no database behind it. It describes the change
 * and the browser applies it once the user confirms.
 *
 * Unlike `todos_create`, this tool is *discoverable* rather than always-on.
 * Marking a todo done is a less common request than adding one, so it should
 * not cost every request a schema it will never use. The model finds it with
 * `search_tools` when it needs it.
 */

import type { ToolDefinition } from "../types";
import type { TodoIntent } from "@/components/aiReply";

/** The name the model uses to call the tool. */
export const TODOS_COMPLETE_TOOL = "todos_complete";

/** The arguments the model passes to the tool. */
export type CompleteTodoArgs = {
  /** The text of the todo to complete. */
  text?: unknown;
  /** The id of the todo to complete, when the model knows it. */
  id?: unknown;
  /** Whether the todo should end up done or not done. */
  done?: unknown;
};

/**
 * Reads a string argument, trimming it and dropping anything empty.
 */
function readString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * The tool as the registry holds it.
 */
export const completeTodoTool: ToolDefinition<CompleteTodoArgs> = {
  name: TODOS_COMPLETE_TOOL,
  title: "Complete a todo",
  summary: "Mark a todo on the list as done, or as not done",
  description:
    "Propose marking a todo on the user's list as done. Use it when the user asks to complete, " +
    "tick off, finish or check off a todo — or to undo that and mark it as still open. " +
    "The change is not applied straight away: the user is shown the proposal and confirms it. " +
    "Pass the `id` of the todo when you have one — the `search_todos` tool returns them — " +
    "because the id picks the exact todo even when two of them read alike. " +
    "Otherwise pass the `text`, which must match the todo in the user's list as closely as " +
    "you can. Use the `search_todos` tool first when you are not sure what the todo is called, " +
    "so the proposal names a todo that really exists.",
  domain: "todos",
  tags: ["complete", "done", "finish", "tick", "check", "off", "todo", "todos", "task"],
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      text: {
        type: "string",
        description:
          "The text of the todo to complete, as it appears in the user's list.",
      },
      id: {
        type: "string",
        description:
          "The id of the todo, when the tool result of a search gave you one.",
      },
      done: {
        type: "boolean",
        description:
          "Whether the todo should end up done. Defaults to true.",
      },
    },
    required: ["text"],
  },
  handler: (args): TodoIntent => {
    const text = readString(args.text) ?? "";

    // The tool completes a todo by default, and un-completes it only when the
    // model says so.
    const done = args.done === undefined ? true : args.done === true;

    // The id travels with the intent when the model gave one. The browser
    // matches on it first, so a proposal never lands on the wrong todo when
    // two of them read alike.
    const id = readString(args.id);

    return { intent: "complete", text, done, ...(id ? { id } : {}) };
  },
};
