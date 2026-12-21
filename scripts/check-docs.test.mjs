import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { anchors, avoidedTerms, findAvoidedTerms, findBrokenLinks } from './check-docs.mjs'

let root
afterEach(() => root && rmSync(root, { recursive: true, force: true }))

it('flags avoided glossary terms in UI and docs, but not in exempt fixtures', () => {
  const terms = avoidedTerms('**Breakdown**:\nA thing.\n_Avoid_: Lesson plan, Routine\n')
  expect(terms).toEqual(['Lesson plan', 'Routine'])
  const problems = findAvoidedTerms([
    { path: 'src/views/A.vue', text: '<p>ok</p>\n<button aria-label="Open lesson\n  plans">' },
    { path: 'docs/x.md', text: 'A routines list' },
    { path: 'src/lib/__tests__/sample.ts', text: 'Lesson Plan' },
    { path: 'GLOSSARY.md', text: '_Avoid_: Lesson plan' },
  ], terms)
  expect(problems).toEqual([
    'src/views/A.vue:2: “lesson\n  plans” is listed under _Avoid_ in GLOSSARY.md',
    'docs/x.md:1: “routines” is listed under _Avoid_ in GLOSSARY.md',
  ])
})

it('reports missing files and headings but skips external links and code', () => {
  root = mkdtempSync(join(tmpdir(), 'docs-check-'))
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs/target.md'), '# Drive session: states\n## Repeat\n## Repeat\n')
  const text = [
    '[ok](target.md#drive-session-states) [dup](target.md#repeat-1) [web](https://example.com/x.md)',
    '[gone](missing.md) [bad](target.md#nowhere) [self](#local)',
    '```md\n[ignored](nowhere.md)\n```',
    '# Local',
  ].join('\n')
  expect(findBrokenLinks(root, [{ path: 'docs/index.md', text }])).toEqual([
    'docs/index.md: link to missing.md points at a missing file',
    'docs/index.md: link to target.md#nowhere points at a missing heading',
  ])
  expect(anchors('# A `code` heading!')).toEqual(new Set(['a-code-heading']))
})
