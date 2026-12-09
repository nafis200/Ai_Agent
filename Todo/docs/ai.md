# AI integration

The app has three AI features, all powered by OpenRouter:

- **AI todo search** (`AiSearchBar`) — ranks the todo list by relevance instead of doing a substring match.
- **AI assistant** (`AiAssistant`) — answers questions about the current todo list.
- **Brainstorm** (`Brainstorm`) — answers *any* question, using the todo list as context and keeping the earlier turns so follow-up questions stay coherent.

`AiSearchBar` and `AiAssistant` live in one file, `components/AiFeatures.tsx`; `Brainstorm` has its own file, `components/Brainstorm.tsx`, because it is a full-screen chat overlay with a transcript. All three talk to the same Route Handler, `app/api/ai/route.ts`, which is the only place in the app that makes a network request.

## The server file: `app/api/ai/route.ts`

This single file holds the OpenRouter client, the prompts and the request validation. It runs on the server only, so the API key never reaches the browser.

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
  chatMessages: AiMessage[],
  options: { model?: AiModel; maxTokens?: number; system?: string } = {},
): Promise<AiCompletion>
```

It calls `client.chat.completions.create({ model, messages, max_tokens })`.

The system prompt is sent as a leading `system` message, which is how the Chat Completions API expects guidance to be delivered. It is **not** also repeated in the user turn — sending it twice would weaken the strict output contracts the search mode relies on. Any `system` role messages passed in `chatMessages` are filtered out for the same reason.

### `finishReason` mapping

The Chat Completions API reports the outcome through `choices[0].finish_reason`. Only `"stop"` carries a complete answer:

| API response | Outcome | Meaning |
|--------------|---------|---------|
| `finish_reason: "stop"` | `finishReason: "stop"` | Full answer |
| `finish_reason: "length"` | throws `AiApiError` | Cut off by the token limit |
| `finish_reason: "content_filter"` / `tool_calls` / no choice | throws `AiApiError` | No usable answer |

An error is thrown rather than returning a partial answer, because the caller cannot tell a truncated reply from a real one — a truncated search result would look like a shorter but valid list. A completed response with empty text also throws.

## The route: `POST /api/ai`

Request body:

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `question` | `string` | yes | The search query or the question to answer. Max 500 characters. |
| `todos` | `string[]` | no | The current todo texts. Max 200 items, each truncated to 200 characters. |
| `mode` | `"search" \| "chat" \| "brainstorm"` | no | Defaults to `"chat"`. Any other value is treated as `"chat"`. |
| `history` | `{ role, content }[]` | no | Earlier turns, oldest first. Only used by the `brainstorm` mode. Max 20 turns, each truncated to 2000 characters. |

Responses:

| Status | Body | When |
|--------|------|------|
| `200` | `{ text, model, usage }` | Success |
| `400` | `{ error }` | Missing question, or invalid JSON |
| `413` | `{ error }` | Question longer than 500 characters |
| `500` | `{ error }` | Unexpected error |
| `502` | `{ error }` | Upstream failure, truncated reply, or a bad API key |

An upstream `401`/`403` is mapped to `502`, because the problem is the server's key, not the client's request.

### Prompts

The system prompt depends on the mode:

- **`search`** — asks the model to reply with the matching todos, most relevant first, one per line, prefixed with a dash, and to reply with exactly `NO_MATCH` if nothing matches. It must never invent todos. Terse output only. Uses an 8192-token budget because the reply can list many todos.
- **`chat`** — asks for a concise answer using only the provided todos, under 120 words, in plain text without Markdown. Uses a 4096-token budget.
- **`brainstorm`** — answers any question, grounding the answer in the todo list when the question is about it. It may not claim to have added, removed or changed a todo — it can only read the list. Under 200 words, plain text. Uses an 8192-token budget.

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

## The client file: `components/AiFeatures.tsx`

Both components are in one file and share two helpers, `readError` and `readText`, that unwrap the route's JSON response and fall back to a generic message when the body is not the expected shape.

`stripMarkdown` removes the `**`/`__` emphasis the model sometimes adds. `AiSearchBar` applies it before checking for the `NO_MATCH` sentinel and before splitting the reply into lines, so a reply like `**NO_MATCH**` is still read as the sentinel and `**Buy milk**` still matches the todo text.

## How the results are used

`AiSearchBar` splits the reply into lines, strips a leading dash or bullet from each, and passes the remaining lines to `TodoApp` via `onResults`. `TodoApp` keeps the result in the `aiMatches` state and filters the visible list by exact match — so a line that does not match a todo exactly simply narrows nothing further. The AI never adds, edits or deletes a todo; it only decides what to show.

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
