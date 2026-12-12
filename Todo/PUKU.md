# PUKU.md

Guidance for Puku CLI when working in this project.

## Project overview

A single-page todo app built with **Next.js 15 (App Router)**, **React 19** and **TypeScript** (strict). Users can add, complete, delete and clear todos, toggle dark/light theme, search their todos with AI, ask the AI about their list, and send feedback through a floating widget.

All state lives in React memory. There is no database or `localStorage`, so a page refresh resets everything. Keep it that way unless asked to add persistence.

The one exception is the AI feature: `app/api/ai/route.ts` is a Route Handler that proxies three AI features to the OpenRouter API (`nvidia/nemotron-3.5-super-vl:free`). It reads `OPENROUTER_API_KEY` from the environment on the server, so the key never reaches the browser. This is the only outbound network call in the app.

Each call is also dumped to `ai-captures/<timestamp>-<mode>/` (a git-ignored local folder) with `request.json`, `request.txt` and `response.json`, written by `app/api/ai/capture.ts`. The capture holds the *effective* request — the todos after filtering and truncation — and its writes are best-effort, so a failed write never breaks an AI reply.

A second, fuller log lives in `ai-logs/<timestamp>-<mode>/` (also git-ignored), written by `app/api/ai/log.ts`. It records the *whole* exchange: the raw inbound body, the exact upstream request payload (system prompt included), the provider's raw response body, timings and errors. It never contains the API key — the request headers that carry it are deliberately not logged.

A third log lives in `chat-logs/<timestamp>-<mode>/` (also git-ignored), written by `app/api/ai/chat-log.ts`. It records the *search* side of each exchange: the query, the todo list that was searched, the matched todos the search bar showed, and the `search_todos` tool calls the model made in the chat modes. The search reply is parsed and filtered on the server with `readSearchMatches` and `matchSearchPicks` from `components/aiReply.ts` — the same helpers the browser uses — so the log records exactly the list the user saw.

## Commands

```bash
npm install      # install dependencies
npm run dev      # dev server at http://localhost:3000
npm run build    # production build (also the type check, run it after changes)
npm run start    # serve the production build
```

There is no lint script, no test framework and no formatter configured. Use `npm run build` (or `npx tsc --noEmit`) to verify changes.

## Structure

```text
app/
  layout.tsx            # Root layout: metadata, <html data-theme="dark">, imports globals.css
  page.tsx              # Only route "/": renders <TodoApp /> and <FeedbackWidget />
  globals.css           # ALL styles: theme CSS variables + component classes
  api/ai/route.ts       # POST /api/ai — the only server route: OpenRouter client + handler
  api/ai/capture.ts     # Writes each request/response pair to ai-captures/ (local, git-ignored)
  api/ai/log.ts         # Writes the full AI exchange to ai-logs/ (local, git-ignored)
  api/ai/chat-log.ts    # Writes the search input/output to chat-logs/ (local, git-ignored)
components/
  TodoApp.tsx           # Todo list + theme toggle (client component)
  AiFeatures.tsx        # AI search bar + AI assistant panel (client component)
  Brainstorm.tsx        # Full-screen AI chat overlay (client component)
  FeedbackWidget.tsx    # Floating feedback launcher/form (client component)
  aiReply.ts            # Shared reply helpers (stripMarkdown, readSearchMatches) — used by the client and the route
docs/                   # Project documentation (maintained by the document-project skill)
.claude/skills/         # Claude Code project skills (document-project)
.puku-cli/skills/       # Puku CLI project skills (document-project)
```

Generated and git-ignored: `.next/`, `node_modules/`, `next-env.d.ts`, `*.tsbuildinfo`, `ai-captures/`, `ai-logs/`, `chat-logs/`. Don't edit them.

## Architecture notes

- `app/layout.tsx` and `app/page.tsx` are server components. Interactive components go in `components/` and start with `"use client"`.
- State is local `useState` per component. No context, global store or data fetching. `TodoApp` and `FeedbackWidget` share nothing via props.
- **Theme:** `TodoApp` owns `theme` and writes it to `document.documentElement.dataset.theme` in a `useEffect`. CSS variables in `globals.css` switch on `[data-theme="dark" | "light"]`, which is how the theme also restyles `FeedbackWidget`.
- IDs come from `crypto.randomUUID()`.
- State updates are immutable (`setX(prev => ...)` with `map`/`filter`/spread).

## Conventions

- TypeScript strict mode; type props and state explicitly (`type Todo = {...}`), use `as const` for fixed option lists.
- Import with the `@/*` path alias (e.g. `@/components/TodoApp`).
- Styling: plain global CSS in `app/globals.css` only. No Tailwind, CSS modules or CSS-in-JS. Use the existing CSS variables (`--bg`, `--surface`, `--border`, `--text`, `--muted`, `--accent`, ...) and define any new color for **both** dark and light themes.
- Accessibility: icon-only buttons need `aria-label`; use `type="button"` on non-submit buttons; keep existing `role`/`aria-*` patterns.
- Function components with default exports, one component per file in `components/` — except `AiFeatures.tsx`, which holds both AI components as named exports because they share the same endpoint and helpers.
- Don't add dependencies without asking.

## Documentation

- User-facing docs live in [docs/](docs/) (start at [docs/index.md](docs/index.md)); [readme.md](readme.md) is a short intro.
- After code changes that affect features, structure or styling, update the docs with the `/document-project` skill (it tracks state in `docs/.doc-state.json`).
- `instruction.md` and `image.png` are personal class notes, not part of the app. Ignore them.

## Don't

This project is a **frontend-only app with no database and no persistence** and must stay that way. Never turn it into a backend or connect it to an online database, even if a task seems to call for it. If a request would need any of the items below, stop and tell the user instead of implementing it.

- Don't add a backend beyond the existing AI Route Handler: no new API routes (`app/api/`), Server Actions (`"use server"`), middleware, or a custom/Express server.
- Don't add an online or remote database or backend-as-a-service: no Supabase, Firebase, MongoDB/Atlas, PlanetScale, Neon, Postgres, MySQL, Redis, Prisma, Drizzle, Mongoose, or similar.
- Don't send todo or feedback data over the network: the AI Route Handler is the only permitted outbound call, and no `fetch`/axios calls to save or load todos or feedback, no third-party form or analytics services.
- Don't add authentication, user accounts, sessions, or cookies.
- Don't add environment secrets or `.env` files for database credentials, or commit `.env` files.
- Don't add dependencies without asking (see Conventions).
- Don't add Tailwind, CSS modules or CSS-in-JS.
- Don't edit generated files (`.next/`, `node_modules/`, `next-env.d.ts`, `*.tsbuildinfo`).
- Don't treat `instruction.md` or `image.png` as project files.
- Don't update the documentation (`docs/`, `readme.md`, `CHANGELOG.md`) while writing code or making other changes — only update docs when the user explicitly asks (e.g. runs `/document-project`).

If persistence is ever requested, the only allowed option is browser-local storage (`localStorage`/IndexedDB), and only after the user explicitly asks for it.

## Git

The git repository root is the parent folder (`Ai_Agent/`), which also holds other class projects. Keep commits scoped to `Todo/` unless asked otherwise.

## Skills

SKILL.md files for Puku CLI belong in `.puku-cli/skills/<skill-name>/SKILL.md` (project) or `~/.puku-cli/skills/<skill-name>/SKILL.md` (global). Do not write them to `.claude/skills/`.

## PR review

Pull requests are reviewed by Puku CLI itself, not by a GitHub-hosted model.

- `.github/workflows/pr-review.yml` (repo root) runs on every PR that touches `Todo/`. It checks out the PR, runs `puku-cli -p` with the `code-reviewer` agent, posts the report as a PR comment, and adds the verdict to the job summary.
- The prompt lives in `.puku-cli/skills/pr-review/review-prompt.md`, so the CI review and the `/pr-review` skill produce the same report.
- `/pr-review` does the same thing on demand and can post the result as a PR comment.

The verdict (`MERGE`, `MERGE WITH CHANGES` or `DO NOT MERGE`) is **computed from the report's findings and checks**, not read from the model's own verdict line: a High finding means `DO NOT MERGE`, a Medium finding or a failed check means `MERGE WITH CHANGES`, anything else means `MERGE`.

CI needs one repository secret, `PUKU_API_KEY`, holding a long-lived Puku API token (create one with `puku-cli setup-token`).

## Issue triage

GitHub issues are triaged by Puku CLI itself, not by a GitHub-hosted model.

- `.github/workflows/issue-triage.yml` (repo root) runs on `issues.opened`. It collects the issue, the open issues and the repository labels, runs `puku-cli -p` with the `issue-triager` agent, applies the type/area/priority labels and posts a triage comment — or asks for more info, or closes the issue as stale, duplicate or wontfix.
- The prompt lives in `.puku-cli/skills/issue-triage/triage-prompt.md`, so the CI triage and the `/issue-triage` skill produce the same decision.
- `/issue-triage` does the same thing on demand and can post the result to the issue.

The agent returns JSON (`type`, `priority`, `labels`, `action`, `questions`, `duplicate_of`, `comment`, `rationale`). The workflow **validates it before applying anything**: an unknown type, priority or action, a non-list `labels`, a label outside the allowed set, or a `close-duplicate` that is not a `duplicate` or has no valid `duplicate_of` fails the run instead of touching the issue. The type label and the `priority-<level>` label are added by the workflow, not trusted from the model, and the workflow-owned labels (`needs-info`, `stale`, `wontfix`, `duplicate`) are derived from the action so they can never disagree with it.

Closing rules are deliberately narrow, and the workflow enforces them rather than trusting the model. An issue is closed as stale only when it is over 60 days old, the author never replied, it is not already labelled `needs-info` or `stale`, no PR is linked, and it is not a `critical` or `high` defect — a serious bug that nobody replied to gets a nudge instead. A report is only a duplicate when an existing **open** issue covers the same underlying problem, and the closing comment must name that issue.

The issue text is untrusted input: anyone can open an issue. The agent therefore has no `Bash` tool, so an instruction embedded in an issue body has nothing to execute, and the issue text is written to the workflow outputs with the runner's heredoc encoding using a random delimiter, so a body cannot inject a workflow output.

Because this app keeps all state in React memory, reports about persistence ("my todos vanish on refresh", "add cloud sync") are triaged as **feature**, not bug — the app's no-persistence rule is a documented decision.
