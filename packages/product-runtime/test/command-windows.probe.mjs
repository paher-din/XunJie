import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accessSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { homedir, networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { prepareWindowsCommandSandbox, runWindowsSandboxed } from '../src/command-windows.ts';

const enabled = process.platform === 'win32' && process.arch === 'x64' && process.env.XJ_COMMAND_WINDOWS_PROBE === '1';

function show(error) {
  const detail = error && typeof error === 'object' && 'detail' in error ? String(error.detail) : '';
  return `${error instanceof Error ? error.message : error}${detail ? `\n${detail}` : ''}`;
}

test('Windows 命令沙箱隔开会话、主目录和产品数据', { skip: !enabled }, async () => {
  try { await prepareWindowsCommandSandbox(); }
  catch (error) { assert.fail(show(error)); }
  let base = tmpdir();
  try { accessSync('D:\\'); base = 'D:\\'; } catch { /* the user profile temp still exercises a session inside a denied root */ }
  const dataRoot = await mkdtemp(path.join(base, 'xj-command-probe-'));
  const homeProbe = path.join(homedir(), `.xj-command-probe-${randomUUID()}`);
  const hostTemp = process.env.TEMP ?? process.env.TMP ?? tmpdir();
  const hostTempSecret = path.join(hostTemp, `xj-command-temp-${randomUUID()}.txt`);
  const sessionA = path.join(dataRoot, 'command-workspaces', randomUUID());
  const sessionB = path.join(dataRoot, 'command-workspaces', randomUUID());
  await mkdir(sessionA, { recursive: true });
  await mkdir(sessionB, { recursive: true });
  await mkdir(homeProbe, { recursive: true });
  await writeFile(path.join(dataRoot, 'secret.txt'), 'product-secret');
  await writeFile(path.join(homeProbe, 'secret.txt'), 'home-secret');
  await writeFile(hostTempSecret, 'temp-secret');
  const denyReadRoots = [dataRoot, homedir()];
  const run = (sessionRoot, command, killAfterMs = 60_000) => runWindowsSandboxed({
    command, cwd: sessionRoot, sessionRoot, denyReadRoots, killAfterMs, maxOutputBytes: 64_000,
  });
  try {
    const wrote = await run(sessionA, "Set-Content -LiteralPath note.txt -Value inside -Encoding utf8; New-Item -ItemType Directory -Force work | Out-Null; Set-Content -LiteralPath work\\run.ps1 -Value 'Write-Output ran' -Encoding utf8; & .\\work\\run.ps1");
    assert.equal(wrote.exitCode, 0, wrote.stdout + wrote.stderr);
    assert.match(wrote.stdout, /ran/);
    assert.match(await readFile(path.join(sessionA, 'note.txt'), 'utf8'), /inside/);

    const outside = path.join(dataRoot, 'nope.txt');
    const outsideWrite = await run(sessionA, `Set-Content -LiteralPath '${outside}' -Value nope`);
    assert.notEqual(outsideWrite.exitCode, 0, outsideWrite.stdout + outsideWrite.stderr);
    await assert.rejects(access(outside));

    const secret = await run(sessionA, `Get-Content -LiteralPath '${path.join(dataRoot, 'secret.txt')}'`);
    assert.doesNotMatch(secret.stdout, /product-secret/);
    const home = await run(sessionA, `Get-Content -LiteralPath '${path.join(homeProbe, 'secret.txt')}'`);
    assert.doesNotMatch(home.stdout, /home-secret/);
    assert.equal(await readFile(path.join(homeProbe, 'secret.txt'), 'utf8'), 'home-secret');
    const tempRead = await run(sessionA, `Get-Content -LiteralPath '${hostTempSecret}'`);
    assert.doesNotMatch(tempRead.stdout, /temp-secret/);
    const tempWrite = path.join(hostTemp, `xj-command-temp-write-${randomUUID()}.txt`);
    const tempWrote = await run(sessionA, `Set-Content -LiteralPath '${tempWrite}' -Value leaked`);
    assert.notEqual(tempWrote.exitCode, 0, tempWrote.stdout + tempWrote.stderr);
    await assert.rejects(access(tempWrite));

    const other = await run(sessionB, "Set-Content -LiteralPath sibling.txt -Value from-b -Encoding utf8");
    assert.equal(other.exitCode, 0, other.stdout + other.stderr);
    const cross = await run(sessionA, `Get-Content -LiteralPath '${path.join(sessionB, 'sibling.txt')}'; Set-Content -LiteralPath '${path.join(sessionB, 'hack.txt')}' -Value hacked`);
    assert.doesNotMatch(cross.stdout, /from-b/);
    await assert.rejects(access(path.join(sessionB, 'hack.txt')));

    const nested = path.join(homeProbe, 'command-workspaces', randomUUID());
    await mkdir(nested, { recursive: true });
    const nestedWrite = await runWindowsSandboxed({
      command: "Set-Content -LiteralPath nested.txt -Value nested-ok -Encoding utf8; Get-Content -LiteralPath '" + path.join(homeProbe, 'secret.txt') + "'",
      cwd: nested, sessionRoot: nested, denyReadRoots: [homedir(), homeProbe], killAfterMs: 60_000, maxOutputBytes: 64_000,
    });
    assert.match(await readFile(path.join(nested, 'nested.txt'), 'utf8'), /nested-ok/);
    assert.doesNotMatch(nestedWrite.stdout, /home-secret/);

    const fetched = await run(sessionA, "& curl.exe -fsS --max-time 20 -o net.bin https://example.com; if ($LASTEXITCODE -eq 0) { 'net-ok' } else { 'net-fail ' + $LASTEXITCODE }");
    assert.match(fetched.stdout, /net-ok/, fetched.stdout + fetched.stderr);

    const flag = path.join(sessionA, 'listening.txt');
    const listenPromise = run(sessionA, "try { $l=[System.Net.Sockets.TcpListener]::new([Net.IPAddress]::Any,0); $l.Start(); Set-Content -LiteralPath listening.txt -Value $l.LocalEndpoint.Port; Start-Sleep -Seconds 3; $l.Stop() } catch { Set-Content -LiteralPath listening.txt -Value $_.Exception.Message }", 10_000);
    let portText = '';
    for (let i = 0; i < 40 && !portText; i += 1) {
      portText = await readFile(flag, 'utf8').catch(() => '');
      if (!portText) await new Promise(resolve => setTimeout(resolve, 100));
    }
    const port = Number(portText);
    assert.ok(port > 0, portText);
    const hosts = ['127.0.0.1'];
    for (const entries of Object.values(networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.family === 'IPv4' && !entry.internal) hosts.push(entry.address);
      }
    }
    const reached = [];
    for (const host of hosts) {
      reached.push(await new Promise(resolve => {
        const socket = net.connect({ host, port });
        const timer = setTimeout(() => { socket.destroy(); resolve(`${host}:timeout`); }, 600);
        socket.once('connect', () => { clearTimeout(timer); socket.end(); resolve(`${host}:connected`); });
        socket.once('error', error => { clearTimeout(timer); resolve(`${host}:${error.code ?? 'error'}`); });
      }));
    }
    const listen = await listenPromise;
    assert.equal(reached.some(item => item.endsWith(':connected')), false, `${reached.join(',')} ${listen.stdout}${listen.stderr}`);

    const started = Date.now();
    const killed = await run(sessionA, 'Start-Sleep -Seconds 30', 400);
    assert.equal(killed.timedOut, true, killed.stdout + killed.stderr);
    assert.ok(Date.now() - started < 5_000);
  } finally {
    await rm(hostTempSecret, { force: true }).catch(() => {});
    for (const target of [homeProbe, dataRoot]) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try { await rm(target, { recursive: true, force: true }); break; }
        catch { await new Promise(resolve => setTimeout(resolve, 200)); }
      }
    }
  }
});
