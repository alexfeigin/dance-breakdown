import { makeBreakdown, makeSegment } from '../src/lib/breakdown/seed'
import { choose, downloadFrom, expect, openWith, readDownload, test } from './fixtures'

test('the handout and the copied text have every Segment with its notes', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openWith(page, [
    makeBreakdown({ title: 'Short', song: 'Lucy', bpm: 89, description: 'For Tuesday', patterns: [
      makeSegment({ title: 'Whip', notes: 'Delayed 1', leaders: 'Prep early', followers: 'Settle', timestamp: 75 }), makeSegment({ title: 'Anchor' }),
    ] }),
    makeBreakdown({ title: 'Long', patterns: Array.from({ length: 24 }, (_, i) => makeSegment({ title: `Segment ${i + 1}`, notes: 'One\nTwo' })) }),
  ], '#/breakdown/Short')
  const text = '# Short\n\nSong: Lucy (89 BPM)\n\nFor Tuesday\n\n### 1. Whip (1:15)\n\n- Delayed 1\n\n'
    + '**Leaders:**\nPrep early\n\n**Followers:**\nSettle\n\n### 2. Anchor'

  await page.getByRole('button', { name: 'Copy Breakdown' }).click()
  await expect(page.getByText('Copied!')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text)
  const markdown = await downloadFrom(page, () => choose(page, 'More', 'Download Markdown (.md)'))
  expect([markdown.suggestedFilename(), await readDownload(markdown)]).toEqual(['short.md', text])
  // A browser that allows no copying shows the text.
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('Denied'))
    document.execCommand = () => false
  })
  await page.getByRole('button', { name: 'Copy Breakdown' }).click()
  await expect(page.getByLabel('Complete Breakdown')).toHaveValue(text)
  await page.getByRole('button', { name: 'Done' }).click()

  await choose(page, 'More', 'Printable handout')
  const sheet = page.getByRole('article')
  for (const line of ['Song: Lucy (89 BPM)', 'For Tuesday', 'Whip', '1:15', 'Delayed 1', 'Prep early', 'Settle', 'Anchor']) {
    await expect(sheet).toContainText(line)
  }
  await page.getByRole('button', { name: 'Copy image' }).click()
  await expect(page.getByText('Image copied.')).toBeVisible()
  await page.getByRole('link', { name: 'Back to editor' }).click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Short')

  // A long one is sent in several images.
  await page.goto('#/breakdown/Long/print')
  await page.getByRole('button', { name: 'Copy image' }).click()
  const parts = page.getByRole('dialog', { name: /^Send in \d images$/ })
  await expect(parts.getByText('Part 1 is already on your clipboard.')).toBeVisible()
  await parts.getByRole('button', { name: 'Copy', exact: true }).first().click()
  await expect(parts.getByRole('listitem').nth(1)).toContainText('Copied')
  const image = await downloadFrom(page, () => parts.getByRole('button', { name: 'Download', exact: true }).first().click())
  expect(image.suggestedFilename()).toMatch(/^long-1-of-\d\.png$/)
})
