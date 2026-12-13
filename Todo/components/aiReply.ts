

export type ToolTodo = {
  id: string;
  text: string;
  done: boolean;
  /** ISO timestamp, when the todo carries one. The tool filters on it. */
  createdAt?: string;
};


export type AiToolCall = {
  name: string;
  /** The arguments the model sent, as a JSON string. */
  arguments: string;
  /** The result of the call, as a JSON string. */
  result: string;
};


export function stripMarkdown(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1");
}

/**
 * The sentinel the search mode uses when nothing matched.
 */
export const NO_MATCH = "NO_MATCH";


export function readSearchMatches(text: string): string[] {
  const stripped = stripMarkdown(text);

  if (stripped.trim().toUpperCase() === NO_MATCH) return [];

  return stripped
    .split("\n")
    .map((line) => line.replace(/^[\s\-*•–—]+/, "").trim())
    .filter((line) => line.length > 0);
}




export function normalizeTodoText(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?;:,\s]+$/, "")
    .toLowerCase();
}




export function matchSearchPicks(picks: string[], todos: string[]): string[] {
  const picked = new Set(picks.map(normalizeTodoText));

  return todos.filter((todo) => picked.has(normalizeTodoText(todo)));
}



export function applyCompletion<T extends { id: string; text: string; done: boolean }>(
  todos: T[],
  intent: TodoIntent,
): T[] {
  const wanted = normalizeTodoText(intent.text);
  let matchedByText = false;

  return todos.map((todo) => {
    const matches = intent.id
      ? todo.id === intent.id
      : !matchedByText && normalizeTodoText(todo.text) === wanted;

    if (!matches) return todo;

    // The list is already in the state the AI asked for, so nothing changes.
    // The one-match slot is *not* spent here: the todo still matches, it
    // just does not need changing. Spending it would leave a second todo
    // that did need changing untouched, and the user's confirmed proposal
    // would silently do nothing.
    if (todo.done === intent.done) return todo;

    if (!intent.id) matchedByText = true;

    return { ...todo, done: intent.done };
  });
}

/**
 * A change the AI proposed to the user's todo list.
 *
 * The app keeps its todos in React memory, with no database behind it, so the
 * AI cannot change the list itself. What it does is describe the change, and
 * the browser applies it once the user confirms.
 */


export type TodoIntent = {
  /** What the AI wants to do. */
  intent: "create" | "complete";
  /** The text of the todo. */
  text: string;
  /** Whether the todo should end up done. */
  done: boolean;
  /**
   * The id of the todo the change applies to, when the AI named one.
   *
   * It is matched first, so a proposal lands on the todo the AI actually
   * meant even when two of them read alike. The text is only the fallback.
   */
  id?: string;
  /** The due date, when the AI worked one out. */
  due?: string;
  /** The category, when the AI gave one. */
  category?: string;
};


/**
 * Reads a proposed change out of a tool's result.
 *
 * The result is the JSON the tool returned, so it is parsed defensively: a
 * result that does not parse simply carries no intent. A result with no
 * `intent` field is a read — a search, for instance — and carries no change.
 */


export function readToolIntent(result: string): TodoIntent | undefined {
  let parsed: unknown;

  try {
    parsed = JSON.parse(result);
  } catch {
    return undefined;
  }

  if (typeof parsed !== "object" || parsed === null) return undefined;

  const source = parsed as {
    intent?: unknown;
    text?: unknown;
    done?: unknown;
    id?: unknown;
    due?: unknown;
    category?: unknown;
  };

  if (source.intent !== "create" && source.intent !== "complete") return undefined;

  if (typeof source.text !== "string" || !source.text.trim()) return undefined;

  const intent: TodoIntent = {
    intent: source.intent,
    text: source.text.trim(),
    done: source.done === true,
  };

  if (typeof source.id === "string" && source.id.trim()) {
    intent.id = source.id.trim();
  }

  if (typeof source.due === "string" && source.due.trim()) {
    intent.due = source.due.trim();
  }

  if (typeof source.category === "string" && source.category.trim()) {
    intent.category = source.category.trim();
  }

  return intent;
}


/**
 * Reads the proposed changes out of the tool calls the model made.
 *
 * A model may propose more than one change in a single turn, so all of them
 * are returned.
 */


export function readToolIntents(
  toolCalls: { result: string }[] | undefined,
): TodoIntent[] {
  if (!toolCalls) return [];

  return toolCalls.flatMap((call) => {
    const intent = readToolIntent(call.result);
    return intent ? [intent] : [];
  });
}
