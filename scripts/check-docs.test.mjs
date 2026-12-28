import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { anchors, avoidedTerms, findAvoidedTerms, findBrokenLinks, findOldWords } from './check-docs.mjs'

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

it('finds the old names of a Segment and a Breakdown in code, text and file names, but not in stored keys', () => {
  const words = (text, path = 'src/a.ts') => findOldWords([{ path, text }]).map(problem => /“(.+?)”/.exec(problem)[1])
  for (const [text, word] of [
    ['function makePattern() {}', 'Pattern'], ['const patterns = list', 'patterns'], ['<b>+ Add pattern</b>', 'pattern'],
    ["it('adds a pattern')", 'pattern'], ['class="pattern-heading"', 'pattern'], ['const plan = ref()', 'plan'],
    ['result.plan.title', 'plan'], ['savedPlan', 'Plan'], ["n === 1 ? 'Segment' : 'patterns'", 'patterns'], ['type A = { plan: Breakdown }', 'plan'],
  ]) expect(words(text), text).toEqual([word])
  for (const text of ['breakdown.patterns.map(f)', '{ patterns: segments }', 'the key `plans`',
    "'untitled pattern'", 'the strategy pattern', '#/plan/old-1', 'explanation', 'wcs-sequence-planner']) expect(words(text), text).toEqual([])
  expect(words("kind: 'plan'", 'src/lib/breakdown/transfer.ts')).toEqual([])
  expect(findOldWords([{ path: 'src/components/PatternCard.vue', text: '' }])).toHaveLength(1)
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

it('requires each repo skill to have valid frontmatter and a Codex symlink', async () => {
  const { symlinkSync } = await import('node:fs')
  const { findSkillProblems } = await import('./check-docs.mjs')
  root = mkdtempSync(join(tmpdir(), 'skills-check-'))
  const skill = (name, front) => {
    mkdirSync(join(root, '.claude/skills', name), { recursive: true })
    writeFileSync(join(root, '.claude/skills', name, 'SKILL.md'), `---\n${front}\n---\n\nBody\n`)
  }
  mkdirSync(join(root, '.agents/skills'), { recursive: true })
  skill('dance-breakdown-good', 'name: dance-breakdown-good\ndescription: Use when testing.')
  symlinkSync('../../.claude/skills/dance-breakdown-good', join(root, '.agents/skills/dance-breakdown-good'))
  skill('unlinked', 'name: unlinked\ndescription: Use when testing.')
  skill('misnamed', 'name: other\ndescription: ""')
  mkdirSync(join(root, '.agents/skills/misnamed'))
  const paths = ['dance-breakdown-good', 'unlinked', 'misnamed'].map(name => `.claude/skills/${name}/SKILL.md`)
    .concat(['.agents/skills/dance-breakdown-good', '.agents/skills/misnamed', '.agents/skills/orphan'])
  expect(findSkillProblems(root, paths)).toEqual([
    '.claude/skills/unlinked/SKILL.md: repo skill names start with dance-breakdown-, to set them apart from installed skills',
    '.agents/skills/unlinked: missing; link it to ../../.claude/skills/unlinked so Codex finds the skill',
    '.claude/skills/misnamed/SKILL.md: frontmatter name must be "misnamed"',
    '.claude/skills/misnamed/SKILL.md: repo skill names start with dance-breakdown-, to set them apart from installed skills',
    '.claude/skills/misnamed/SKILL.md: description must be 1–1024 characters',
    '.agents/skills/misnamed: must be a symlink to ../../.claude/skills/misnamed',
    '.agents/skills/orphan: no matching tracked skill in .claude/skills/',
  ])
})
