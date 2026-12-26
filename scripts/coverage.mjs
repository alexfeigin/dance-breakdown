// `npm run coverage`: runs both suites and compares the lines of each flow's files
// that either one ran with the flow's target in docs/testing.md.
//
// The lines that count come from the unit coverage, which knows every file in src/,
// also those that no unit test loads. A line is covered if either suite ran it.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CoverageReport } from 'monocart-coverage-reports'
import { readFlows } from './flows.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const raw = join(root, 'coverage/browser-raw')
const assets = join(root, '.e2e-dist/assets')
const json = path => JSON.parse(readFileSync(path, 'utf8'))

function run(command, env = {}) {
  const { status } = spawnSync('npx', command, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } })
  if (status) process.exit(status)
}
if (!process.env.COVERAGE_KEEP) {
  rmSync(join(root, 'coverage'), { recursive: true, force: true })
  run(['vitest', 'run', '--coverage', ...(process.env.UNIT ?? '').split(' ').filter(Boolean)])
  run(['playwright', 'test', ...process.argv.slice(2)], { COVERAGE_RAW: raw })
}

const report = new CoverageReport({
  outputDir: join(root, 'coverage/browser'),
  logging: 'error',
  reports: ['v8-json'],
  sourceFilter: path => /(^|\/)src\//.test(path) && !path.includes('node_modules'),
})
for (const file of existsSync(raw) ? readdirSync(raw) : []) {
  // One at a time: a page that was reloaded has each script twice, and a single call would keep only one of them.
  for (const entry of json(join(raw, file))) {
    const path = join(assets, entry.url.split('/').pop())
    await report.add([{ ...entry, source: readFileSync(path, 'utf8'), sourceMap: json(path + '.map') }])
  }
}
const { files: browserFiles = [] } = await report.generate() ?? {}

/** By file: each line that starts a statement, and whether a unit test ran it. */
const unit = new Map(Object.entries(json(join(root, 'coverage/coverage-final.json'))).map(([path, { statementMap, s }]) => {
  const lines = new Map()
  for (const [id, { start }] of Object.entries(statementMap)) lines.set(start.line, lines.get(start.line) || s[id] > 0)
  return [relative(root, path), lines]
}))
/** By file: the lines that a browser test ran, also those it ran in part ("1/2"). */
const browser = new Map(browserFiles.map(({ sourcePath, data }) => [
  sourcePath.replace(/^.*?(?=src\/)/, ''),
  new Set(Object.entries(data.lines).filter(([, count]) => parseInt(count) > 0).map(([line]) => +line)),
]))

const percent = (part, all) => all ? (100 * part / all).toFixed(1).padStart(5) + '%' : '    –'
const total = { all: 0, unit: 0, browser: 0, both: 0 }
let missed = false
const row = (name, count, target) => console.log([
  name.padEnd(46), percent(count.unit, count.all), percent(count.browser, count.all), percent(count.both, count.all),
  target ? `${target}%`.padStart(6) + (100 * count.both / count.all < target ? '  below' : '') : '',
].join('  '))
console.log(`\n${'Flow'.padEnd(46)}  ${['Unit', 'Browser', 'Both', 'Target'].map(name => name.padStart(6)).join('  ')}`)
for (const { name, files, target } of readFlows(root)) {
  const count = { all: 0, unit: 0, browser: 0, both: 0 }
  for (const file of files) {
    for (const [line, ran] of unit.get(file) ?? []) {
      const inBrowser = browser.get(file)?.has(line) ?? false
      count.all++
      count.unit += ran
      count.browser += inBrowser
      count.both += ran || inBrowser
    }
    if (process.env.UNCOVERED && unit.has(file)) {
      const left = [...unit.get(file)].filter(([line, ran]) => !ran && !browser.get(file)?.has(line)).map(([line]) => line)
      if (left.length) console.log(`  ${file}: ${left.join(' ')}`)
    }
  }
  if (!count.all) continue
  for (const key in total) total[key] += count[key]
  row(name, count, target)
  if (100 * count.both / count.all < target) missed = true
}
row('All', total)
if (missed) {
  console.error('\nA flow is below its target. `UNCOVERED=1 npm run coverage` also lists the lines that nothing ran.')
  process.exit(1)
}
