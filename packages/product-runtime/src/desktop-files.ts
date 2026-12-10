import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { AgentConversation } from '@xunjie/contracts/agent-service';
import type { SpaceIdentity } from '@xunjie/contracts/spaces';

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]!);

function segment(value: string) {
  const name = [...value.normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim()]
    .slice(0, 50).join('').replace(/[. ]+$/, '');
  return !name || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i.test(name) ? '_' + name : name;
}

function linkTo(from: string, file: string) {
  return relative(from, file).split(sep).map(encodeURIComponent).join('/');
}

export function createDesktopFiles(root: string) {
  async function folder(...parts: string[]) {
    let directory = root;
    for (const part of ['', ...parts]) {
      if (part) directory = join(directory, part);
      await mkdir(directory, { mode: 0o700 }).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      });
      const stat = await lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid desktop files directory');
    }
    return directory;
  }

  async function write(directory: string, filename: string, content: string) {
    const path = join(directory, filename);
    const current = await lstat(path).catch(error => { if (missing(error)) return undefined; throw error; });
    if (current && (!current.isFile() || current.isSymbolicLink())) throw new Error('Invalid desktop file');
    if (current && await readFile(path, 'utf8') === content) return;
    const temporary = join(directory, '.pending-' + randomUUID());
    try {
      await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }); }
  }

  const scope = (identity: SpaceIdentity) => (identity.kind === 'personal' ? '个人-' : '学校-') +
    digest([identity.environmentId, identity.spaceId, identity.principalId].join('/')).slice(0, 24);

  function relativeFile(path: string) {
    const local = relative(root, path);
    if (!local || isAbsolute(local) || local.split(sep)[0] === '..') throw new Error('File outside desktop directory');
  }

  async function index(directory: string, title: string, entries: readonly { name: string; path: string }[], filename = '索引.html') {
    const items = entries.map(({ name, path }) => {
      relativeFile(path);
      return '<li><a href="' + escapeHtml(linkTo(directory, path)) + '">' + escapeHtml(name) + '</a></li>';
    });
    const heading = escapeHtml(title);
    await write(directory, filename, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>'
      + heading + '</title><h1>' + heading + '</h1><ul>' + items.join('') + '</ul></html>\n');
  }

  return {
    async conversation(identity: SpaceIdentity, title: string, conversation: AgentConversation) {
      const directory = await folder('会话', scope(identity), conversation.sessionId);
      const messages = conversation.messages.filter(message => message.state === 'settled');
      const lines = ['# ' + title.replace(/[\r\n]+/g, ' ')];
      const attachments = await lstat(join(directory, '附件')).catch(error => { if (missing(error)) return undefined; throw error; });
      if (attachments?.isDirectory() && !attachments.isSymbolicLink()) lines.push('[附件](附件/)');
      for (const message of messages) {
        lines.push('## ' + (message.role === 'user' ? '用户' : '循阶') + ' · ' + message.createdAt, message.text);
        const input = message.inputId && conversation.inputs.find(entry => entry.inputId === message.inputId);
        if (input && input.attachmentNames?.length) lines.push(input.attachmentNames.map(name => '- ' + name).join('\n'));
      }
      await write(directory, 'conversation.md', lines.join('\n\n') + '\n');
    },
    async removeConversation(identity: SpaceIdentity, id: string) {
      const directory = await folder('会话', scope(identity), id);
      await rm(join(directory, 'conversation.md'), { force: true });
    },
    async original(identity: SpaceIdentity, category: string, id: string, name: string, path: string, sessionId?: string) {
      const directory = sessionId
        ? await folder('会话', scope(identity), sessionId, '附件')
        : await folder(category, scope(identity));
      await index(directory, name, [{ name, path }], segment(name) + '--' + digest(id).slice(0, 12) + '.html');
    },
    async package(identity: SpaceIdentity, category: string, id: string, version: string, title: string,
      files: readonly { filename: string; path: string }[], manifest?: unknown) {
      const prefix = [category, scope(identity), segment(title) + '--' + digest(id).slice(0, 12), segment(version)];
      const directory = await folder(...prefix);
      const entries = [];
      for (const file of files) {
        relativeFile(file.path);
        const parts = file.filename.split('/');
        if (parts.some(part => !part || part === '.' || part === '..' || part !== segment(part))) {
          entries.push({ name: file.filename, path: file.path });
          continue;
        }
        const parent = await folder(...prefix, ...parts.slice(0, -1));
        const target = join(parent, parts.at(-1)!);
        const source = await lstat(file.path);
        if (!source.isFile() || source.isSymbolicLink()) throw new Error('Invalid package original');
        try {
          await link(file.path, target);
          entries.push({ name: file.filename, path: target });
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EEXIST') {
            const published = await lstat(target);
            if (published.isFile() && !published.isSymbolicLink() && source.ino === published.ino && source.dev === published.dev) {
              entries.push({ name: file.filename, path: target });
              continue;
            }
          } else if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EACCES', 'EMLINK'].includes(code ?? '')) throw error;
          entries.push({ name: file.filename, path: file.path });
        }
      }
      if (manifest !== undefined) await write(directory, 'manifest.json', JSON.stringify(manifest, null, 2) + '\n');
      await index(directory, title, entries);
    },
  };
}
