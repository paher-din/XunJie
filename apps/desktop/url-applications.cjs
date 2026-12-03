const { shell } = require('electron/main')
const { execFile, spawn } = require('node:child_process')
const { readFile } = require('node:fs/promises')
const { promisify } = require('node:util')
const { join } = require('node:path')
const execute = promisify(execFile)

function webUrl(value) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid web address')
  return url.href
}

const macScript = `ObjC.import('AppKit');
function run(argv) {
  var workspace = $.NSWorkspace.sharedWorkspace;
  var url = $.NSURL.URLWithString(argv[0]);
  var preferred = workspace.URLForApplicationToOpenURL(url);
  var defaultPath = preferred.isNil() ? '' : ObjC.unwrap(preferred.path);
  var urls = workspace.URLsForApplicationsToOpenURL(url), apps = [];
  for (var i = 0; i < urls.count; i++) {
    var path = ObjC.unwrap(urls.objectAtIndex(i).path);
    apps.push({id:path, name:ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(path)).replace(/\\.app$/i, ''), default:path === defaultPath});
  }
  return JSON.stringify(apps);
}`

async function applications(value) {
  const url = webUrl(value)
  if (process.platform === 'darwin') {
    const { stdout } = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macScript, url], { timeout: 10000 })
    return JSON.parse(stdout).sort((a, b) => Number(b.default) - Number(a.default) || a.name.localeCompare(b.name))
  }
  if (process.platform === 'win32') {
    const script = await readFile(join(__dirname, 'windows-url-applications.ps1'), 'utf8')
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const interpreter = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const { stdout } = await execute(interpreter, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      timeout: 10000, windowsHide: true, env: { ...process.env, XUNJIE_URL_PROTOCOL: new URL(url).protocol.slice(0, -1) },
    })
    return JSON.parse(stdout)
  }
  return []
}

async function open(value, id) {
  const url = webUrl(value)
  if (!id) return shell.openExternal(url)
  const selected = (await applications(url)).find(item => item.id === id)
  if (!selected) throw new Error('Application is no longer available')
  if (process.platform === 'darwin') await execute('/usr/bin/open', ['-a', selected.id, url])
  else if (process.platform === 'win32') await new Promise((resolve, reject) => {
    const child = spawn(selected.id, [url], { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}
module.exports = { applications, open, webUrl }
