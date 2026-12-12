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
