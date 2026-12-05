# PR review prompt

This is the prompt handed to `puku-cli -p` (headless mode). It is shared by the
`/pr-review` skill and by the `pr-review` GitHub Actions workflow, so both
produce the same kind of report.

Keep it self-contained: the agent starts with no conversation history, so
everything it needs must be in the prompt.

## Template

```text
You are reviewing a pull request in the repository at the current working
directory. The git root is the parent folder (`Ai_Agent/`), which holds several
class projects; the app under review lives in `Todo/`.

The pull request is #<PR_NUMBER> ("<PR_TITLE>").

Base branch: <BASE_REF>
Head branch: <HEAD_REF>

Get the diff with:

    git diff <BASE_SHA>...<HEAD_SHA> -- Todo/

Read the full changed files, not just the hunks, so you understand the state
flow and rendering. Ignore generated files (`.next/`, `node_modules/`,
`next-env.d.ts`, `*.tsbuildinfo`) and personal notes (`instruction.md`,
`image.png`).

Follow the project conventions in `PUKU.md` and review for correctness,
React/TypeScript quality, accessibility and the architecture rules (this app is
frontend-only and offline: no API routes, no Server Actions, no remote
database, no network calls for app data, no auth, no new dependencies).

Run `npx tsc --noEmit` in `Todo/` and include the result. Do not run
`npm run build` (it writes `.next/`).

Also run `npm audit --omit=dev` in `Todo/` and report any high or critical
advisory in a dependency that this PR added or changed.

## Output format

Reply with **only** the Markdown report below, no preamble, no code fences
around the whole thing, and no closing remarks.

### Verdict

<!-- One of exactly these, on its own line, and nothing else on that line:
MERGE | DO NOT MERGE | MERGE WITH CHANGES -->

<!-- Then one sentence explaining the verdict. -->

### Summary

<!-- Two to four sentences: what this PR does and whether it does it correctly. -->

### Findings

<!-- Most severe first. One block per finding, in this shape:

1. **[Bug|Convention|Accessibility|Security|Quality]** · <severity> · <Confirmed|Plausible>
   - `path/to/file.tsx:LINE` — what is wrong, and the concrete failure scenario.
   - Fix: the specific minimal change.
-->

<!-- If there are no findings, write exactly: No issues found. -->

### Checks

- Type check (`npx tsc --noEmit`): pass | FAIL (<errors>)
- Architecture rules (no backend/DB/network/auth/new deps): pass | FAIL (<where>)
- Dependency audit (`npm audit --omit=dev`): pass | FAIL (<advisories>)
- Docs need updating: yes (<what>) | no

### How it works

<!-- One short paragraph: how the changed code behaves at runtime, from the
user's point of view. Explain what the PR actually does in this app. -->
```

## Rules for the reviewer

### Severity rubric

Severity is decided by the rubric below, not by how important the issue feels.
Apply it literally — the same issue must always get the same severity, or the
verdict is not reproducible.

| Severity | Use when |
|----------|----------|
| **High** | The change breaks the app for a user in a normal flow: a wrong result, data loss, a crash, a broken build, or a security hole. The failure is reachable by doing the ordinary thing the feature is for. |
| **Medium** | The change is wrong in a way that needs an unusual combination to trigger, breaks a documented project convention, or leaves a real defect that a reviewer would ask to be fixed before merging. |
| **Low** | Correctness is unaffected. Style, naming, minor duplication, optional polish, or a latent issue that no current code path can reach. |

A latent defect that **no current code path can reach** is **Low**, not High —
say so in the finding. A latent defect that a small, plausible change could
reach is **Medium**.




### Confirmed vs Plausible

- **Confirmed** — you can point to the exact code path that produces the wrong
  result. State that path in the finding.
- **Plausible** — the code looks wrong but you could not trace a concrete
  failing path. Say what you could not verify.

### The verdict is derived, not felt

Work out the verdict from the findings and the checks using this table, and
then write it. Do not pick a verdict first and work backwards.

| Condition | Verdict |
|-----------|---------|
| Any finding is **High** | `DO NOT MERGE` |
| Any finding is **Medium**, or any check is `FAIL` | `MERGE WITH CHANGES` |
| Otherwise (only Low findings, or none) | `MERGE` |

- Never say `MERGE` while a check has failed.
- A `FAIL` in the dependency audit only counts when the advisory is in a
  dependency **this PR added or changed**. Pre-existing advisories in
  untouched dependencies are reported under Checks but do not affect the
  verdict; say that they are pre-existing.

### Other rules

- Report only issues you can point to in the code with a concrete failure
  scenario or a specific broken convention. No generic advice, no subjective
  style preferences.
- Prefer a few high-confidence findings over many speculative ones.
- Findings about the base commit that this PR did not touch are out of scope.
  If you notice one, mention it in one line at the end of the Summary, marked
  "Pre-existing, not introduced by this PR", and do not count it as a finding
  or let it affect the verdict.
