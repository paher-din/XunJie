import { officeMediaType, fileNameForDownload, type PreviewFile } from './file-kind'

export type ExternalApplication = { id: string; name: string; default: boolean }

type FileDescription = { name: string; mediaType: string }
type OpenRequest = FileDescription & { content: ArrayBuffer }
type DesktopBridge = {
  available: boolean
  applications(request: FileDescription): Promise<ExternalApplication[]>
  open(request: OpenRequest, applicationId?: string): Promise<void>
}
type BridgeWindow = Window & { xunjieDesktop?: DesktopBridge }

function desktopBridge() {
  const desktop = (window as BridgeWindow).xunjieDesktop
  return desktop?.available ? desktop : undefined
}

export function supportsExternalOpen() {
  return !!desktopBridge()
}

function describeFile(file: FileDescription): FileDescription {
  return {
    name: fileNameForDownload(file.name, file.mediaType),
    mediaType: officeMediaType(file.name, file.mediaType) ?? file.mediaType,
  }
}

export async function queryExternalApplications(file: FileDescription): Promise<ExternalApplication[]> {
  return await desktopBridge()?.applications(describeFile(file)) ?? []
}

export async function openPreviewExternally(file: PreviewFile, application?: ExternalApplication) {
  const desktop = desktopBridge()
  if (!desktop) return downloadPreviewFile(file)
  await desktop.open({ ...describeFile(file), content: await file.blob.arrayBuffer() }, application?.id)
}

export function downloadPreviewFile(file: PreviewFile) {
  const url = URL.createObjectURL(file.blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileNameForDownload(file.name, file.mediaType)
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}
