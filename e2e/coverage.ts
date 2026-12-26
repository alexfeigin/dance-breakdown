import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import type { Browser, BrowserContext, Page } from '@playwright/test'

/** Set by `npm run coverage`, which reads what the pages of every test ran from this folder. */
const folder = process.env.COVERAGE_RAW

/**
 * Records which app code a test's pages run, in every browser context it opens.
 * Returns what to call when the test is over. Does nothing in an ordinary run.
 */
export async function recordCoverage(browser: Browser, context: BrowserContext, page: Page) {
  if (!folder) return async () => {}
  mkdirSync(folder, { recursive: true })
  const finish: Array<() => Promise<void>> = []

  async function record(page: Page) {
    await page.coverage.startJSCoverage({ resetOnNavigation: false })
    const stop = async () => {
      const entries = await page.coverage.stopJSCoverage().catch(() => [])
      const app = entries.filter(entry => entry.url.includes('/assets/')).map(({ url, functions }) => ({ url, functions }))
      if (app.length) writeFileSync(`${folder}/${randomUUID()}.json`, JSON.stringify(app))
    }
    const once = () => { const result = stop(); once.done = () => result; return result }
    once.done = once
    finish.push(() => once.done())
    // What a page ran is lost once it closes.
    const close = page.close.bind(page)
    page.close = async options => { await once.done(); await close(options) }
    return page
  }
  function recordContext(context: BrowserContext) {
    const newPage = context.newPage.bind(context)
    context.newPage = async () => record(await newPage())
    const close = context.close.bind(context)
    context.close = async options => { for (const stop of finish) await stop(); await close(options) }
  }

  await record(page)
  recordContext(context)
  const newContext = browser.newContext.bind(browser)
  browser.newContext = async options => {
    const created = await newContext(options)
    recordContext(created)
    return created
  }
  return async () => {
    browser.newContext = newContext
    for (const stop of finish) await stop()
  }
}
