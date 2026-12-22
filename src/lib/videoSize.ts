import { UserFacingError } from './userFacingError'

const maxVideoMB = 250

export class VideoTooLarge extends UserFacingError {
  constructor() {
    super(`This video exceeds the ${maxVideoMB} MB limit. Choose a smaller video.`)
  }
}

export function checkVideoSize(bytes: number) {
  if (bytes > maxVideoMB * 1_000_000) throw new VideoTooLarge()
}
