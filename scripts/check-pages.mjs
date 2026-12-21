import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// The Pages publisher commits dist to a second Git repository. Build-time
// substitution alone would put a browser key in that repository's history.
export function checkPagesBuild(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      checkPagesBuild(path)
    } else if (entry.isFile() && /AIza[\w-]{30,50}/.test(readFileSync(path, 'latin1'))) {
      throw new Error('Found a Google API key in the build. Refusing to copy it into the Pages Git repository.')
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkPagesBuild(process.argv[2] ?? 'dist')
  console.log('Built output contains no Google API key.')
}
