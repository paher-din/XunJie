import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StudentProfiles } from '@xunjie/learning-space/learning-data';

/** Publish the exact stored Markdown as one file per workspace, including after a crash or restore. */
export function createLearningMarkdownFiles(root: string, profiles: StudentProfiles) {
  const directory = join(root, 'private', 'learning-logs');
  const written = new Map<string, number>();
  const portraits = new Map<string, number>();
  let active: Promise<void> | undefined, next = 0;
  async function writeMarkdown(folder: string, filename: string, markdown: string) {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const staging = join(folder, `${filename}.pending`);
    await writeFile(staging, markdown, { encoding: 'utf8', mode: 0o600 });
    await rename(staging, join(folder, `${filename}.md`));
  }
  return {
    poll() {
      if (active || Date.now() < next) return;
      next = Date.now() + 10_000;
      active = (async () => {
        for (const { activityId, last } of await profiles.logHeads()) {
          if (written.get(activityId) === last) continue;
          const markdown = await profiles.log(activityId, 1, last);
          await writeMarkdown(directory, activityId, markdown);
          written.set(activityId, last);
        }
        for (const head of await profiles.documentHeads()) {
          if (!/^[a-f0-9]{64}$/.test(head.subject) || !/^(?:platform|[a-f0-9-]{36})$/.test(head.key)) continue;
          const id = `${head.subject}/${head.key}`;
          if (portraits.get(id) === head.version) continue;
          const markdown = await profiles.documentAt(head);
          if (markdown) await writeMarkdown(join(root, 'private', 'student-profiles', head.subject),
            head.key === 'platform' ? 'platform' : `course-${head.key}`, markdown);
          portraits.set(id, head.version);
        }
      })().catch(() => {}).finally(() => { active = undefined; });
    },
    async drain() { await active; },
  };
}
