---
name: pr-review
description: Review a GitHub pull request with Puku CLI and post the review as a PR comment, including a merge / do-not-merge recommendation. Use when the user runs /pr-review, or asks to "review this PR", "review my pull request", "check if this PR is good to merge", or "review PR #12".
argument-hint: "[PR number or URL, e.g. 12 or https://github.com/nafis200/Ai_Agent/pull/12]"
---

# PR review with Puku CLI

Review a pull request with Puku CLI running headless, then post the report as a
comment on the PR and tell the user the merge recommendation.

The git root is the parent folder (`Ai_Agent/`), which holds other class
projects. The app under review lives in `Todo/`.

## 1. Resolve the PR

If `$ARGUMENTS` is empty, ask the user which PR to review and stop. Otherwise
parse the number out of the argument (a bare number, or the number in a PR
URL).

The remote is `nafis200/Ai_Agent`. If `gh` is not installed or not
authenticated, the review still works — it just can't be posted as a comment.
In that case print the report and give the user the link to post it manually.

## 2. Gather the PR context

```bash
gh pr view <PR_NUMBER> --json number,title,body,headRefName,headRefOid,baseRefName,baseRefOid,author,url
```

From that you need:

- `headRefOid` — the head commit SHA
- `baseRefOid` — the base commit SHA
- `title`, `body`, `author`, `url`

The diff to review is `git diff <baseRefOid>...<headRefOid> -- Todo/`.

If `gh` is unavailable, fall back to `git fetch origin pull/<PR_NUMBER>/head`
and diff against the remote base branch.

## 3. Run the review

The review runs through Puku CLI in headless mode, using the project's
`code-reviewer` agent so the project conventions in `PUKU.md` are applied.

Build the prompt from the template in
[review-prompt.md](review-prompt.md), filling in the PR number, title, base
ref, head ref and the two SHAs.

```bash
puku-cli -p \
  --model puku-ai-2.8 \
  --agent code-reviewer \
  --permission-mode bypassPermissions \
  --output-format json \
  "<the filled-in prompt>"
```

Notes:

- `-p` / `--print` is the non-interactive mode. Without it the CLI opens an
  interactive session and hangs.
- `--output-format json` returns a single JSON object on stdout with the final
  answer in the `result` field. Parse it out; the raw JSON also contains
  token counts and cost, which are noise.
- `--agent code-reviewer` resolves `.puku-cli/agents/code-reviewer.md` from the
  project. If that file is missing, drop the flag and keep the rest of the
  prompt, which already carries the review instructions.
- `--permission-mode bypassPermissions` is required because the reviewer needs
  to run `git diff` and `npx tsc --noEmit` without prompting. It is safe here:
  the agent is read-only by instruction and the prompt tells it not to write.
- `--model puku-ai-2.8` is the default review model. Override it if the user
  asks for a different one.

If the command fails, report the error to the user instead of posting a
partial review. Do not fall back to reviewing without Puku CLI — the point of
this skill is that Puku does the reviewing.

## 4. Post the review

Post the report as a PR comment:

```bash
gh pr comment <PR_NUMBER> --body-file <review-file>
```

Write the report to a scratch file first, then post that file. The report is
Markdown, so passing it inline risks shell quoting problems.

Before posting, work out the verdict from the report's findings and checks
rather than trusting the model's own `### Verdict` line — the model has been
observed grading the same finding differently between runs. Use the same
derivation the CI workflow uses:

- a **High** severity finding → `DO NOT MERGE`
- a **Medium** severity finding, or any check reported as `FAIL` →
  `MERGE WITH CHANGES`
- otherwise → `MERGE`

A finding is a line of the form `1. **[Bug]** · High · Confirmed`, and a
failed check is a line ending in `FAIL` under `### Checks`. The model
sometimes writes the finding type without the brackets (`**Bug** · High`) and
sometimes uses a hyphen instead of a middle dot, so match both. If the report
has no findings section at all, treat the review as failed and tell the user
instead of posting something malformed.

Posting a comment is an action other people can see. If the user only asked for
a review ("review PR #12") and did not ask to post it, print the report and
the verdict first, then ask whether to post it. If the user asked for the
review to be posted ("review and comment on PR #12"), post it directly.

## 5. Report back

Reply briefly with:

- the verdict, on its own line, first
- the PR title and URL
- the number of findings, by severity
- whether the review was posted as a comment, and the comment URL

Then show the full review report so the user does not have to open GitHub.

## Verdict meanings

| Verdict | Meaning |
|---------|---------|
| `MERGE` | No blocking issues. Safe to merge. |
| `MERGE WITH CHANGES` | Fix the Medium findings first, then merge. |
| `DO NOT MERGE` | A High-severity confirmed issue, or a failed check. Fix before merging. |
