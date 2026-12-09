---
name: xunjie-phoenix
description: 在循阶项目里使用本地 Arize Phoenix 做 LLM/Agent 观测与评估。当需要启动或检查 Phoenix、给循阶的模型调用加 tracing、查看 trace/span/session、设计或运行 evaluator、建数据集跑实验、分析失败案例时使用。不用于与 Phoenix 无关的日志、指标或前端调试。
license: Apache-2.0
metadata:
  author: xunjie
  version: "1.0.0"
---

# 循阶 × Phoenix

本地 Phoenix 是循阶唯一的 LLM 观测与评估入口：UI 给人看，MCP 给 Agent 用，两者读写同一份数据。

## 服务

- UI：`http://127.0.0.1:6006`，MCP：`http://127.0.0.1:6006/mcp`（Phoenix 22.1.0 内置）
- 全部状态在 `.phoenix/`：`venv/`、SQLite `data/phoenix.db`、日志 `logs/server.log`
- 启停：
  - `.phoenix/bin/phoenix-start.sh`
  - `.phoenix/bin/phoenix-stop.sh`
  - `.phoenix/bin/phoenix-status.sh`
- 连接配置在根目录 `.env.phoenix`（`PHOENIX_PROJECT=xunjie`），SDK、`px`、MCP 都会从工作目录向上自动发现。
- 服务没起时先启动再排查，不要另起端口、另建实例或换数据目录。

## Agent 怎么用

三个 Agent（豆包、Codex、Cursor / Grok Build Desktop）都能拿到同一个 `phoenix` MCP server：`search` 找操作、`get_schema` 看参数、`execute` 一次串起多步；需要某个领域的完整做法时 `load_skill` 载入 Phoenix 官方技能。MCP 连不上时退回 `px`，命令等价。

豆包的 MCP 不读项目配置，走客户端里的应用级自定义连接器（名称 `Phoenix`，HTTP，`http://127.0.0.1:6006/mcp`，无 Headers）：不进 git、不随项目切换，状态 READY 时有 7 个工具，但只在新开的对话里加载。当前对话没有这些工具时直接用 `px`：

```bash
npx @arizeai/phoenix-cli trace list --limit 20 --format raw --no-progress
npx @arizeai/phoenix-cli trace get <trace-id>
npx @arizeai/phoenix-cli project list
```

需要看真实命令、可复现或要写进脚本时，三个 agent 都用 `px`。

项目由 `.env.phoenix` 的 `PHOENIX_PROJECT` 决定；换项目用 `--project` 或环境变量，不要改全局配置。

MCP 和 CLI 都能写数据（标注、数据集、实验）。删除类命令需要显式开启 `PHOENIX_CLI_DANGEROUSLY_ENABLE_DELETES=true`，先确认对象和项目再执行。

## 给循阶加 tracing

埋点已经在 `packages/model-gateway/src/tracing.ts`，`createModelGateway()` 启动时调用一次；不要在 UI 或每个调用点重复加。

- 开关在 `.env.phoenix`：`PHOENIX_TRACING=1` 启用，`PHOENIX_CAPTURE_CONTENT=0` 只留元数据（文本变 `__REDACTED__`）。没有 `.env.phoenix` 的进程完全不加载 OTel。
- Node 24、ESM：必须 `manuallyInstrument(OpenAI / Anthropic)`，只调 `register()` 不会自动打上埋点。
- 覆盖 OpenAI chat / responses 与 Anthropic messages。`runModel` 外层包 `xunjie.model.run` CHAIN span，LLM span 是它的子 span；Phoenix 的 `session.id` 由 `modelSessionIdentity(identity, sessionId)` 生成，同一产品 Session 的所有 segment/Turn 共用，Phoenix 里按 session 看一个学生的连续调用。上游 provider 的 cache key / session header 仍用 segment 或 attempt 身份，不随 trace 身份改变。
- Turn 级边界在 `packages/agent-runtime/src/loop.ts` 的 `runTurn`：宿主可注入可选 `traceTurn`，`packages/product-runtime/src/session-runtime.ts` 用 `traceChainRun('xunjie.turn', ...)` 包住整轮。因此一条 trace = 一个 Turn，带 `turn.id`、`session.id`、`xunjie.session.id`、`xunjie.scenario`、`turn.trigger`；一次 Turn 内的多次模型调用、工具与重试都在同一条 trace 下。改动 `runTurn` 或 `traceTurn` 后要重启 dev/product 服务才生效。
- `apps/server` 辅导链路走 AI SDK（`ai` + `@ai-sdk/deepseek`），不经过 model-gateway；该旧后端已确定下线，不接。
- 新增协议或新 SDK 时，在 `tracing.ts` 里加对应 instrumentor，并把 `traceConfig` 的空对象/隐藏开关保持一致。
- `batch: false`，span 结束即导出；改回批量导出时要补 `provider.shutdown()`，否则退出会丢 span。
- Cost 需要价目：内置清单没有 DeepSeek 官方 `deepseek-flash` / `deepseek-v4-pro`。已在 Settings → Models 建两个自定义模型（off-peak USD/1M，`cache_read` 单列）；新模型不补价就只显示 token、不显示 cost。价格只在 span 写入时计算，不会回填旧 trace。

模型连接与密钥存在本地 vault（`packages/model-gateway/src/vault.ts`），不要写进 `.env.phoenix`，也不要作为 trace attribute 记录。

## 评估

- 写 evaluator：`phoenix-evals`；数据集与实验：`phoenix-experiments`；失败归类：`phoenix-error-analysis`；judge 校准：`phoenix-judge-alignment`。
- 先把真实 trace 变成数据集，再谈指标；没有样本支撑的 evaluator 不要投入判断。
- LLM judge 需要一个可用的模型 provider key。循阶的教师/学生模型连接存在应用数据库里，judge 进程读不到，需要在运行环境单独提供。

## 隐私边界

循阶跑的是真实课程、教师和学生内容，trace 默认会记录 prompt/completion：

- 采样、演示、评测集优先用脱敏或合成数据；学生姓名、学号、对话原文不进共享数据集。
- 需要长期保留的评测集，先脱敏再入 dataset。
- `.env.phoenix`、API key、vault 内容不写进 trace，也不提交到 git。
