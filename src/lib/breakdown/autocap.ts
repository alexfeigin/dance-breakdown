/**
 * Best-effort tidy-up for free-text notes, applied when a field loses focus:
 * - capitalise the first letter of each line (after any "- ", "* ", "1. " marker)
 * - capitalise the first letter after ". ", "! " or "? " (not after common
 *   abbreviations like "e.g." or an ellipsis "...")
 * - turn a standalone "i" (and i'm, i'll, i've, i'd) into "I"
 * Only lowercase letters are ever changed; URLs are left alone.
 */

const ABBREVIATIONS = new Set([
  'e.g', 'eg', 'i.e', 'ie', 'etc', 'vs', 'v', 'cf', 'approx', 'appr', 'ca', 'esp', 'incl', 'excl',
  'min', 'mins', 'sec', 'secs', 'hr', 'hrs', 'no', 'nos', 'vol', 'pt', 'pts', 'fig', 'resp',
  'mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'ft', 'w', 'w/o', 'b/c',
])

const URL = /\b(?:https?:\/\/|www\.)\S+/gi
const LINE_START = /^(\s*(?:[-*•]\s+|\d+[.)]\s+)?["'(\[]*)(\p{Ll})/u
const SENTENCE = /(\S*?)([.!?]+)(["')\]]*)(\s+)(["'(\[]*)(\p{Ll})/gu
/** A lone "i", or i'm / i'll / i've / i'd, not part of a word, not "i.e." */
const LONE_I = /(?<![\p{L}\p{N}_'’.])i(?=(?:['’](?:m|ll|ve|d))?(?![\p{L}\p{N}_])(?!\.e\b))/gu

function tidyLine(line: string): string {
  // Swap URLs for placeholders so nothing inside them is touched.
  const urls: string[] = []
  let out = line.replace(URL, match => `\u0000${urls.push(match) - 1}\u0000`)

  out = out.replace(LINE_START, (_, pre: string, letter: string) => pre + letter.toUpperCase())
  out = out.replace(SENTENCE, (match, word: string, stops: string, close: string, space: string, open: string, letter: string) => {
    const token = word.replace(/^["'(\[]+/, '').toLowerCase()
    const isEllipsis = stops.length > 1 && stops.startsWith('.')
    const isAbbreviation = stops === '.' && (ABBREVIATIONS.has(token) || /^(?:\p{L}\.){2,}$/u.test(token + '.'))
    if (isEllipsis || isAbbreviation) return match
    return word + stops + close + space + open + letter.toUpperCase()
  })
  out = out.replace(LONE_I, 'I')

  return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => urls[Number(i)])
}

export function tidyText(text: string): string {
  return text.split('\n').map(tidyLine).join('\n')
}
