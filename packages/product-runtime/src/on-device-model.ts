import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import { cpus, freemem, machine, totalmem } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { onDeviceModelProbeSchema, type OnDeviceModelProbe } from '@xunjie/contracts/model-connections';
import { requiredModelDisk, type ModelPack } from './on-device-package.js';

const exec = promisify(execFile);

export function recommendedPack(device: { graphics: string[]; memoryBytes: number }, packs: ModelPack[]) {
  const gpu = device.graphics.some(name => /\bRTX 5070 Ti Laptop\b/i.test(name));
  return (gpu ? packs.find(pack => pack.backend === 'cuda') : undefined)
    ?? (device.memoryBytes >= 15 * 1024 ** 3 ? packs.find(pack => pack.backend === 'gguf') : undefined);
}

export type OnDeviceUnsupportedProbe = Extract<OnDeviceModelProbe, { status: 'unsupported' }>;

export function unsupportedOnDevicePlatform(
  platform: string = process.platform,
  arch: string = process.arch,
  hostMachine: string = machine(),
): OnDeviceUnsupportedProbe | null {
  if (platform === 'win32' && arch === 'x64' && hostMachine === 'x86_64') return null;
  const normalized = platform === 'darwin' || platform === 'linux' || platform === 'win32' ? platform : 'other';
  return { status: 'unsupported', platform: normalized };
}

export function modelDownloadBytes(pack: ModelPack) {
  return pack.parts?.reduce((sum, part) => sum + (part.kind === 'runtime' && !part.url ? 0 : part.bytes), 0) ?? pack.bytes;
}

export async function probeOnDeviceModel(root: string, packs: ModelPack[] = []): Promise<OnDeviceModelProbe> {
  const unsupported = unsupportedOnDevicePlatform();
  if (unsupported) return unsupported;
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const query = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ErrorActionPreference="Stop"; '
    + 'ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_VideoController -Property Name | Select-Object -ExpandProperty Name)';
  const [{ stdout }, disk] = await Promise.all([
    exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true, timeout: 8_000, maxBuffer: 16_384 }),
    statfs(root),
  ]);
  const cpu = cpus()[0]?.model.trim() || '未知处理器';
  const raw = JSON.parse(stdout) as unknown;
  if (!Array.isArray(raw) || !raw.every(item => typeof item === 'string')) throw new Error('Invalid graphics probe result');
  const graphics = [...new Set<string>(raw.map((name: string) => name.trim()).filter(Boolean))].slice(0, 16);
  const memoryBytes = totalmem(), pack = recommendedPack({ graphics, memoryBytes }, packs);
  return onDeviceModelProbeSchema.parse({ status: 'detected', cpu, graphics, memoryBytes, freeMemoryBytes: freemem(),
    freeDiskBytes: disk.bavail * disk.bsize, recommendation: pack ? { model: 'WePocketModel 1.0 4B',
      backend: pack.backend === 'cuda' ? 'CUDA' : 'CPU · GGUF',
      reason: pack.parts?.some(part => part.kind === 'runtime' && part.url)
        ? '将按需下载配套的本地推理运行环境与模型权重。'
        : '此安装包包含本机可用的推理运行环境。',
      downloadBytes: modelDownloadBytes(pack),
      requiredDiskBytes: requiredModelDisk(pack) } : null });
}
