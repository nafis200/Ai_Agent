# Components

The component files live in `components/`. `TodoApp`, `AiFeatures`, `Brainstorm` and `FeedbackWidget` are client components (`"use client"`). `TodoApp` and `FeedbackWidget` are rendered by `app/page.tsx`; `AiSearchBar` and `AiAssistant` are both defined in `AiFeatures.tsx` and rendered inside `TodoApp`.

`aiReply.ts` is the odd one out: it holds no component, only helpers shared by the client components and the server Route Handler.

## `TodoApp`

`components/TodoApp.tsx`

The main todo list UI, wrapped in `<main className="container">`.

### Props

None.

### Types

```ts
type Todo = { id: string; text: string; done: boolean; createdAt?: string };
type Theme = "dark" | "light";
const LEAVE_MS = 220; // must match the `item-out` animation duration in globals.css
const DATA_URL = "/data.json";
```

`createdAt` is an ISO timestamp set when the todo is created. It is not stored anywhere — the list lives in React memory — but the AI search tool filters on it, so it travels with the todo in the request.

### State

| State | Type | Initial | Purpose |
|-------|------|---------|---------|
| `todos` | `Todo[]` | `[]` | The list |
| `text` | `string` | `""` | Value of the "What needs to be done?" input |
| `query` | `string` | `""` | Plain-text filter applied to the visible list |
| `aiMatches` | `string[] \| null` | `null` | Todo texts the AI picked as relevant; `null` means no AI search is active |
| `theme` | `Theme` | `"dark"` | Current colour theme |
| `leaving` | `Set<string>` | empty set | IDs of todos playing their exit animation |
| `loading` | `boolean` | `true` | Whether the seed list is still being fetched |
| `loadError` | `boolean` | `false` | Whether the seed list failed to load |

### Behaviour

- **Header:** the "📝 Todo" title and a round theme toggle button (🌙 in dark mode, ☀️ in light mode). The button's `aria-label` names the theme it will switch to. The icon is wrapped in `<span className="theme-icon" key={theme}>`; changing the key remounts it, which replays its spin-in animation.
- **Theme sync:** a `useEffect` sets `document.documentElement.dataset.theme` whenever `theme` changes.
- **Seed list:** a `useEffect` fetches `/data.json` on mount and merges the result into `todos`. A todo already in state wins over a seed entry with the same id, so a todo added while the fetch is in flight survives. A malformed or missing file leaves the list empty and sets `loadError`. The seed file carries no dates, so the seeded todos are stamped with the moment they were loaded — a todo without a date would be excluded by every date filter, and the model would report the list as empty.
- **Add form:** the input has `autoFocus`. The Add button is disabled while the trimmed input is empty. `addTodo` calls `preventDefault`, trims the text, ignores empty values, appends the new todo with a `crypto.randomUUID()` id and the current timestamp, and clears the input.
- **List:** each `<li className="item">` gets the extra class `done` when completed. It contains a checkbox label (`toggleTodo`) and a `×` button (`removeTodo`) whose `aria-label` is `Delete "<text>"`.
- **Animated removal:** `removeTodo` and `clearCompleted` both call `animateOut(ids)`. It adds the IDs to `leaving` (which gives each `<li>` the `leaving` class and starts the `item-out` animation), then after `LEAVE_MS` removes the todos from `todos` and the IDs from `leaving`.
- **Filtering:** `visibleTodos` is computed with `useMemo`. If `aiMatches` is set, only todos whose text matches one of the AI-picked strings stay. The comparison is exact but runs on a normalized form of both sides (`normalizeTodoText`): whitespace is collapsed, trailing punctuation is dropped and the text is lowercased, so the model's punctuation drift does not hide a match. The plain-text `query` filter is applied on top of that. Filtering only changes what is *shown*; every todo stays in state.
- **Footer:** shown only when there is at least one todo. It shows "N item(s) left" (with correct singular/plural) and a "Clear completed" button, which is disabled when nothing is done.
- **AI children:** `AiAssistant` and `AiSearchBar` both receive `todos.map(t => t.text)`. `AiSearchBar` gets `onResults={setAiMatches}` and `onClear={() => setAiMatches(null)}`.
- **Brainstorm children:** `Brainstorm` receives the todo texts as `todos` and the structured list as `toolTodos` — `{ id, text, done, createdAt }` per todo. The `toolTodos` list is what the AI search tool searches, so the done flag and the creation date travel with it.

## `AiSearchBar`

`components/AiFeatures.tsx`

A search bar that ranks the todo list with the AI instead of doing a plain substring match. Rendered by `TodoApp`.

### Props

| Prop | Type | Required | Purpose |
|------|------|----------|---------|
| `todos` | `string[]` | yes | Every todo currently in state, as plain text |
| `onResults` | `(matches: string[]) => void` | yes | Called with the todo texts the model picked as relevant |
| `onClear` | `() => void` | yes | Called when the user clears the bar, to restore the full list |

### State

| State | Type | Initial | Purpose |
|-------|------|---------|---------|
| `query` | `string` | `""` | Value of the search input |
| `loading` | `boolean` | `false` | Whether a search is in flight |
| `error` | `string \| null` | `null` | Error message shown below the bar |

### Behaviour

- On submit it POSTs to `/api/ai` with `mode: "search"` and the current todos.
- The reply is passed through `readSearchMatches` (from `components/aiReply.ts`), which strips the Markdown emphasis, reads a reply of exactly `NO_MATCH` as no matches, and otherwise splits the reply into lines with a leading dash or bullet removed and empty lines dropped.
- The `×` button resets the query and calls `onClear`, which restores the full list.

## `AiAssistant`

`components/AiFeatures.tsx`

A floating panel that answers questions about the current todo list. Rendered by `TodoApp`.

### Props

| Prop | Type | Required | Purpose |
|------|------|----------|---------|
| `todos` | `string[]` | yes | Every todo currently in state, as plain text |

### State

| State | Type | Initial | Purpose |
|-------|------|---------|---------|
| `open` | `boolean` | `false` | Whether the panel is expanded |
| `question` | `string` | `""` | Value of the question input |
| `reply` | `string \| null` | `null` | The assistant's last answer |
| `loading` | `boolean` | `false` | Whether a request is in flight |
| `error` | `string \| null` | `null` | Error message shown in the panel |

### Behaviour

- **Closed:** renders only a round ✨ launcher button (`.ai-launcher`).
- **Open:** renders `<aside className="ai">` with a header and a form.
- On submit it POSTs to `/api/ai` with `mode: "chat"` and the current todos.
- The reply is passed through `stripMarkdown` (from `components/aiReply.ts`), which removes `**` and `__` emphasis so the answer renders as plain text.
- A short line reports how many todos are in the list as context.

## `Brainstorm`

`components/Brainstorm.tsx`

A full-screen chat overlay that answers *any* question, using the todo list as context. Unlike `AiAssistant`, which only answers questions about the todos, Brainstorm grounds the answer in the list when the question is about it and answers normally when it is not. It is the chatbot that offers the AI the `search_todos` tool. Rendered by `TodoApp`.

### Props

| Prop | Type | Required | Default | Purpose |
|------|------|----------|---------|---------|
| `todos` | `string[]` | yes | — | Every todo currently in state, as plain text |
| `toolTodos` | `ToolTodo[]` | no | `[]` | The todos with their ids and done flags, so the search tool can filter on them |

### Types

| Type | Shape | Purpose |
|------|-------|---------|
| `Turn` | `{ role: "user" \| "assistant"; content: string; reasoning?: string; toolCalls?: AiToolCall[] }` | One message in the transcript |
| `ToolTodo` | `{ id: string; text: string; done: boolean }` | A todo as the search tool sees it |
| `AiToolCall` | `{ name: string; arguments: string; result: string }` | A tool call the model made |
| `BrainstormProps` | `{ todos: string[]; toolTodos?: ToolTodo[] }` | The component's props |
| `AiReply` | `{ text?: string; reasoning?: string; toolCalls?: AiToolCall[] }` | The shape of a successful reply from the route |

### State

| State | Type | Initial | Purpose |
|-------|------|---------|---------|
| `open` | `boolean` | `false` | Whether the overlay is open |
| `question` | `string` | `""` | Value of the question input |
| `turns` | `Turn[]` | `[]` | The conversation transcript |
| `loading` | `boolean` | `false` | Whether a request is in flight |
| `error` | `string \| null` | `null` | Error message shown in the overlay |
| `mounted` | `boolean` | `false` | Whether the client has mounted, so the portal is safe to render |

### Behaviour

- **Closed:** renders only a 💡 launcher button (`.brainstorm-launcher`).
- **Open:** renders a `role="dialog"` overlay with `aria-modal="true"`, through a portal onto `document.body`.
- The portal is required: the app container has a `transform` animation, and a transformed ancestor becomes the containing block for `position: fixed`, which would size the overlay to the whole page instead of the viewport. `mounted` guards against the portal being rendered during server rendering.
- On submit it POSTs to `/api/ai` with `mode: "brainstorm"`, `useTools: true`, the current todos as `todos`, the structured list as `toolTodos`, and the earlier turns as `history`, so follow-up questions keep their context.
- The history sent back includes the tool calls each turn made, so the model can see what it searched for earlier and build on it.
- The user's question is added to the transcript immediately, so it shows while the model is thinking. If the request fails, it is removed again so the question can be retyped.
- The transcript scrolls to the newest message whenever a turn arrives or the loading state changes.
- `Escape` closes the overlay.
- Replies are passed through `stripMarkdown` (from `components/aiReply.ts`), and the model's `reasoning` is shown in a collapsed `<details>` block titled "Show the AI's thinking".
- **Tool badges:** each tool call is rendered above the answer as a small pill — `🔎 Searched todos for "meeting OR standup"`. The query is read out of the call's JSON arguments; a call with no readable query shows a generic `Searched todos`.
- **Clear** empties the transcript and clears the error. It only appears once there is something to clear.

## `aiReply` helpers

`components/aiReply.ts`

Not a component — a small module with the helpers that turn a model reply into what the user sees.

### Exports

| Export | Signature | Purpose |
|--------|-----------|---------|
| `stripMarkdown` | `(text: string) => string` | Removes the `**`/`__` emphasis the model sometimes adds |
| `readSearchMatches` | `(text: string) => string[]` | Splits a search reply into the todo texts the model picked |
| `normalizeTodoText` | `(text: string) => string` | Collapses whitespace, drops trailing punctuation and lowercases a todo text |
| `matchSearchPicks` | `(picks: string[], todos: string[]) => string[]` | Intersects the model's picks with the todo list |
| `NO_MATCH` | `"NO_MATCH"` | The sentinel the search mode uses when nothing matched |

### Behaviour

`readSearchMatches` applies `stripMarkdown` first, so a reply like `**NO_MATCH**` is still read as the sentinel and `**Buy milk**` still matches the todo text exactly. A reply of `NO_MATCH` yields an empty list; otherwise the reply is split into lines, a leading dash or bullet is stripped from each, and empty lines are dropped.

`matchSearchPicks` intersects the picks with the todo list on the normalized form of both sides. A pick that matches nothing — an invented todo, or a reworded one — narrows nothing.

### Who uses it

`AiSearchBar` and `AiAssistant` import it from `"use client"` components; `app/api/ai/route.ts` imports it on the server to write the search log. That is why the module has no React import and no server-only import — both sides have to be able to load it.

`normalizeTodoText` is re-exported from `AiFeatures.tsx`, because `TodoApp` has always imported it from there.

Because both sides use the same functions, the matches recorded in `chat-logs/` are exactly the list the browser narrowed the visible todos to.

## `FeedbackWidget`

`components/FeedbackWidget.tsx`

A floating feedback form in the bottom-right corner.

### Props

None.

### Constants and types

```ts
const CATEGORIES = [
  { id: "bug", label: "Bug", icon: "🐞" },
  { id: "suggestion", label: "Suggestion", icon: "💡" },
  { id: "praise", label: "Praise", icon: "👍" },
  { id: "other", label: "Other", icon: "💬" },
] as const;

type Category = "bug" | "suggestion" | "praise" | "other";
type Feedback = { id: string; category: Category; rating: number; message: string; name: string; createdAt: Date };
```

### State

| State | Type | Initial | Purpose |
|-------|------|---------|---------|
| `open` | `boolean` | `false` | Whether the panel is expanded |
| `category` | `Category` | `"bug"` | Selected category chip |
| `rating` | `number` | `0` | Selected star rating (0 means no rating) |
| `hover` | `number` | `0` | Star under the mouse, used for the hover preview |
| `message` | `string` | `""` | Feedback text (required) |
| `name` | `string` | `""` | Optional name |
| `submissions` | `Feedback[]` | `[]` | Submitted feedback. Only the setter is used. |
| `sent` | `boolean` | `false` | Shows the thank-you message |

### Behaviour

- **Closed:** renders only a round 💬 launcher button (`.feedback-launcher`). Clicking it sets `open` to `true`.
- **Open:** renders `<aside className="feedback">` with a header. Both the "Share feedback" title button and the `×` button close the panel.
- **Category chips:** a `role="radiogroup"` of buttons with `role="radio"` and `aria-checked`.
- **Stars:** five buttons. Hovering previews the fill. Clicking sets the rating, and clicking the current rating again clears it back to 0.
- **Submit:** disabled until `message.trim()` is non-empty. On submit, the widget appends a `Feedback` object to `submissions`, resets the form fields, and shows "Thanks for your feedback! 🎉" for 2.5 seconds (`setTimeout`). The panel stays open.

> Note: submissions are never read, displayed, sent or persisted. The state is declared as `const [, setSubmissions]`, so feedback is collected and then thrown away. Sending it to a backend is not wired up yet.
>
> Note: the `setTimeout` is not cleared on unmount.
