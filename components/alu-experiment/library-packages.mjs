import { createHash } from 'node:crypto';
import { courseWorkspaceEntries, componentImportSchema } from '@xunjie/contracts/components';
import { renderAuthoredComponent } from '@xunjie/ui/course-component';
import { aluPackage } from './package.mjs';

export async function aluLibraryPackages() {
  const board = await aluPackage();
  const specifications = [
    ['editor', '代码编辑器', '在作品中创建、打开和编辑代码文件。', '011'],
    ['board', 'ALU 实验板', '运行 alu.sv，拨动输入开关并检查 F 和 Cout。', '012'],
    ['waveform', '波形查看器', '查看仿真的 VCD 波形，选择信号、调整时间范围并移动光标。', '013'],
  ];
  return specifications.map(([kind, title, summary, suffix]) => {
    const componentId = '19200000-0000-4000-8000-000000009' + suffix;
    const html = Buffer.from(renderAuthoredComponent({ title, markup: '<p>' + summary + '</p>', css: '', script: '' }));
    const entry = { resourceId: courseWorkspaceEntries[kind], mediaType: 'text/html', byteLength: html.length,
      sha256: createHash('sha256').update(html).digest('hex') };
    const base = kind === 'board' ? board.manifest : { formatVersion: 1, hostApiVersion: 1, stateVersion: 1,
      initialState: {}, stateShape: { type: 'object', properties: {} },
      requiredCapabilities: kind === 'editor' ? ['workspace.read', 'workspace.change'] : ['workspace.read'] };
    const bundle = componentImportSchema.parse({ requestId: componentId, contentBase64: html.toString('base64'),
      manifest: { ...base, title, entry, version: 1, componentId },
      ...(kind === 'board' ? { runtimeResources: board.runtimeResources } : {}) });
    return { kind, summary, bundle };
  });
}
