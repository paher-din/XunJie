循阶（XunJie）是面向高校课后教学的 AI 项目学习空间，教师与 Agent 共同设计项目，学生在动手实践、就地求助与反馈修订中学习。

## 常用命令
- 改正式界面优先 `npm run dev:product`；组件实屏为 `npm run dev -w @xunjie/web` 的 `/ui-catalog.html`，旧版准备夹具与 `/task/:id` 路由已移除
- 统一检查 `npm run typecheck`、`npm test`、`npm run build`；完整门禁 `npm run verify`（`-- --list` 查阶段，`-- --group <prepare|unit|server|tools|tests>` 跑单组）
- 浏览器验收 `npm run test:e2e -w @xunjie/web`；后端 `npm run build`、`npm start -w @xunjie/server`
- 产品可见改动（`apps/web/src`、`packages/ui/src`、`packages/product-runtime`、`packages/learning-space`、`packages/contracts/src`、`apps/web/e2e`）推送前由 `.githooks/pre-push` 自动跑产品验收；`npm ci` 会把 `core.hooksPath` 指向 `.githooks`。缺 PostgreSQL 时闸门失败而不是跳过；只有 `git push --no-verify` 能绕过，绕过时在提交说明里写原因
- 常规 CI 不跑 E2E；`.github/workflows/nightly-e2e.yml` 每天 05:00（北京时间）在 macOS runner 上用桌面 Chrome 与原生 PostgreSQL 跑一遍产品验收，失败结果在运行页的 `nightly-e2e-results` 附件里

## 执行与协作
- 开始前检查 Git 状态与相关差异
- 保留无关改动，不覆盖、回退、暂存或提交他人的工作
- 涉及开发环境启动、数据基线或复现交接时，先读 [xunjie-development](skills/xunjie-development/SKILL.md)，据当前工具状态选择操作

## Agent 工程
- Agent 优化看三个指标：token 用量尽量少；Agent 操作正确率是否达预期；tool 本身执行是否符合预期
- 调试分两级，先用低成本的一级：dry-run 不调用模型，在开发环境模拟输入、工具调用与状态流转，覆盖路由、参数和失败分支；需要验证模型行为时再真实调用，控制样本与轮次，不重复跑全量
- 监控、调试、题目设置与评估走本地 Phoenix：用 [xunjie-phoenix](.agents/skills/xunjie-phoenix/SKILL.md) 及配套 `phoenix-*` 技能，服务没起先跑 `./.phoenix/bin/phoenix-start.sh`，UI 与 MCP 都在 `http://127.0.0.1:6006`

## UI
- 改页面、组件、布局、配色、字体、间距或动效前读 [DESIGN.md](DESIGN.md) 的相关规范。配色与组件引用方式由门禁强制，这里只管布局、间距、动效的取舍
- 组件入口与覆盖清单见 [packages/ui/README.md](packages/ui/README.md)。组件库的实现、样式和资源须能脱离旧页面使用，业务数据与操作由调用方接入
- 外部参考：[Astryx](https://astryx.atmeta.com/docs/working-with-ai)、[shadcn/ui](.agents/skills/shadcn/SKILL.md)，按需搜索比较；采用的可复用组件按 `DESIGN.md` 适配后纳入 `@xunjie/ui`
- 沿用已确认的产品 UI、导航和可复用组件，在对应位置增补新能力、改造接口并删除已被替代的旧实现；不得因底座重构或新能力接入另造一套简化或并行的产品 UI

## 验证与交付
- 普通 UI 迭代用开发预览，仅在安装、产品包或跨平台验收交付时打包；任务结束清理无用包，保留运行中和待验收的产物
- 浏览器验收只要求桌面 Chrome，覆盖本次改动涉及的目标平台与连接路径
- 按改动相称选检查；可逆、低影响或只复述实现的改动不另写测试，检查通过后仅因新改动、失败或未解疑点扩大验证
- 没有消费者的日志、报告、截图或文档不生成；历史引用或“可能有用”不构成保留理由
- 收尾停止临时进程，清理无用日志、诊断、旧验收产物和临时环境；`npm run clean:verification` 清空 `.verification/`，确需保留的路径用 `-- --keep <相对路径>` 指定
- 交付说明改了什么、验证结果、失败或未执行项及剩余工作；工程测试与浏览器验收分别报告，跳过不算通过

## 其他
- 门禁只拦可识别的凭证形状；不要用新的写法把密钥、token、密码写进代码、提交或日志
