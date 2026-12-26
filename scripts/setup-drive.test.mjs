import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { afterEach, expect, it } from 'vitest'
import { checkPagesBuild } from './check-pages.mjs'

const key = 'AIza' + 'x'.repeat(35)
const config = JSON.parse(readFileSync(new URL('./drive.config.json', import.meta.url), 'utf8'))
let root
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

function checkout() {
  root = mkdtempSync(join(tmpdir(), 'drive-setup-'))
  const scripts = join(root, 'scripts')
  mkdirSync(scripts)
  for (const file of ['setup-drive.mjs', 'drive.config.json']) {
    copyFileSync(new URL(file, import.meta.url), join(scripts, file))
  }
  const local = join(root, '.env.drive.local')
  function run(env = {}) {
    const { stdout, stderr, status } = spawnSync(process.execPath, [join(scripts, 'setup-drive.mjs')], {
      cwd: root, env: { PATH: root, ...env }, encoding: 'utf8',
    })
    const output = stdout + stderr
    expect(output).not.toContain(key)
    return { status, output }
  }
  return { local, run }
}

it('stops a Pages build containing a browser key before it enters the publication repository', () => {
  checkout()
  const bundle = join(root, 'scripts', 'app.js')
  writeFileSync(bundle, config.clientId)
  expect(() => checkPagesBuild(root)).not.toThrow()
  writeFileSync(bundle, 'const browserKey = "' + key + '"')
  expect(() => checkPagesBuild(root)).toThrow('Refusing to copy')
})

it('sets up the key privately and never overwrites another configuration', () => {
  const { local, run } = checkout()
  writeFileSync(join(root, 'gcloud'), `#!/bin/sh
echo "$@" > args
echo "${key}"
`, { mode: 0o700 })
  expect(run().status).toBe(0)
  expect(readFileSync(join(root, 'args'), 'utf8').trim()).toBe(
    `services api-keys get-key-string projects/${config.projectId}/locations/global/keys/${config.keyId} --format=value(keyString) --quiet`,
  )
  expect(parseEnv(readFileSync(local, 'utf8'))).toEqual({
    VITE_DRIVE_PROJECT: config.projectNumber, VITE_DRIVE_CLIENT: config.clientId, VITE_DRIVE_KEY: key,
  })
  expect(statSync(local).mode & 0o777).toBe(0o600)
  const original = readFileSync(local, 'utf8')
  expect(run().status).toBe(0)
  expect(readFileSync(local, 'utf8')).toBe(original)
  writeFileSync(local, 'CUSTOM=keep')
  expect(run({ DRIVE_API_KEY: key }).status).toBe(1)
  expect(readFileSync(local, 'utf8')).toBe('CUSTOM=keep')

  // Without access to the key, it says what to do and writes nothing.
  rmSync(local)
  writeFileSync(join(root, 'gcloud'), `#!/bin/sh
echo "${key}" >&2
exit 1
`, { mode: 0o700 })
  expect(run().output).toContain('apikeys.keys.getKeyString')
  rmSync(join(root, 'gcloud'))
  expect(run().output).toContain('gcloud auth login')
  expect(existsSync(local)).toBe(false)
})
