import { inject, type InjectionKey, type Ref } from 'vue'
import type { Breakdown } from '../lib/types'

export type Mode = 'view' | 'edit' | 'cut'
interface DriveView {
  plan: Breakdown
  editable: boolean
  canDelete: boolean
  needsSave: boolean
  chooseVideo(): void
  deleteDocument(): void
  video: Ref<{ url: string; name: string } | undefined>
  navigate: (mode: Mode, position?: number | null) => void
  position: number
}

export const driveViewKey: InjectionKey<DriveView> = Symbol('driveView')
export const useDriveView = () => inject(driveViewKey, undefined)
