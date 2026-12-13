# The todo MCP server

A standalone [MCP](https://modelcontextprotocol.io) server that exposes the
todo list to MCP clients. It speaks Streamable HTTP over `node:http` and is
guarded by a single fixed API key.

It exposes **one read-only tool**: `search_todos`, backed by the app's own
search engine in `app/api/ai/tools.ts`. The MCP server and the app's AI search
run the same function over the same data, so they cannot disagree.

It is **not part of the Next.js app**. The app never imports it, and the server
works whether or not the app is running.

## Running it

```bash
npm run mcp
# todo-mcp listening on http://127.0.0.1:3333/mcp
```

The npm script loads `.env.mcp`, which holds the server's settings:

| Variable | Default | What it does |
|---|---|---|
| `TODO_MCP_API_KEY` | — | **Required.** The fixed key clients send as a bearer token. |
| `TODO_MCP_PORT` | `3333` | The port to listen on. |
| `TODO_MCP_HOST` | `127.0.0.1` | The address to bind. Keep it on localhost unless you intend to expose it. |

`.env.mcp` is separate from `.env` on purpose: the MCP server only needs its
own key, so it never inherits the OpenRouter key or the GitHub PAT. Create it
if it does not exist:

```bash
printf 'TODO_MCP_API_KEY=%s\nTODO_MCP_PORT=3333\nTODO_MCP_HOST=127.0.0.1\n' \
  "todo-mcp-$(openssl rand -hex 24)" > .env.mcp
```

Node 22.18 or newer is required: the server imports the app's TypeScript
search engine directly, using Node's native type-stripping.

## Pointing a client at it

Add the server to your MCP client config. This repo's `.mcp.json` already has
the entry:

```json
{
  "mcpServers": {
    "todo": {
      "type": "http",
      "url": "http://127.0.0.1:3333/mcp",
      "headers": {
        "Authorization": "Bearer ${TODO_MCP_API_KEY}"
      }
    }
  }
}
```

For a client that cannot read an env var, put the key in the header directly.

## The `search_todos` tool

| Argument | Type | Required | What it does |
|---|---|---|---|
| `query` | string | yes | The search query. An empty query matches every todo. |
| `anyOf` | string[] | no | Alternative words. A todo matches when it contains **any** of them. |
| `page` | integer ≥ 1 | no | Which page to return. |
| `pageSize` | integer 1–50 | no | Results per page. Defaults to 20. |
| `previousQuery` | string | no | The query of the search this one continues. |
| `done` | boolean | no | `true` = completed only, `false` = open only. Omit for both. |
| `createdAfter` | string | no | Only todos created on or after this date (`YYYY-MM-DD`). |
| `createdBefore` | string | no | Only todos created on or before this date (`YYYY-MM-DD`). |

The result is the search engine's own output:

```json
{
  "results": [{ "id": "...", "text": "...", "done": false, "createdAt": "..." }],
  "total": 2,
  "page": 1,
  "pageSize": 20,
  "totalPages": 1,
  "hasMore": false,
  "filter": { "done": false },
  "effectiveQuery": "review",
  "note": "Showing 20 of 42 matches. Call search_todos again with page=2 for the next page."
}
```

### The query language

Every term in the query has to match, and the operators are case-sensitive.

| Syntax | Meaning |
|---|---|
| `word` | The text must contain "word" |
| `"two words"` | The text must contain the exact phrase |
| `word*` | Prefix match |
| `-word` | The text must **not** contain "word" |
| `a AND b` | The text must contain both |
| `a OR b` | The text must contain at least one |
| `(a OR b) AND c` | Grouping |
| `a b` | The same as `a AND b` |

`AND` binds tighter than `OR`. Lowercase `and` is an ordinary word.

Because every term has to match, put alternative words in `anyOf` rather than
listing them in the query. `anyOf` widens the search; extra terms in the
query narrow it.

## Trying it with curl

Every POST needs `Accept: application/json, text/event-stream` — the transport
returns `406` without it.

```bash
KEY=$(grep '^TODO_MCP_API_KEY=' .env.mcp | cut -d= -f2-)
ACC='accept: application/json, text/event-stream'

# List the tools
curl -s -X POST http://127.0.0.1:3333/mcp \
  -H "authorization: Bearer $KEY" -H 'content-type: application/json' -H "$ACC" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# Search
curl -s -X POST http://127.0.0.1:3333/mcp \
  -H "authorization: Bearer $KEY" -H 'content-type: application/json' -H "$ACC" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_todos","arguments":{"query":"review"}}}'
```

## Security

The key is compared in constant time — both sides are hashed with SHA-256
first, so the comparison cannot leak the key's length and cannot be broken one
character at a time by timing the rejections.

| Situation | Response |
|---|---|
| Missing or wrong key | `401` with `WWW-Authenticate: Bearer` |
| A request from another origin | `403` |
| A path other than `/mcp` | `404` |

The response never says *which* part of the credential was wrong, so it cannot
be used as an oracle.

A browser always sends an `Origin` header and a native MCP client never does,
so the origin check only refuses browser requests. That is the point: a page on
another site cannot use the key that is already on your machine.

**What the key protects, and what it does not.** The key guards the MCP
endpoint — it stops an arbitrary client or a scanned bot from enumerating your
todos through the MCP protocol. It does not make the list secret: the list also
lives in `public/data.json` in the repository, and the app's AI route sends the
whole list to the model on every call. Anyone who can read the server's disk
can read `mcp-server/todos.json` directly, with no key and no HTTP endpoint
involved.

## The shared store

`mcp-server/todos.json` is the shared list. The browser app reads and writes
it through `app/api/todos/route.ts`; this server only ever reads it, and it
re-reads the file on every search, so a todo added in the browser shows up on
the very next call.

The file is seeded from `public/data.json` when it does not exist, and the
seed only runs when the file is absent — deleting the file re-seeds it.

The write is atomic: the list is written to a temp file and then renamed over
the target, so a reader never sees a half-written file.

## Files

| File | What it does |
|---|---|
| `server.mjs` | The HTTP server, the auth check and the `search_todos` tool |
| `search.mjs` | Re-exports `runSearchTodos` from the app's search engine |
| `store.mjs` | Reads and writes the shared list |
| `auth.mjs` | The constant-time bearer key check |
| `todos.json` | The shared list (git-ignored) |
