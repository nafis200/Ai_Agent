#!/usr/bin/env node
// The MCP server's search tool.
//
// The query engine is NOT re-implemented here. It is imported straight from
// the app's own `app/api/ai/tools.ts`, so the MCP server and the app's AI
// search agree by construction: same parser, same matcher, same pagination,
// same `done` filtering, same `previousQuery` merge.
//
// This works because Node strips the TypeScript types natively. That module
// imports only types (`import type { ToolTodo } from "./tools/types"`), and a
// type-only import is erased before the module runs, so no `@/` alias and no
// extensionless path ever has to be resolved.
//
// ⚠ If a value import is ever added to `app/api/ai/tools.ts`, this file
// breaks: Node would try to resolve the `@/` alias, which it does not support.
// Keep that module free of value imports.

import { runSearchTodos } from "../app/api/ai/tools.ts";

export { runSearchTodos };
