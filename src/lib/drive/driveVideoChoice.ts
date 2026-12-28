import type { Breakdown, DriveReference } from '../breakdown/types'
import { checkVideoSize } from '../video/videoSize'
import type { ConnectedWorkspace, DriveFile } from './drive'
import { currentDocument, saveEdits } from './driveDocuments'
import { DriveError } from './driveErrors'
import { uploadVideo } from './driveSave'

/** Returns the file if a Breakdown can use it as its Video. `problem` is what to say when it can't be downloaded. */
export function usableVideo(file: DriveFile, problem = 'Choose a downloadable Video in Drive.') {
  if (!file.mimeType.startsWith('video/') || !file.capabilities?.canDownload) throw new DriveError(problem)
  checkVideoSize(Number(file.size))
  return file
}

export type NewVideo = DriveReference | File | null

/** What a Breakdown stores for a choice, after uploading a file. */
export async function chosenVideo(
  workspace: ConnectedWorkspace, choice: NewVideo, signal: AbortSignal, report: (message: string) => void,
): Promise<Breakdown['video']> {
  if (!choice) return null
  if (choice instanceof File && !choice.type.startsWith('video/')) throw new DriveError('Choose a video file.')
  const { id, resourceKey } = usableVideo(choice instanceof File
    ? await uploadVideo(workspace, choice, signal, report)
    : await workspace.drive.metadata(choice, signal))
  return { kind: 'drive', id, resourceKey }
}

export async function changeVideo(
  workspace: ConnectedWorkspace, file: DriveFile, breakdown: Breakdown, choice: NewVideo,
  signal: AbortSignal, report: (message: string) => void,
) {
  const { drive } = workspace
  const current = await currentDocument(drive, file, signal)
  if (!current.capabilities?.canEdit) throw new DriveError('Editing denied. Check Drive access.')
  const video = await chosenVideo(workspace, choice, signal, report)
  const snapshot = { ...breakdown, video, updatedAt: Date.now() }
  report('Saving Video selection…')
  return { file: await saveEdits(drive, file, snapshot, signal, file.sha256Checksum), breakdown: snapshot }
}
