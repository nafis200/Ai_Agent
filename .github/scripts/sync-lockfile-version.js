// Keeps Todo/package-lock.json in sync with the version that the
// conventional-changelog action just wrote to Todo/package.json.
//
// The action runs this "pre-commit" hook after it has bumped the version but
// before it stages and commits, so the lockfile ends up in the same release
// commit instead of needing a second one.
const fs = require('fs')
const path = require('path')

exports.preCommit = ({ version }) => {
  if (!version) {
    throw new Error('No version was passed to the pre-commit hook')
  }

  const root = process.env.GITHUB_WORKSPACE || process.cwd()
  const lockfilePath = path.join(root, 'Todo', 'package-lock.json')

  if (!fs.existsSync(lockfilePath)) {
    throw new Error(`Could not find ${lockfilePath}`)
  }

  const lockfile = JSON.parse(fs.readFileSync(lockfilePath, 'utf8'))

  // The version is stored in two places in lockfileVersion 2 and 3.
  lockfile.version = version
  if (lockfile.packages && lockfile.packages['']) {
    lockfile.packages[''].version = version
  }

  fs.writeFileSync(lockfilePath, JSON.stringify(lockfile, null, 2) + '\n')
  console.log(`Set package-lock.json version to ${version}`)
}
