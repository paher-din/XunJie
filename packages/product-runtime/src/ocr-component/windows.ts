import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

type WindowsOcrRelease = {
  platform: string;
  version: string;
  protocolVersion: number;
  sha256: string;
  archiveBytes: number;
  installedBytes: number;
  requiredFreeBytes: number;
  downloadUrl?: string;
};

export const winX64OcrRelease: WindowsOcrRelease = {
  platform: 'win32-x64', version: '0.1.0', protocolVersion: 1,
  sha256: '611909cbbd2bcab265a17a157baa9e4a820e56d076e51ad7d969a2246fb3a5d5',
  archiveBytes: 126920527, installedBytes: 306718467, requiredFreeBytes: 455702351,
  downloadUrl: 'https://github.com/paher-din/XunJie/releases/download/ocr-v0.1.0-win32-x64/xunjie-ocr-win32-x64-0.1.0.zip',
};

export function windowsOcrDownloadUrl(release = winX64OcrRelease) {
  return process.env.XUNJIE_OCR_RELEASE_URL ?? release.downloadUrl;
}

export function windowsOcrRoot() {
  return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'XunJie', 'components', 'ocr');
}

// ZIPs produced by the component builder contain only regular-file entries. Validate the whole
// directory before extracting and create files exclusively under the newly allocated staging root.
const unpackScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($env:XJ_OCR_ARCHIVE)
try {
  $directory = [IO.Path]::GetFullPath($env:XJ_OCR_STAGE) + [IO.Path]::DirectorySeparatorChar
  $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  [long]$total = 0
  if ($zip.Entries.Count -gt 30000) { throw 'Too many entries' }
  foreach ($entry in $zip.Entries) {
    $name = $entry.FullName
    if ($name -match '[\\:*?"<>|\x00-\x1f]' -or ($entry.ExternalAttributes -band 0x400) -or
      (($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) { throw 'Invalid entry' }
    foreach ($part in $name.Split('/')) {
      if (!$part -or $part -match '[. ]$|^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)') { throw 'Invalid path' }
    }
    $dest = [IO.Path]::GetFullPath([IO.Path]::Combine($directory,$name))
    if (!$dest.StartsWith($directory,[StringComparison]::OrdinalIgnoreCase) -or !$seen.Add($dest)) { throw 'Invalid destination' }
    $total += $entry.Length
    if ($total -gt [long]$env:XJ_OCR_BYTES) { throw 'Component exceeds size limit' }
  }
  if ($total -ne [long]$env:XJ_OCR_BYTES) { throw 'Component size mismatch' }
  foreach ($entry in $zip.Entries) {
    $dest = [IO.Path]::Combine($directory,$entry.FullName)
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$dest,$false)
  }
} finally { $zip.Dispose() }
`;

export async function unpackOcr(archive: string, stage: string, bytes: number, signal: AbortSignal) {
  const system = process.env.SystemRoot!;
  await run(join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', unpackScript], {
      cwd: stage, windowsHide: true, timeout: 180_000, signal,
      env: { ...process.env, XJ_OCR_ARCHIVE: archive, XJ_OCR_STAGE: stage, XJ_OCR_BYTES: String(bytes) },
    });
}

export async function testOcr(stage: string, signal: AbortSignal) {
  const system = process.env.SystemRoot!;
  const { stdout } = await run(join(stage, 'runtime', 'python.exe'), ['-I', '-B', join(stage, 'worker.py'), '--self-test'], {
    cwd: stage, windowsHide: true, timeout: 120_000, signal, encoding: 'utf8',
    env: { SystemRoot: system, WINDIR: system, PATH: join(system, 'System32'), TEMP: process.env.TEMP, TMP: process.env.TMP },
  });
  const reply = JSON.parse(stdout);
  if (reply.ok !== true || reply.protocolVersion !== 1 || reply.providers?.length !== 1 ||
      reply.providers[0] !== 'CPUExecutionProvider' || !['进位标志', 'ALU', '4072'].every(word => String(reply.text).includes(word)))
    throw new Error('OCR self-test did not recognize the built-in sample');
}
