import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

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
