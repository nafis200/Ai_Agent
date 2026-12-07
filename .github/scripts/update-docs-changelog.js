// Pre-commit hook for the Todo release workflow.
//
// The release action runs this hook after it has bumped the version and written
// Todo/CHANGELOG.md, but before it stages and commits everything. That makes it
// the only place where a file can be written and still end up inside the tagged
// release commit.
//
// It does two things:
//   1. syncs Todo/package-lock.json with the new version (delegated to
//      sync-lockfile-version.js),
//   2. prepends a dated entry to Todo/docs/changelog.md, the prose changelog
//      that feeds the MkDocs site.
//
// The hook only runs when a release is actually being made: the action returns
// early on an empty changelog, before it reaches this hook.
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const syncLockfile = require('./sync-lockfile-version')

const DOCS_CHANGELOG = 'Todo/docs/changelog.md'
const TAG_PREFIX = 'todo-v'

// The commit types that are worth mentioning in the prose changelog. Housekeeping
// commits (chore, ci, build, test) are left out; a release that only contains
// those still gets a version line so the entry is never empty.
const RELEVANT_TYPES = ['feat', 'fix', 'perf', 'revert', 'docs', 'style', 'refactor']

function runGit(args) {
  return execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8' }).trim()
}

// Returns the last release tag, e.g. "todo-v0.3.0", or null when the project has
// never been released.
function lastReleaseTag() {
  const tags = runGit(['tag', '--list', `${TAG_PREFIX}*`, '--sort=-v:refname']).split('\n')

  return tags.find((tag) => tag.trim()) || null
}

// Collects the subject lines of the commits that make up this release, newest
// first, together with the type of each commit.
function releaseCommits() {
  const tag = lastReleaseTag()
  const range = tag ? [`${tag}..HEAD`] : []

  const output = runGit([
    'log',
    '--no-merges',
    '--format=%s%x09%h',
    ...range,
    '--',
    'Todo/'
  ])

  if (!output) return []

  return output.split('\n').map((line) => {
    const [subject, hash] = line.split('\t')

    // "feat(todo)!: x" -> "feat". The scope and the breaking marker are
    // dropped so the type can be matched against the known types.
    const typeMatch = /^(\w+)/.exec(subject || '')

    return {
      subject: subject || '',
      hash: hash || '',
      type: typeMatch ? typeMatch[1].toLowerCase() : ''
    }
  })
}

// Turns a commit subject into a sentence for the prose changelog.
function toSentence(subject) {
  // The scope is optional and the "!" breaking-change marker may sit in front
  // of the colon, e.g. "feat(todo)!: ..." or "feat!: ...".
  const match = /^(\w+)(?:\(([^)]+)\))?(!)?:\s*(.*)$/.exec(subject)

  if (!match) return subject

  const [, type, scope, breaking, rest] = match
  // The scope leads the sentence, so the subject keeps its original wording.
  const text = scope ? rest : rest.charAt(0).toUpperCase() + rest.slice(1)

  if (type === 'revert') return `Reverted: ${text}.`
  if (breaking) return `Breaking change: ${text}.`
  if (scope) return `${scope.charAt(0).toUpperCase() + scope.slice(1)}: ${text}.`

  return `${text}.`
}

// Inserts the new entry into the docs changelog. When an entry for today already
// exists the bullets are appended to it instead of adding a second heading.
function updateDocsChangelog(version) {
  const root = process.env.GITHUB_WORKSPACE || process.cwd()
  const filePath = path.join(root, DOCS_CHANGELOG)

  if (!fs.existsSync(filePath)) {
    throw new Error(`Could not find ${filePath}`)
  }

  const contents = fs.readFileSync(filePath, 'utf8')
  const lines = contents.split('\n')

  const headingIndex = lines.findIndex((line) => line.trim() === '# Changelog')
  if (headingIndex === -1) {
    throw new Error(`Could not find the "# Changelog" heading in ${DOCS_CHANGELOG}`)
  }

  const today = new Date().toISOString().slice(0, 10)
  const commits = releaseCommits()

  const bullets = commits
    .filter((commit) => RELEVANT_TYPES.includes(commit.type))
    .map((commit) => `- ${toSentence(commit.subject)}`)

  bullets.push(`- App version is now \`${version}\`.`)

  // Look for an existing entry for today.
  const existingIndex = lines.findIndex(
    (line) => line.trim() === `## ${today}` || line.trim().startsWith(`## ${today} `)
  )

  if (existingIndex !== -1) {
    // Append the bullets to the end of that entry, just before the next heading.
    let end = existingIndex + 1
    while (end < lines.length && !lines[end].startsWith('## ')) {
      end += 1
    }

    // Drop the trailing "App version is now" line of the existing entry, it is
    // re-added below with the new version.
    const entryEnd = lines.slice(existingIndex, end).findLastIndex((line) => line.startsWith('- App version is now'))
    const insertAt = entryEnd === -1 ? end : existingIndex + 1 + entryEnd

    lines.splice(insertAt, entryEnd === -1 ? 0 : 1, ...bullets)

    // The bullets have to be separated from the next heading by a blank line.
    // Without it the Markdown renders the heading as part of the list, and
    // `mkdocs build --strict` does not complain about it.
    const nextHeading = insertAt + bullets.length + (entryEnd === -1 ? 0 : 1)
    if (lines[nextHeading] !== undefined && lines[nextHeading].startsWith('## ') && lines[nextHeading - 1] !== '') {
      lines.splice(nextHeading, 0, '')
    }
  } else {
    // A new entry goes right below the "# Changelog" heading, separated from it
    // and from the entry below by a blank line. The blank line that follows the
    // heading is reused for the separator, so it is removed first.
    if (lines[headingIndex + 1] === '') {
      lines.splice(headingIndex + 1, 1)
    }

    const entry = ['', `## ${today}`, '', ...bullets, '']
    lines.splice(headingIndex + 1, 0, ...entry)
  }

  fs.writeFileSync(filePath, lines.join('\n'))
  console.log(`Updated ${DOCS_CHANGELOG} with ${bullets.length} entry line(s) for ${version}`)
}

exports.preCommit = ({ version }) => {
  if (!version) {
    throw new Error('No version was passed to the pre-commit hook')
  }

  // Keep the lockfile in step with the version the action just wrote.
  syncLockfile.preCommit({ version })

  updateDocsChangelog(version)
}
