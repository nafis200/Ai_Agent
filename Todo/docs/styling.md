# Styling

All styles are in one global stylesheet, `app/globals.css`, which `app/layout.tsx` imports. There are no CSS Modules, Tailwind or CSS-in-JS.

## Themes and CSS variables

Theme colours are CSS custom properties. They switch based on the `data-theme` attribute on `<html>`:

- `app/layout.tsx` renders `data-theme="dark"` on the server.
- `TodoApp` updates the attribute when the user toggles the theme.
- `:root` shares the dark values, so dark is also the fallback.

| Variable | Dark | Light | Used for |
|----------|------|-------|----------|
| `--bg` | `#161a2b` | `#f4f5fa` | Page background; feedback input background |
| `--bg-gradient` | `#1b2033 → #12151f` | `#f7f8fc → #eceef6` | Body background image |
| `--surface` | `#252a3d` | `#ffffff` | Inputs, list items, feedback panel |
| `--border` | `#353b52` | `#dde0ea` | Borders; empty stars |
| `--text` | `#e8eaf2` | `#1d2133` | Main text |
| `--muted` | `#9aa0b4` | `#6b7185` | Placeholders, done items, secondary text |
| `--accent` | `#6c5ce7` | `#6c5ce7` | Buttons (except Add), focus borders, checkbox, active chip |
| `--accent-hover` | `#7d6ff0` | `#5a4ad6` | Hover state of accent buttons |
| `--add-btn` | `#ec4899` | `#ec4899` | Background of the pink Add button (`.add-btn`) and its hover glow |
| `--add-btn-hover` | `#db2777` | `#db2777` | Hover background of the Add button |
| `--toggle-bg` | `#2d3348` | `#e6e8f1` | Theme toggle; inactive chips |

The Add button colours were chosen so its white label meets WCAG AA contrast (at least 4.5:1) in both themes, including on hover. Pick a dark enough pink if you change them.

Hard-coded colours: `#fff` for text on accent and Add buttons, `#f5b301` for filled stars, `#e5484d` for the hovered delete button, and `rgba(0,0,0,…)` for shadows. Accent glows are made with `color-mix()` from `--accent`, so they follow the theme.

To add a new theme, add a `[data-theme="<name>"]` block that defines every variable above, and extend the `Theme` type and toggle in `TodoApp`.

## Base styles

- `* { box-sizing: border-box }`
- `body`: system font stack, 14px, theme background and text. Background and colour change with a 0.2s transition when the theme switches.
- `button`: inherits the font and uses `cursor: pointer` (`not-allowed` when disabled).

## Class naming

Classes are flat and kebab-case, grouped by component. State is shown with modifier classes such as `.done`, `.active` and `.filled`, not with BEM.

| Area | Classes |
|------|---------|
| Layout (`TodoApp`) | `.container` (max-width 440px, centred), `.header`, `.theme-toggle`, `.theme-icon` |
| Add form | `.add-form`, `.add-input`, `.add-btn` |
| List | `.list`, `.item`, `.item.done`, `.item.leaving`, `.item-label`, `.item-text`, `.remove-btn` |
| Footer | `.footer`, `.clear-btn` |
| AI search (`AiSearchBar`) | `.ai-search`, `.ai-search-form`, `.ai-search-icon`, `.ai-search-input`, `.ai-search-clear`, `.ai-search-btn` |
| AI assistant (`AiAssistant`) | `.ai`, `.ai-header`, `.ai-title`, `.ai-close`, `.ai-form`, `.ai-reply`, `.ai-context`, `.ai-launcher` |
| Brainstorm (`Brainstorm`) | `.brainstorm-launcher`, `.brainstorm-overlay`, `.brainstorm-header`, `.brainstorm-title`, `.brainstorm-actions`, `.brainstorm-clear`, `.brainstorm-close`, `.brainstorm-transcript`, `.brainstorm-empty`, `.brainstorm-turn`, `.brainstorm-turn.user`, `.brainstorm-turn.assistant`, `.brainstorm-bubble`, `.brainstorm-reasoning`, `.brainstorm-thinking`, `.brainstorm-tools`, `.brainstorm-tool`, `.brainstorm-form`, `.brainstorm-input`, `.brainstorm-send` |
| Feedback (`FeedbackWidget`) | `.feedback`, `.feedback-header`, `.feedback-title`, `.feedback-close`, `.feedback-launcher`, `.feedback-form`, `.chips`, `.chip`, `.chip.active`, `.stars`, `.star`, `.star.filled`, `.feedback-input`, `.feedback-textarea`, `.feedback-send`, `.feedback-thanks` |
| Shared | `.status`, `.status.error` (used by both AI components for their status and error messages) |

The AI components reuse `.feedback-input` and `.feedback-send` from the feedback widget, so their form fields match the rest of the UI.

The Brainstorm overlay is the only full-screen surface in the app: `.brainstorm-overlay` is `position: fixed; inset: 0` with `z-index: 30`, and it fills the viewport with the theme background and gradient. The transcript is the scrolling middle section (`.brainstorm-transcript`), the header and the input form are fixed above and below it.

`.brainstorm-tool` is the small pill that shows a tool call above the AI's answer. It is a rounded border-only badge using `--border`, `--toggle-bg` and `--muted`, so it reads as a quiet annotation rather than part of the conversation. The list of them (`.brainstorm-tools`) is a column above the answer bubble.

## Animations

All keyframes except `feedback-in` are in the "Animations" section at the end of `globals.css`.

| Keyframes | Used by | Effect |
|-----------|---------|--------|
| `fade-up` | `.container`, `.footer` | Fade in while sliding up 12px on first render |
| `item-in` | `.item` | New todo fades and drops into place (0.3s) |
| `item-out` | `.item.leaving` | Deleted todo fades and slides right (0.22s, must match `LEAVE_MS` in `TodoApp`) |
| `check-pop` | checked checkbox, selected star | Quick scale "pop" |
| `spin-in` | `.theme-icon` | Theme icon spins and grows in when the theme changes |
| `feedback-in` | `.feedback`, `.ai` | Panel springs up from the bottom right |
| `launcher-in`, `pulse` | `.feedback-launcher`, `.ai-launcher` | Launcher pops in, then pulses an accent ring 3 times |
| `thanks-in` | `.feedback-thanks` | Thank-you message springs in |

The AI panel and launcher reuse the feedback widget's keyframes rather than defining their own.

Transitions:

- **Done todos:** the strike-through is a `background-image` line on `.item-text` that grows from `background-size: 0% 1px` to `100% 1px`, so it draws across the text instead of appearing at once. (`text-decoration` can't be animated.)
- **Hover and press:** list items, the Add and Send buttons, the theme toggle, the launcher, chips and stars move or scale slightly on hover and shrink on `:active`. The `×` buttons rotate 90°, and the todo `×` turns red (`#e5484d`).
- **Focus:** inputs show a soft accent ring (`box-shadow` with `color-mix(in srgb, var(--accent) 25%, transparent)`).

`@media (prefers-reduced-motion: reduce)` cuts every animation and transition to near zero for users who ask for less motion.

## Responsive behaviour

There are no layout breakpoints (the only media query is `prefers-reduced-motion`). The layout adapts through:

- `.container` with `max-width: 440px` and 16px side padding
- `.feedback` with `width: 300px; max-width: calc(100vw - 32px)`
- `.ai` with `width: 320px; max-width: calc(100vw - 32px)`
- `min-width: 0` and `overflow-wrap: anywhere` so long todo text wraps

Three panels are `position: fixed` (`z-index: 10`): the feedback panel and the AI panel. The feedback launcher sits at the bottom right, and the AI launcher is next to it at `right: 78px`, so the two round buttons sit side by side. The AI panel opens above the launchers at `bottom: 80px`. On narrow screens they can cover the bottom of the todo list.

A third launcher, the Brainstorm one, sits at `right: 140px` — the third slot in that row of round buttons. Its overlay is `z-index: 30`, so it covers the launchers and the panels when it is open.
