/**
 * The `todos_create` tool.
 *
 * It proposes a new todo for the user's list.
 *
 * The app keeps its todos in React memory — there is no database and no
 * backend that could store one — so this tool cannot add a todo itself. What
 * it does is describe the todo it would add, and the browser applies it once
 * the user confirms. The result carries the *intent*; the user decides.
 *
 * That is also why this tool is always-on: adding a todo is the most common
 * thing a person asks a todo app to do, and a request that has to search for
 * the tool first would waste a round trip on the app's main action.
 */

import type { ToolDefinition } from "../types";
// The intent is the wire contract between the server and the browser, so it
// is declared once, in `components/aiReply.ts`, and only *typed* here. A type
// import is erased at build time, so nothing of it reaches the browser.
import type { TodoIntent } from "@/components/aiReply";

/** The name the model uses to call the tool. */
export const TODOS_CREATE_TOOL = "todos_create";

/** The arguments the model passes to the tool. */
export type CreateTodoArgs = {
  /** The text of the todo. */
  text?: unknown;
  /** A note about when it is due, in the user's own words. */
  due?: unknown;
  /** A note about where it belongs, in the user's own words. */
  category?: unknown;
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
export const createTodoTool: ToolDefinition<CreateTodoArgs> = {
  name: TODOS_CREATE_TOOL,
  title: "Create a todo",
  summary: "Add a new todo to the user's list",
  description:
    "Propose a new todo for the user's list. Use it when the user asks to add, create or " +
    "remember something to do. The todo is not added straight away: the user is shown the " +
    "proposal and confirms it, so write the `text` as the todo should appear in the list — " +
    "short and in the imperative, the way a person writes a todo for themselves. " +
    "Use the `due` argument for anything the user said about timing, in their own words " +
    "(\"tomorrow\", \"on friday\", \"next week\"). Do not invent a due date the user did not " +
    "mention, and do not call this tool to change a todo that already exists.",
  domain: "todos",
  tags: ["add", "create", "new", "todo", "todos", "task", "reminder", "remember"],
  alwaysOn: true,
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      text: {
        type: "string",
        description:
          "The text of the new todo, as it should appear in the list.",
      },
      due: {
        type: "string",
        description:
          "When the todo is due, in the user's own words: \"tomorrow\", \"friday\", \"next week\".",
      },
      category: {
        type: "string",
        description:
          "The category the todo belongs to, when the user named one: \"work\", \"shopping\".",
      },
    },
    required: ["text"],
  },
  handler: (args): TodoIntent => {
    const text = readString(args.text) ?? "";

    const intent: TodoIntent = {
      intent: "create",
      text,
      done: false,
    };

    const due = readString(args.due);
    if (due) intent.due = due;

    const category = readString(args.category);
    if (category) intent.category = category;

    return intent;
  },
};
