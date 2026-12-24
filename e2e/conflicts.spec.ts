import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, holdSaves } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { readDocument } from '../src/lib/driveDocuments'
import { exportBreakdown } from '../src/lib/transfer'

const signal = new AbortController().signal

/** An owner with one Drive Breakdown, and a way to change it from another device. */
async function setup(page: Page) {
  const owner = account('owner', 'owner@example.test')
  const { drive } = owner
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const folder = drive.seedFolder(root.id, 'Breakdowns', true)
  drive.seedFolder(root.id, 'Videos', true)
  const plan = makeBreakdown({ title: 'Lesson', patterns: [makePattern({ title: 'Turn', notes: 'Start' })] })
  const content = (value: object) => new Blob([JSON.stringify(exportBreakdown({ ...plan, ...value }))], { type: 'application/json' })
  const file = await drive.upload({ id: 'lesson', create: { parent: folder.id, name: 'Lesson.breakdown' }, data: content({}) }, signal)
  await fakeDriveApi(page, { owner })
  await page.goto('/#/drive/lesson')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'owner', expiresIn: 3600 })
  await expect(page.getByRole('button', { name: 'Edit Breakdown' })).toBeVisible()
  return {
    owner, drive, file, bar: page.locator('.drive-bar'),
    fromPhone: (value: object) => drive.upload({ id: 'lesson', data: content(value) }, signal),
    read: async (id = 'lesson') => readDocument(await drive.contents.get(id)!.text()),
    copies: () => drive.files.filter(item => item.parents?.includes(folder.id) && item.id !== 'lesson'),
  }
}

/** Edit offline while another device saves, then come back. */
async function conflict(page: Page, fromPhone: () => Promise<unknown>) {
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await page.route('https://www.googleapis.com/**', route => route.abort('internetdisconnected'))
  await page.getByLabel('Breakdown title').fill('My version')
  await page.getByLabel('Breakdown title').blur()
  await expect(page.getByText(/Save unconfirmed/)).toBeVisible()
  await fromPhone()
  await page.unroute('https://www.googleapis.com/**')
  await page.locator('.drive-bar').getByRole('button', { name: 'Retry save' }).click()
  await expect(page.getByText('Both versions are safe: yours in this browser, the other in Drive.')).toBeVisible()
}

test('Keep both saves the draft beside the changed original, and either can be opened', async ({ page }) => {
  const { bar, read, copies, fromPhone } = await setup(page)
  await conflict(page, () => fromPhone({ description: 'Phone version' }))
  await expect(bar.getByRole('button', { name: 'Replace Drive copy' })).toBeVisible()
  await expect(bar.getByRole('button', { name: 'Discard draft' })).toBeVisible()
  await bar.getByRole('button', { name: 'Keep both' }).click()
  await expect(bar.getByText('Both versions are saved. This is the one from Drive.')).toBeVisible()
  await expect(bar.getByRole('button', { name: /Keep both|Replace|Discard/ })).toHaveCount(0)
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Lesson')
  expect(await read()).toMatchObject({ title: 'Lesson', description: 'Phone version' })
  expect(copies()).toHaveLength(1)
  expect((await read(copies()[0].id)).title).toBe('My version (conflicting copy)')

  await bar.getByRole('link', { name: 'Open “My version (conflicting copy)”' }).click()
  await expect(page.getByRole('heading', { name: 'My version (conflicting copy)' })).toBeVisible()
  await page.getByText('All Breakdowns').click()
  await expect(page.locator('section.drive .card-link h2')).toHaveText(['My version (conflicting copy)', 'Lesson'])
})

test('cancelling Keep both isn’t shown as an error', async ({ page }) => {
  const { owner, bar, fromPhone } = await setup(page)
  await conflict(page, () => fromPhone({ description: 'Phone version' }))
  const release = holdSaves(owner)
  await bar.getByRole('button', { name: 'Keep both' }).click()
  await bar.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(bar.locator('.message.info')).toContainText('Stopped. Your draft is kept.')
  await expect(bar.locator('.message.error')).toHaveCount(0)
  release()
})

test('a restricted Breakdown explains why Keep both is unavailable', async ({ page }) => {
  const { bar, file, fromPhone, copies } = await setup(page)
  file.capabilities!.canCopy = false
  await conflict(page, () => fromPhone({ description: 'Phone version' }))
  await expect(bar.getByRole('button', { name: 'Keep both' })).toBeDisabled()
  await expect(bar.getByText('Keep both is unavailable. Drive doesn’t allow you to copy this Breakdown. Ask its owner.')).toBeVisible()
  expect(copies()).toEqual([])
})
