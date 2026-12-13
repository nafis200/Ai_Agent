/**
 * The `search_todos` tool.
 *
 * This is the tool the AI uses to look things up instead of guessing from a
 * list that was pasted into the prompt. It searches the user's todo list and
 * is the mechanism the chatbot uses to find the todos a question is about.
 *
 * The tool runs on the server, against the todos the browser sent with the
 * request. The app keeps its todos in React memory, so the list the model
 * searches is the list the caller saw when it asked.
 *
 * Two things make the search more than a substring match:
 *
 * - **Rich text query.** The query is parsed into terms and operators, so
 *   `"meeting notes"`, `meeting AND notes`, `meeting OR standup`, `-urgent`
 *   (exclusion) and `qu*` (prefix) all work. See `parseQuery`.
 * - **Pagination.** Results are returned a page at a time, along with the
 *   total count, so the model can page through a long list instead of having
 *   everything dumped into its context at once.
 *
 * The name is `search_todos` rather than the `todos_search` the registry
 * convention asks for. It predates the convention, and two things read this
 * exact string: the search log, which filters on it, and the follow-up
 * recovery, which finds the last search by it. New tools follow the
 * convention; this one keeps its name.
 */

import {
  parseToolArguments,
  runSearchTodos,
  type SearchTodosArgs,
} from "../../tools";
import type { ToolDefinition } from "../types";

/** The name the model uses to call the tool. */
export const SEARCH_TODOS_TOOL = "search_todos";

/** The arguments the model passes to the tool. */
export type { SearchTodosArgs };

/**
 * The tool as the registry holds it.
 *
 * The result the handler returns keeps the exact shape the rest of the app
 * already reads — `results`, `total`, `filter`, `effectiveQuery` and the
 * rest — because the search-mode fallback, the history compaction and the
 * search log all depend on those fields.
 */
export const searchTodosTool: ToolDefinition<SearchTodosArgs> = {
  name: SEARCH_TODOS_TOOL,
  title: "Search todos",
  summary: "Search the todo list by keyword, phrase or filter",
  description:
    "Search the user's todo list with a rich text query. Use it whenever the answer depends on " +
    "which todos exist, rather than on what the user just said. " +
    "The query supports quoted phrases (\"meeting notes\"), AND / OR operators, parentheses to " +
    "group alternatives, -term to exclude a term and term* for a prefix match. Every term in " +
    "the query has to match, so put alternative words in `anyOf` rather than listing several " +
    "words in the query — a todo that matches the query exactly is never thrown away. " +
    "Results are paginated: pass `page` to fetch more. Filters can narrow the search further, " +
    "for example by `done` status or a date range. " +
    "The `previousQuery` argument continues an earlier search: when the user refers back to a " +
    "previous result with words like \"those\" or \"them\", pass the earlier query here so the " +
    "search stays on the same topic.",
  domain: "todos",
  tags: ["search", "find", "look", "list", "query", "todo", "todos", "filter"],
  alwaysOn: true,
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "The search query. An empty query matches every todo, which is useful with the " +
          "filters alone.",
      },
      anyOf: {
        type: "array",
        items: { type: "string" },
        description:
          "Alternative words for the same thing, such as synonyms of the concept in the query. " +
          "A todo matches when it contains ANY of them.",
      },
      page: {
        type: "integer",
        description:
          "Which page of results to return, starting at 1. Only needed when there are more results " +
          "than fit on the first page.",
      },
      pageSize: {
        type: "integer",
        description:
          "How many results to return per page. Defaults to 20, maximum 50.",
      },
      previousQuery: {
        type: "string",
        description:
          "The query of the search this one continues. Pass an empty string to start a new search " +
          "that has nothing to do with the previous one.",
      },
      done: {
        type: "boolean",
        description:
          "When true, only completed todos are returned. When false, only open todos. Omit to " +
          "search both.",
      },
      createdAfter: {
        type: "string",
        description:
          "Only todos created on or after this date (YYYY-MM-DD). Optional filter.",
      },
      createdBefore: {
        type: "string",
        description:
          "Only todos created on or before this date (YYYY-MM-DD). Optional filter.",
      },
    },
    required: ["query"],
  },
  handler: (args, ctx) => {
    // The model did not say which search it is continuing, so the last one is
    // used. A search that names a `previousQuery` of its own is left alone,
    // and an empty one starts a fresh search instead of continuing the earlier
    // one.
    //
    // The merging is skipped in the search mode. There, every tool round is
    // the model refining *one* query rather than the user asking a follow-up
    // question, so merging would turn each retry into a narrower intersection
    // of the previous one — a search that starts too narrow can never widen
    // again, and the model ends up with no matches at all.
    const merged: SearchTodosArgs =
      ctx.mergeFollowUpQueries && ctx.previousQuery && typeof args.previousQuery !== "string"
        ? { ...args, previousQuery: ctx.previousQuery }
        : args;

    return runSearchTodos(ctx.todos, merged, ctx.question);
  },
};

/**
 * Parses the JSON arguments the model sent with a tool call.
 *
 * Re-exported from the search module so the route has one import for the
 * tool layer's argument parsing.
 */
export { parseToolArguments };
