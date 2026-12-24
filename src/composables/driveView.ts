import { inject, type InjectionKey, type Ref } from 'vue'
import type { Breakdown } from '../lib/types'

export type Mode = 'view' | 'edit' | 'cut'
export interface DriveView {
  plan: Breakdown
  editable: boolean
  canDelete: boolean
  needsSave: boolean
  saving: boolean
  chooseVideo(): void
  /** The handout of what is on screen, including unsaved edits. */
  print(): void
  duplicate(): void
  /** True once, for a Breakdown that was just created. The editor then starts in its title. */
  startInTitle(): boolean
  deleteDocument(): void
  video: Ref<{ url: string; name: string } | undefined>
  navigate: (mode: Mode, position?: number | null) => void
  position: number
}

export const driveViewKey: InjectionKey<DriveView> = Symbol('driveView')
export const useDriveView = () => inject(driveViewKey, undefined)
