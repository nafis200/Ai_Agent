/**
 * The registry: every tool the app has, in one list.
 *
 * This is the only file that has to change when a tool is added. Create the
 * tool's file under `tools/<domain>/`, add an import here, add a line to
 * `ALL_TOOLS`, and the tool is in the catalog — searchable, discoverable and
 * callable.
 *
 * The list is a plain array of imports rather than a glob or a directory scan,
 * and that is deliberate:
 *
 * - The bundler can follow the imports, so the tools work in a serverless
 *   build the same way they work locally.
 * - The type checker sees every tool, so a broken one is a build error
 *   rather than a surprise at runtime.
 * - The catalog is greppable. With two hundred tools, "which one handles
 *   reminders?" is a search away.
 *
 * Nothing here decides *when* a tool reaches the model — that is the session's
 * job, in `session.ts`. The registry only knows what exists.
 */

import type OpenAI from "openai";
import type { FunctionParameters } from "openai/resources/shared";

import { SEARCH_TOOLS_TOOL, SEARCH_TOOLS_TOOL_DEFINITION } from "./meta";
import { completeTodoTool } from "./todos/complete-todo";
import { createTodoTool } from "./todos/create-todo";
import { searchTodosTool } from "./todos/search-todos";
import type { ToolDefinition } from "./types";

/**
 * The meta-tool, as the registry holds it.
 *
 * It is registered like any other tool so that it is discoverable and
 * countable, but it is special in the route: it is the one tool that changes
 * what the model can do next.
 */
export const searchToolsTool: ToolDefinition = {
  name: SEARCH_TOOLS_TOOL,
  title: "Search for a tool",
  summary: "Find another tool by what you want to do",
  description: SEARCH_TOOLS_TOOL_DEFINITION.function.description,
  domain: "meta",
  tags: ["search", "find", "discover", "tool", "tools"],
  alwaysOn: true,
  parameters: SEARCH_TOOLS_TOOL_DEFINITION.function.parameters as ToolDefinition["parameters"],
  handler: () => {
    // The meta-tool is handled by the route, which is the only place that
    // can change the session. It is never run through the normal path.
    throw new Error("The search_tools meta-tool is handled by the route.");
  },
};

/**
 * Every tool the app has.
 *
 * Add new tools here. The order is the order the model sees the always-on
 * tools in, so the most useful one comes first.
 */
export const ALL_TOOLS: ToolDefinition[] = [
  searchTodosTool,
  createTodoTool,
  completeTodoTool,
  searchToolsTool,
];

/**
 * The tools that are offered to the model on every request.
 *
 * Every tool in this list is a schema sent on every request, so the set has
 * to stay small: five is the ceiling. A tool belongs here only when most
 * requests need it. The rest are discoverable with `search_tools`.
 */
export const ALWAYS_ON_TOOLS: ToolDefinition[] = ALL_TOOLS.filter(
  (tool) => tool.alwaysOn === true,
);

/**
 * Every tool by name.
 *
 * This is the allow-list. A name that is not in here does not exist, whether
 * it came from the model or from the browser, so a client cannot inject a
 * tool by naming one.
 */
export const TOOLS_BY_NAME: Map<string, ToolDefinition> = new Map(
  ALL_TOOLS.map((tool) => [tool.name, tool]),
);

/**
 * The wire format of a tool: the schema only, no handler.
 *
 * The handler is stripped here, in one place, so it cannot leak into an
 * upstream request by accident.
 */
export function toWireTool(tool: ToolDefinition): OpenAI.Chat.Completions.ChatCompletionTool {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters as FunctionParameters,
    },
  };
}

/**
 * Checks that every tool has a unique, well-formed name.
 *
 * The names are the model's handle on the tools, so a duplicate would make
 * one tool silently shadow another. The check runs when the module is first
 * loaded, so a collision is a crash on the first request rather than a
 * mystery found much later.
 */
function assertUniqueNames(tools: ToolDefinition[]): void {
  const seen = new Set<string>();

  for (const tool of tools) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(tool.name)) {
      throw new Error(
        `Tool name "${tool.name}" is not valid. Use lower snake case, starting with a letter, ` +
          "at most 64 characters, with no dots.",
      );
    }

    if (seen.has(tool.name)) {
      throw new Error(`Two tools are both called "${tool.name}".`);
    }

    seen.add(tool.name);
  }
}

assertUniqueNames(ALL_TOOLS);
