// Changelog config for the Todo release workflow.
//
// The release workflow passes this file to the conventional-changelog action as
// `config-file-path`. The action `require()`s it from the repository, where the
// preset packages that ship inside the action are NOT resolvable — so this file
// has to be self-contained: it defines the parser, the writer and the bump rules
// itself instead of importing a preset.
//
// The output matches the hand-written style already used in Todo/CHANGELOG.md:
//
//   ## [0.4.0] - 2026-12-04
//
//   ### Features
//
//   - Todo: add a shiny new feature (48949ce)
//
// Without this config the action would write its own default format
// ("## [0.4.0](compare-url)" plus "* **todo:**" bullets) and prepend it above
// the "# Changelog" heading, leaving the file with two H1s.

// The section each commit type is filed under. These are the section names
// already used in Todo/CHANGELOG.md.
const TYPE_SECTIONS = {
  feat: 'Features',
  feature: 'Features',
  fix: 'Bug Fixes',
  perf: 'Performance',
  revert: 'Reverts',
  docs: 'Documentation',
  style: 'Styling',
  test: 'Tests',
  build: 'Build',
  ci: 'CI',
  chore: 'Other'
}

// The order the sections appear in. The writer groups commits by section and
// sorts the groups by their title, so this list decides the order.
const GROUP_ORDER = [
  'Features',
  'Bug Fixes',
  'Performance',
  'Documentation',
  'Styling',
  'Tests',
  'Build',
  'CI',
  'Other',
  'Reverts'
]

// Every type is listed with `hidden: false`. The default preset hides docs,
// style, chore, refactor, test, build and ci, which would drop those commits
// from the changelog entirely.
const types = Object.entries(TYPE_SECTIONS).map(([type, section]) => ({
  type,
  section,
  hidden: false
}))

const parserOpts = {
  headerPattern: /^(\w*)(?:\((.*)\))?!?: (.*)$/,
  // Matches a "!" breaking-change marker, e.g. "feat!: ..." or "feat(todo)!: ...".
  // This is separate from `headerPattern` on purpose: the writer uses it to turn
  // the marker into a BREAKING CHANGE note, which is what makes a commit bump
  // the major version.
  breakingHeaderPattern: /^(\w*)(?:\((.*)\))?!: (.*)$/,
  headerCorrespondence: ['type', 'scope', 'subject'],
  noteKeywords: ['BREAKING CHANGE', 'BREAKING-CHANGE'],
  revertPattern: /^(?:Revert|revert:)\s"?([\s\S]+?)"?\s*This reverts commit (\w*)\./i,
  revertCorrespondence: ['header', 'hash'],
  issuePrefixes: ['#']
}

// A "!" in the commit header marks a breaking change, e.g. "feat!: ..." or
// "feat(todo)!: ...". The writer turns such a commit into a BREAKING CHANGE
// note, and it is that note which makes the release a major one.
const BREAKING_HEADER_PATTERN = /^(\w*)(?:\((.*)\))?!: (.*)$/

// Normalises a commit for the writer: capitalises the scope, shortens the hash
// and maps the commit type onto its section name so the groups are titled
// "Features" rather than "feat".
function transform(commit) {
  if (!commit || !commit.subject) return commit

  // Attach the breaking-change note for a "!" marker when the commit does not
  // already carry one in its body.
  if (!commit.notes) commit.notes = []
  if (commit.notes.length === 0 && typeof commit.header === 'string') {
    const match = BREAKING_HEADER_PATTERN.exec(commit.header)
    if (match) {
      commit.notes.push({ title: 'BREAKING CHANGES', text: match[3] })
    }
  }

  const scope = commit.scope
  commit.subject = scope
    ? `${scope.charAt(0).toUpperCase() + scope.slice(1)}: ${commit.subject}`
    : commit.subject

  if (typeof commit.hash === 'string') {
    commit.shortHash = commit.hash.substring(0, 7)
  }

  commit.type = TYPE_SECTIONS[commit.type] || 'Other'

  return commit
}

const writerOpts = {
  transform,
  // Group by the section name the transform put on the commit.
  groupBy: 'type',
  // The writer keys the groups by `commit[groupBy]` and hands the comparator
  // the group objects, so the ranking has to use the group title.
  commitGroupsSort: (a, b) => {
    const rank = (title) => {
      const index = GROUP_ORDER.indexOf(title || 'Other')
      return index === -1 ? GROUP_ORDER.length : index
    }

    return rank(a.title) - rank(b.title)
  },
  commitsSort: (a, b) => {
    const diff = a.committerDate - b.committerDate
    if (diff === 0) return a.log.length > b.log.length ? 1 : -1

    return diff
  },
  // The header is inlined instead of pulled in with `{{> header}}`: overriding
  // `headerPartial` with a function does not register a Handlebars partial and
  // the writer would fail with "The partial header could not be found".
  mainTemplate: `## [{{version}}] - {{date}}

{{#each commitGroups}}
{{#if title}}
### {{title}}

{{/if}}
{{#each commits}}
- {{subject}} ({{shortHash}})
{{/each}}

{{/each}}
`
}

// Decides the release type from the commits in the release:
// a breaking change means a major release, a feature a minor one, anything
// else a patch release.
const recommendedBumpOpts = {
  parserOpts,
  whatBump(commits) {
    let level = 2
    let breakings = 0
    let features = 0

    commits.forEach((commit) => {
      // A "!" in the header counts as a breaking change even when the body has
      // no BREAKING CHANGE note, which is what the parser produces here.
      const bang =
        typeof commit.header === 'string' && BREAKING_HEADER_PATTERN.test(commit.header)
      const notes = commit.notes ? commit.notes.length : 0

      if (notes > 0 || bang) {
        breakings += notes > 0 ? notes : 1
        level = 0
      } else if (commit.type === 'feat' || commit.type === 'feature') {
        features += 1
        if (level === 2) level = 1
      }
    })

    return {
      level,
      reason:
        breakings === 1
          ? `There is ${breakings} BREAKING CHANGE and ${features} features`
          : `There are ${breakings} BREAKING CHANGES and ${features} features`
    }
  }
}

module.exports = {
  types,
  parserOpts,
  writerOpts,
  recommendedBumpOpts
}
