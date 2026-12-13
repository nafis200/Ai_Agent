/**
 * The `search_tools` meta-tool.
 *
 * This is the tool that makes the registry scale. The app can hold hundreds of
 * tools, but the model is only ever shown the handful that are exposed to it.
 * When none of those does what the user asked for, the model calls
 * `search_tools` with a few plain words, and the server answers with a short
 * list of the tools that match — and, at the same time, exposes the best of
 * them to the model so it can call one straight away.
 *
 * The protocol is deliberately two steps rather than three. The obvious design
 * is `search_tools` → `load_tool` → call, but the model this app talks to is a
 * small free reasoning model, and a three-step protocol is where models of
 * that size fall over. Here the search *is* the load: the server does the
 * loading, so the model only has to search and then call.
 *
 * The module holds the schema only. The body of the tool lives in
 * `catalog.ts`, next to the scorer that decides what matches.
 */

/** The name the model uses to call the tool. */
export const SEARCH_TOOLS_TOOL = "search_tools";

/** The tool as the Chat Completions API expects it. */
export const SEARCH_TOOLS_TOOL_DEFINITION = {
  type: "function" as const,
  function: {
    name: SEARCH_TOOLS_TOOL,
    description:
      "Find a tool by what you want to do. Returns a short list of matching tool names, each with a " +
      "one-line description of what it does. Use it when none of the tools you already have does what " +
      "the user asked for. The best match becomes callable on your next step, so call it straight away " +
      "instead of searching again.",
    parameters: {
      type: "object" as const,
      properties: {
        query: {
          type: "string",
          description:
            "What you want to do, in plain words: 'create a calendar event', 'mark a todo done'. " +
            "Use the words a person would use for the task, not the name of the tool.",
        },
        limit: {
          type: "integer",
          description: "How many tools to return. Defaults to 5, maximum 10.",
        },
      },
      required: ["query"],
    },
  },
};
