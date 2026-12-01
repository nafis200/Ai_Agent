# Getting started

## Prerequisites

- Node.js: Next.js 15 needs Node 18.18 or newer. The project pins `@types/node` 22, so Node 22 is a safe choice.
- npm (the repo includes `package-lock.json`)

## Install

```bash
npm install
```

## Scripts

All scripts are defined in `package.json`.

| Script | Command | What it does |
|--------|---------|--------------|
| `npm run dev` | `next dev` | Starts the development server with hot reload |
| `npm run build` | `next build` | Creates an optimised production build in `.next/` |
| `npm run start` | `next start` | Serves the production build (run `build` first) |

There are no `lint` or `test` scripts.

## Local development

```bash
npm run dev
```

Then open <http://localhost:3000>. 3000 is the Next.js default port; the project doesn't change it. To use a different port, run `npm run dev -- -p 4000`.

## Configuration

- `next.config.ts`: empty `NextConfig`, so all Next.js defaults apply.
- `tsconfig.json`: strict mode, `moduleResolution: "bundler"`, and the path alias `@/*` → project root (for example, `import TodoApp from "@/components/TodoApp"`).
- No environment variables are used.

## Documentation site

The `docs/` folder is also published as a website with [MkDocs](https://www.mkdocs.org/) and the Material theme, configured in `mkdocs.yml`. This is Python tooling and is separate from the app.

```bash
python3 -m venv .venv
.venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs serve    # preview at http://127.0.0.1:8000
.venv/bin/mkdocs build    # writes the static site to site/
```

`.venv/` and `site/` are git-ignored. On every push to `main` that touches `Todo/docs/**` or `Todo/mkdocs.yml`, the GitHub Actions workflow `.github/workflows/todo-docs.yml` (in the repo root) runs `mkdocs build --strict` and deploys to GitHub Pages at <https://nafis200.github.io/Ai_Agent/>. When you add a docs page, add it to `nav` in `mkdocs.yml` too.
