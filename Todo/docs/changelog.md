# Changelog

## 2026-12-07

- `.env` files are now git-ignored, and the tracked `Todo/.env` was removed from the repository. Local-only settings such as API keys stay out of version control.
- Added the GitHub issue templates under `.github/ISSUE_TEMPLATE/`, the issue-triage workflow and the Todo release workflow.
- The PR review workflow now reports which step failed instead of failing on a JSON parse error.

- Record the .env git-ignore and the new CI workflows.
- Ci: add issue triage, release and issue-template workflows.
- Add new feature.
- App version is now `0.5.0`.
- Restore the blank line before the 2026-12-01 changelog entry.
- App version is now `0.5.1`.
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
