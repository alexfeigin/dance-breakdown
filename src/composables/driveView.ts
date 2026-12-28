import { inject, type InjectionKey, type Ref } from 'vue'
import type { Breakdown } from '../lib/types'

export type Mode = 'view' | 'edit' | 'cut'
export interface DriveView {
  /** For messages that name this Breakdown. Take it before waiting for anything: afterwards another account can be here. */
  readonly accountSignal?: AbortSignal
  breakdown: Breakdown
  editable: boolean
  canDelete: boolean
  needsSave: boolean
  /** Drive has no file for it yet. */
  isNew: boolean
  saving: boolean
  chooseVideo(): void
  /** The handout of what is on screen, including unsaved edits. */
  print(): void
  duplicate(): void
  /** Leaving the title saves it and names the file. Nothing is saved while it is typed. */
  editingTitle(typing: boolean): void
  /** True once, for a Breakdown that was just begun. The editor then starts in its title. */
  startInTitle(): boolean
  deleteDocument(): void
  video: Ref<{ url: string; name: string } | undefined>
  /** Why the Video isn't playing yet, or can't, and what the user can do about it. */
  media: {
    status: string
    failed?: 'access' | 'playback' | 'size'
    address?: string
    retry(persist?: boolean): void
    authorize(browse?: boolean): void
  }
  navigate: (mode: Mode, position?: number | null) => void
  position: number
}

export const driveViewKey: InjectionKey<DriveView> = Symbol('driveView')
export const useDriveView = () => inject(driveViewKey, undefined)
