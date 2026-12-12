# AI integration

The app has three AI features, all powered by OpenRouter:

- **AI todo search** (`AiSearchBar`) — ranks the todo list by relevance instead of doing a substring match.
- **AI assistant** (`AiAssistant`) — answers questions about the current todo list.
- **Brainstorm** (`Brainstorm`) — answers *any* question, using the todo list as context and keeping the earlier turns so follow-up questions stay coherent.

`AiSearchBar` and `AiAssistant` live in one file, `components/AiFeatures.tsx`; `Brainstorm` has its own file, `components/Brainstorm.tsx`, because it is a full-screen chat overlay with a transcript. The helpers that turn a model reply into what the user sees live in `components/aiReply.ts`, which the Route Handler imports too. All three talk to the same Route Handler, `app/api/ai/route.ts`, which is the only place in the app that makes a network request.

## The tool: `search_todos`

`app/api/ai/tools.ts` holds the one tool the model can call. It searches the user's todo list with a rich text query and returns the results a page at a time.

The tool runs on the server, against the todos the browser sent with the request. The app keeps its todos in React memory, so the list the model searches is the list the caller saw when it asked — there is no database to query.

```ts
export const SEARCH_TODOS_TOOL = "search_todos";
export const SEARCH_TODOS_TOOL_DEFINITION = { type: "function", function: { name, description, parameters } };
```

The module is deliberately free of any AI-SDK types: it takes plain strings and numbers and returns plain JSON. The SDK plumbing lives in `route.ts`.

### Arguments

| Argument | Type | Meaning |
|----------|------|---------|
| `query` | `string` | The search query. Required by the schema, but an empty query is valid and matches every todo. |
| `page` | `integer` | Which page to return, starting at 1. Default 1. |
| `pageSize` | `integer` | How many results per page. Default 20, maximum 50. |
| `previousQuery` | `string` | The query of the search this one continues. Merged into the current query. |
| `done` | `boolean` | `true` for completed todos, `false` for open ones. Omit to search both. |
| `createdAfter` | `string` | Only todos created on or after this date (`YYYY-MM-DD`). |
| `createdBefore` | `string` | Only todos created on or before this date (`YYYY-MM-DD`). |

Every argument comes from the model, so every one of them is validated before it is used: `readInteger` clamps to a range and falls back to the default for a missing or `null` value, `readBoolean` coerces `"true"`/`"false"`/`1`/`0`, and `readDate` ignores an unparseable date rather than treating it as the extreme value (a typo in the filter must not hide every todo).

### Rich text query

`parseQuery` turns the query into a list of *groups*. Every group has to match — a todo has to hit at least one term of each group — and no excluded term may match.

| Syntax | Meaning |
|--------|---------|
| `word` | The text must contain `word` |
| `"two words"` | The text must contain the exact phrase |
| `word*` | The text must contain something starting with `word` |
| `-word` | The text must **not** contain `word` |
| `a AND b` | Must contain both |
| `a OR b` | Must contain at least one |
| `(a OR b) AND c` | Must contain `c` and at least one of `a`/`b` |
| `*` | Matches everything |

`AND` splits the query into groups and `OR` joins terms *within* a group, so AND binds tighter than OR: `a OR b AND c` means `a OR (b AND c)`. A space-separated list of terms is an AND within its group, because that is what a search box is expected to do with `milk bread`.

The groups are kept apart rather than flattened into one flat list of terms. That matters when two `OR` groups meet: `(meeting OR standup)` continued by `(alpha OR beta)` is an *intersection*, and flattening it into `meeting OR standup OR alpha OR beta` would widen the search instead of narrowing it.

`AND` and `OR` are operators only in upper case. A lower-case `and` is an ordinary word, which is what someone typing prose expects.

### Continuing an earlier search

A follow-up question — "which of those are still open?" — refers back to the search before it. The `previousQuery` argument carries that earlier query, and `mergeQueries` combines it with the current one:

- the earlier query's required terms stay required
- its alternative terms stay alternatives, so `meeting OR standup` is not turned into `meeting AND standup`
- its excluded terms stay excluded, so `-urgent` is not lost
- the current query can only narrow the earlier one down

The merged query is reported back as `effectiveQuery` in the result. The route carries *that* forward as the topic of the search, so the topic survives both the next tool call in the same request and the next request in the conversation.

### The done filter

The model can set the `done` filter itself, but it does not always do so: a question like "which of those are still not done?" is answered with the whole earlier list when the filter is left out, and the answer then claims that every item is open. When the model omits the filter, `inferDoneFilter` reads it out of the question text instead.

It looks for a *status*, not for the word "todo" — a question like "is there a todo about the dentist?" says nothing about whether that todo is done, and reading it as a request for the open ones would hide the completed todo. The patterns that mean "open" include `not done`, `still open`, `remain`, `pending`, `outstanding`, `undone`, `unfinished` and `what's left`; the patterns that mean "done" include `done`, `completed`, `finished` and `already did`.

The filter that was applied is reported back in the result as `filter: { done }`, so the model can see that a search was narrowed even when it did not ask for that itself.

### Pagination

The tool returns one page at a time, along with the counts:

```json
{
  "results": [{ "id": "...", "text": "...", "done": false, "createdAt": "..." }],
  "total": 70,
  "page": 1,
  "pageSize": 20,
  "totalPages": 4,
  "hasMore": true,
  "filter": { "done": false },
  "effectiveQuery": "fix*",
  "note": "Showing 20 of 70 matches. Call search_todos again with page=2 for the next page."
}
```

The `note` tells the model which page to fetch next, so the model can page through a long list instead of having everything dumped into its context at once. The structured data is in the fields; the `note` is prose for the model, so it never has to parse one to find the other.

## The server file: `app/api/ai/route.ts`

This single file holds the OpenRouter client, the prompts, the request validation and the tool-calling loop. It runs on the server only, so the API key never reaches the browser.

```ts
const BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_MODEL = "nvidia/nemotron-3.5-super-vl:free";
```

The client is built on the official `openai` SDK (v7.71.0) pointed at OpenRouter's gateway:

```ts
function createClient(apiKey: string = getApiKey()): OpenAI {
  return new OpenAI({ apiKey, baseURL: BASE_URL, timeout: 30_000, maxRetries: 1 });
}
```

The SDK defaults to a 10-minute timeout with 2 retries, which would hold the route open for a long time on a slow upstream. The short timeout and single retry keep a stalled request from holding the route open.

### `createAiCompletion`

```ts
createAiCompletion(
  chatMessages: ChatTurn[],
  options: {
    model?: AiModel;
    maxTokens?: number;
    system?: string;
    tools?: typeof SEARCH_TODOS_TOOL_DEFINITION[];
    toolTodos?: ToolTodo[];
    question?: string;
  } = {},
): Promise<AiCompletion & { upstream; upstreamRequest; toolCalls }>
```

It calls `client.chat.completions.create({ model, messages, max_tokens, tools })`.

The system prompt is sent as a leading `system` message, which is how the Chat Completions API expects guidance to be delivered. It is **not** also repeated in the user turn — sending it twice would weaken the strict output contracts the search mode relies on. Any `system` role messages passed in `chatMessages` are filtered out for the same reason.

### The tool-calling loop

When `tools` are given, the model may call one. The call is executed in the route and its result is sent back, and the model is asked again:

```text
loop (at most MAX_TOOL_ROUNDS + 1 rounds):
    POST /chat/completions { model, messages, max_tokens, tools }
    ├─ finish_reason: "tool_calls"
    │    → push the assistant turn verbatim
    │    → run each tool call, push a role:"tool" turn for each
    │    → continue the loop
    └─ finish_reason: "stop"
         → that is the answer
```

The assistant turn that carried the tool call is sent back **verbatim**, because the API requires the original call to be replayed for the tool result to be accepted. Each tool turn carries the `tool_call_id` of the call it answers.

`MAX_TOOL_ROUNDS` is 5. A model that asks for a tool on every round never gets to answer, and that is reported as a runaway search ("The AI kept searching instead of answering") rather than as an empty reply.

The tool is offered in the `chat` and `brainstorm` modes, where the model answers questions about the list. The `search` mode does not need it: it already receives the whole list and picks the matching todos itself.

### `finishReason` mapping

The Chat Completions API reports the outcome through `choices[0].finish_reason`. Only `"stop"` carries a complete answer:

| API response | Outcome | Meaning |
|--------------|---------|---------|
| `finish_reason: "stop"` | `finishReason: "stop"` | Full answer |
| `finish_reason: "length"` | throws `AiApiError` | Cut off by the token limit |
| `finish_reason: "tool_calls"` | the tool is run and the loop continues | The model wants to search |
| `finish_reason: "content_filter"` / no choice | throws `AiApiError` | No usable answer |

An error is thrown rather than returning a partial answer, because the caller cannot tell a truncated reply from a real one — a truncated search result would look like a shorter but valid list. A completed response with empty text also throws.

### Conversation history

The `brainstorm` mode replays the earlier turns so follow-up questions still know what "that" or "it" refers to.

A turn that used the search tool is replayed as an assistant turn with its `tool_calls`, followed by one `role: "tool"` turn per call. Without this the model cannot see what it searched for earlier, so a follow-up like "which of those are still open?" loses the topic and searches for everything.

The replayed call ids are unique across the whole conversation — two tool turns sharing an id would point at the same call, which the API rejects. A tool result that is too long for the history budget is rebuilt rather than cut off by character count, because cutting a JSON string in half leaves invalid JSON in the conversation.

## The route: `POST /api/ai`

Request body:

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `question` | `string` | yes | The search query or the question to answer. Max 500 characters. |
| `todos` | `string[] \| Todo[]` | no | The current todo texts. Max 200 items, each truncated to 200 characters. |
| `toolTodos` | `Todo[]` | no | The todos the tool searches, with their `id`, `done` flag and `createdAt`. Falls back to `todos`. |
| `mode` | `"search" \| "chat" \| "brainstorm"` | no | Defaults to `"chat"`. Any other value is treated as `"chat"`. |
| `useTools` | `boolean` | no | Whether the model may call `search_todos`. Ignored in `search` mode. |
| `history` | `{ role, content, toolCalls? }[]` | no | Earlier turns, oldest first. Only used by the `brainstorm` mode. Max 20 turns, each truncated to 2000 characters. |

A todo in `todos` or `toolTodos` is `{ id?, text?, done?, createdAt? }`; a plain string is also accepted and is treated as an open todo without an id.

Responses:

| Status | Body | When |
|--------|------|------|
| `200` | `{ text, model, usage, reasoning?, toolCalls? }` | Success |
| `400` | `{ error }` | Missing question, or invalid JSON |
| `413` | `{ error }` | Question longer than 500 characters |
| `500` | `{ error }` | Unexpected error |
| `502` | `{ error }` | Upstream failure, truncated reply, or a bad API key |

An upstream `401`/`403` is mapped to `502`, because the problem is the server's key, not the client's request.

`toolCalls` is only present when the model actually called the tool. Each entry is `{ name, arguments, result }`, where `arguments` and `result` are JSON strings.

### Prompts

The system prompt depends on the mode:

- **`search`** — asks the model to reply with the matching todos, most relevant first, one per line, prefixed with a dash, and to reply with exactly `NO_MATCH` if nothing matches. It must never invent todos. Terse output only. Uses an 8192-token budget because the reply can list many todos.
- **`chat`** — asks for a concise answer using only the provided todos, under 120 words, in plain text without Markdown. Uses a 4096-token budget.
- **`brainstorm`** — answers any question, grounding the answer in the todo list when the question is about it. It may not claim to have added, removed or changed a todo — it can only read the list. Under 200 words, plain text. Uses an 8192-token budget.

When the tool is offered, the prompt gains a paragraph telling the model when to search, what the query syntax is, that the results are paginated, and to pass the earlier query as `previousQuery` when the user refers back to an earlier result.

The current todos are sent as `Current todos: <list>` in the user message.

## Request/response captures

Every call to `/api/ai` is written to disk under `ai-captures/`, so the exact payload that went to the model can be inspected afterwards.

```text
ai-captures/
  latest.txt                       # name of the most recent capture folder
  20261209-150655-954-chat/
    request.json                   # the effective request, as JSON
    request.txt                    # the same request, human-readable
    response.json                  # the response the route returned
```

The folder name is a timestamp plus the mode, with a millisecond component so two requests in the same second cannot overwrite each other.

`request.json` and `request.txt` hold the **effective** request — the todos after filtering and truncation, and the mode after normalization — so they show what the model really received rather than what the browser sent. The `request.txt` layout is:

```text
mode: chat
question: What should I do first?
tools: disabled

todos (3):
  - Buy milk
  - Finish the report
  - Call the dentist

history (2 turn(s)):
  [user] hi
  [assistant] hello
```

The captures are written by `app/api/ai/capture.ts`. The writes are best-effort: they are wrapped in a `try`/`catch` that swallows every error, so a full disk or an unwritable directory can never break an AI reply.

Failed requests are captured too, with the error message in `response.json` — the invalid-JSON, missing-question, too-long-question and upstream-failure paths all leave a capture behind.

`ai-captures/` is git-ignored: the captures contain real request payloads and should not be committed.

## Full exchange logs

The captures above answer *what the model was given*. They do not show the raw request that arrived, the exact payload that went out, or what the provider actually replied. For that there is a second, fuller log under `ai-logs/`.

```text
ai-logs/
  latest.txt                       # name of the most recent log folder
  index.jsonl                      # one compact line per call, for grepping
  20261209-150655-954-chat/
    meta.json                      # timings, status, mode, outcome, model
    request-raw.txt                # the browser's body exactly as it arrived
    request.json                   # the parsed inbound body
    upstream-request.json          # the exact payload sent to OpenRouter
    upstream-request-raw.txt       # that payload, byte-identical to the wire
    upstream-response.json         # the provider's raw JSON body, verbatim
    upstream-response-parsed.json  # the OpenAI SDK's own view of that response
    response.json                  # the body the route returned to the browser
    error.json                     # present only when the call failed
    summary.txt                    # the same thing in a readable form
```

The two folders are complementary:

| | `ai-captures/` | `ai-logs/` |
|---|---|---|
| Inbound body | the effective request | the raw body, even when it fails to parse |
| Outbound request | not recorded | the full payload, system prompt included |
| Provider response | not recorded | the raw body, byte for byte |
| Errors | the message only | the kind, the status and the stack |
| Timings | not recorded | total and upstream duration |

A few files are worth calling out:

- **`request-raw.txt`** is the body exactly as it arrived. A malformed body is still written here, so the 400 path no longer throws the payload away.
- **`upstream-request.json`** holds the system prompt and the full message list. This is the part the captures cannot show: they record the *result* of building the prompt, not the prompt itself.
- **`upstream-response.json`** is the provider's body verbatim, not re-serialized. `upstream-response-parsed.json` is the SDK's view of the same thing, so the two can be compared — that is what catches a mismatch between what the provider sent and what the SDK made of it.
- **`summary.txt`** is the whole exchange laid out to be read at a glance.

`index.jsonl` holds one compact line per call, so the history can be searched without opening every folder:

```bash
grep '"mode":"brainstorm"' ai-logs/index.jsonl
```

Only the **50 most recent** call folders are kept; older ones are deleted on the next call. The index file is append-only and keeps every line, so the history survives the pruning.

The logs are written by `app/api/ai/log.ts`, which is best-effort in the same way the captures are: a failed write is swallowed and can never break an AI reply. The API key is never written — the upstream payload is only ever `{ model, messages, max_tokens, tools }`, and the request headers that carry the key are deliberately not logged. As a safety net, anything that looks like a key is replaced with `[redacted]` before it reaches the disk.

`ai-logs/` is git-ignored, for the same reason as `ai-captures/`: the logs contain real request payloads.

## Search input/output logs

The two folders above answer *what the model was given* and *what went over the wire*. Neither of them answers the question you usually want to ask when a search goes wrong: **what was actually searched for, and what came back?** For that there is a third folder, `chat-logs/`.

```text
chat-logs/
  latest.txt                       # name of the most recent log folder
  index.jsonl                      # one compact line per call, for grepping
  20261212-110445-447-search/
    meta.json                      # timings, status, mode, outcome, model
    search-input.json              # the query and the todo list searched
    search-output.json             # the matched todos (search mode only)
    reply.txt                      # the reply the route returned
    summary.txt                    # the same thing in a readable form
  20261212-110456-897-brainstorm/
    meta.json
    search-input.json
    tool-searches.json             # one entry per search_todos call
    reply.txt
    summary.txt
```

### The search bar

In the `search` mode the model replies with the matching todos, one per line. `search-output.json` holds those todos as a plain list:

```json
["Buy milk"]
```

The list is produced in two steps, using the *same* helpers the browser uses:

1. `readSearchMatches` strips the Markdown emphasis, reads a reply of `NO_MATCH` as no matches, and otherwise splits the reply into lines with a leading dash or bullet removed.
2. `matchSearchPicks` intersects those picks with the todo list, on the normalized form of both sides (`normalizeTodoText`).

The second step is the same filter `TodoApp` applies to the visible list, so a pick that matches nothing — a todo the model invented, or a reworded one — narrows nothing, exactly as it does in the app. The log therefore holds exactly the list the user saw, not the model's raw picks.

The picks the model made but that matched nothing are still visible in `reply.txt`, which holds the reply as it came back.

### The tool searches

In the `chat` and `brainstorm` modes the model looks things up with the `search_todos` tool. `tool-searches.json` holds one entry per call, with the raw JSON the model and the tool exchanged alongside the parsed view:

```json
[
  {
    "name": "search_todos",
    "arguments": "{\"query\":\"\"}",
    "result": "{\"results\":[...],\"total\":3,\"page\":1,...}",
    "matches": [{ "id": "1", "text": "Buy milk", "done": false }],
    "total": 3
  }
]
```

Each entry can also carry `filter` (the done filter that was applied) and `effectiveQuery` (the query the search actually ran, after any earlier query was merged in).

This is the part that makes a wrong answer diagnosable. The question and the answer are in `summary.txt`, and the searches in between are next to them — so a model that searched for the wrong thing, or searched for nothing at all, is visible at a glance.

### Retention and safety

Only the **50 most recent** call folders are kept; older ones are deleted on the next call. The index file is append-only and keeps every line, so the history survives the pruning.

The writes are best-effort, like the captures and the full logs: a failed write is swallowed and can never break an AI reply. The API key is never written, and anything key-shaped is redacted as a safety net. `chat-logs/` is git-ignored for the same reason as the other two folders.

The logs are written by `app/api/ai/chat-log.ts`.

## The client file: `components/AiFeatures.tsx`

Both components are in one file and share two helpers, `readError` and `readText`, that unwrap the route's JSON response and fall back to a generic message when the body is not the expected shape.

## The shared helpers: `components/aiReply.ts`

Four helpers turn a model reply into what the user sees, and they live in their own module so the browser and the server can both use them:

```ts
export function stripMarkdown(text: string): string;
export function readSearchMatches(text: string): string[];
export function normalizeTodoText(text: string): string;
export function matchSearchPicks(picks: string[], todos: string[]): string[];
```

`stripMarkdown` removes the `**`/`__` emphasis the model sometimes adds.

`readSearchMatches` applies it, then reads the `NO_MATCH` sentinel as no matches and otherwise splits the reply into lines, stripping a leading dash or bullet from each and dropping empty lines.

`normalizeTodoText` collapses whitespace, drops trailing punctuation and lowercases a todo text. `matchSearchPicks` intersects the model's picks with the todo list on that normalized form — the same filter `TodoApp` applies to the visible list.

`AiSearchBar` uses `readSearchMatches` to narrow the visible list, and the Route Handler uses `readSearchMatches` plus `matchSearchPicks` to write `search-output.json` — so a reply like `**NO_MATCH**` is still read as the sentinel, `**Buy milk**` still matches the todo text exactly, and the log holds exactly the list the user saw.

The module is plain TypeScript with no React and no server-only imports, which is what lets the Route Handler import it.

## The client file: `components/Brainstorm.tsx`

`Brainstorm` is the chatbot that offers the tool. On submit it POSTs to `/api/ai` with `mode: "brainstorm"`, `useTools: true`, the todo texts as `todos`, the structured list as `toolTodos`, and the earlier turns as `history`.

A turn that used the tool keeps its `toolCalls`, and they are sent back with the history so the model can see what it searched for. The transcript renders each call as a small badge above the answer — `Searched todos for "meeting OR standup"` — so the user can see what the AI actually looked up.

## How the results are used

`AiSearchBar` passes the reply through `readSearchMatches`, which splits it into lines and strips a leading dash or bullet from each, and hands the remaining lines to `TodoApp` via `onResults`. `TodoApp` keeps the result in the `aiMatches` state and filters the visible list by exact match — so a line that does not match a todo exactly simply narrows nothing further. The AI never adds, edits or deletes a todo; it only decides what to show.

The comparison runs on a normalized form of both sides (`normalizeTodoText`): whitespace is collapsed, trailing punctuation is dropped and the text is lowercased. The model is asked to echo the todo text, but it may add a trailing period; normalizing keeps the match exact — a reworded todo still does not match — while tolerating that punctuation drift.

The reply is rendered as plain React text, and `AiAssistant` strips `**`/`__` emphasis so the output reads as plain text. There is no HTML sink anywhere in the app.

## Configuration

The API key is read from the `OPENROUTER_API_KEY` environment variable:

```bash
# .env  (git-ignored — never commit this file)
OPENROUTER_API_KEY="sk-or-v1-..."
```

Create a key at <https://openrouter.ai/settings/keys>. The key is only read in `app/api/ai/route.ts`, which is server-only, so it never appears in the client bundle or in any response body.

> Note: the AI features are the only part of the app that leaves the browser. The rest of the app is offline and keeps all state in React memory.
