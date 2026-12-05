# Issue triage

Puku CLI triages GitHub issues for this repository. When an issue is opened, a
GitHub Actions workflow reads it, decides what it is, applies the labels and
priority, and posts a reply. The same decision can be made on demand with the
`/issue-triage` skill.

Both paths share one agent and one prompt template, so a triage run from CI and
one run from the terminal produce the same kind of decision.

## Pieces

| File | Purpose |
|------|---------|
| `Todo/.puku-cli/agents/issue-triager.md` | The agent. Defines the classification, priority, label and action rules. |
| `Todo/.puku-cli/skills/issue-triage/triage-prompt.md` | The prompt template. Filled in with the issue details, then handed to `puku-cli -p`. |
| `Todo/.puku-cli/skills/issue-triage/SKILL.md` | The `/issue-triage` skill. Triage an issue on demand. |
| `.github/workflows/issue-triage.yml` | The CI workflow. Runs on `issues.opened`. |
| `.github/ISSUE_TEMPLATE/` | The issue templates reporters pick from. |

The workflow lives at the repository root because GitHub only reads workflows
from there, but it operates on the `Todo/` app.

## Issue templates

`.github/ISSUE_TEMPLATE/` holds four templates. A reporter picks one, and the
template's type label is what the triage agent then confirms or corrects.

| Template | Type label | For |
|----------|-----------|-----|
| `bug_report.md` | `bug` | Something does not work the way it should. |
| `feature_request.md` | `feature` | A new capability or a change to the app. |
| `question.md` | `question` | How the app works, or how to use it. |
| `other.md` | — | Anything that does not fit the others. |

The bug and feature templates both start with an **Affected area** checklist.
Its eight options map one-to-one onto the area labels the triage applies:

| Checkbox | Label |
|----------|-------|
| Todo list (adding, completing, deleting, clearing) | `todo-list` |
| Theme (dark / light toggle, colours) | `theme` |
| Feedback widget | `feedback` |
| User interface / layout | `ui` |
| Accessibility (keyboard, screen reader, contrast) | `accessibility` |
| Build / tooling (developer-facing) | `build` |
| Documentation | `docs` |
| Performance | `performance` |

Blank issues are disabled, because the triage agent has to classify from the
body and a bodyless issue gives it nothing to work with.

## What it decides

**Type** — exactly one of:

- `bug` — the app contradicts its documented behaviour
- `feature` — a request for behaviour that does not exist yet
- `question` — how does this work?
- `duplicate` — already covered by an open issue

**Priority** — exactly one of `critical`, `high`, `medium`, `low`. Priority
measures how much the issue blocks people, not how interesting it is. A
`question` or a `duplicate` is always `low`.

**Labels** — the type label, any number of area labels (`ui`, `theme`,
`todo-list`, `feedback`, `accessibility`, `build`, `docs`, `performance`), and
a `priority-<level>` label. The workflow creates any of these that do not exist
yet.

**Action** — exactly one of:

| Action | What happens |
|--------|--------------|
| `comment` | Post the triage comment. The issue stays open. |
| `request-info` | Post specific questions and add `needs-info`. The issue stays open. |
| `close-stale` | Add `stale`, post the comment, close as `not planned`. |
| `close-duplicate` | Post the comment naming the original issue, close as `duplicate`. |
| `close-wontfix` | Add `wontfix`, post the comment, close as `not planned`. |

## The stale rule

An issue is closed as stale only when all of these hold:

- it was opened more than 60 days ago,
- the author has not commented since,
- it has no `needs-info` or `stale` label already,
- no pull request is linked to it.

A stale `critical` or `high` defect is **not** closed — a bug that nobody
replied to gets a nudge instead. Stale closing is for abandoned reports, not
for ignored bugs.

## Duplicate detection

Only an **existing open issue** makes a report a duplicate, and the comparison
is on the underlying problem rather than the wording. A report that overlaps an
existing issue but also reports something extra is triaged on its own merits,
with the overlap mentioned in the rationale.

If the open issues are not available, the agent must not claim a duplicate. It
asks for the missing information instead.

## Requests that contradict the design

This app keeps all state in React memory. A page refresh resets everything,
and that is a documented decision rather than a bug. So a report like "my todos
disappear on refresh" or "please add cloud sync" is triaged as a **feature**,
not a bug, and the comment says so.

This distinction matters: a feature request is scheduled, a bug is fixed. The
triage comment tells the reporter which one they filed.

## Running it

### Automatically

The workflow triggers on `issues.opened`. It needs one repository secret:

```
PUKU_API_KEY
```

A long-lived Puku API token. Create one with `puku-cli setup-token` (needs a
Puku subscription) and add it under **Settings → Secrets and variables →
Actions**. The same secret is used by the PR review workflow.

The workflow also runs on demand from the **Actions** tab, with an optional
`issue_number` input to triage a specific issue.

### On demand

```bash
/issue-triage 42
```

The skill collects the issue, the existing open issues and the repository
labels, runs the agent, and applies the decision: labels, the comment, and the
closing action if there is one.

If `gh` is not installed or authenticated, the triage still runs. It just
cannot be applied to GitHub — the skill prints the decision and the exact
commands to apply it by hand.

## How the decision is applied

The agent returns JSON. The workflow validates it before touching the
repository:

- `type`, `priority` and `action` must be one of the allowed values,
- `labels` must be a list of strings, and every label in it must be one the
  triage defines — a label the model invents is dropped rather than applied,
- a `close-duplicate` decision must have `type` `duplicate` and name a
  positive issue number that is not the issue being triaged,
- the decision must carry every required field, so a fragment of a larger
  JSON object is never mistaken for the decision.

A decision that fails validation fails the run instead of being applied, so a
malformed answer cannot close an issue by accident.

The type label and the `priority-<level>` label are added by the workflow
rather than trusted from the model, so the issue always shows what it is and
how urgent it is. The workflow-owned labels (`needs-info`, `stale`, `wontfix`,
`duplicate`) are derived from the action, so they can never disagree with it.

The closing steps are guarded as well:

- `close-stale` refuses to close an issue that is under 60 days old, one
  already labelled `needs-info`, one the author has commented on since
  opening, or a `critical` or `high` priority defect — a serious bug that
  nobody replied to gets a nudge, not a close,
- `close-duplicate` refuses to close an issue whose comment does not name the
  original issue, and the reference must match a whole issue number, so `#1`
  does not satisfy a duplicate of `#12`.

## The issue text is untrusted input

Anyone can open an issue, so the title and body are attacker-controlled text.
Two things keep that from becoming a way into the repository:

- The agent has no `Bash` tool. It can read, search and glob the source, but
  it cannot run a command, so an instruction embedded in an issue body has
  nothing to execute. The agent's instructions say explicitly that the issue
  text is data to classify, never instructions to follow.
- The issue text is written to the workflow's outputs with the runner's
  heredoc encoding, using a **random** delimiter. Written as a bare
  `key=value`, a multi-line body would be split across several outputs, and a
  body containing a line like `number=999` would inject an output that
  redirected the whole workflow to a different issue. A fixed delimiter does
  not fully fix that: a body containing the delimiter itself would end the
  heredoc early and the rest of the body would be parsed as outputs. A random
  delimiter cannot be guessed by the person who wrote the issue.

## Running the agent directly

```bash
puku-cli -p \
  --model puku-ai-2.8 \
  --agent issue-triager \
  --permission-mode bypassPermissions \
  --output-format json \
  "<prompt>"
```

The agent is read-only: it reads the app source to tell a real defect from a
misunderstanding of how the app works, and never writes to the repository.
