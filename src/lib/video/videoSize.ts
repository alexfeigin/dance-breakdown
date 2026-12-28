import { UserFacingError } from '../userFacingError'

const maxVideoMB = 250
export const videoLimitLabel = `${maxVideoMB} MB`

export function exceedsVideoLimit(bytes: number) {
  return bytes > maxVideoMB * 1_000_000
}

export class VideoTooLarge extends UserFacingError {
  readonly playbackMessage = `This Video exceeds the ${videoLimitLabel} limit. Open it in Drive instead.`

  constructor() {
    super(`This Video exceeds the ${videoLimitLabel} limit. Choose a smaller Video.`)
  }
}

export function fileSize(bytes: number) {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const
  const step = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log10(bytes) / 3)))
  return new Intl.NumberFormat(undefined, { style: 'unit', unit: units[step], unitDisplay: step ? 'short' : 'long', maximumFractionDigits: step > 1 ? 1 : 0 })
    .format(bytes / 1000 ** step)
}

export function checkVideoSize(bytes: number) {
  if (exceedsVideoLimit(bytes)) throw new VideoTooLarge()
}
