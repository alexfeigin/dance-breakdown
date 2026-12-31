import { makeBreakdown, makeSegment } from '../src/lib/breakdown/seed'
import { choose, expect, expectSegments, expectSaved, openMenu, segment, seedStorage, test } from './fixtures'

test('names in the Move Library are added, changed, deleted and offered while writing', async ({ page }) => {
  await seedStorage(page, {
    breakdowns: [makeBreakdown({ title: 'Routine', patterns: [makeSegment({ title: 'Whip' })] })], library: [{ id: 'whip', name: 'Whip' }],
  })
  await page.goto('#/library')
  await expect(page.getByText('used 1×')).toBeVisible()
  const add = page.getByLabel('New move name')
  for (const name of ['Sugar push', 'sugar push', 'Tuck turn']) {
    await add.fill(name)
    await page.getByRole('button', { name: 'Add', exact: true }).click()
  }
  const names = page.getByLabel('Move name', { exact: true })
  await expect(names).toHaveCount(3)
  await page.getByLabel('Filter Move Library').fill('tuck')
  await names.fill('Inside\ntuck turn')
  await names.press('Enter')
  await page.getByLabel('Filter Move Library').fill('')
  await page.getByRole('button', { name: 'Remove Whip' }).click()
  await expect(names).toHaveCount(2)
  await expectSaved(page)

  await page.goto('#/breakdown/Routine')
  await page.reload()
  // The menu offers what matches, or adds the new name.
  await openMenu(page, '+ Add Segment')
  await page.getByLabel('Search Move Library').fill('sugar')
  await page.keyboard.press('Enter')
  await openMenu(page, '+ Add Segment')
  await page.getByLabel('Search Move Library').fill('Barrel roll')
  await page.getByRole('button', { name: '+ Add “Barrel roll”' }).click()
  await expectSegments(page, ['Whip', 'Sugar push', 'Barrel roll'])

  // So does the name of a Segment. A new name joins the library when the field is left.
  const name = page.getByRole('combobox', { name: 'Segment 1 name' })
  await name.fill('in')
  await expect(page.getByRole('option')).toHaveText(['Inside tuck turn'])
  await name.press('Escape')
  await name.press('ArrowDown')
  await name.press('ArrowUp')
  await name.press('Enter')
  await name.press('Tab')
  await page.getByRole('combobox', { name: 'Segment 2 name' }).click()
  await page.getByRole('option', { name: 'Sugar push' }).click()
  await page.getByRole('combobox', { name: 'Segment 3 name' }).fill('Free spin')
  await page.keyboard.press('Enter')
  await choose(await segment(page, 'Free spin'), 'Segment actions', 'Save to Move Library')
  await expectSegments(page, ['Inside tuck turn', 'Sugar push', 'Free spin'])
  await page.goto('#/library')
  await expect(page.getByRole('button', { name: 'Remove Free spin' })).toHaveCount(1)
  await page.getByRole('button', { name: 'Add common WCS moves' }).click()
  await expect(names).not.toHaveCount(3)
})
