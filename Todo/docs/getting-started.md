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

### Environment variables

The app reads one environment variable, and only the AI features need it:

| Variable | Required | Purpose |
|----------|----------|---------|
| `OPENROUTER_API_KEY` | For the AI features | Key for the OpenRouter API. Read on the server only — see [AI integration](ai.md). |

Put it in a `.env` file in the project root:

```bash
# .env  (git-ignored — never commit this file)
OPENROUTER_API_KEY="sk-or-v1-..."
```

Create a key at <https://openrouter.ai/settings/keys>. Without it the app still runs — the todo list, theme and feedback widget all work — but the AI search and assistant return an error.

## Documentation site

The `docs/` folder is also published as a website with [MkDocs](https://www.mkdocs.org/) and the Material theme, configured in `mkdocs.yml`. This is Python tooling and is separate from the app.

```bash
python3 -m venv .venv
.venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs serve    # preview at http://127.0.0.1:8000
.venv/bin/mkdocs build    # writes the static site to site/
```

`.venv/` and `site/` are git-ignored. On every push to `main` that touches `Todo/docs/**` or `Todo/mkdocs.yml`, the GitHub Actions workflow `.github/workflows/todo-docs.yml` (in the repo root) runs `mkdocs build --strict` and deploys to GitHub Pages at <https://nafis200.github.io/Ai_Agent/>. When you add a docs page, add it to `nav` in `mkdocs.yml` too.

## Releases

The GitHub Actions workflow `.github/workflows/todo-release.yml` (in the repo root) releases the app on every push to `main` that touches `Todo/`. It uses [conventional-changelog-action](https://github.com/TriPSs/conventional-changelog-action) and [Conventional Commits](https://www.conventionalcommits.org/) messages.

**What it does:**

1. Works out the next version from the commits since the last `todo-v*` tag — a breaking change means a major release, a `feat:` a minor one, anything else a patch.
2. Updates the `version` field of `package.json` and `package-lock.json`.
3. Prepends an entry to `CHANGELOG.md` and to this site's [`changelog.md`](changelog.md).
4. Commits as `chore(release): todo-v<version> [skip ci]`, tags it `todo-v<version>`, and pushes both.
5. Opens a **draft** GitHub release for that tag, so it can be reviewed before it is published.

**Writing commit messages.** The commit type decides both the changelog section and the version bump:

| Commit | Changelog section | Version bump |
|--------|-------------------|--------------|
| `feat(scope): ...` | Features | minor |
| `fix(scope): ...` | Bug Fixes | patch |
| `docs(scope): ...` | Documentation | patch |
| `style(scope): ...` | Styling | patch |
| `chore(scope): ...` | Other | patch |
| `feat(scope)!: ...` | Features, and a breaking-change note | major |

Commits that only touch other projects in the repository are ignored, and a push with nothing release-worthy leaves the version untouched.

**Draft releases.** The tag and the commit are pushed automatically, but the release itself stays a draft until you publish it on the [releases page](https://github.com/nafis200/Ai_Agent/releases). Because the tag already exists, a draft can also be discarded without touching git.

**Helper scripts.** The workflow relies on two scripts in `.github/scripts/` at the repo root: `keepachangelog.config.js` (keeps the generated changelog in the hand-written style used here) and `update-docs-changelog.js` (the pre-commit hook that syncs the lockfile and updates the site changelog). Both must be committed — the action fails silently if the hook script is missing.
