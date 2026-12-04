<div align="center">

<img src="packages/ui/src/assets/brand/xunjie-logo/mark-color.svg" width="88" height="88" alt="循阶 Logo">

# 循阶 · XunJie

**面向高校课程的 AI 项目学习空间**

教师与 Agent 共同设计项目，学生在动手实践、就地求助与反馈修订中学习。

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

[产品介绍](https://xunjie-learning-studio.tsts19891213.chatgpt.site/) · [功能概览](#功能概览) · [开始使用](#开始使用) · [许可](#许可)

</div>

当前 session v2 架构、Wayfinder 决议与实施记录见[学生端 Agent 设计与实施](docs/student-agent-implementation/README.md)。开发规则见 [AGENTS.md](AGENTS.md)，UI 设计遵循 [DESIGN.md](DESIGN.md)。

## 功能概览

| 功能 | 可以做什么 |
| --- | --- |
| 项目工作区 | 阅读任务与材料、管理文件、编辑并保存作品，查看运行与检查结果。 |
| AI 就地辅导 | 围绕任务、材料、代码与运行结果，提供概念讲解、问题定位和验证建议。 |
| 数字逻辑实验 | 编写 Verilog / SystemVerilog，通过真实 RTL 仿真操作虚拟板，观察 LED、数码管与波形。 |
| 教师工作台 | 设计并发布任务、维护课程资料、审阅学生提交、发送反馈并允许修订。 |
| 个人模型配置 | 配置云端模型服务与 API Key，或在 Windows x64 客户端运行本机模型；用于课程辅导与 Agent 对话。 |

**当前课程：** C 程序设计（TextScope 文本分析项目）、数字逻辑与部件设计（4 位 ALU 实验）。数字逻辑使用虚拟板与 RTL 仿真，不生成实体 FPGA bitstream。

## 开始使用

当前为开发演示版本，暂不开放公开注册。上方链接是产品介绍页；课程环境的地址与账号由团队提供，可用功能以对应环境为准。

**学生：** 登录后选择课程与任务，阅读要求、编辑并保存作品，运行 C 程序或 HDL 仿真；卡住时就地询问 Agent，提交后按教师反馈修订。

在 Agent 对话中，回复明确对应一项本人任务时，正文下会显示任务卡；点「进入任务」打开对应工作区。回复涉及多项任务时不显示猜测的入口。

**教师：** 使用教师账号登录学校后进入教学空间，设计并发布任务、维护课程资料、审阅提交并发送反馈，必要时允许修订。

Agent、模型连接与执行默认在本机。学校保存账号、课程、活动登记、领取回执、明确提交的版本与收件回执；草稿、作品与会话留在本机。也可显式组合学校或独立的 Agent、模型与执行，详见[可组合部署](docs/deployment.md)。

教师任务设计页可以把任务内容、要求与学习清单交给课程 Agent 讨论；草稿保存与发布由教师完成。

### 安装循阶桌面版

在 macOS 15+ Apple Silicon 上打开 DMG，将「循阶」拖进「应用程序」。在 Windows 11 x64 上运行安装 EXE，从开始菜单打开「循阶」。首次启动先进入学校登录：填写学校入口、账号与密码；教师账号登录后进入教学空间，学生也可跳过，先在本机学习。模型服务在设置中配置。Windows 首次启动可能提示安装微软 VC++ 运行库，按提示完成后重试。

从浏览器版迁到桌面版时，先在原入口保存并同步当前工作、停止服务，再用桌面版接续原项目。更新前先从应用菜单退出「循阶」，再安装新版本。卸载后重新安装，仍可继续使用原学习空间。

开发者在目标系统上用 Node.js 24.21.0 与仓库依赖运行 `npm run package:desktop`；产物在 `dist/desktop-darwin-arm64` 或 `dist/desktop-win32-x64`。

### 在浏览器中运行应用

准备 Git、Node.js 24.21.0（含 npm）和桌面 Chrome。首次构建需要联网下载依赖与运行资源。Windows 11 x64 从源码打包还需要 MinGW-w64 GCC；可安装 [MSYS2](https://www.msys2.org/) 的 `mingw-w64-ucrt-x86_64-gcc`，把 `ucrt64/bin` 加入 `PATH`。macOS 包支持 Apple Silicon；macOS 和 Linux 打包需要 `tar`、`unzip`。

在终端执行：

```sh
git clone https://github.com/paher-din/XunJie.git
cd XunJie
node --version  # 应为 v24.21.0
npm ci
npm run package:product
```

打包完成后，在仓库根按系统运行对应命令；首次启动会安装运行环境并打开应用：

```powershell
# Windows 11 x64
.\dist\product-win32-x64\xunjie.cmd
```

```sh
# Apple Silicon macOS
./dist/product-darwin-arm64/xunjie

# Linux x64
./dist/product-linux-x64/xunjie
```

Windows 也可双击 `dist/product-win32-x64/xunjie.cmd`，macOS 可双击 `dist/product-darwin-arm64/循阶.command`。应用会打开系统默认浏览器；要用 Chrome，把启动结果里的 `endpoint` 地址粘贴到地址栏。之后运行同一入口即可再次打开。

首次启动进入学校登录，也可跳过，之后在设置中登录。使用 Agent 前，在设置中配置并选用模型服务与 API Key。关闭网页不会停止服务；要停止，在启动命令后加 `stop`，数据会保留。Windows 首次启动若提示缺少 VC++ 运行库，按提示安装后重试。已有环境沿用原运行资源；升级与其他运行方式见[产品运行说明](apps/local-runtime/README.md)。

<details>
<summary>开发者文档</summary>

[学生端 Agent 设计与实施](docs/student-agent-implementation/README.md) · [领域术语](CONTEXT.md) · [协作规范](AGENTS.md) · [贡献规范](CONTRIBUTING.md) · [UI 设计规范](DESIGN.md) · [正式 UI 组件库](packages/ui/README.md) · [Web 运行说明](apps/web/README.md) · [工程入口与后续接入](docs/student-agent-implementation/engineering-entrypoints.md)

师生共用 `apps/web`（`@xunjie/web`），后端与课程 runner 位于 `apps/server`（`@xunjie/server`）。跨端 wire 契约从 `packages/contracts`（`@xunjie/contracts`）的公开导出消费。Agent 分为[通用内核](packages/agent-runtime/README.md)、[场景与 v2 传输](packages/agents/README.md)、[模型 Gateway](packages/model-gateway/README.md)；学习领域数据见 [learning-space](packages/learning-space/README.md)，可信宿主见 [product-runtime](packages/product-runtime/README.md)，PostgreSQL 与资源存储见 [packages/storage](packages/storage/README.md)。依赖只在仓库根安装：`npm ci`，使用根 `package-lock.json`。

在仓库根运行 `npm run typecheck`、`npm run build`、`npm test`，完成 workspace 的类型检查、构建和测试。正式界面开发用 `npm run dev:product`；单工程命令用 `-w` 指定 workspace，例如 `npm run dev -w @xunjie/web`。后端配置与启动边界见[开发工具](docs/development-tooling.md#新-agent-的工具入口)。

完整门禁与 CI 共用 `npm run verify`，覆盖构建、测试与静态检查（公共契约浏览器检查、Markdown 链接、设计 token 与密钥检查）。默认在终端输出结论与失败详情；要留日志排障，加 `-- --report-dir <目录>`。用法见[工程入口与后续接入](docs/student-agent-implementation/engineering-entrypoints.md#安装构建与测试)。

### 成员开发上手

在本仓库的编码 Agent 中调用一次：

```text
$xunjie-development
```

Agent 检查并复用本机依赖与既有环境，准备本地全栈，然后介绍可用功能、适用场景、数据归属与未就绪能力；不用手写配置或复制长提示。

介绍过后，直接说“启动开发”“把这个问题打包”或描述现象。Agent 用[仓库外展示标记](docs/development-tooling.md#首引导状态)识别已介绍状态，只补缺失步骤；标记不代表连接成功，只读询问不会初始化环境。

宿主尚未发现 Skill 时，让 Agent 按[安装与发现](docs/development-tooling.md#安装与发现)建立本机入口；换电脑、工作树或宿主后要重新核对发现路径。完整 CLI 说明按任务查 [tools/xj-dev](tools/xj-dev/README.md)，不需要成员预读。

## 开发 skills

项目技能位于 [skills/](skills/)，许可范围见 [skills/LICENSE](skills/LICENSE)：列明的原创技能（`xunjie-*`、`project-lesson-design`）采用 Apache-2.0，第三方技能保留各自许可证。使用与修改范围遵循 [AGENTS.md](AGENTS.md)。

</details>

## 许可

项目自主研发的代码、Agent Runtime、工作区、SDK、官方工具包与技术文档采用 [Apache-2.0](LICENSE)；经权利人明确授权公开的原创非代码教学资源采用 [CC BY 4.0](LICENSES/CC-BY-4.0.txt)，范围与例外见[授权范围](LICENSING.md)。

品牌名称、Logo 与芽形象不随软件许可授权，见[品牌与标识使用规范](TRADEMARKS.md)；第三方组件、字体、图标与技能保留各自许可证，见[第三方组件与归属声明](THIRD_PARTY_NOTICES.md)。贡献前请读[贡献规范](CONTRIBUTING.md)。
