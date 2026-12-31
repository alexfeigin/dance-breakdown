import type { Page } from '@playwright/test'
import { makeBreakdown, makeSegment } from '../src/lib/breakdown/seed'
import { connect, hold, person, useDrive } from './fakeGoogle'
import { expect, expectSegments, place, seedStorage, segment, test, tile } from './fixtures'

const lesson = (title: string) => makeBreakdown({ title, patterns: [makeSegment({ title: 'Whip' })] })

test('Recent and the tiles seen before show at once after a reload', async ({ page }) => {
  const ana = person('ana')
  for (const title of ['Routine', 'Warmup']) await ana.save(title.toLowerCase(), lesson(title))
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Routine')
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  const recent = page.getByRole('button', { name: 'Recent on Drive' })
  await expect(recent).toBeVisible()

  const release = hold(ana)
  await page.reload()
  await expect(tile(page, 'Routine')).toContainText('Whip')
  await expect(tile(page, 'Warmup')).toBeVisible()
  await recent.click()
  await expect(place(page, 'Google Drive').getByRole('link')).toHaveText(['Routine.breakdown'])
  ana.file('warmup').trashed = true
  release()
  await place(page, 'Google Drive').getByRole('button', { name: 'Breakdowns', exact: true }).click()
  await expect(tile(page, 'Warmup')).toHaveCount(0)
  await expect(tile(page, 'Routine')).toBeVisible()
})

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('every main screen fits a small phone, a phone and a desktop', async ({ page }) => {
  const name = 'A Segment with quite a long name that has to share its row'
  const breakdown = makeBreakdown({
    title: 'A class with a title that needs more than one line',
    patterns: [makeSegment({ title: name, notes: 'Stay low', leaders: 'Lead left', followers: 'Follow right', timestamp: 1 }), makeSegment({ title: 'Whip' })],
  })
  const ana = person('ana')
  await ana.save('drive', breakdown)
  await useDrive(page, ana)
  await seedStorage(page, { breakdowns: [{ ...breakdown, id: 'class' }], library: [{ id: 'a', name }] })
  await page.goto('')
  await connect(page, ana)
  for (const [address, content] of [
    ['', page.getByRole('heading', { name: 'Breakdowns', level: 1 })],
    ['#/trash', page.getByRole('heading', { name: 'Trash', level: 1 })],
    ['#/library', page.getByRole('button', { name: 'Remove ' + name })],
    ['#/breakdown/class', page.getByLabel('Breakdown title')],
    ['#/breakdown/class/view', page.getByRole('article')],
    ['#/breakdown/class/cut', page.getByRole('button', { name: 'Done' })],
    ['#/breakdown/class/print', page.getByRole('heading', { name: breakdown.title })],
    ['#/drive/drive', page.getByRole('button', { name: 'Edit Breakdown' })],
  ] as const) {
    await page.goto(address)
    await expect(content).toBeVisible()
    for (const [width, height] of [[360, 740], [390, 844], [1280, 800]]) {
      await page.setViewportSize({ width, height })
      expect(await overflow(page), (address || 'the library') + ' at ' + width).toBe(0)
    }
  }
})

test('a menu is used with the arrow keys', async ({ page }) => {
  await seedStorage(page, {
    breakdowns: [makeBreakdown({ title: 'Routine', patterns: ['Whip', 'Tuck turn'].map(title => makeSegment({ title })) })], library: [{ id: 'pivot', name: 'Pivot' }],
  })
  await page.goto('#/breakdown/Routine')
  const press = async (...keys: string[]) => { for (const key of keys) await page.keyboard.press(key) }
  const item = (name: string) => page.getByRole('button', { name })

  // The first Segment can't move up, so that is passed over.
  await (await segment(page, 'Whip')).getByLabel('Segment actions').focus()
  for (const [key, choice] of [
    ['ArrowDown', 'Move down'], ['ArrowDown', 'Insert blank below'], ['ArrowUp', 'Move down'], ['ArrowUp', 'Delete Segment'],
    ['ArrowDown', 'Move down'], ['End', 'Delete Segment'], ['Home', 'Move down'],
  ]) {
    await press(key)
    await expect(item(choice), key).toBeFocused()
  }
  // Closed and opened again without a pause.
  await press('Escape', 'ArrowDown')
  await expect(item('Move down')).toBeFocused()
  await press('Enter')
  await expectSegments(page, ['Tuck turn', 'Whip'])

  // A field in a menu gets the focus, and keeps the keys that move in its text.
  await page.getByText('+ Add Segment', { exact: true }).focus()
  await press('ArrowDown')
  const search = page.getByLabel('Search Move Library')
  await expect(search).toBeFocused()
  await search.fill('iv')
  await press('Home', 'P')
  await expect(search).toHaveValue('Piv')
  // An automated End doesn't always move the caret, also without a menu. So this asks whether the menu leaves the key alone.
  expect(await search.evaluate(field => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })))).toBe(true)
  await expect(search).toBeFocused()
  // A link is a choice too.
  await press('ArrowUp', 'ArrowUp')
  await expect(page.getByRole('link', { name: 'Manage Move Library' })).toBeFocused()
  await press('ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter')
  await expectSegments(page, ['Tuck turn', 'Whip', 'Pivot'])

  // So is a file to choose. Up opens a menu at its end.
  await page.goto('')
  await page.getByText('Backup', { exact: true }).focus()
  await press('ArrowUp')
  await expect(item('Reset local data')).toBeFocused()
  await press('Home')
  await expect(page.getByLabel('Import a Breakdown or backup')).toBeFocused()
})
