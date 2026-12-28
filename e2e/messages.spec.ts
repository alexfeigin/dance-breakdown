import { dismiss, expect, importFile, message, openMenu, test } from './fixtures'

test('a missed error is found again', async ({ page }) => {
  await page.clock.install()
  await page.goto('')
  await importFile(page, 'notes.json', 'not JSON')
  await dismiss(page, 'Nothing was imported from “notes.json”.')
  await importFile(page, 'other.json', '{"some": "thing"}')
  await expect(message(page, 'Nothing was imported from “other.json”.')).toBeVisible()

  // It goes by itself, on any page.
  await page.getByRole('link', { name: 'Library' }).click()
  await expect(message(page, 'Nothing was imported from “other.json”.')).toBeVisible()
  await page.clock.fastForward(60_000)
  await expect(message(page, 'Nothing was imported from “other.json”.')).toHaveCount(0)
  // The one that was dismissed isn't there.
  await openMenu(page, 'Missed messages: 1')
  await page.getByRole('button', { name: /^Remove: Nothing was imported from “other.json”/ }).click()
  await expect(page.getByText('Nothing was imported from “other.json”.')).toHaveCount(0)

  // When more happens than fits a small phone, each message can still be reached.
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('')
  await page.clock.pauseAt(Date.now() + 300_000)
  const files = Array.from({ length: 8 }, (_, i) => i + '-practice-notes-from-last-workshop-december.json')
  for (const file of files) await importFile(page, file, 'not JSON')
  for (const file of files) await dismiss(page, file)
})
