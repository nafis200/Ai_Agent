/**
 * The shape of a tool, as the registry holds it.
 *
 * This module is types only — no logic, no imports. Everything else in the
 * tool layer builds on these shapes, so they are kept in one place and free
 * of dependencies.
 *
 * The registry exists so the app can hold hundreds of tools without sending
 * every one of them to the model on every request. A tool is *declared* here
 * once, and the route only ever exposes the handful the model actually needs
 * — see `session.ts` for how that exposure grows.
 */

/**
 * The JSON-schema subset a tool may declare for its arguments.
 *
 * It is deliberately narrower than the full JSON Schema spec. The Chat
 * Completions API accepts a subset, and a narrow type means an author cannot
 * declare something the provider will reject at runtime.
 */
export type ToolParameterSchema = {
  type: "object";
  properties: Record<string, ToolParameterProperty>;
  required?: string[];
};

/** One argument of a tool. */
export type ToolParameterProperty = {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description?: string;
  /** The type of an array's entries. */
  items?: { type: string; description?: string };
  /** The allowed values, when the argument is a closed set. */
  enum?: string[];
  /** The default, when the argument may be left out. */
  default?: unknown;
};

/**
 * A todo as the tools see it.
 *
 * It is the same shape the browser sends and reads, so it is declared once, in
 * `components/aiReply.ts`, and only *typed* here. A type import is erased at
 * build time, so nothing of it reaches the browser.
 */
import type { ToolTodo } from "@/components/aiReply";

export type { ToolTodo };

/**
 * What every tool handler is given.
 *
 * It is a plain object with no framework types, so a tool can be written and
 * reasoned about without touching the route.
 */
export type ToolContext = {
  /** The todos the browser sent with the request. */
  todos: ToolTodo[];
  /** The question the user asked, verbatim. */
  question?: string;
  /**
   * The query of the search that came before, when the tool wants it.
   *
   * Only the search tools use this; the other tools ignore it. It is filled
   * in by the route from the last search's effective query, so a follow-up
   * question stays on the topic of the earlier one.
   */
  previousQuery?: string;
  /**
   * Whether a search that does not name its own `previousQuery` continues the
   * previous one.
   *
   * False in the search mode, where every tool round is the model refining
   * one query rather than the user asking a follow-up question.
   */
  mergeFollowUpQueries: boolean;
  /**
   * Anything a tool wants to carry to the next round.
   *
   * It is the session's own map, so it really does survive from one tool call
   * to the next within the same request.
   */
  state: Map<string, unknown>;
};

/**
 * A tool as the registry holds it.
 *
 * The handler is the one part that never reaches the model: it is stripped
 * before the schema is sent upstream.
 */
export type ToolDefinition<A = Record<string, unknown>> = {
  /**
   * The name the model calls the tool by.
   *
   * It is `<domain>_<verb>[_qualifier]` — lower snake case, no dots. The Chat
   * Completions function-name charset is `[a-zA-Z0-9_-]{1,64}`, so a dot is
   * not allowed. The registry checks the shape of every name at load.
   *
   * The one exception is `search_todos`, which predates the convention. It
   * keeps its name because the search log and the follow-up recovery both
   * read that exact string.
   */
  name: string;
  /** A short human label, used in the catalog and in the browser. */
  title: string;
  /**
   * One line, used in the catalog index.
   *
   * This is what the model reads when it decides whether a tool is worth
   * loading, so it has to say what the tool does in plain words.
   */
  summary: string;
  /**
   * The full description, sent with the tool's schema once it is exposed.
   *
   * It carries the details the model needs to call the tool correctly — the
   * argument syntax, the edge cases, when to use it and when not to.
   */
  description: string;
  /**
   * The domain the tool belongs to: `todos`, `calendar`, `notes`.
   *
   * The domain is the prefix of the name, so it is both a namespace and a
   * grouping key. It is structural, not semantic: the words a user would use
   * to find the tool live in `tags`.
   */
  domain: string;
  /**
   * Free-form keywords, used to match the tool against a search query.
   *
   * These are the closest thing the registry has to an embedding. Write them
   * as the words a *user* would type — "add", "create", "new", "task" — not
   * as the words an engineer would use.
   */
  tags: string[];
  /** The JSON schema of the tool's arguments. */
  parameters: ToolParameterSchema;
  /**
   * Whether the tool is offered to the model without a search first.
   *
   * Only the handful of tools that most requests need are always-on. The
   * rule is five: every always-on tool is a schema sent on every request, so
   * the set has to stay small.
   */
  alwaysOn?: boolean;
  /**
   * Whether the tool changes anything.
   *
   * A read-only tool can be retried freely; a tool that proposes a change
   * cannot, because the user has to confirm it.
   */
  mutating?: boolean;
  /**
   * The function that runs the tool.
   *
   * It receives the parsed arguments and the request context, and returns a
   * plain JSON value. Throwing is fine — the route turns it into an error
   * result the model can recover from.
   */
  handler: (args: A, ctx: ToolContext) => unknown | Promise<unknown>;
};
