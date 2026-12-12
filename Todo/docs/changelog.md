# Changelog

## 2026-12-12

- Added `app/api/ai/chat-log.ts`, which writes the *search* side of every AI exchange to a new `chat-logs/` folder: the query, the todo list that was searched, and what came back. The API key is never written.
- The search bar's matches are recorded in `search-output.json`, and the `search_todos` tool calls the model made in the chat modes are recorded in `tool-searches.json` — the query it sent, the filters it used and the todos that matched. Seeing the searches next to the question makes a wrong answer obvious.
- The route applies the same filter the browser applies to the visible list, so the log records exactly the todos the user saw — a pick that matches nothing narrows nothing, as it does in the app. The model's raw picks are still in `reply.txt`.
- Moved `stripMarkdown`, `readSearchMatches` and `normalizeTodoText` out of `components/AiFeatures.tsx` and `components/Brainstorm.tsx` into a new shared module, `components/aiReply.ts`, and added `matchSearchPicks` there. The Route Handler imports it too, which is why the module has no React or server-only import.
- `chat-logs/` is git-ignored, like `ai-captures/` and `ai-logs/`. Only the 50 most recent call folders are kept; `chat-logs/index.jsonl` keeps one compact line per call so the history can be grepped.

## 2026-12-10

- Added `app/api/ai/tools.ts`, which holds `search_todos` — the one tool the model can call. It searches the todo list the browser sends with the request, because the app keeps its list in React memory and there is no database to query.
- The tool takes a rich text query: quoted phrases, `AND`/`OR`, parentheses to group alternatives, `-term` to exclude a term and `term*` for a prefix match. `AND` binds tighter than `OR`, and a space-separated list of terms is an `AND`, the way a search box behaves.
- The tool paginates. It returns one page at a time (20 by default, 50 at most) along with `total`, `totalPages` and `hasMore`, plus a note telling the model which page to fetch next.
- Added a tool-calling loop to `app/api/ai/route.ts`. When the model asks for the tool, the route runs it, sends the result back and asks again, up to five tool rounds. A model that never stops searching is reported as a runaway search rather than as an empty reply.
- The tool is offered in the `chat` and `brainstorm` modes. The `search` mode does not need it — it already receives the whole list.
- A follow-up question continues the earlier search. The `previousQuery` argument carries the earlier query, and the tool merges it with the current one, so the current query can only narrow the earlier one down. The merged query is reported back as `effectiveQuery` and carried forward, so the topic survives both the next tool call and the next request.
- The query parser keeps its `OR` groups apart instead of flattening them, so `(a OR b)` continued by `(c OR d)` is an intersection and not a union.
- When the model leaves out the done filter, the tool reads it out of the question ("still not done", "what's pending", "already did"), so the answer is about the right todos. The applied filter is reported back to the model.
- `Brainstorm` sends the structured todo list as `toolTodos`, keeps the tool calls of earlier turns in the history, and renders each call as a small badge above the answer — `🔎 Searched todos for "meeting OR standup"`.
- Todos now carry a `createdAt` timestamp so the tool's date filters work. The seed file has no dates, so the seeded todos are stamped with the load time.
- `POST /api/ai` now accepts `toolTodos` and `useTools`, and returns the `toolCalls` the model made.

## 2026-12-09

- Added `app/api/ai/log.ts`, which writes the full AI exchange to a new `ai-logs/` folder: the raw inbound body, the exact payload sent upstream (system prompt included), the provider's raw response body, the timings and the error details. The API key is never written.
- The raw upstream traffic is captured by intercepting `fetch` in the Route Handler. The OpenAI SDK gives no way to read the raw response body, and this is also the only way to keep the provider's own error body, which the SDK discards.
- The request body is now read as text before it is parsed, so a malformed body is recorded instead of being thrown away.
- Only the 50 most recent log folders are kept; the rest are pruned. `ai-logs/index.jsonl` keeps one compact line per call so the history can be grepped.
- Added the missing `Brainstorm` component documentation to `docs/components.md`, and listed the feature on the docs home page.

## 2026-12-08

- Switched the AI backend from the OpenAI Responses API (`gpt-6.2-sol`) to OpenRouter's Chat Completions API (`nvidia/nemotron-3.5-super-vl:free`). The key is now read from `OPENROUTER_API_KEY`.
- Consolidated the AI feature from four files into two: `app/api/ai/route.ts` holds the client and the Route Handler, and `components/AiFeatures.tsx` holds both AI components.
- The AI search now strips the model's Markdown emphasis before matching, and compares the reply against the todo text on a normalized form, so punctuation drift no longer hides a match.
- A reply that was cut off by the token limit is now reported as an error instead of being returned as a partial result.
- Added an AI todo search bar (`AiSearchBar`) that asks the model to rank the todo list by relevance instead of doing a plain substring match.
- Added a floating AI assistant panel (`AiAssistant`) that answers questions about the current todo list.
- Added `app/api/ai/route.ts`, a server-side Route Handler that proxies both features to the OpenRouter API using the `nvidia/nemotron-3.5-super-vl:free` model. The API key is read from `OPENROUTER_API_KEY` on the server and never reaches the browser.
- Added the `openai` dependency, pointed at OpenRouter's Chat Completions gateway.
- `TodoApp` loads its seed todos from `public/data.json` on mount and merges them into state, so a todo added while the fetch is in flight is not lost.
- The visible list is now filtered by both the AI-picked todos and the plain-text search. Filtering only affects what is shown; every todo stays in state.

## 2026-12-07

- `.env` files are now git-ignored, and the tracked `Todo/.env` was removed from the repository. Local-only settings such as API keys stay out of version control.
- Added the GitHub issue templates under `.github/ISSUE_TEMPLATE/`, the issue-triage workflow and the Todo release workflow.
- The PR review workflow now reports which step failed instead of failing on a JSON parse error.

- Record the .env git-ignore and the new CI workflows.
- Ci: add issue triage, release and issue-template workflows.
- Add new feature.
- App version is now `0.5.0`.

## 2026-12-01

- The Add button (`.add-btn`) is now pink/magenta (`--add-btn: #ec4899`, hover `--add-btn-hover: #db2777`) in both the dark and light themes.
- Added `code-reviewer` and `security-reviewer` subagents for Claude Code and Puku CLI, the prompt-log and post-compact hooks, and the `commit-push` and `hello-world` skills.
- App version is now `0.3.0`.

## 2026-11-30

- The Add button (`.add-btn`) uses two new theme variables, `--add-btn` and `--add-btn-hover`, that keep its white label at WCAG AA contrast.
- Documented the MkDocs docs site (`mkdocs.yml`, `docs/requirements.txt`, GitHub Pages workflow) and the git-ignored `.venv/` and `site/` folders.
- App version is now `0.2.0`. Release notes live in `CHANGELOG.md` at the project root.

## 2026-11-26

- Added animations throughout the UI: page and footer fade-in, todos animate in on add and slide out on delete or "Clear completed", animated strike-through on completed todos, checkbox and star "pop", spinning theme icon, hover/press feedback on buttons, focus rings on inputs, and a springier feedback panel, launcher and thank-you message.
- `TodoApp` now has a `leaving` state and an `animateOut` helper, which delay removing todos by `LEAVE_MS` (220ms) so the exit animation can play.
- Animations respect `prefers-reduced-motion`.

## 2026-11-22 — Initial documentation

- Documented the Next.js 15 / React 19 todo app: `TodoApp` (add, toggle, delete, clear completed, dark/light theme) and `FeedbackWidget` (floating feedback form whose submissions are kept in memory only).
- Added `index.md`, `getting-started.md`, `architecture.md`, `components.md`, `styling.md`, and this changelog.
