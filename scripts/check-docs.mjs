// Mechanical documentation rules, run by `npm run verify`:
// - terms that GLOSSARY.md lists after _Avoid_ stay out of UI, accessibility text and docs;
// - "pattern" and "plan", the old names of a Segment and a Breakdown, stay out of code, tests and file names too;
// - relative Markdown links and their #anchors resolve;
// - each repo skill is named dance-breakdown-*, has valid frontmatter and is reachable
//   by both Claude Code (.claude/skills/<name>/) and Codex (.agents/skills/<name>, a symlink to it);
// - the flow map in docs/testing.md names every file in src/ and every test once.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFlows } from './flows.mjs'

// Where avoided terms may be quoted.
const glossaryExempt = [/^GLOSSARY\.md$/, /(^|\/)__tests__\//]

export function avoidedTerms(glossary) {
  return [...glossary.matchAll(/^_Avoid_:\s*(.+)$/gm)]
    .flatMap(([, list]) => list.split(','))
    .map(term => term.trim())
    .filter(Boolean)
}

function termExpression(term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  return new RegExp(`\\b${escaped}s?\\b`, 'gi')
}

export function findAvoidedTerms(files, terms) {
  const problems = []
  for (const { path, text } of files) {
    if (glossaryExempt.some(exempt => exempt.test(path))) continue
    for (const term of terms) {
      for (const match of text.matchAll(termExpression(term))) {
        const line = text.slice(0, match.index).split('\n').length
        problems.push(`${path}:${line}: “${match[0]}” is listed under _Avoid_ in GLOSSARY.md`)
      }
    }
  }
  return problems
}

const oldWords = /[Pp]atterns?|PATTERNS?|(?<![Ee]x)[Pp]lans?(?![a-z])/g
// These two files are about the words themselves.
const oldWordsExempt = /^GLOSSARY\.md$|^scripts\/check-docs(\.test)?\.mjs$/
const oldWordsAllowed = [
  // Keys and values in stored data and exported files. Taking them apart needs a current name: `{ patterns: segments }`.
  /\.(patterns|plans)\b/g, /(?<![\w$])(patterns|plans)\??:|\"(patterns|plans)\":/g, /`(patterns|plans?)`/g,
  // Titles that stored Segments still have.
  /'(new|untitled) pattern'/g,
  // Old links.
  /\/plan\//g,
  // Everyday words, and a name that ESLint chose.
  /strategy pattern|patterns to follow|plan classes|IgnorePattern/gi,
]
/** Stored keys and values in a form that would hide an old name elsewhere, such as in `'Segment' : 'patterns'`. */
const oldWordsAllowedIn = {
  'src/lib/local/localCollection.ts': /'patterns'/g,
  'src/lib/local/localMarker.ts': /'plans'/g,
  'scripts/stored-versions.js': /'plans'/g,
  'src/lib/__tests__/localStore.test.ts': /'plans'/g,
  'src/lib/breakdown/transfer.ts': /'plan'/g,
  'src/lib/migration/unversioned.ts': /'plan'/g,
  'src/lib/drive/driveDocuments.ts': /'plans?'/g,
  'src/lib/drive/driveViewCache.ts': /\bplan:|`plan`/g,
  'src/lib/migration/__tests__/oldFormats.ts': /"plan"/g,
  'e2e/drive.spec.ts': /result\.plan\b/g,
  'e2e/fixtures.ts': /\bplans\b/g,
  'docs/contracts/local-persistence.md': /\{ (version, )?plans,/g,
}

export function findOldWords(files) {
  const problems = []
  const report = (where, word) => problems.push(`${where}: “${word}” is an old name. Say Segment for pattern, move for an entry of the Move Library, and Breakdown for plan. Exceptions are in scripts/check-docs.mjs`)
  for (const { path, text } of files) {
    if (oldWordsExempt.test(path)) continue
    for (const [word] of path.matchAll(oldWords)) report(path, word)
    const allowed = [...oldWordsAllowed, ...oldWordsAllowedIn[path] ? [oldWordsAllowedIn[path]] : []]
    const rest = allowed.reduce((left, expression) => left.replace(expression, found => ' '.repeat(found.length)), text)
    for (const match of rest.matchAll(oldWords)) report(`${path}:${rest.slice(0, match.index).split('\n').length}`, match[0])
  }
  return problems
}

// GitHub's heading anchors: lower case, punctuation dropped, spaces become hyphens.
export function anchors(markdown) {
  const seen = new Map()
  const result = new Set()
  for (const [, heading] of withoutFences(markdown).matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
    const base = heading.toLowerCase().replace(/[`*_[\]()]/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-')
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    result.add(count ? `${base}-${count}` : base)
  }
  return result
}

const withoutFences = markdown => markdown.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1\s*$/gm, '')
const withoutCode = markdown => withoutFences(markdown).replace(/`[^`\n]*`/g, '')

export function findBrokenLinks(root, files) {
  const problems = []
  for (const { path, text } of files) {
    if (!path.endsWith('.md')) continue
    for (const [, target] of withoutCode(text).matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      if (/^[a-z][a-z+.-]*:/i.test(target)) continue
      const [file, fragment] = target.split('#')
      const shown = `${path}: link to ${target}`
      const destination = resolve(root, dirname(path), decodeURI(file))
      if (file && !existsSync(destination)) problems.push(`${shown} points at a missing file`)
      else if (fragment && (!file || destination.endsWith('.md'))) {
        const headings = anchors(file ? readFileSync(destination, 'utf8') : text)
        if (!headings.has(fragment)) problems.push(`${shown} points at a missing heading`)
      }
    }
  }
  return problems
}

const skillPrefix = 'dance-breakdown-'

// Agent Skills frontmatter (agentskills.io): a name matching the folder, and a description.
export function findSkillProblems(root, paths) {
  const problems = []
  const skills = new Set(paths.map(path => /^\.claude\/skills\/([^/]+)\/SKILL\.md$/.exec(path)?.[1]).filter(Boolean))
  const links = new Set(paths.map(path => /^\.agents\/skills\/([^/]+)$/.exec(path)?.[1]).filter(Boolean))
  for (const name of skills) {
    const where = `.claude/skills/${name}/SKILL.md`
    const front = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(join(root, where), 'utf8'))?.[1] ?? ''
    const field = key => new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(front)?.[1].trim().replace(/^["']|["']$/g, '')
    if (field('name') !== name) problems.push(`${where}: frontmatter name must be "${name}"`)
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) problems.push(`${where}: name must be lowercase words joined by hyphens, at most 64 characters`)
    if (!name.startsWith(skillPrefix)) problems.push(`${where}: repo skill names start with ${skillPrefix}, to set them apart from installed skills`)
    const description = field('description') ?? ''
    if (!description || description.length > 1024) problems.push(`${where}: description must be 1–1024 characters`)
    const link = join(root, '.agents/skills', name)
    if (!links.has(name)) problems.push(`.agents/skills/${name}: missing; link it to ../../.claude/skills/${name} so Codex finds the skill`)
    else if (!lstatSync(link).isSymbolicLink() || realpathSync(link) !== realpathSync(join(root, '.claude/skills', name))) {
      problems.push(`.agents/skills/${name}: must be a symlink to ../../.claude/skills/${name}`)
    }
  }
  for (const name of links) {
    if (!skills.has(name)) problems.push(`.agents/skills/${name}: no matching tracked skill in .claude/skills/`)
  }
  return problems
}

const suites = [
  { suite: 'Browser', files: /^e2e\/.*\.spec\.ts$/ },
  { suite: 'Unit', files: /\.test\.(ts|mjs)$/ },
]

export function findFlowProblems(root, paths) {
  const flows = readFlows(root)
  const problems = []
  const compare = (name, listed, existing) => {
    for (const item of new Set([...listed, ...existing])) {
      const count = listed.filter(other => other === item).length
      if (!existing.includes(item)) problems.push(`docs/testing.md: ${name} “${item}” does not exist`)
      else if (!count) problems.push(`docs/testing.md: ${name} “${item}” is missing${name === 'file' ? '' : '. If it is scaffolding, move, rewrite or delete it. If the test design has it, add its outcome'}`)
      else if (count > 1) problems.push(`docs/testing.md: ${name} “${item}” is listed ${count} times`)
      if (existing.filter(other => other === item).length > 1) problems.push(`Two tests are named “${item}”`)
    }
  }
  compare('file', flows.flatMap(flow => flow.files), paths.filter(path => /^src\/.*\.(ts|vue)$/.test(path) && !path.includes('__tests__')))
  for (const { suite, files } of suites) {
    const kind = suite.toLowerCase()
    const titles = []
    for (const path of paths.filter(path => files.test(path))) {
      const text = readFileSync(join(root, path), 'utf8')
      if (/\bdescribe(\.\w+)*\.(each|for)\b/.test(text)) problems.push(`${path}: put examples of one rule in a loop inside one test, not in describe.each`)
      for (const [, each, title] of text.matchAll(/^\s*(?:it|test)(\.(?:each|for|only|skip|fixme|fails|todo))?\((?:'([^'\n]*)')?/gm)) {
        if (each || title === undefined) problems.push(`${path}: give each test one plain title, and put examples of one rule in a loop inside it`)
        else titles.push(title)
      }
    }
    compare(`${kind} test`, flows.flatMap(flow => flow.outcomes).filter(outcome => outcome.suite === suite).map(({ test }) => test), titles)
  }
  return problems
}

/** How much test code there is for each line of app code. Shown, not limited: see “Proportion” in docs/testing.md. */
export function testProportion(root, paths) {
  const lines = files => files.reduce((sum, path) => sum + readFileSync(join(root, path), 'utf8').split('\n').length - 1, 0)
  const isTest = path => /^e2e\/.*\.ts$|__tests__\/|\.test\.(ts|mjs)$/.test(path)
  const tests = lines(paths.filter(isTest))
  const app = lines(paths.filter(path => /^src\/.*\.(ts|vue)$/.test(path) && !isTest(path)))
  return `${tests} lines of test code for ${app} of app code: ${(tests / app).toFixed(2)}`
}

export function repoFiles(root) {
  const { stdout, status } = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  if (status !== 0) throw new Error('git ls-files failed')
  return stdout.split('\n').filter(path => path && (existsSync(join(root, path)) || isLink(join(root, path))))
}

const isLink = path => { try { return lstatSync(path).isSymbolicLink() } catch { return false } }

export function checkDocs(root) {
  const paths = repoFiles(root)
  const read = path => ({ path, text: readFileSync(join(root, path), 'utf8') })
  const userFacing = paths.filter(path => /\.md$|^index\.html$|^src\/.*\.(vue|ts)$/.test(path)).map(read)
  const terms = avoidedTerms(readFileSync(join(root, 'GLOSSARY.md'), 'utf8'))
  const written = paths.filter(path => /\.(md|html|css|vue|ts|js|mjs|json)$/.test(path) && path !== 'package-lock.json').map(read)
  return [...findAvoidedTerms(userFacing, terms), ...findOldWords(written), ...findBrokenLinks(root, userFacing), ...findSkillProblems(root, paths), ...findFlowProblems(root, paths)]
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const problems = checkDocs(root)
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
  console.log(`Docs check passed (${relative(process.cwd(), root) || '.'}). ${testProportion(root, repoFiles(root))}.`)
}
