/**
 * The helpers that turn a model reply into what the user sees.
 *
 * They live here rather than in the components because both sides need them:
 * the browser splits a search reply into the todos to show, and the route
 * records the same list in the search log. Keeping one copy means the log
 * always shows exactly what the user saw.
 *
 * The module is plain TypeScript with no React and no server-only imports, so
 * it can be imported from a `"use client"` component and from the Route
 * Handler alike.
 */

/**
 * A todo as the search tool sees it.
 *
 * The list travels with the request so the tool can filter on the done flag
 * and on the id, not just on the text.
 */
export type ToolTodo = {
  id: string;
  text: string;
  done: boolean;
  /** ISO timestamp, when the todo carries one. The tool filters on it. */
  createdAt?: string;
};

/**
 * A tool call the model made, as the route reports it.
 */
export type AiToolCall = {
  name: string;
  /** The arguments the model sent, as a JSON string. */
  arguments: string;
  /** The result of the call, as a JSON string. */
  result: string;
};

/**
 * Removes the Markdown emphasis the model adds around names, so the reply
 * renders as plain text instead of showing raw `**` characters.
 */
export function stripMarkdown(text: string): string {
  return text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1");
}

/**
 * The sentinel the search mode uses when nothing matched.
 */
export const NO_MATCH = "NO_MATCH";

/**
 * Reads the matched todos out of a search-mode reply.
 *
 * The model replies with one todo per line, optionally prefixed with a dash
 * or bullet, and with `NO_MATCH` when nothing matched. The Markdown emphasis
 * is stripped first, so a reply like `**NO_MATCH**` is still read as the
 * sentinel and `**Buy milk**` still matches the todo text exactly.
 */
export function readSearchMatches(text: string): string[] {
  const stripped = stripMarkdown(text);

  if (stripped.trim().toUpperCase() === NO_MATCH) return [];

  return stripped
    .split("\n")
    .map((line) => line.replace(/^[\s\-*•–—]+/, "").trim())
    .filter((line) => line.length > 0);
}

/**
 * Normalizes a todo text for the exact comparison against the model's reply.
 *
 * The model is asked to echo the todo text, but it may add a trailing period
 * or collapse the spacing. Collapsing whitespace and dropping trailing
 * punctuation keeps the comparison exact — a reworded todo still does not
 * match — while tolerating that punctuation drift.
 */
export function normalizeTodoText(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!?;:,\s]+$/, "")
    .toLowerCase();
}

/**
 * The todos of the list that a search reply actually matched.
 *
 * The model's reply is a *pick* from the list, not the list itself: it may
 * invent a todo, or echo one with a trailing period. `TodoApp` filters the
 * visible list down to the todos whose normalized text matches one of the
 * picks, so a pick that matches nothing narrows nothing.
 *
 * This applies that same filter, so the result is exactly the list the user
 * sees. The picks that matched nothing are dropped — the model never adds a
 * todo to the app.
 */
export function matchSearchPicks(picks: string[], todos: string[]): string[] {
  const picked = new Set(picks.map(normalizeTodoText));

  return todos.filter((todo) => picked.has(normalizeTodoText(todo)));
}

/**
 * Applies a proposed completion to a todo list.
 *
 * The intent names the todo in one of two ways. The `id` is exact and wins
 * whenever the model gave one — it is the only thing that tells two todos
 * that read alike apart. The text is the fallback, matched the same way the
 * AI search matches it: normalized, so a trailing period or a collapsed space
 * does not stop it from being found.
 *
 * The text fallback completes exactly one todo — the first that matches.
 * Completing every todo that reads the same would change more of the list
 * than the user agreed to.
 */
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
