#!/usr/bin/env node
// The MCP server.
//
// A standalone process that speaks MCP over Streamable HTTP and exposes one
// read-only tool: `search_todos`. It is NOT part of the Next.js app — the app
// never imports it, and the server works whether or not the app is running.
//
// The transport is the SDK's `StreamableHTTPServerTransport`, which accepts a
// plain Node `IncomingMessage`/`ServerResponse`, so `node:http` is enough.
// Express is not used.
//
// Usage:
//   npm run mcp
//   node --env-file=.env.mcp mcp-server/server.mjs

import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

import { isAuthorized } from "./auth.mjs";
import { ensureStore, readTodos } from "./store.mjs";
import { runSearchTodos } from "./search.mjs";

const PORT = Number(process.env.TODO_MCP_PORT ?? 3333);
const HOST = process.env.TODO_MCP_HOST ?? "127.0.0.1";
const API_KEY = process.env.TODO_MCP_API_KEY?.trim();

/**
 * Node strips TypeScript types natively from Node 22.18 onwards, which is how
 * `search.mjs` can import `app/api/ai/tools.ts` directly. Below that version
 * the import fails with a syntax error that looks like an app bug, so the
 * check happens up front and says what is actually wrong.
 */
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(
    `Node ${process.versions.node} is too old. The MCP server imports the app's TypeScript ` +
      "search engine directly, which needs Node 22.18 or newer.",
  );
  process.exit(1);
}

if (!API_KEY) {
  console.error(
    "TODO_MCP_API_KEY is not set.\n" +
      "Start the server with:  npm run mcp\n" +
      "and add TODO_MCP_API_KEY=\"...\" to the env file it loads.",
  );
  process.exit(1);
}

/**
 * Checks the Origin header.
 *
 * A non-browser client (curl, Claude Desktop, Cursor, VS Code) sends no Origin
 * at all, which is allowed. A browser always sends one, and it must be one of
 * ours.
 *
 * A browser on `evil.example` fetching `http://127.0.0.1:3333/mcp` sends
 * `Origin: http://evil.example`, so this is what stops a hostile page from
 * using the key that is already on the user's machine. The Host header alone
 * does not — it is the requested host, not the page's origin.
 */
function isAllowedOrigin(origin) {
  if (origin === undefined) return true;

  const allowed = new Set([
    `http://${HOST}:${PORT}`,
    `http://localhost:${PORT}`,
    `http://127.0.0.1:${PORT}`,
  ]);

  return allowed.has(origin);
}

/** Builds the MCP server for a single request. */
function buildServer() {
  const server = new McpServer(
    { name: "todo-mcp", version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "Read-only access to the user's todo list. Use search_todos to find todos. " +
        'The tool supports a rich query syntax: "quoted phrases", AND / OR, parentheses, ' +
        "-term to exclude a term and term* for a prefix match. Results are paginated — " +
        "pass page to fetch more.",
    },
  );

  server.registerTool(
    "search_todos",
    {
      title: "Search todos",
      description:
        "Search the todo list with a rich text query. Use it whenever the answer depends " +
        "on which todos exist. The query supports quoted phrases (\"meeting notes\"), AND / OR " +
        "operators, parentheses to group alternatives, -term to exclude a term and term* for a " +
        "prefix match. Every term in the query has to match, so put alternative words in " +
        "`anyOf` rather than listing several words in the query. Results are paginated: pass " +
        "`page` to fetch more, and `previousQuery` to continue an earlier search.",
      inputSchema: {
        query: z.string().describe("The search query. An empty query matches every todo."),
        anyOf: z
          .array(z.string())
          .optional()
          .describe(
            "Alternative words for the same thing. A todo matches when it contains ANY of them.",
          ),
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Which page of results to return, starting at 1."),
        pageSize: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("How many results per page. Defaults to 20, maximum 50."),
        previousQuery: z
          .string()
          .optional()
          .describe("The query of the search this one continues."),
        done: z
          .boolean()
          .optional()
          .describe("true = completed only, false = open only. Omit for both."),
        createdAfter: z
          .string()
          .optional()
          .describe("Only todos created on or after this date (YYYY-MM-DD)."),
        createdBefore: z
          .string()
          .optional()
          .describe("Only todos created on or before this date (YYYY-MM-DD)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      // The store is re-read on every call, so a todo added in the browser
      // shows up on the very next search.
      const todos = readTodos();

      // The third argument — the question — is deliberately omitted, so the
      // done filter is never inferred from prose. It comes from the explicit
      // `done` argument only.
      const result = runSearchTodos(todos, args);

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    },
  );

  return server;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  if (url.pathname !== "/mcp") {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not found. The MCP endpoint is /mcp." }));
    return;
  }

  // The key is checked before anything else, including before the body is
  // read, so an unauthorized request costs nothing and cannot probe the
  // endpoint. The response never says which part was wrong.
  if (!isAuthorized(req.headers.authorization, API_KEY)) {
    res.writeHead(401, {
      "content-type": "application/json",
      "www-authenticate": 'Bearer realm="todo-mcp"',
    });
    res.end(JSON.stringify({ error: "Unauthorized" }));
    return;
  }

  if (!isAllowedOrigin(req.headers.origin)) {
    res.writeHead(403, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Forbidden" }));
    return;
  }

  // A fresh transport and server per request. The transport is stateless, so
  // there is no session state to leak between clients and no session id for
  // a client to manage.
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  const mcp = buildServer();
  await mcp.connect(transport);
  await transport.handleRequest(req, res);
});

ensureStore();

server.listen(PORT, HOST, () => {
  console.log(`todo-mcp listening on http://${HOST}:${PORT}/mcp`);
});
