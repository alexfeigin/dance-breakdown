/** Trigger a download of text content. */
export function downloadText(filename: string, text: string, type = 'text/plain'): void {
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }))
  downloadUrl(filename, url)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Trigger a download of an object URL. The caller keeps it alive while the browser reads it. */
export function downloadUrl(filename: string, url: string): void {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.append(a)
  a.click()
  a.remove()
}

/** Copy text; returns false if neither the async API nor execCommand worked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* fall back below */
  }
  const temp = document.createElement('textarea')
  temp.value = text
  temp.style.position = 'fixed'
  temp.style.left = '-9999px'
  document.body.append(temp)
  temp.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }
  temp.remove()
  return copied
}

