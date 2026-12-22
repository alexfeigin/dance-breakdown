import { UserFacingError } from './userFacingError'

const maxVideoMB = 250
export const videoLimitLabel = `${maxVideoMB} MB`

export function exceedsVideoLimit(bytes: number) {
  return bytes > maxVideoMB * 1_000_000
}

export class VideoTooLarge extends UserFacingError {
  readonly playbackMessage = `This video exceeds the ${videoLimitLabel} limit. Open it in Drive instead.`

  constructor() {
    super(`This video exceeds the ${videoLimitLabel} limit. Choose a smaller video.`)
  }
}

export function checkVideoSize(bytes: number) {
  if (exceedsVideoLimit(bytes)) throw new VideoTooLarge()
}
