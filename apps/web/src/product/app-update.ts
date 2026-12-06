/**
 * Desktop app version and update lookup. The main process owns the GitHub
 * request and the version comparison; the renderer asks through the preload
 * bridge and validates what comes back before rendering it.
 */
export type AppUpdateCheck = {
  status: 'current' | 'available'
  currentVersion: string
  latestVersion: string
  pageUrl: string
}

type DesktopAppBridge = {
  xunjieDesktop?: {
    appInfo?: () => Promise<{ version?: unknown }>
    checkUpdate?: () => Promise<unknown>
  }
}

function desktopApp() {
  return (globalThis as { xunjieDesktop?: DesktopAppBridge['xunjieDesktop'] }).xunjieDesktop
}

/** True when the desktop shell exposes both version and update lookup. */
export function desktopAppAvailable(): boolean {
  const bridge = desktopApp()
  return Boolean(bridge?.appInfo && bridge?.checkUpdate)
}

/** Null outside the desktop shell, or when the main process cannot answer. */
export async function readAppVersion(): Promise<string | null> {
  const appInfo = desktopApp()?.appInfo
  if (!appInfo) return null
  try {
    const { version } = await appInfo()
    return typeof version === 'string' && version ? version : null
  } catch { return null }
}

export async function checkAppUpdate(): Promise<AppUpdateCheck> {
  const checkUpdate = desktopApp()?.checkUpdate
  if (!checkUpdate) throw new Error('仅桌面版可以检查更新。')
  return parseCheck(await checkUpdate())
}

function parseCheck(value: unknown): AppUpdateCheck {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const { status, currentVersion, latestVersion, pageUrl } = record
  if ((status !== 'current' && status !== 'available')
    || typeof currentVersion !== 'string' || !currentVersion
    || typeof latestVersion !== 'string' || !latestVersion
    || typeof pageUrl !== 'string' || !pageUrl.startsWith('https://github.com/')) {
    throw new Error('检查更新失败，请稍后重试。')
  }
  return { status, currentVersion, latestVersion, pageUrl }
}
