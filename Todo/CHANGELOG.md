## [0.5.1] - 2026-12-07

### Documentation

- restore the blank line before the 2026-12-01 changelog entry (da87de3)

## [0.5.0] - 2026-12-07

### Features

- Ci: add issue triage, release and issue-template workflows (fb87d13)
- add new feature (e41245b)

### Documentation

- record the .env git-ignore and the new CI workflows (88dacdd)

-  ()
-  ()
-  ()
-  ()
-  ()

# Changelog

All notable changes to the Todo app. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [SemVer](https://semver.org/).

## [0.4.0] - 2026-12-05

### Features
- Add the `/pr-review` skill, the shared review prompt it hands to puku-cli, and the GitHub Actions workflow that reviews every pull request touching the Todo app and posts the report as a PR comment (544fad2)

### Other
- Add GitHub Actions workflows (084da5b)

## [0.3.0] - 2026-12-01

### Features
- Make the Add button pink with new theme variables; hover keeps AA text contrast in dark and light themes (2461422)

### Documentation
- Document the MkDocs site setup, local serve/build commands and the GitHub Pages deployment workflow (a1e2908)

### Other
- Add code-reviewer and security-reviewer subagents, the prompt-log and post-compact hooks, and the commit-push and hello-world skills (1be71bd)
- Fix the document-project script usage comments to point at the .puku-cli skill path (1be71bd)
- Git-ignore the Puku hook output and personal settings like their Claude counterparts (1be71bd)

## [0.2.0] - 2026-11-30

### Features
- Make the Add button green with new theme variables; hover keeps AA text contrast in dark and light themes (7fd5016)

## [0.1.1] - 2026-11-29

### Documentation
- Add class notes on Claude modes, remote control, custom skills and hooks (72c12e3)

### Other
- Build and deploy the MkDocs site to GitHub Pages (cbf7bee)
- Add prompt-log and post-compact video hooks (e84188d)

## [0.1.0] - 2026-11-26

### Features
- Initial Todo app: add, complete, delete and clear todos, dark/light theme toggle, and a floating feedback widget, with CLAUDE.md and project docs (32fa90a)
- Add UI animations and transitions: todos animate in and out, animated strike-through, spinning theme icon, hover/press/focus feedback, springier feedback widget, and `prefers-reduced-motion` support (709f4af)

### Documentation
- Add PUKU.md guidance for the Puku CLI (cf4cda8)
- Document UI animations and animated removal (a24b937)

### Other
- Add commit-push and hello-world skills (3bda6e1)
- Add release notes step to the commit-push skill (46babdf)
- Add GitHub comment marker to the feedback widget styles (09f8ffd)
- Update personal class notes (a0f7901)
