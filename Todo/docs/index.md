# Todo

A small single-page todo app built with Next.js (App Router) and React. Everything runs in the browser and all state lives in React memory, so refreshing the page clears the list.

## Features

- Add todos (empty or whitespace-only input is ignored)
- Mark todos done or not done with a checkbox; done items are struck through
- Delete individual todos
- "N items left" counter and a "Clear completed" button
- Dark / light theme toggle (starts in dark mode)
- AI todo search: a search bar that asks the model to pick the relevant todos instead of doing a plain substring match
- AI assistant: a floating panel that answers questions about the current todo list
- Brainstorm: a full-screen chat overlay that answers any question, with the todo list as context and earlier turns kept so follow-up questions stay coherent. The AI can call the `search_todos` tool to look things up — a rich text query (phrases, `AND`/`OR`, `-term`, `term*`) with pagination, so it can page through a long list instead of guessing
- Floating feedback widget: pick a category, give a 0–5 star rating, write a message and an optional name. Submissions are only kept in memory and are not sent anywhere.

The three AI features are the only part of the app that talks to the network. They call the OpenRouter API from a server-side Route Handler, so the API key never reaches the browser. Every AI call is also written to disk in three git-ignored debug folders — `ai-captures/` (the effective request), `ai-logs/` (the whole exchange) and `chat-logs/` (the search input and output). See [AI integration](ai.md).

## Tech stack

| Package | Version |
|---------|---------|
| `next` | 15.5.29 |
| `react` | 19.1.1 |
| `react-dom` | 19.1.1 |
| `openai` | 7.71.0 |
| `typescript` (dev) | 5.9.2 |
| `@types/node` (dev) | 22.18.6 |
| `@types/react` (dev) | 19.1.13 |
| `@types/react-dom` (dev) | 19.1.9 |

Styling is plain global CSS (`app/globals.css`) with CSS variables. There is no CSS framework, no database, and no test setup.

## Documentation

- [Getting started](getting-started.md): install, scripts, local dev
- [Architecture](architecture.md): folder layout, data flow, state
- [AI integration](ai.md): the OpenRouter API route, the `search_todos` tool, prompts, limits and the debug logs
- [Components](components.md): `TodoApp`, `AiSearchBar`, `AiAssistant`, `Brainstorm`, `FeedbackWidget` and the shared `aiReply` helpers
- [Styling](styling.md): theme variables and CSS classes
- [Issue triage](issue-triage.md): how Puku CLI classifies and labels issues
- [Changelog](changelog.md)
