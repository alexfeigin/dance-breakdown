// Reads the flow map in docs/testing.md, for `npm run coverage` and `npm run check:docs`.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Every flow with its files in `src/`, target, budget and outcomes. */
export function readFlows(root) {
  const [, ...sections] = readFileSync(join(root, 'docs/testing.md'), 'utf8').split(/^### /m)
  return sections.map(section => {
    const [name] = section.split('\n')
    const [, browser, unit] = /(\d+) browser, (\d+) unit/.exec(section)
    return {
      name, budget: { browser: +browser, unit: +unit },
      target: Number(/target (\d+)%/.exec(section)?.[1] ?? 0),
      files: [...(/^\*\*Files\*\*: (.+)$/m.exec(section)?.[1] ?? '').matchAll(/`([^`]+)`/g)].map(([, file]) => 'src/' + file),
      outcomes: [...section.matchAll(/^\| \d \| (.+?) \| (Browser|Unit): (.+?) \|$/gm)]
        .map(([, outcome, suite, test]) => ({ outcome, suite, test })),
    }
  })
}
