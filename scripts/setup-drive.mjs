import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'

const config = JSON.parse(readFileSync(new URL('./drive.config.json', import.meta.url), 'utf8'))
const { projectId, projectNumber, clientId, keyId } = config
const local = new URL('../.env.drive.local', import.meta.url)
const validKey = (key) => /^AIza[\w-]{30,50}$/.test(key)

function fetchKey() {
  const resource = `projects/${projectId}/locations/global/keys/${keyId}`
  // Capture both streams. Never echo the key, including in CLI failure messages.
  const result = spawnSync('gcloud', [
    'services', 'api-keys', 'get-key-string', resource, '--format=value(keyString)', '--quiet',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.error?.code === 'ENOENT') {
    throw new Error('Install the Google Cloud CLI, run gcloud auth login, then retry npm run drive:setup.')
  }
  if (result.status !== 0) {
    throw new Error(`Could not retrieve the browser key. Check gcloud auth login, the API Keys API and apikeys.keys.getKeyString access in ${projectId}.`)
  }
  return result.stdout.trim()
}

function setup() {
  if (existsSync(local)) {
    const existing = parseEnv(readFileSync(local, 'utf8'))
    if (existing.VITE_DRIVE_PROJECT !== projectNumber || existing.VITE_DRIVE_CLIENT !== clientId ||
        !validKey(existing.VITE_DRIVE_KEY)) {
      throw new Error('Existing .env.drive.local is incomplete or for another project. Move it aside and retry.')
    }
    console.log('Using existing .env.drive.local. No Google Cloud lookup needed.')
    return
  }

  // A CI runner can supply the key for this step without a gcloud login.
  const key = process.env.DRIVE_API_KEY ?? fetchKey()
  if (!validKey(key)) throw new Error('Invalid Drive browser key. No file written.')
  writeFileSync(local, [
    'VITE_DRIVE_PROJECT=' + projectNumber, 'VITE_DRIVE_CLIENT=' + clientId, 'VITE_DRIVE_KEY=' + key, '',
  ].join('\n'), { flag: 'wx', mode: 0o600 })
  console.log('Created .env.drive.local for Vite drive mode.')
}

try {
  setup()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
