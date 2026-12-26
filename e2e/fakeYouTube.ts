import type { Page } from '@playwright/test'

/**
 * YouTube's player script, replaced by one that keeps time and plays nothing.
 * The page shows its position as text, so a test can read it.
 */
export async function installFakeYouTube(page: Page) {
  await page.route('https://www.youtube.com/iframe_api', route => route.fulfill({
    contentType: 'text/javascript',
    body: `(${fakePlayer})()`,
  }))
}

function fakePlayer() {
  type Events = { onReady(): void; onStateChange(event: { data: number }): void }
  class Player {
    private position = 0
    private rate = 1
    private playingSince: number | undefined
    private readonly screen = document.createElement('p')
    private readonly timer = setInterval(() => this.show(), 50)
    constructor(target: HTMLElement, private readonly options: { videoId: string; events: Events }) {
      this.screen.setAttribute('aria-label', 'YouTube player')
      target.replaceWith(this.screen)
      this.show()
      setTimeout(() => options.events.onReady())
    }
    private show() {
      this.screen.textContent = `${this.options.videoId} ${this.playingSince === undefined ? 'paused' : 'playing'} at ${Math.floor(this.getCurrentTime())}`
    }
    getCurrentTime() {
      return this.position + (this.playingSince === undefined ? 0 : (performance.now() - this.playingSince) / 1000 * this.rate)
    }
    getDuration() { return 60 }
    seekTo(seconds: number) {
      this.position = seconds
      if (this.playingSince !== undefined) this.playingSince = performance.now()
    }
    playVideo() {
      this.playingSince ??= performance.now()
      this.options.events.onStateChange({ data: 1 })
    }
    pauseVideo() {
      this.position = this.getCurrentTime()
      this.playingSince = undefined
      this.options.events.onStateChange({ data: 2 })
    }
    setPlaybackRate(rate: number) {
      this.position = this.getCurrentTime()
      if (this.playingSince !== undefined) this.playingSince = performance.now()
      this.rate = rate
    }
    cueVideoById({ videoId }: { videoId: string }) {
      this.options.videoId = videoId
      this.position = 0
      this.pauseVideo()
    }
    destroy() { clearInterval(this.timer); this.screen.remove() }
  }
  Object.assign(window, { YT: { Player } })
  ;(window as unknown as { onYouTubeIframeAPIReady(): void }).onYouTubeIframeAPIReady()
}
