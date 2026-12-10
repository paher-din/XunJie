const { app, ipcMain, shell } = require('electron/main')
const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } = require('node:fs/promises')
const { delimiter, extname, join } = require('node:path')
const { homedir } = require('node:os')
const { promisify } = require('node:util')

const execute = promisify(execFile)
const officeExtensions = new Map([
  ['application/msword', '.doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['application/vnd.ms-powerpoint', '.ppt'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  ['application/vnd.ms-excel', '.xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ['application/vnd.ms-excel.sheet.macroenabled.12', '.xlsm'],
  ['application/vnd.ms-excel.sheet.binary.macroenabled.12', '.xlsb'],
])
const acceptedExtensions = new Set(officeExtensions.values())
const extensionTypes = new Map([...officeExtensions].map(([type, extension]) => [extension, type]))
const copyLifetimeMs = 7 * 24 * 60 * 60 * 1000
const maximumBytes = 128 * 1024 * 1024
let cleanedAt = 0

const macApplications = `
ObjC.import('AppKit');
function run(argv) {
  var workspace = $.NSWorkspace.sharedWorkspace;
  var file = $.NSURL.fileURLWithPath(argv[0]);
  var defaultApp = workspace.URLForApplicationToOpenURL(file);
  var preferred = defaultApp.isNil() ? null : ObjC.unwrap(defaultApp.path);
  var urls = workspace.URLsForApplicationsToOpenURL(file);
  var apps = [];
  for (var i = 0; i < urls.count; i++) {
    var path = ObjC.unwrap(urls.objectAtIndex(i).path);
    var name = ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(path));
    apps.push({id: path, name: name.replace(/\\.app$/i, ''), default: path === preferred});
  }
  return JSON.stringify(apps);
}
`

function copyDirectory() {
  return join(app.getPath('userData'), 'opened-files')
}

function officeFile(request) {
  const { name, mediaType } = request ?? {}
  if (typeof name !== 'string' || !name.trim() || /[\\/\x00-\x1f]/.test(name) || name.length > 300)
    throw new Error('Invalid file name')
  const lastExtension = /\.[a-z0-9]+$/i.exec(name)?.[0]
  const extension = lastExtension?.toLowerCase() ?? officeExtensions.get(mediaType)
  if (!acceptedExtensions.has(extension)) throw new Error('Unsupported Office file')
  const rawStem = lastExtension ? name.slice(0, -lastExtension.length) : name
  const cleanStem = rawStem.replace(/[:*?"<>|]/g, '_').replace(/^[. ]+|[. ]+$/g, '')
  const stem = [...cleanStem].slice(0, 60).join('') || 'file'
  const safeStem = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(stem) ? '_' + stem : stem
  return { extension, name: safeStem + (lastExtension ?? extension) }
}

async function run(command, args, env = process.env) {
  const { stdout } = await execute(command, args, { env, windowsHide: true, timeout: 10_000, encoding: 'utf8' })
  return stdout
}

async function withCopy(file, content, action, retain = false) {
  const root = copyDirectory()
  await mkdir(root, { recursive: true, mode: 0o700 })
  const metadata = await lstat(root)
  if (!metadata.isDirectory() || process.getuid && (metadata.uid !== process.getuid() || metadata.mode & 0o077))
    throw new Error('Invalid document staging directory')
  if (Date.now() - cleanedAt > 60 * 60 * 1000) {
    cleanedAt = Date.now()
    await pruneCopies(root).catch(() => {})
  }
  const directory = await mkdtemp(join(root, 'file-'))
  try {
    const path = join(directory, file.name)
    await writeFile(path, content, { mode: 0o600, flag: 'wx' })
    const result = await action(path)
    if (retain) return result
    await rm(directory, { recursive: true, force: true })
    return result
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

async function registeredApplications(path) {
  if (process.platform === 'linux') return linuxApplications(path)
  const output = process.platform === 'darwin'
    ? await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macApplications, path])
    : process.platform === 'win32' ? await windowsAssociation(path) : '[]'
  return JSON.parse(output.trim()).sort((a, b) => Number(b.default) - Number(a.default) || a.name.localeCompare(b.name))
}

async function linuxApplications(file) {
  const type = extensionTypes.get(extname(file).toLowerCase())
  const output = await run('gio', ['mime', type], { ...process.env, LC_ALL: 'C' })
    .catch(error => { if (error.code === 'ENOENT') return ''; throw error })
  const preferred = /^Default application[^:]+:\s*(\S+\.desktop)$/m.exec(output)?.[1]
  const choices = output.match(/^\s+[a-zA-Z0-9_.-]+\.desktop$/gm)?.map(line => line.trim()) ?? []
  const ids = [...new Set(preferred ? [preferred, ...choices] : choices)]
  const directories = [
    process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'),
    ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(delimiter),
  ].filter(Boolean)
  const applications = await Promise.all(ids.map(async id => {
    if (!/^[a-zA-Z0-9_.-]+\.desktop$/.test(id)) return null
    for (const directory of directories) {
      const path = join(directory, 'applications', id)
      const file = await readFile(path, 'utf8').catch(() => '')
      const name = /^Name=(.+)$/m.exec(file)?.[1]
      if (name) return { id: path, name: name.trim(), default: id === preferred }
    }
    return null
  }))
  return applications.filter(Boolean)
}

async function windowsAssociation(path, applicationId = '') {
  const interpreter = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = await readFile(join(__dirname, 'windows-file-associations.ps1'), 'utf8')
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return run(interpreter, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded], {
    ...process.env, XUNJIE_ASSOCIATION_FILE: path, XUNJIE_ASSOCIATION_ID: applicationId,
  })
}
function applications(request) {
  const file = officeFile(request)
  return withCopy({ name: 'document' + file.extension }, Buffer.alloc(0), registeredApplications)
}

async function open(request, applicationId) {
  const file = officeFile(request)
  if (!(request.content instanceof ArrayBuffer) || request.content.byteLength === 0
    || request.content.byteLength > maximumBytes) throw new Error('Invalid document bytes')
  const bytes = Buffer.from(request.content)
  const openPath = async path => {
    if (applicationId !== undefined) {
      if (typeof applicationId !== 'string' || !applicationId || applicationId.length > 4096 || applicationId.includes('\0'))
        throw new Error('Invalid document application')
      if (process.platform === 'win32') {
        await windowsAssociation(path, applicationId)
        return
      }
      const candidates = await registeredApplications(path)
      const selected = candidates.find(candidate => candidate.id === applicationId)
      if (!selected) throw new Error('Application does not handle this file type')
      if (process.platform === 'darwin') await run('/usr/bin/open', ['-a', selected.id, path])
      else await run('gio', ['launch', selected.id, path])
    } else {
      const error = await shell.openPath(path)
      if (error) throw new Error(error)
    }
  }
  const original = await storedOriginal(bytes, file.extension)
  if (original) await openPath(original)
  else await withCopy(file, bytes, openPath, true)
}

async function storedOriginal(bytes, extension) {
  const digest = createHash('sha256').update(bytes).digest('hex')
  let folder = homedir()
  for (const part of ['XunJie', '原件', 'originals', digest + '-' + bytes.length]) {
    folder = join(folder, part)
    const stat = await lstat(folder).catch(() => null)
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return null
  }
  for (const owner of await readdir(folder, { withFileTypes: true })) {
    if (!owner.isDirectory() || !/^[a-f0-9]{24}$/.test(owner.name)) continue
    const directory = join(folder, owner.name)
    for (const file of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (!file.isFile() || extname(file.name).toLowerCase() !== extension) continue
      const path = join(directory, file.name)
      const saved = await readFile(path).catch(() => null)
      if (saved?.equals(bytes)) return path
    }
  }
  return null
}

async function pruneCopies(root) {
  const cutoff = Date.now() - copyLifetimeMs
  const entries = await readdir(root, { withFileTypes: true })
  await Promise.all(entries.filter(entry => entry.isDirectory() && entry.name.startsWith('file-')).map(async entry => {
    const directory = join(root, entry.name)
    if ((await lstat(directory)).mtimeMs < cutoff) await rm(directory, { recursive: true, force: true })
  }))
}

function register(isTrusted) {
  function guard(event) {
    if (!isTrusted(event)) throw new Error('File opening is unavailable in this frame')
  }
  ipcMain.handle('xunjie:file-applications', (event, request) => {
    guard(event)
    return applications(request)
  })
  ipcMain.handle('xunjie:file-open', (event, request, applicationId) => {
    guard(event)
    return open(request, applicationId)
  })
}

module.exports = { register }
