# Todo

A small single-page todo app built with Next.js 15 (App Router) and React 19. You can add, complete, delete and clear todos, switch between a dark and light theme, search your todos with AI, ask the AI about your list, chat with the AI in a full-screen Brainstorm overlay that can search your list with a rich text query, and send feedback through a floating widget. All state lives in React memory, so refreshing the page clears everything.

## Quick start

```bash
npm install
npm run dev
```

Then open <http://localhost:3000>.

The AI features need an OpenRouter API key in a `.env` file (git-ignored):

```bash
OPENROUTER_API_KEY="sk-or-v1-..."
```

Everything else works without it.

## Documentation

See [docs/index.md](docs/index.md).

