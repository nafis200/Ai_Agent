# Architecture

## Folder structure

```text
Todo/
├── app/
│   ├── api/
│   │   └── ai/
│   │       ├── capture.ts  # Writes each request/response pair to ai-captures/
│   │       ├── chat-log.ts # Writes the search input/output to chat-logs/
│   │       ├── log.ts      # Writes the full AI exchange to ai-logs/
│   │       ├── route.ts    # POST /api/ai — the only server route (OpenRouter proxy)
│   │       └── tools.ts    # The search_todos tool: rich text query + pagination
│   ├── globals.css        # All styles: theme variables + component classes
│   ├── layout.tsx         # Root layout: <html data-theme="dark">, metadata, imports globals.css
│   └── page.tsx           # Home route "/": renders TodoApp + FeedbackWidget
├── components/
│   ├── aiReply.ts         # Shared reply helpers: stripMarkdown, readSearchMatches
│   ├── AiFeatures.tsx     # AI search bar + AI assistant panel (client component)
│   ├── Brainstorm.tsx     # Full-screen AI chat overlay (client component)
│   ├── FeedbackWidget.tsx # Floating feedback launcher and form (client component)
│   └── TodoApp.tsx        # Todo list UI and theme toggle (client component)
├── public/
│   └── data.json          # Seed todos fetched on mount
├── ai-captures/           # Generated: captured AI request/response dumps (git-ignored)
├── ai-logs/               # Generated: full AI exchange logs (git-ignored)
├── chat-logs/             # Generated: AI search input/output logs (git-ignored)
├── docs/                  # This documentation (MkDocs source)
│   └── requirements.txt   # Python packages for the docs site (not used by the app)
├── next.config.ts         # Empty Next.js config
├── tsconfig.json          # TypeScript config, "@/*" path alias
├── package.json
├── CHANGELOG.md           # Release notes per version (todo-vX.Y.Z tags)
├── mkdocs.yml             # MkDocs config for the docs site
└── readme.md              # Short project intro with a link to the docs
```

`.next/`, `node_modules/`, `next-env.d.ts`, `*.tsbuildinfo`, `ai-captures/`, `ai-logs/` and `chat-logs/` are generated and git-ignored. `.env` files are git-ignored too and hold local-only settings such as API keys — they are never committed. There is also an `image.png` in the root that the code doesn't reference.

> Note: `components/data.json` is an empty leftover object and is not used by the app. The seed list is `public/data.json`.

## How the pieces fit together

```text
app/layout.tsx  (server component: RootLayout)
└── app/page.tsx  (server component: Home, route "/")
    ├── <TodoApp />         "use client"
    │   ├── <AiAssistant />     "use client"
    │   ├── <AiSearchBar />    "use client"
    │   └── <Brainstorm />     "use client"
    └── <FeedbackWidget />  "use client"
```

- `RootLayout` sets page metadata (`title: "Todo"`, `description: "Simple in-memory todo app"`), imports `globals.css`, and renders `<html lang="en" data-theme="dark">`.
- `Home` is the only page route. It renders the two client components next to each other. They don't share props or state.
- `AiAssistant`, `AiSearchBar` and `Brainstorm` are rendered *inside* `TodoApp`, so they receive the current todo texts as a prop.

## State and data flow

All state is local `useState` inside each component. There is no context and no global store.

| Component | State |
|-----------|-------|
| `TodoApp` | `todos: Todo[]`, `text` (input value), `query` (plain text filter), `aiMatches: string[] \| null`, `theme: "dark" \| "light"`, `leaving: Set<string>`, `loading`, `loadError` |
| `AiSearchBar` | `query`, `loading`, `error` |
| `AiAssistant` | `open`, `question`, `reply`, `loading`, `error` |
| `Brainstorm` | `open`, `question`, `turns`, `loading`, `error`, `mounted` |
| `FeedbackWidget` | `category`, `rating`, `hover`, `message`, `name`, `submissions`, `sent`, `open` |

**Theme:** `TodoApp` owns `theme`. A `useEffect` writes it to `document.documentElement.dataset.theme`, and the CSS variables in `globals.css` switch on `[data-theme]`. This is why the theme also restyles `FeedbackWidget`, even though the widget doesn't receive the theme as a prop.

**Todos:** user input → `text` → on submit, `addTodo` appends `{ id: crypto.randomUUID(), text, done: false, createdAt }`. Toggle, remove and clear-completed all derive a new array from the previous one.

**Seed list:** `TodoApp` fetches `/data.json` (from `public/`) on mount and merges the result into `todos`. A todo already in state wins over a seed entry with the same id, so a todo added while the fetch is in flight survives. The seed file carries no dates, so the seeded todos are stamped with the load time.

**Filtering:** the visible list is the intersection of two filters. `aiMatches` holds the todos the AI picked (from `AiSearchBar`, stored as `null` when no AI search is active), and `query` holds the plain text filter. Filtering only affects what is *shown* — every todo stays in state, so clearing a search restores the full list and "Clear completed" still sees everything.

## The AI request path

```text
AiSearchBar / AiAssistant / Brainstorm  "use client"
    └── fetch POST /api/ai  (question + todos + mode [+ toolTodos + useTools + history])
        └── app/api/ai/route.ts          (server component)
            ├── app/api/ai/tools.ts      (the search_todos tool, run when the model calls it)
            ├── app/api/ai/capture.ts    (writes ai-captures/<timestamp>-<mode>/)
            ├── app/api/ai/log.ts        (writes ai-logs/<timestamp>-<mode>/)
            ├── app/api/ai/chat-log.ts   (writes chat-logs/<timestamp>-<mode>/)
            └── OpenRouter API (nvidia/nemotron-3.5-super-vl:free)
```

The client components never import the Route Handler and never read the API key. The Route Handler is the only thing that touches the network, and it reads `OPENROUTER_API_KEY` on the server. See [AI integration](ai.md).

### Shared reply helpers

`components/aiReply.ts` holds the helpers that turn a model reply into what the user sees: `stripMarkdown` (removes `**`/`__` emphasis), `readSearchMatches` (splits a search reply into the todo texts the model picked, treating `NO_MATCH` as no matches), `normalizeTodoText` (the normalized form both sides compare on) and `matchSearchPicks` (intersects the picks with the todo list).

The module is plain TypeScript with no React and no server-only imports, so it is imported both by the client components and by the Route Handler. That is deliberate: the route parses and filters the search reply with the same functions the browser does, so the search log always records exactly the list the user saw.

### The search tool

`app/api/ai/tools.ts` holds `search_todos`, the one tool the model can call. It is offered to the model in the `chat` and `brainstorm` modes, and it searches the todos the browser sent with the request — the app keeps its list in React memory, so there is no database for the tool to query.

The route runs the tool when the model asks for it, sends the result back, and asks the model again, up to five tool rounds. See [AI integration](ai.md) for the query syntax, the pagination and the follow-up handling.

### Captures

Each call is also written to `ai-captures/` on the server: a folder per exchange with `request.json`, `request.txt` and `response.json`. The captures hold the *effective* request — the todos after filtering and truncation, the mode after normalization — so they show what the model really received. The writes are best-effort and swallow their own errors, so a capture failure can never break an AI reply.

### Logs

A second folder, `ai-logs/`, holds the *whole* exchange: the raw inbound body, the exact payload sent upstream (system prompt included), the provider's raw response body, the timings and the error details. The raw upstream traffic is captured by intercepting `fetch` in the Route Handler — the OpenAI SDK gives no way to read the raw response body, and this is also the only way to keep the provider's own error body. The API key is never logged: the request headers that carry it are deliberately left out, and anything key-shaped is redacted as a safety net.

Only the 50 most recent call folders are kept. The writes are best-effort, like the captures'.

This is a local debugging aid, not persistence: the folder is git-ignored, it is never read back by the app, and deleting it loses nothing.

### Search logs

A third folder, `chat-logs/`, records the *search* side of each exchange: what was searched for and what came back. It is the third sibling of `ai-captures/` (the effective request and the reply body) and `ai-logs/` (the whole exchange, including the raw upstream traffic).

Two kinds of record end up there:

- The **search bar** (`mode: "search"`): the user's query, the list that was searched, and the matching todos the model replied with — the same list the browser narrowed the visible todos to.
- The **`search_todos` tool calls** the model made in the chat modes: the query it sent, the filters it used and the todos that matched.

The tool calls are the interesting half: they show what the model *actually* looked up, which is not always what the user asked for. Seeing them next to the question makes a wrong answer obvious.

Each call writes a folder with `meta.json`, `search-input.json`, `search-output.json` (search mode), `tool-searches.json` (chat modes), `reply.txt`, `error.json` (failures only) and `summary.txt`. A flat `chat-logs/index.jsonl` holds one compact line per call, and `chat-logs/latest.txt` names the most recent one. As with the other two folders, only the 50 most recent call folders are kept, and the writes are best-effort.

## Persistence

Nothing persists. There is no `localStorage` or cookie, and no backend or database. Reloading the page resets the todos, the feedback submissions and the theme back to dark.

The one exception is the AI features, which send the current todo list to the OpenRouter API to get an answer. That request is made per use and nothing is stored on either side.

