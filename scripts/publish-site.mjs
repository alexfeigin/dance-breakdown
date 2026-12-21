// Publish the built app to GitHub Pages under {site}/dance-breakdown/.
//
// Same approach as recipe-grams: keep an ignored clone of the user-site repo
// in .pages/, replace only our subtree with a fresh build, commit, and push.
//
// Usage: npm run publish:site -- [--message "..."] [--dry-run]

import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkPagesBuild } from './check-pages.mjs'

const sourceRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const pagesRemote = 'git@github.com:alexfeigin/alexfeigin.github.io.git'
const pagesBranch = 'master'
const subtree = 'dance-breakdown'
const siteUrl = `https://alexfeigin.github.io/${subtree}/`
const checkout = path.join(sourceRoot, '.pages', 'alexfeigin.github.io')

function run(cmd, args, { cwd = sourceRoot, capture = false } = {}) {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  })
  if (result.status !== 0) {
    throw new Error(`${[cmd, ...args].join(' ')} failed (exit ${result.status})`)
  }
  return capture ? result.stdout.trim() : ''
}
const git = (cwd, ...args) => run('git', ['-C', cwd, ...args], { capture: true })

function parseArgs(argv) {
  const options = { dryRun: false, message: '' }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--message' || arg === '-m') options.message = argv[++i] ?? ''
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return options
}

const gitConfig = (key) =>
  spawnSync('git', ['-C', sourceRoot, 'config', '--get', key], { encoding: 'utf8' }).stdout.trim()

// The source must be clean, on a branch, and exactly at its freshly fetched upstream.
function requirePushedSource() {
  if (git(sourceRoot, 'status', '--porcelain', '--untracked-files=all')) {
    throw new Error('Source checkout has uncommitted changes; commit and push them first.')
  }
  const branch = spawnSync('git', ['-C', sourceRoot, 'symbolic-ref', '--quiet', '--short', 'HEAD'], {
    encoding: 'utf8',
  }).stdout.trim()
  if (!branch) throw new Error('Source checkout must be on a branch, not detached HEAD.')
  const remote = gitConfig(`branch.${branch}.remote`)
  const mergeRef = gitConfig(`branch.${branch}.merge`)
  if (!remote || !mergeRef || remote === '.') {
    throw new Error(
      `Source branch ${branch} must track a pushed remote branch (git push -u origin ${branch}).`,
    )
  }
  // Fetch the branch itself: a plain fetch can leave a deleted upstream cached.
  run('git', ['-C', sourceRoot, 'fetch', '--quiet', remote, mergeRef])
  const head = git(sourceRoot, 'rev-parse', 'HEAD')
  if (head !== git(sourceRoot, 'rev-parse', 'FETCH_HEAD')) {
    throw new Error(
      `Source branch ${branch} is not exactly at ${remote}/${mergeRef.replace('refs/heads/', '')}. Push committed changes and resolve remote differences first.`,
    )
  }
  return head
}

function main() {
  const { dryRun, message } = parseArgs(process.argv.slice(2))

  // 1. Publish only committed, pushed source, so the site maps to a revision on GitHub.
  const fullRevision = requirePushedSource()
  const revision = git(sourceRoot, 'rev-parse', '--short', 'HEAD')
  const subject = git(sourceRoot, 'log', '-1', '--format=%s')

  // 2. Prepare the Pages checkout (cloned on first use).
  if (!existsSync(checkout)) {
    mkdirSync(path.dirname(checkout), { recursive: true })
    console.log(`Cloning ${pagesRemote} into ${path.relative(sourceRoot, checkout)}/ ...`)
    run('git', ['clone', '--branch', pagesBranch, pagesRemote, checkout])
  }
  const remote = git(checkout, 'remote', 'get-url', 'origin')
  if (remote !== pagesRemote) {
    throw new Error(`Pages checkout origin is ${remote}, expected ${pagesRemote}.`)
  }
  if (git(checkout, 'status', '--porcelain')) {
    throw new Error(`Pages checkout ${checkout} has local changes; resolve them first.`)
  }
  run('git', ['-C', checkout, 'checkout', '--quiet', pagesBranch])
  run('git', ['-C', checkout, 'pull', '--ff-only', '--quiet', 'origin', pagesBranch])

  // 3. Verify and build.
  run('npm', ['test'])
  run('npm', ['run', 'build'])
  checkPagesBuild(path.join(sourceRoot, 'dist'))

  if (git(sourceRoot, 'rev-parse', 'HEAD') !== fullRevision ||
      git(sourceRoot, 'status', '--porcelain', '--untracked-files=all')) {
    throw new Error('Source changed during test/build; nothing was copied.')
  }

  // 4. Replace only our subtree with the fresh build.
  const target = path.join(checkout, subtree)
  rmSync(target, { recursive: true, force: true })
  cpSync(path.join(sourceRoot, 'dist'), target, { recursive: true })

  // Untrimmed -z output: each entry is "XY path", and X may be a space.
  const changed = spawnSync('git', ['-C', checkout, 'status', '--porcelain', '-z', '--untracked-files=all'], {
    encoding: 'utf8',
  })
    .stdout.split('\0')
    .filter(Boolean)
    .map((entry) => entry.slice(3))
  const outside = changed.filter((p) => !p.startsWith(`${subtree}/`))
  if (outside.length) {
    throw new Error(`Refusing to publish: changes outside ${subtree}/:\n${outside.join('\n')}`)
  }
  if (!changed.length) {
    console.log(`Published content already matches ${revision}; nothing to do.\nSite: ${siteUrl}`)
    return
  }

  run('git', ['-C', checkout, 'add', '--all', '--', subtree])
  run('git', ['-C', checkout, 'diff', '--cached', '--stat'])

  if (dryRun) {
    run('git', ['-C', checkout, 'reset', '--quiet', '--hard', 'HEAD'])
    run('git', ['-C', checkout, 'clean', '-fdq', '--', subtree])
    console.log('Dry run: the changes above were not committed or pushed.')
    return
  }

  const commitMessage = message.trim() || `Publish dance-breakdown ${revision}: ${subject}`
  run('git', ['-C', checkout, 'commit', '--quiet', '-m', commitMessage])
  run('git', ['-C', checkout, 'push', '--quiet', 'origin', pagesBranch])
  console.log(`Pushed ${git(checkout, 'rev-parse', '--short', 'HEAD')} to ${pagesBranch}.\nSite: ${siteUrl}`)
}

try {
  main()
} catch (error) {
  console.error(`publish:site: ${error.message}`)
  process.exit(1)
}
