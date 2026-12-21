import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold } from './fakeGoogle'

// Visible Drive state, asserted whole: a stale message beside the right one is a failure.
const panel = (page: Page) => page.locator('section.drive')
const alert = (page: Page) => page.locator('.page > [role="alert"]')
const info = (page: Page) => page.locator('.page > [role="status"]')
const expiredAlert = 'Drive access expired. Reconnect to continue. You can still work locally.'

async function expectConnected(page: Page, email: string, files: string[]) {
  await expect(panel(page).locator('.actions span')).toHaveText(email)
  await expect(panel(page).locator('li')).toHaveText(files)
  await expect(alert(page)).toHaveCount(0)
  await expect(info(page)).toHaveCount(0)
}

async function expectDisconnected(page: Page, message: string) {
  await expect(alert(page)).toHaveText(message)
  await expect(panel(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open from Google Drive' })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toHaveCount(0)
}

const a = () => account('perm-a', 'a@example.test', ['A lesson'])
const b = () => account('perm-b', 'b@example.test', ['B practice'])

test('cancelled and superseded attempts leave only the chosen account on screen', async ({ page }) => {
  const accounts = { 'token-a': a(), 'token-b': b() }
  await fakeDriveApi(page, accounts)
  await page.goto('')

  await page.getByRole('button', { name: 'Open from Google Drive' }).click()
  await answerSignIn(page, { token: 'token-a', expiresIn: 3600 })
  await expectConnected(page, 'a@example.test', ['A lesson'])

  // Cancelling the chooser keeps account A.
  await panel(page).getByRole('button', { name: 'Switch account' }).click()
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel connection' }).click()
  await expectConnected(page, 'a@example.test', ['A lesson'])

  // A's next discovery is still in flight when the user gives up and picks B.
  const releaseA = hold(accounts['token-a'])
  const answeredBefore = accounts['token-a'].answered
  await panel(page).getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(page, { token: 'token-a', expiresIn: 3600 })
  await expect(page.getByRole('button', { name: 'Connecting…' })).toBeDisabled()
  await page.getByRole('button', { name: 'Cancel connection' }).click()
  await page.getByRole('button', { name: 'Open from Google Drive' }).click()
  await answerSignIn(page, { token: 'token-b', expiresIn: 3600 })
  await expectConnected(page, 'b@example.test', ['B practice'])

  releaseA()
  await expect.poll(() => accounts['token-a'].answered).toBeGreaterThan(answeredBefore)
  await expectConnected(page, 'b@example.test', ['B practice'])
  expect(accounts['token-b'].drive.files.some(file => file.name === 'A lesson')).toBe(false)
})

test('a failed switch is forgotten when the active grant later expires', async ({ page }) => {
  await page.clock.install()
  await fakeDriveApi(page, { 'token-a': a() })
  await page.goto('')
  await page.getByRole('button', { name: 'Open from Google Drive' }).click()
  await answerSignIn(page, { token: 'token-a', expiresIn: 3600 })
  await expectConnected(page, 'a@example.test', ['A lesson'])

  await panel(page).getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(page, 'closed')
  await expect(alert(page)).toHaveText('Google sign-in closed or was blocked. Allow pop-ups and retry. You can still work locally.')
  await expect(panel(page).locator('li')).toHaveText(['A lesson'])

  await page.clock.fastForward('01:00:01')
  await expectDisconnected(page, expiredAlert)
})

test('an expiry while choosing another account is explained, then cleared by a new connection', async ({ page }) => {
  await page.clock.install()
  await fakeDriveApi(page, { 'token-a': a(), 'token-b': b() })
  await page.goto('')
  await page.getByRole('button', { name: 'Open from Google Drive' }).click()
  await answerSignIn(page, { token: 'token-a', expiresIn: 60 })
  await expectConnected(page, 'a@example.test', ['A lesson'])

  await panel(page).getByRole('button', { name: 'Switch account' }).click()
  await page.clock.fastForward('01:01')
  await expect(panel(page)).toHaveCount(0)
  await expect(alert(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel connection' }).click()
  await expectDisconnected(page, expiredAlert)

  await page.getByRole('button', { name: 'Open from Google Drive' }).click()
  await answerSignIn(page, { token: 'token-b', expiresIn: 3600 })
  await expectConnected(page, 'b@example.test', ['B practice'])
})
