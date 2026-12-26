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
    const start = () => page.coverage.startJSCoverage({ resetOnNavigation: false })
    async function save() {
      const entries = await page.coverage.stopJSCoverage().catch(() => [])
      const app = entries.filter(entry => entry.url.includes('/assets/')).map(({ url, functions }) => ({ url, functions }))
      if (app.length) writeFileSync(`${folder}/${randomUUID()}.json`, JSON.stringify(app))
    }
    await start()
    let stopped: Promise<void> | undefined
    const stop = () => stopped ??= save()
    finish.push(stop)
    // What a page ran is lost once it closes, and often once it loads again.
    const { close, reload, goto } = page
    page.close = async options => { await stop(); await close.call(page, options) }
    page.reload = async options => { await save(); await start(); return reload.call(page, options) }
    page.goto = async (url, options) => { await save(); await start(); return goto.call(page, url, options) }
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
