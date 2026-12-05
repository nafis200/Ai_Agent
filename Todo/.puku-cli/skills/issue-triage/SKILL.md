---
name: issue-triage
description: Triage a GitHub issue with Puku CLI - classify it (bug/feature/question/duplicate), apply labels and priority, ask for more info, or close it as stale/duplicate/wontfix. Use when the user runs /issue-triage, or asks to "triage this issue", "classify issue #12", "label this issue", "is this a duplicate", or "close stale issues".
argument-hint: "[issue number or URL, e.g. 12 or https://github.com/nafis200/Ai_Agent/issues/12]"
---

# Issue triage with Puku CLI

Triage an issue with Puku CLI running headless, then apply the labels,
priority and comment it produced.

The git root is the parent folder (`Ai_Agent/`), which holds other class
projects. The app being triaged lives in `Todo/`.

## 1. Resolve the issue

If `$ARGUMENTS` is empty, ask the user which issue to triage and stop.
Otherwise parse the number out of the argument (a bare number, or the number in
an issue URL).

The remote is `nafis200/Ai_Agent`.

If `gh` is not installed or not authenticated, the triage still works — it just
cannot be applied to GitHub. In that case print the decision and give the user
the exact commands to run manually.

## 2. Gather the issue context

```bash
gh issue view <ISSUE_NUMBER> --json number,title,body,author,url,labels,comments,createdAt,state
```

You need the issue title, body, author, created date, existing labels and any
comments. Also collect the currently open issues, for duplicate detection:

```bash
gh issue list --state open --limit 100 --json number,title,body,labels,createdAt
```

Trim the bodies of the open issues before putting them in the prompt — keep
the number, title and the first few lines of each body. A hundred full bodies
will bury the issue being triaged.

## 3. Run the triage

The triage runs through Puku CLI in headless mode, using the project's
`issue-triager` agent so the app's conventions are applied.

Build the prompt from the template in
[triage-prompt.md](triage-prompt.md), filling in the issue number, title,
author, created date, age in days, existing labels, comments and the trimmed
list of open issues.

```bash
puku-cli -p \
  --model puku-ai-2.8 \
  --agent issue-triager \
  --permission-mode bypassPermissions \
  --output-format json \
  "<the filled-in prompt>"
```

Notes:

- `-p` / `--print` is the non-interactive mode. Without it the CLI opens an
  interactive session and hangs.
- `--output-format json` returns a single JSON object on stdout with the final
  answer in the `result` field. The agent's answer is itself a JSON object, so
  `result` is a JSON *string* containing JSON — parse it twice.
- `--agent issue-triager` resolves `.puku-cli/agents/issue-triager.md` from
  the project. If that file is missing, drop the flag and keep the rest of the
  prompt.
- `--permission-mode bypassPermissions` is needed because the agent reads
  source files. It is safe here: the agent is read-only by instruction.
- `--model puku-ai-2.8` is the default triage model. Override it if the user
  asks for a different one.

Parse the decision out:

```bash
python3 - <<'PY'
import json, re

with open("raw.json") as fh:
    data = json.load(fh)
if data.get("is_error"):
    raise SystemExit(f"puku-cli error: {data.get('result')}")

result = (data.get("result") or "").strip()

# The agent may answer with a bare JSON object, the object in a code fence,
# or prose around the object. Try each shape in turn.
def candidates(text):
    yield text
    for block in re.findall(r"```(?:json)?\s*(.*?)```", text, re.S):
        yield block.strip()
    spans = []
    for start in (i for i, ch in enumerate(text) if ch == "{"):
        depth, in_string, escaped = 0, False, False
        for i in range(start, len(text)):
            ch = text[i]
            if in_string:
                if escaped:      escaped = False
                elif ch == "\\": escaped = True
                elif ch == '"':  in_string = False
                continue
            if ch == '"':   in_string = True
            elif ch == "{": depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    spans.append(text[start:i + 1])
                    break
    for span in sorted(spans, key=len, reverse=True):
        yield span

for candidate in candidates(result):
    try:
        decision = json.loads(candidate)
    except json.JSONDecodeError:
        continue
    required = {"type", "priority", "action", "comment", "labels"}
    if isinstance(decision, dict) and required <= decision.keys():
        print(json.dumps(decision, indent=2))
        break
else:
    raise SystemExit("Could not find a triage decision JSON object in the output.")
PY
```

If the command fails, report the error to the user instead of applying a
partial decision. Do not fall back to triaging without Puku CLI — the point of
this skill is that Puku does the triaging.

## 4. Apply the decision

Validate the decision before applying it. The agent's labels are a suggestion,
not an instruction — a label outside the allowed set is dropped, and the
workflow-owned labels are derived from the action rather than taken from the
model:

```bash
python3 - <<'PY'
import json, sys

ALLOWED = {
    "bug", "feature", "question",
    "ui", "theme", "todo-list", "feedback", "accessibility",
    "build", "docs", "performance", "good-first-issue",
}
WORKFLOW_OWNED = {"needs-info", "stale", "wontfix", "duplicate"}

with open("decision.json") as fh:
    d = json.load(fh)

assert d["type"] in {"bug", "feature", "question", "duplicate"}, d["type"]
assert d["priority"] in {"critical", "high", "medium", "low"}, d["priority"]
assert d["action"] in {"comment", "request-info", "close-stale",
                       "close-duplicate", "close-wontfix"}, d["action"]

# A duplicate close is only ever valid for a duplicate, and must name a
# positive issue number that is not the issue being triaged.
ISSUE_NUMBER = int(sys.argv[1]) if len(sys.argv) > 1 else 0
if d["action"] == "close-duplicate":
    assert d["type"] == "duplicate", d["type"]
    assert isinstance(d.get("duplicate_of"), int) and d["duplicate_of"] > 0, d.get("duplicate_of")
    assert d["duplicate_of"] != ISSUE_NUMBER, "a duplicate cannot be the issue itself"
else:
    d["duplicate_of"] = None

labels = [l for l in d.get("labels", []) if l in ALLOWED]
if d["type"] not in labels:
    labels.insert(0, d["type"])
labels.append(f"priority-{d['priority']}")
if d["action"] == "request-info":
    labels.append("needs-info")
elif d["action"] == "close-stale":
    labels.append("stale")
elif d["action"] == "close-wontfix":
    labels.append("wontfix")
elif d["action"] == "close-duplicate":
    labels.append("duplicate")

seen = set()
d["labels"] = [l for l in labels if not (l in seen or seen.add(l))]
print(",".join(d["labels"]))
PY
```

If an assertion fails, report the problem to the user instead of applying the
decision. A malformed answer must never close an issue.

Labels must exist in the repository before they can be applied. Check and
create any that are missing:

```bash
gh label list --limit 500
gh label create "bug" --description "Something is broken" --color "d73a4a"
```

Only create a label if the decision uses one that does not exist yet. Use the
colours below for the standard set. If `gh label create` fails because the
label already exists, that is fine — but a permissions failure is not, so read
the error rather than ignoring it.

Then apply the labels:

```bash
gh issue edit <ISSUE_NUMBER> --add-label "bug,todo-list,ui"
```

`gh issue edit --add-label` accepts a comma-separated list. Labels that are
already on the issue are left alone.

Then post the comment:

```bash
gh issue comment <ISSUE_NUMBER> --body-file <comment-file>
```

Write the comment to a scratch file first, then post that file. The comment is
Markdown, so passing it inline risks shell quoting problems.

### Closing actions

Only close the issue when the decision's action says so:

```bash
# close-stale
gh issue close <ISSUE_NUMBER> --reason "not planned" --comment "..."
# close-duplicate
gh issue close <ISSUE_NUMBER> --reason "duplicate" --comment "..."
# close-wontfix
gh issue close <ISSUE_NUMBER> --reason "not planned" --comment "..."
```

For `close-duplicate`, the comment must name the existing issue the decision
points at (`duplicate_of`), with a link to it. Check that the comment really
contains that reference before closing — matching a whole issue number, so
`#1` does not satisfy a duplicate of `#12`:

```bash
grep -qE "(^|[^0-9])#<DUPLICATE_OF>([^0-9]|$)" <comment-file>
```

For `close-stale`, check the issue is actually older than 60 days, is not
already labelled `needs-info`, and that the author has not commented since
opening it. A stale `critical` or `high` defect is not closed — it gets a
nudge instead.

For `close-stale` and `close-wontfix`, add the `stale` or `wontfix` label
alongside closing.

### `request-info`

Do not close anything. Post the questions as a comment and add the
`needs-info` label.

## 5. Report back

Reply briefly with:

- the classification, on its own line, first
- the priority
- the labels applied
- the action taken, and whether the issue was closed
- the issue title and URL

Then show the full comment body so the user can see exactly what was posted.

## Actions

| Action | What happens |
|--------|--------------|
| `comment` | Post the triage comment. The issue stays open. |
| `request-info` | Post the questions, add `needs-info`. The issue stays open. |
| `close-stale` | Add `stale`, post the comment, close as `not planned`. |
| `close-duplicate` | Post the comment naming the original issue, close as `duplicate`. |
| `close-wontfix` | Add `wontfix`, post the comment, close as `not planned`. |

## Label colours

| Label | Colour |
|-------|--------|
| `bug` | `d73a4a` |
| `feature` | `a2eeef` |
| `question` | `d876e3` |
| `duplicate` | `cfd3d7` |
| `ui` | `1d76db` |
| `theme` | `5319e7` |
| `todo-list` | `0e8a16` |
| `feedback` | `fbca04` |
| `accessibility` | `7057ff` |
| `build` | `b60205` |
| `docs` | `0075ca` |
| `performance` | `f9d0c4` |
| `needs-info` | `ededed` |
| `stale` | `ededed` |
| `wontfix` | `ededed` |
| `good-first-issue` | `7057ff` |
