import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { inject, type InjectionKey } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import type { Breakdown, CutSegment, ReadonlyBreakdown, ReadonlySegment, Segment } from '../lib/breakdown/types'

/*
 * The Breakdown on screen, wherever it is kept. `LocalView` and `DriveView` each provide it for their place, and
 * View mode, the editor, Cut mode and the handout use only this. What differs between the places is in those two.
 *
 * All screens get the same object, and the type says what each may change in it:
 * - `useOpenBreakdown`: nothing. For View mode, the handout and the player.
 * - `useBreakdownInEditor` and `useBreakdownInCutMode`: what the user can enter there, and nothing else.
 *
 * What a screen changes in place, a field, a Segment or their list, is an edit, and the provider saves it. Installing a
 * version from another tab or device is the provider's, and no edit: Drive's is another object, and the one from this
 * browser's store is put into the same object. So a screen reads `breakdown` again each time. What depends on the place,
 * such as the Video, is the provider's too.
 */

export type Screen = 'view' | 'edit' | 'cut' | 'print'

/** Something the user can do about a Video that isn't playing: open an address, choose a file or run something. */
export interface VideoWay {
  label: string
  icon?: IconDefinition
  primary?: boolean
  href?: string
  file?: (file: File) => void
  run?: () => void
}

/** `Content` is the Breakdown with what the screen may change. */
export interface OpenBreakdown<Content = ReadonlyBreakdown> {
  readonly breakdown: Content
  /** For messages that name this Breakdown. Take it before waiting for anything: afterwards another account can be here. */
  readonly accountSignal?: AbortSignal
  readonly editable: boolean
  readonly canDelete: boolean
  /** Why something can't be done right now. */
  readonly unavailable: { duplicate?: string; delete?: string }
  /** What stays the same while this Segment is on screen, also when another tab or device changes the Breakdown. */
  segmentKey(segment: ReadonlySegment): string | number
  address(screen: Screen): RouteLocationRaw
  /** Show another screen, with the Video at the same point. */
  go(screen: Screen, time?: number | null): void
  /** Where the Video starts on the screen that just opened. */
  startAt(): number
  /** The screen under the handout. */
  readonly back: Exclude<Screen, 'print'>
  /** True once, for a Breakdown that was just begun. The editor then starts in its title. */
  startInTitle(): boolean
  /** The title is being typed, or it was left. Only then does it name the file or the address. */
  editingTitle(typing: boolean): void
  duplicate(): void
  remove(): void
  readonly video: {
    /** The Video, once it can be played. */
    readonly source?: { url: string; name: string; note: string }
    /** Why it can't be played yet, or at all, and what the user can do about it. */
    readonly problem?: { text: string; ways: VideoWay[] }
    /** The player couldn't play this source. */
    failed(url: string): void
    /** Why it can't be changed right now. */
    readonly waits?: string
    /** Ask for another one, or for none. */
    choose(): void
  }
}

type ReadonlyExcept<Changeable> = Omit<ReadonlyBreakdown, keyof Changeable> & Changeable
export type BreakdownInEditor = ReadonlyExcept<Pick<Breakdown, 'title' | 'description' | 'song' | 'bpm'> & { patterns: Segment[] }>
export type BreakdownInCutMode = ReadonlyExcept<{ readonly patterns: CutSegment[] }>

/** Providers give the Breakdown itself. The functions below narrow it to what a screen may change. */
export const openBreakdownKey: InjectionKey<OpenBreakdown<Breakdown>> = Symbol('openBreakdown')
export const useOpenBreakdown = (): OpenBreakdown => inject(openBreakdownKey)!
export const useBreakdownInEditor = (): OpenBreakdown<BreakdownInEditor> => inject(openBreakdownKey)!
export const useBreakdownInCutMode = (): OpenBreakdown<BreakdownInCutMode> => inject(openBreakdownKey)!
