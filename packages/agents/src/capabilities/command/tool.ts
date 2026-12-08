import { z } from 'zod';
import type { AgentToolResult } from '@xunjie/contracts/agent-runtime';
import { AgentError, type AgentTool, type ToolCall, type ToolContext } from '@xunjie/agent-runtime';
import { completed, errored, json } from '../tool-support.js';
import {
  commandKillMs, commandOutputBytes, commandSandboxDenial, commandRelativeCwd, CommandRefusal,
  resolveCommandWorkdir, type CommandPolicy, type CommandRequest, type CommandResult,
} from './policy.js';

export const commandToolName = 'run_command';

const description = [
  '在当前会话的命令目录执行一条命令。需要计算、跑脚本、安装依赖或写文件时用它。',
  '跑什么由你决定。技能脚本、你写的脚本或其他程序都可以，没有单独的脚本许可。',
  'macOS 用 zsh -c，Windows 用 powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command。',
  '每次调用都是新 shell，文件会保留。workdir 只能是命令目录内的相对路径，省略则为目录本身。不要传绝对路径，也不要用 cd 代替 workdir。',
  '用户主目录、产品数据和其他会话目录不可读也不可写。可以访问公网，不能监听端口。',
  'exitCode 在结果里，非零不是工具故障。结果里的沙箱拒绝是策略：改用只访问命令目录的做法，不要换写法重试同一条越界命令。',
  '沙箱未就绪时返回错误，命令没有运行。单条命令最长 600 秒。',
].join('');

const inputSchema = z.object({
  command: z.string().min(1).max(100_000),
  workdir: z.string().min(1).max(500).optional(),
}).strict();

const refusalText: Record<CommandRefusal['code'], string> = {
  'outside-root': 'workdir 必须是命令目录内的相对路径，例如 out/result。绝对路径和 .. 不会执行。',
  'empty-command': 'command 不能为空。',
  'sandbox-unavailable': '沙箱没有就绪，命令没有运行。',
  'timed-out': '命令已超过 600 秒并被终止。把工作拆小，或把中间结果写进命令目录。',
  'spawn-failed': '命令没有启动。解释器需要在系统路径上，用户目录里的安装不可用。',
  'escaped-cwd': '命令的工作目录离开了命令目录，结果已丢弃。',
};

export interface CommandRunner {
  run(request: CommandRequest, signal: AbortSignal): Promise<CommandResult>;
}

export interface CommandToolOptions {
  policyFor(ctx: ToolContext): CommandPolicy | Promise<CommandPolicy>;
  runner: CommandRunner;
}

function refusal(error: CommandRefusal): AgentToolResult {
  return errored(refusalText[error.code], json({ code: error.code }));
}

function present(policy: CommandPolicy, result: CommandResult): AgentToolResult {
  const cwd = commandRelativeCwd(policy.sessionRoot, result.cwd);
  const body = {
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    truncated: result.truncated,
    cwd,
    ...(result.sandboxDenied ? { sandboxDenied: true, note: commandSandboxDenial } : {}),
  };
  return completed(JSON.stringify(body), json(body));
}

/** One shared terminal tool. Policy and the runner stay on the host. */
export function createCommandTool(options: CommandToolOptions): AgentTool {
  return {
    definition: {
      name: commandToolName,
      description,
      inputSchema: z.toJSONSchema(inputSchema, { io: 'input' }) as AgentTool['definition']['inputSchema'],
    },
    supportsBackground: false,
    timeoutPolicy: 'business',
    async execute(call: ToolCall, ctx: ToolContext): Promise<AgentToolResult> {
      if (call.executionMode === 'background') return errored('该工具不支持 background 模式', json({ code: 'background' }));
      let policy: CommandPolicy;
      try {
        await ctx.assertActive();
        policy = await options.policyFor(ctx);
        const parsed = inputSchema.safeParse(call.input);
        if (!parsed.success) return refusal(new CommandRefusal(parsed.error.issues.some(issue => issue.path[0] === 'command')
          ? 'empty-command' : 'outside-root'));
        const cwd = resolveCommandWorkdir(policy.sessionRoot, parsed.data.workdir);
        if (policy.maxOutputBytes !== commandOutputBytes || policy.killAfterMs !== commandKillMs || policy.network !== 'outbound')
          return errored('命令策略无效，命令没有运行。', json({ code: 'sandbox-unavailable' }));
        const result = await options.runner.run({ command: parsed.data.command, cwd, policy }, ctx.signal);
        return present(policy, result);
      } catch (error) {
        if (error instanceof AgentError) throw error;
        if (error instanceof CommandRefusal) return refusal(error);
        return refusal(new CommandRefusal('spawn-failed'));
      }
    },
  };
}
