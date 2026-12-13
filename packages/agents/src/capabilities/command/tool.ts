import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { AgentToolResult } from '@xunjie/contracts/agent-runtime';
import { teachingSkillReferenceSchema, type TeachingSkillReference } from '@xunjie/contracts/agent-skills';
import { AgentError, type AgentTool, type ToolCall, type ToolContext, type HistoryEntry } from '@xunjie/agent-runtime';
import { completed, errored, json, toolFeedbackBytes } from '../tool-support.js';
import {
  commandKillMs, commandOutputBytes, commandSandboxDenial, commandRelativeCwd, CommandRefusal,
  resolveCommandWorkdir, type CommandPolicy, type CommandRequest, type CommandResult,
} from './policy.js';

export const commandToolName = 'run_command';

const description = [
  '在当前会话的命令目录执行一条命令。计算、跑脚本、安装依赖或写文件时用。',
  '跑什么由你决定。技能脚本、你写的脚本或其他程序都可以，没有单独的脚本许可。',
  'macOS 用 zsh -c，Windows 用 powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command。',
  '每次调用都是新 shell，文件会保留。结果含 exitCode 和输出尾部。exitCode 非零不是工具故障。',
  '用户主目录、产品数据和其他会话目录不可读也不可写。可以访问公网，不能监听端口。',
  '沙箱拒绝是策略：改用只访问命令目录的做法，不要换写法重试同一条越界命令。',
  '沙箱未就绪时返回错误，命令没有运行。单条最长 600 秒。输出超限时只返回尾部。',
].join('');

const inputSchema = z.object({
  command: z.string().min(1).max(100_000).describe('交给当前 shell 的一条命令。'),
  workdir: z.string().min(1).max(500).optional().describe('命令目录内的相对路径，例如 out/result。省略则用目录本身。不要传绝对路径，也不要用 cd 代替。'),
}).strict();
const skillInputSchema = inputSchema.extend({
  skill: teachingSkillReferenceSchema.optional().describe('当前会话获准的 Skill 固定版本，传入 skillId 和 version。'),
});
const skillDescription = '需要直接读取 Skill 时，传入 skill。仅本次调用的 XUNJIE_SKILL_DIR 指向该包目录。'
  + 'macOS 使用 cat "$XUNJIE_SKILL_DIR/SKILL.md"，Windows 使用 Get-Content -LiteralPath (Join-Path $env:XUNJIE_SKILL_DIR SKILL.md)。';

const refusalText: Record<CommandRefusal['code'], string> = {
  'outside-root': 'workdir 必须是命令目录内的相对路径，例如 out/result。绝对路径和 .. 不会执行。',
  'empty-command': 'command 不能为空。',
  'sandbox-unavailable': '沙箱没有就绪，命令没有运行。',
  'skill-unavailable': '当前会话无法提供这个 Skill 固定版本，命令没有运行。',
  'timed-out': '命令已超过 600 秒并被终止。把工作拆小，或把中间结果写进命令目录。',
  'spawn-failed': '命令没有启动。解释器需要在系统路径上，用户目录里的安装不可用。',
  'escaped-cwd': '命令的工作目录离开了命令目录，结果已丢弃。',
};

export interface CommandRunner {
  run(request: CommandRequest, signal: AbortSignal): Promise<CommandResult>;
}

export interface CommandToolOptions {
  component?: { inputId: string; history: readonly HistoryEntry[] };
  policyFor(ctx: ToolContext): CommandPolicy | Promise<CommandPolicy>;
  runner: CommandRunner;
  runWithSkill?(request: CommandRequest, skill: TeachingSkillReference, ctx: ToolContext): Promise<CommandResult>;
}

function refusal(error: CommandRefusal): AgentToolResult {
  return errored(refusalText[error.code], json({ code: error.code }));
}

const outputTailNote = '输出超过单次反馈上限，这里只保留尾部。需要其余内容时，让命令把结果写入命令目录里的文件，再只打印需要的片段。';

function textTail(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const bytes = Buffer.from(text);
  if (bytes.length <= maxBytes) return text;
  let start = bytes.length - maxBytes;
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  return bytes.subarray(start).toString('utf8');
}

type Calculation = { calculationId: string; commandKey: string; hint?: string };

// An identical command may read changed files. Never skip execution or
// substitute a cached result. Compare only consecutive work in this phase.
function calculationFeedback(history: readonly HistoryEntry[], ctx: ToolContext, command: string, cwd: string, result: CommandResult): Calculation {
  const commandKey = createHash('sha256').update(JSON.stringify([cwd, command])).digest('hex').slice(0, 16);
  let count = 1, repeated = false, sameOutput = false;
  for (let n = history.length - 1; n >= 0; n--) {
    const item = history[n]!;
    if (item.turnId !== ctx.turnId) break;
    if (item.kind !== 'tool-result') continue;
    if (item.toolName !== commandToolName || item.toolOutcome !== 'success') break;
    try {
      const last = JSON.parse(item.text);
      if (last.calculationId !== item.id || last.exitCode !== 0) break;
      count++;
      repeated ||= last.commandKey === commandKey;
      sameOutput ||= !!result.stdout.trim() && !result.truncated && !last.truncated && last.stdout === result.stdout;
    } catch { break; }
  }
  const reason = repeated ? '本阶段已重复执行同一命令' : sameOutput ? '输出与本阶段已有结果相同' :
    count >= 3 ? '本阶段已连续计算 ' + count + ' 次' : '';
  return { calculationId: ctx.toolCallId, commandKey, ...(reason ? {hint: reason +
    '。请复用已有结果，转入确认、细化或制作。仅在有具体未验证条件时继续计算。'} : {}) };
}

function modelSummary(result: CommandResult, cwd: string, calculation?: Calculation): string {
  const render = (stdout: string, stderr: string, trimmed: boolean) => {
    const note = [result.sandboxDenied ? commandSandboxDenial : '', trimmed ? outputTailNote : '', calculation?.hint].filter(Boolean).join(' ');
    return JSON.stringify({
      exitCode: result.exitCode,
      cwd,
      ...(calculation ? { calculationId: calculation.calculationId, commandKey: calculation.commandKey } : {}),
      ...(stdout ? { stdout } : {}),
      ...(stderr ? { stderr } : {}),
      ...((trimmed || result.truncated) ? { truncated: true } : {}),
      ...(result.sandboxDenied ? { sandboxDenied: true } : {}),
      ...(note ? { note } : {}),
    });
  };
  const whole = render(result.stdout, result.stderr, false);
  if (Buffer.byteLength(whole) <= toolFeedbackBytes) return whole;
  const stdoutBytes = Buffer.byteLength(result.stdout);
  const stderrBytes = Buffer.byteLength(result.stderr);
  let low = 0;
  let high = stdoutBytes + stderrBytes;
  let best = render('', '', true);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const stderrTake = stdoutBytes === 0 ? Math.min(stderrBytes, mid) : Math.min(stderrBytes, Math.floor(mid * 0.25));
    const stdoutTake = Math.min(stdoutBytes, mid - stderrTake);
    const summary = render(textTail(result.stdout, stdoutTake), textTail(result.stderr, stderrTake), true);
    if (Buffer.byteLength(summary) <= toolFeedbackBytes) {
      best = summary;
      low = mid + 1;
    } else high = mid - 1;
  }
  return best;
}

function present(policy: CommandPolicy, result: CommandResult, ctx: ToolContext, command: string, component?: CommandToolOptions['component']): AgentToolResult {
  const cwd = commandRelativeCwd(policy.sessionRoot, result.cwd);
  const calculation = component && result.exitCode === 0 && !result.sandboxDenied
    ? calculationFeedback(component.history, ctx, command, cwd, result) : undefined;
  const record = {
    ...(calculation && component ? { calculation: { turnId:ctx.turnId, inputId:component.inputId } } : {}),
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    truncated: result.truncated,
    cwd,
    ...(result.sandboxDenied ? { sandboxDenied: true, note: commandSandboxDenial } : {}),
  };
  return completed(modelSummary(result, cwd, calculation), json(record));
}

/** One shared terminal tool. Policy and the runner stay on the host. */
export function createCommandTool(options: CommandToolOptions): AgentTool {
  const schema = options.runWithSkill ? skillInputSchema : inputSchema;
  return {
    definition: {
      name: commandToolName,
      description: description + (options.runWithSkill ? skillDescription : ''),
      inputSchema: z.toJSONSchema(schema, { io: 'input',
        override({ jsonSchema }) { if (jsonSchema.format === 'uuid') delete jsonSchema.format; },
      }) as AgentTool['definition']['inputSchema'],
    },
    supportsBackground: false,
    timeoutPolicy: 'business',
    async execute(call: ToolCall, ctx: ToolContext): Promise<AgentToolResult> {
      if (call.executionMode === 'background') return errored('该工具不支持 background 模式', json({ code: 'background' }));
      let policy: CommandPolicy;
      try {
        await ctx.assertActive();
        const parsed = skillInputSchema.safeParse(call.input);
        if (!parsed.success) {
          const fields = parsed.error.issues.flatMap(issue => issue.code === 'unrecognized_keys' ? issue.keys : [issue.path[0]]);
          return refusal(new CommandRefusal(fields.includes('command') ? 'empty-command'
            : fields.includes('skill') ? 'skill-unavailable' : 'outside-root'));
        }
        const { skill } = parsed.data;
        if (skill && !options.runWithSkill) return refusal(new CommandRefusal('skill-unavailable'));
        policy = await options.policyFor(ctx);
        const cwd = resolveCommandWorkdir(policy.sessionRoot, parsed.data.workdir);
        if (policy.maxOutputBytes !== commandOutputBytes || policy.killAfterMs !== commandKillMs || policy.network !== 'outbound')
          return errored('命令策略无效，命令没有运行。', json({ code: 'sandbox-unavailable' }));
        const request = { command: parsed.data.command, cwd, policy };
        const result = skill && options.runWithSkill ? await options.runWithSkill(request, skill, ctx)
          : await options.runner.run(request, ctx.signal);
        return present(policy, result, ctx, request.command, skill ? undefined : options.component);
      } catch (error) {
        if (error instanceof AgentError) throw error;
        if (error instanceof CommandRefusal) return refusal(error);
        return refusal(new CommandRefusal('spawn-failed'));
      }
    },
  };
}
