import { dismiss, expect, importFile, message, openMenu, test } from './fixtures'

test('a missed error is found again', async ({ page }) => {
  await page.clock.install()
  await page.goto('')
  await importFile(page, 'notes.json', 'not JSON')
  await dismiss(page, 'Nothing was imported.')
  await importFile(page, 'other.json', '{"some": "thing"}')
  await expect(message(page, 'Nothing was imported.')).toBeVisible()

  // It goes by itself, on any page.
  await page.getByRole('link', { name: 'Library' }).click()
  await expect(message(page, 'Nothing was imported.')).toBeVisible()
  await page.clock.fastForward(60_000)
  await expect(message(page, 'Nothing was imported.')).toHaveCount(0)
  // The one that was dismissed isn't there.
  await openMenu(page, 'Missed messages: 1')
  await page.getByRole('button', { name: /^Remove: Nothing was imported\./ }).click()
  await expect(page.getByText('Nothing was imported.')).toHaveCount(0)
})
