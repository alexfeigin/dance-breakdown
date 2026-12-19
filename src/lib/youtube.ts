import { parseTime } from './time'

export interface YouTubeLink {
  videoId: string
  start: number | null
}

const ID = /^[A-Za-z0-9_-]{11}$/

/** Extract the video id (and optional start time) from a YouTube URL or bare id. */
export function parseYouTube(input: string): YouTubeLink | null {
  const text = input.trim()
  if (ID.test(text)) return { videoId: text, start: null }
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text)
  } catch {
    return null
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '')
  let id: string | null = null
  if (host === 'youtu.be') {
    id = url.pathname.split('/')[1] ?? null
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (url.pathname === '/watch') id = url.searchParams.get('v')
    else {
      const match = /^\/(?:shorts|embed|live|v)\/([^/?#]+)/.exec(url.pathname)
      id = match?.[1] ?? null
    }
  }
  if (!id || !ID.test(id)) return null
  const t = url.searchParams.get('t') ?? url.searchParams.get('start')
  return { videoId: id, start: t ? parseTime(t) : null }
}

/** A canonical, absolute watch URL for storing and sharing. */
export function canonicalYouTubeUrl(link: YouTubeLink): string {
  return `https://www.youtube.com/watch?v=${link.videoId}` + (link.start ? `&t=${link.start}s` : '')
}
