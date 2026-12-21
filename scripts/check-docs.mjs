// Mechanical documentation rules, run by `npm run verify`:
// - terms that GLOSSARY.md lists after _Avoid_ stay out of UI, accessibility text and docs;
// - relative Markdown links and their #anchors resolve.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Historical or fixture material that may quote avoided terms.
const glossaryExempt = [/^GLOSSARY\.md$/, /^docs\/mockup\.html$/, /(^|\/)__tests__\//]

export function avoidedTerms(glossary) {
  return [...glossary.matchAll(/^_Avoid_:\s*(.+)$/gm)]
    .flatMap(([, list]) => list.split(','))
    .map(term => term.trim())
    .filter(Boolean)
}

function termPattern(term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  return new RegExp(`\\b${escaped}s?\\b`, 'gi')
}

export function findAvoidedTerms(files, terms) {
  const problems = []
  for (const { path, text } of files) {
    if (glossaryExempt.some(pattern => pattern.test(path))) continue
    for (const term of terms) {
      for (const match of text.matchAll(termPattern(term))) {
        const line = text.slice(0, match.index).split('\n').length
        problems.push(`${path}:${line}: “${match[0]}” is listed under _Avoid_ in GLOSSARY.md`)
      }
    }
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

export function repoFiles(root) {
  const { stdout, status } = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  if (status !== 0) throw new Error('git ls-files failed')
  return stdout.split('\n').filter(path => path && existsSync(join(root, path)))
}

export function checkDocs(root) {
  const paths = repoFiles(root)
  const read = path => ({ path, text: readFileSync(join(root, path), 'utf8') })
  const userFacing = paths.filter(path => /\.md$|^index\.html$|^src\/.*\.(vue|ts)$/.test(path)).map(read)
  const terms = avoidedTerms(readFileSync(join(root, 'GLOSSARY.md'), 'utf8'))
  return [...findAvoidedTerms(userFacing, terms), ...findBrokenLinks(root, userFacing)]
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const problems = checkDocs(root)
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
  console.log(`Docs check passed (${relative(process.cwd(), root) || '.'}).`)
}
