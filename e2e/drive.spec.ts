import { exportBreakdown } from '../src/lib/transfer'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold, installFakeSignIn } from './fakeGoogle'

// Visible Drive state, asserted whole: a stale message beside the right one is a failure.
const panel = (page: Page) => page.locator('section.drive')
const alert = (page: Page) => page.locator('.notice > [role="alert"]')
const info = (page: Page) => page.locator('.notice > [role="status"]')
const reconnect = (page: Page) => panel(page).getByRole('button', { name: 'Reconnect' })

async function expectConnected(page: Page, email: string, files: string[]) {
  await expect(panel(page).locator('.actions summary span')).toHaveText(email)
  await expect(panel(page).locator('.card-link h2')).toHaveText(files)
  await expect(alert(page)).toHaveCount(0)
  await expect(info(page)).toHaveCount(0)
}

/** The connection ended. Its tiles stay, with one neutral way back. */
async function expectLapsed(page: Page, email: string, files: string[]) {
  await expectConnected(page, email, files)
  await expect(reconnect(page)).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Google Drive', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toHaveCount(0)
}

const a = () => account('perm-a', 'a@example.test', ['A lesson'])
const b = () => account('perm-b', 'b@example.test', ['B practice'])

test('cancelled and superseded attempts leave only the chosen account on screen', async ({ page }) => {
  const accounts = { 'token-a': a(), 'token-b': b() }
  await fakeDriveApi(page, accounts)
  await page.goto('')

  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'token-a', expiresIn: 3600 })
  await expectConnected(page, 'a@example.test', ['A lesson'])

  // Cancelling the chooser keeps account A.
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel connection' }).click()
  await expectConnected(page, 'a@example.test', ['A lesson'])

  // A's next discovery is still in flight when the user gives up and picks B.
  const releaseA = hold(accounts['token-a'])
  const answeredBefore = accounts['token-a'].answered
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(page, { token: 'token-a', expiresIn: 3600 })
  await page.getByRole('button', { name: 'Cancel connection' }).click()
  await expectLapsed(page, 'a@example.test', ['A lesson'])
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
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
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'token-a', expiresIn: 3600 })
  await expectConnected(page, 'a@example.test', ['A lesson'])

  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(page, 'closed')
  await expect(info(page)).toHaveText('Google sign-in closed or was blocked. Allow pop-ups and retry.')
  await expect(alert(page)).toHaveCount(0)
  await expect(panel(page).locator('.card-link h2')).toHaveText(['A lesson'])

  await page.clock.fastForward('01:00:01')
  await expectLapsed(page, 'a@example.test', ['A lesson'])
})

test('an expiry while choosing another account keeps the tiles until the new account replaces them', async ({ page }) => {
  await page.clock.install()
  await fakeDriveApi(page, { 'token-a': a(), 'token-b': b() })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'token-a', expiresIn: 60 })
  await expectConnected(page, 'a@example.test', ['A lesson'])

  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await page.clock.fastForward('01:01')
  await expect(panel(page).getByText('Connecting…')).toHaveCount(1)
  await expect(reconnect(page)).toHaveCount(0)
  await expectConnected(page, 'a@example.test', ['A lesson'])
  await page.getByRole('button', { name: 'Cancel connection' }).click()
  await expectLapsed(page, 'a@example.test', ['A lesson'])

  await reconnect(page).click()
  await answerSignIn(page, { token: 'token-b', expiresIn: 3600 })
  await expectConnected(page, 'b@example.test', ['B practice'])
})

test('Drive cards fill independently while a slow preview is pending and stop at account switch', async ({ page }) => {
  const owner = account('owner', 'owner@example.test')
  const { drive } = owner
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const folder = drive.seedFolder(root.id, 'Breakdowns', true)
  drive.seedFolder(folder.id, 'Workshop', true)
  const sample = makeBreakdown({
    title: 'Footwork', description: 'Practice notes', song: 'Dance', bpm: 88,
    video: { kind: 'drive', id: 'movie' }, patterns: [makePattern({ title: 'Free spin' })],
  })
  const signal = new AbortController().signal
  for (const id of ['slow', 'fast', 'damaged', 'late']) {
    await drive.upload({
      id, create: { parent: folder.id, name: id + '.breakdown' },
      data: new Blob([id === 'damaged' ? '{' : JSON.stringify(exportBreakdown({ ...sample, title: sample.title + ' ' + id }))],
        { type: 'application/json' }),
    }, signal)
  }
  const downloads: string[] = []
  const download = drive.download.bind(drive)
  let releaseSlow!: () => void
  let releaseLate!: () => void
  const slow = new Promise<void>(resolve => { releaseSlow = resolve })
  const late = new Promise<void>(resolve => { releaseLate = resolve })
  drive.download = async (ref, signal) => {
    downloads.push(ref.id)
    if (ref.id === 'slow') await slow
    if (ref.id === 'late') await late
    return download(ref, signal)
  }
  await fakeDriveApi(page, { owner, other: b() })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'owner', expiresIn: 3600 })
  const cards = panel(page).locator('.breakdown-card')
  await expect(panel(page).locator('.file')).toHaveText('Workshop')
  await expect(cards.locator('h2')).toHaveText(['slow.breakdown', 'Footwork fast', 'damaged.breakdown', 'late.breakdown'])
  await expect(cards.first().getByRole('link')).toHaveAttribute('href', /drive\/slow$/)
  await expect(cards.nth(1)).toContainText('88 BPM')
  await expect(cards.nth(1)).toContainText('Practice notes')
  await expect(cards.nth(1)).toContainText('Free spin')
  await expect(cards.nth(1)).toContainText('Drive video')
  await expect(cards.nth(2)).toContainText('Preview unavailable')
  await expect.poll(() => [...downloads].sort()).toEqual(['damaged', 'fast', 'late', 'slow'])
  releaseSlow()
  await expect(cards.first().locator('h2')).toHaveText('Footwork slow')
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(page, { token: 'other', expiresIn: 3600 })
  await expectConnected(page, 'b@example.test', ['B practice'])
  releaseLate()
  await expect(page.getByText(/Footwork|Practice notes/)).toHaveCount(0)
  expect(downloads).not.toContain('movie')
})

test('a warm card renders before access checks, reuses unchanged JSON and refreshes stale content', async ({ page }) => {
  await page.clock.install()
  const owner = account('owner', 'owner@example.test')
  const { drive } = owner
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const folder = drive.seedFolder(root.id, 'Breakdowns', true)
  const id = 'practice'
  const plan = makeBreakdown({ title: 'Initial', patterns: [makePattern({ title: 'Free spin' })] })
  const data = (title: string) => new Blob([JSON.stringify(exportBreakdown({ ...plan, title }))], { type: 'application/json' })
  const signal = new AbortController().signal
  const file = await drive.upload({ id, create: { parent: folder.id, name: 'Practice.breakdown' }, data: data('Initial') }, signal)
  let downloads = 0
  const download = drive.download.bind(drive)
  drive.download = (...args) => {
    downloads++
    return download(...args)
  }
  await fakeDriveApi(page, { owner })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'owner', expiresIn: 3600 })
  const card = panel(page).locator('.card-link')
  await expect(card.locator('h2')).toHaveText('Initial')
  const release = hold(owner)
  await card.click()
  await expect(page.getByRole('heading', { name: 'Initial' })).toBeVisible()
  await expect(page.getByText('Checking for updates…')).toBeVisible()
  await expect(page.getByText('Edit Breakdown')).toHaveCount(0)
  release()
  await expect(page.getByText('Edit Breakdown')).toBeVisible()
  expect(downloads).toBe(1)
  await page.getByText('All Breakdowns').click()
  await drive.upload({ id, data: data('Remote revision') }, signal)
  const resume = hold(owner)
  await card.click()
  await expect(page.getByRole('heading', { name: 'Initial' })).toBeVisible()
  resume()
  await expect(page.getByRole('heading', { name: 'Remote revision' })).toBeVisible()
  expect(downloads).toBe(2)
  await page.getByText('All Breakdowns').click()
  await drive.upload({ id, data: data('Proactive update') }, signal)
  await page.clock.fastForward('05:01')
  await expect(card.locator('h2')).toHaveText('Proactive update')
  expect(downloads).toBe(3)
  // A second sweep must check rights without fetching the same bytes again.
  const checked = page.waitForResponse(response => response.url().includes('/files/practice?fields='))
  await page.clock.fastForward('05:01')
  await checked
  await card.click()
  await expect(page.getByText('Edit Breakdown')).toBeVisible()
  expect(downloads).toBe(3)
  await page.getByText('All Breakdowns').click()
  file.capabilities!.canDownload = false
  await card.click()
  await expect(page.getByText(/Download denied/)).toBeVisible()
  await expect(page.getByText('Proactive update')).toHaveCount(0)
  await page.getByText('All Breakdowns').click()
  await expect(panel(page).getByText('Preview unavailable')).toBeVisible()
  expect(downloads).toBe(3)
})

test('a tile keeps its preview while Drive fails, and opening it still waits for Drive', async ({ page }) => {
  await page.clock.install()
  const owner = account('owner', 'owner@example.test')
  const { drive } = owner
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const folder = drive.seedFolder(root.id, 'Breakdowns', true)
  await drive.upload({
    id: 'practice', create: { parent: folder.id, name: 'Practice.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title: 'Footwork', description: 'Practice notes' })))], { type: 'application/json' }),
  }, new AbortController().signal)
  await fakeDriveApi(page, { owner })
  let down = false
  let failed = 0
  let downloads = 0
  await page.route('https://www.googleapis.com/drive/v3/files/practice?*', route => {
    if (route.request().url().includes('alt=media')) downloads++
    if (!down) return route.fallback()
    failed++
    return route.fulfill({ status: 503, json: {} })
  })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'owner', expiresIn: 3600 })
  const card = panel(page).locator('.breakdown-card')
  await expect(card).toContainText('Practice notes')

  down = true
  await page.clock.fastForward('05:01')
  await expect.poll(() => failed).toBeGreaterThan(0)
  // The remembered copy survives too.
  const before = failed
  await page.reload()
  await expect.poll(() => failed).toBeGreaterThan(before)
  await expect(card.locator('h2')).toHaveText('Footwork')
  await expect(card).toContainText('Practice notes')

  await card.getByRole('link').click()
  await expect(page.getByText('Drive could not reach your workspace. Try again.')).toBeVisible()
  await expect(page.getByText(/Footwork|Practice notes|Edit Breakdown/)).toHaveCount(0)
  await page.getByText('All Breakdowns').click()
  await expect(card).toContainText('Practice notes')

  await card.getByRole('link').click()
  const retry = page.getByRole('button', { name: 'Retry', exact: true })
  await expect(retry).toBeVisible()
  down = false
  await retry.click()
  await expect(page.getByRole('heading', { name: 'Footwork' })).toBeVisible()
  await expect(page.getByText('Edit Breakdown')).toBeVisible()
  expect(downloads).toBe(1)
})

for (const dirty of [false, true]) {
  test('reconnecting as another account after expiry with ' + (dirty ? 'unsaved edits' : 'a clean document'), async ({ page }) => {
    await page.clock.install()
    const owner = account('owner', 'owner@example.test')
    const other = account('other', 'other@example.test')
    const root = owner.drive.seedFolder('root', 'Dance Breakdown', true)
    const folder = owner.drive.seedFolder(root.id, 'Breakdowns', true)
    await owner.drive.upload({
      id: 'private', create: { parent: folder.id, name: 'Private.breakdown' },
      data: new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title: 'Private title' })))], { type: 'application/json' }),
    }, new AbortController().signal)
    await fakeDriveApi(page, { owner, other })
    await page.goto('')
    await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
    await answerSignIn(page, { token: 'owner', expiresIn: 60 })
    await panel(page).locator('.card-link').click()
    await expect(page.getByText('Edit Breakdown')).toBeVisible()
    if (dirty) {
      await page.getByText('Edit Breakdown').click()
      await page.getByLabel('Breakdown title').fill('Unsent title')
      await expect(page.getByText('Unsaved edits')).toBeVisible()
    }
    await page.clock.fastForward('02:00')
    await expect(page.getByText('Your unsaved edits are kept in this browser.')).toHaveCount(dirty ? 1 : 0)
    await expect(page.getByText('Reconnect to open this Breakdown.')).toHaveCount(dirty ? 0 : 1)
    await expect(page.getByText(/expired/)).toHaveCount(0)
    await page.getByRole('button', { name: 'Reconnect' }).click()
    await answerSignIn(page, { token: 'other', expiresIn: 3600 })
    const recovery = page.getByText('Reconnect the original account to recover edits.')
    if (dirty) {
      await expect(recovery).toBeVisible()
      await expect(page.getByRole('button', { name: 'Discard draft' })).toHaveCount(0)
    } else {
      await expect(page.getByText(/File missing or inaccessible/)).toBeVisible()
      await expect(recovery).toHaveCount(0)
    }
    await expect(page.locator('.watch, .breakdown-header')).toHaveCount(0)
    await page.getByRole('button', { name: dirty ? 'Switch account' : 'Reconnect', exact: true }).click()
    await answerSignIn(page, { token: 'owner', expiresIn: 3600 })
    await expect(page.getByRole('heading', { name: dirty ? 'Unsent title' : 'Private title' })).toBeVisible()
    await expect(page.getByText('Unsaved edits')).toHaveCount(dirty ? 1 : 0)
  })
}

const signInHint = (page: Page) => page.evaluate(() =>
  (window as never as { __fakeSignIn: { requests: Array<{ login_hint?: string }> } }).__fakeSignIn.requests.at(-1)?.login_hint ?? null)

test('a connection survives reloads and new tabs until expiry, then reconnects the same account in one click', async ({ page, context }) => {
  await page.clock.install()
  await fakeDriveApi(page, { 'token-a': a(), 'token-b': b() })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  expect(await page.evaluate(() => (window as never as { __fakeSignIn: { requests: unknown[] } }).__fakeSignIn.requests.length)).toBe(1)
  expect(await signInHint(page)).toBeNull()
  await answerSignIn(page, { token: 'token-a', expiresIn: 3600 })
  await expectConnected(page, 'a@example.test', ['A lesson'])

  // No popup after a reload or in a new tab.
  await page.reload()
  await expectConnected(page, 'a@example.test', ['A lesson'])
  expect(await page.evaluate(() => (window as never as { __fakeSignIn: { requests: unknown[] } }).__fakeSignIn.requests.length)).toBe(0)
  const other = await context.newPage()
  await installFakeSignIn(other)
  await fakeDriveApi(other, { 'token-a': a() })
  await other.goto('')
  await expectConnected(other, 'a@example.test', ['A lesson'])
  await other.close()

  // The tiles stay after a reload too, and the next click asks Google for the same account.
  await page.clock.fastForward('01:00:01')
  await expectLapsed(page, 'a@example.test', ['A lesson'])
  await page.reload()
  await expectLapsed(page, 'a@example.test', ['A lesson'])
  await reconnect(page).click()
  expect(await signInHint(page)).toBe('a@example.test')
  await answerSignIn(page, { token: 'token-b', expiresIn: 3600 })
  await expectConnected(page, 'b@example.test', ['B practice'])

  // Disconnect forgets the account: a reload stays disconnected and the chooser comes back.
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await page.reload()
  await expect(panel(page)).toHaveCount(0)
  await expect(alert(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  expect(await signInHint(page)).toBeNull()
})

test('a remembered token that Drive rejects keeps the tiles with Reconnect, also after another reload', async ({ page }) => {
  const accounts: Record<string, ReturnType<typeof a>> = { 'token-a': a() }
  await fakeDriveApi(page, accounts)
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'token-a', expiresIn: 3600 })
  await expectConnected(page, 'a@example.test', ['A lesson'])
  delete accounts['token-a']
  await page.reload()
  await expectLapsed(page, 'a@example.test', ['A lesson'])
  await page.reload()
  await expectLapsed(page, 'a@example.test', ['A lesson'])
})

test('offline closure protects the draft from another account opening the same file ID', async ({ page, context }) => {
  const accounts = { owner: account('owner', 'owner@example.test'), other: account('other', 'other@example.test') }
  for (const { drive } of Object.values(accounts)) {
    const root = drive.seedFolder('root', 'Dance Breakdown', true)
    const folder = drive.seedFolder(root.id, 'Breakdowns', true)
    await drive.upload({
      id: 'shared', create: { parent: folder.id, name: 'Practice.breakdown' },
      data: new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title: 'Original' })))], { type: 'application/json' }),
    }, new AbortController().signal)
  }
  await fakeDriveApi(page, accounts)
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'owner', expiresIn: 3600 })
  await panel(page).locator('.card-link').click()
  await page.getByText('Edit Breakdown').click()
  await page.route('https://www.googleapis.com/**', route => route.abort('internetdisconnected'))
  await page.getByLabel('Breakdown title').fill('Offline title')
  await page.getByLabel('Breakdown title').blur()
  await expect(page.getByText(/Save unconfirmed/)).toBeVisible()
  await page.close()

  const reopened = await context.newPage()
  await installFakeSignIn(reopened)
  await fakeDriveApi(reopened, accounts)
  await reopened.goto('')
  for (const token of ['other', 'owner'] as const) {
    await reopened.getByLabel('Drive account').click()
    await reopened.getByRole('button', { name: 'Switch account' }).click()
    await answerSignIn(reopened, { token, expiresIn: 3600 })
    await expect(panel(reopened).locator('.actions summary span')).toHaveText(accounts[token].email)
    await panel(reopened).locator('.card-link').click()
    await expect(reopened.getByText('Synced', { exact: true })).toBeVisible()
    await expect(reopened.getByRole('heading', { name: token === 'owner' ? 'Offline title' : 'Original' })).toBeVisible()
    await reopened.getByText('All Breakdowns').click()
  }
  expect(await accounts.other.drive.contents.get('shared')!.text()).not.toContain('Offline title')
  expect(await accounts.owner.drive.contents.get('shared')!.text()).toContain('Offline title')
})

test('a downgraded writer can cancel discard, then discard and follow Drive updates', async ({ page }) => {
  const owner = account('owner', 'owner@example.test')
  const root = owner.drive.seedFolder('root', 'Dance Breakdown', true)
  const folder = owner.drive.seedFolder(root.id, 'Breakdowns', true)
  const plan = makeBreakdown({ title: 'Original' })
  const content = () => new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' })
  const signal = new AbortController().signal
  const file = await owner.drive.upload({
    id: 'shared', create: { parent: folder.id, name: 'Practice.breakdown' }, data: content(),
  }, signal)
  await fakeDriveApi(page, { owner })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'owner', expiresIn: 3600 })
  await panel(page).locator('.card-link').click()
  await page.getByText('Edit Breakdown').click()
  await expect(page.getByLabel('Breakdown title')).toBeVisible()
  file.capabilities!.canEdit = false
  await page.getByLabel('Breakdown title').fill('Unsaved')
  await page.getByLabel('Breakdown title').blur()
  await expect(page.getByText('View only', { exact: true })).toBeVisible()
  async function update(title: string) {
    plan.title = title
    file.capabilities!.canEdit = true
    await owner.drive.upload({ id: file.id, data: content() }, signal)
    file.capabilities!.canEdit = false
  }
  await update('Owner update')
  await page.reload()
  const discard = page.locator('.drive-bar').getByRole('button', { name: 'Discard draft' })
  const dialog = page.getByRole('dialog')
  await discard.click()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('heading', { name: 'Unsaved' })).toBeVisible()
  await expect(page.getByText('Replace Drive copy')).toHaveCount(0)
  await discard.click()
  await dialog.getByRole('button', { name: 'Discard draft' }).click()
  await expect(page.getByRole('heading', { name: 'Owner update' })).toBeVisible()
  await expect(discard).toHaveCount(0)
  await update('Later')
  await expect(page.getByRole('heading', { name: 'Later' })).toBeVisible()
})
