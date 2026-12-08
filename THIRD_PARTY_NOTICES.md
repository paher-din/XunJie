# 第三方组件与归属声明

本文件记录随循阶仓库源码分发的第三方组件、进入构建或发布产物的第三方依赖，以及仍需核实的授权事项。它不是法律意见；许可证义务以各组件附带的许可证全文为准。

维护规则：

- 新增或升级第三方组件时，同步更新本文件和对应的许可证文件。
- 不把未知许可证判定为兼容；无法确认的内容列入[未确认与阻塞项](#未确认与阻塞项)。
- 不批量覆盖第三方文件头，不虚构版权主体、年份或授权记录。
- 发布包中的 `licenses/` 和 `licenses.json` 由打包脚本生成；本文件说明来源和义务，不替代许可证全文。

## 状态总览

| 状态 | 组件或事项 | 证据 |
| --- | --- | --- |
| 已确认 | Icarus Verilog 运行时（GPL-2.0-or-later） | `components/alu-icarus-runtime/COPYING.icarus`、`source/iverilog.tar.gz`、上游源码头 |
| 已确认 | mark.js 8.11.1（MIT） | `components/material-annotation/vendor/LICENSE-mark.js` |
| 已确认 | 霞鹜文楷 / Klee（OFL-1.1） | `packages/ui/src/assets/fonts/OFL.txt`、`apps/web/public/fonts/OFL.txt` |
| 已确认 | Solar（CC BY 4.0）、Kubai（MIT）、OpenMoji（CC BY-SA 4.0） | `packages/ui/src/icons/ATTRIBUTION.md` |
| 已确认 | shadcn/ui、Base UI、Astryx、LobeHub、GitHub Octicons（MIT） | `packages/ui/THIRD_PARTY_NOTICES.md` 及各包 `LICENSE` |
| 已确认 | Matt Pocock 技能集、Emil Kowalski 技能（MIT） | `skills/LICENSE-mattpocock-skills.txt`、`skills/fix-layout-shift/LICENSE-emilkowalski-skills.txt` |
| 已确认 | Arize Phoenix 技能（Apache-2.0） | `.agents/skills/phoenix-*/SKILL.md` frontmatter |
| 已确认 | 生产 npm 依赖均为 MIT、Apache-2.0、BSD、ISC、0BSD、Unlicense、MPL-2.0 等允许再分发的许可 | `package-lock.json`；下方生成清单 |
| 已确认 | 芽形象原稿归档 | `docs/research/brand-ip/round-03/` 下两份 PNG 已入库；SHA-256 与 `registration.json` 一致 |
| 材料缺口 | 21 个生产包没有独立许可证文件 | 包内 `package.json` 声明许可证，但缺完整文本；见[第 10 项](#10-部分-npm-包缺少独立许可证文件) |
| 发布检查 | Electron 45.5.0 / Chromium 运行时 | 桌面包需保留 `LICENSE.electron.txt` 和 `LICENSES.chromium.html`；见下方“桌面运行时”一节 |
| 潜在冲突 | Apache-2.0 代码与 GPL-2.0-or-later 代码合并为单一作品 | 当前 Icarus 按独立 Worker 组件分发；未合并，定性待法务确认 |
| 材料缺口 | `skills/pr/` 的 show-me 段落缺少本地许可证全文 | `skills/pr/CREDITS.md` 署名 Dex Horthy `show-me`（`humanlayer/humanlayer`，Apache-2.0）；本地未附 Apache-2.0 全文 |
| 授权不明 | Digilent Nexys4 DDR 板卡照片 | 图片含 “Copyright 2014 Digilent” 标识，无许可证 |
| 授权不明 | `.agents/skills/impeccable/` | 目录无许可证或来源声明 |
| 授权不明 | `skills/loading-ux/` | 内容注明来自 Vibe Design Tips（@kubai087），无许可证 |
| 授权不明 | `docs/` 中的第三方产品截图 | Langfuse、Phoenix 界面截图，无单独授权记录 |
| 授权不明 | Logo 中的 PingFang SC 字形轮廓 | `packages/ui/src/assets/brand/xunjie-logo/master.json` 记录来源，字体文件未分发 |

## 随仓库分发的第三方组件

### Icarus Verilog WebAssembly 运行时

| 项 | 值 |
| --- | --- |
| 目录 | `components/alu-icarus-runtime/`（当前 0.3.1，保留 0.3.0 快照） |
| 上游 | Icarus Verilog，<https://github.com/steveicarus/iverilog> |
| 上游版本 | commit `c7530dbcc186de2f21eacde14fd28061b885924c`（`source/toolchain.lock.json`） |
| 版权 | Copyright (c) 1998-2026 Stephen Williams；其他贡献者的版权见上游源码 |
| 许可证 | GPL-2.0-or-later；`COPYING.icarus` 为 GPL v2 全文，`main.cc` 等源码头声明 “either version 2 of the License, or (at your option) any later version” |
| 分发内容 | `ivl.js`、`ivl.wasm`、`ivlpp.js`、`ivlpp.wasm`、`vvp.js`、`vvp.wasm`、适配模块、清单和摘要 |
| 对应源码 | `source/iverilog.tar.gz`（固定 commit 的 `git archive`）、`source/port.py`、`source/build-port.sh`、`source/rebuild.sh`、`source/README.md` |
| 工具链声明 | `notices/Emscripten-LICENSE`（MIT 或 UIUC）、`notices/Emscripten-AUTHORS`、`notices/compiler-rt-LICENSE`、`notices/libcxx-LICENSE`、`notices/libcxxabi-LICENSE`（Apache-2.0 WITH LLVM-exception）、`notices/musl-COPYRIGHT`（MIT） |

合规义务与边界：

- 分发二进制时保留 `COPYING.icarus`、`notices/` 和对应源码；修改由 `source/port.py` 和构建说明记录，不删除上游版权声明。
- 本项目不把 Icarus 上游代码或编译产物改为 Apache-2.0。`index.mjs`、`worker.mjs`、`identity.mjs`、`index.d.mts` 是循阶编写的适配层，按 Apache-2.0 授权；它们通过 Worker 消息与 WASM 交互，不把上游代码并入 Apache-2.0 源文件。
- 是否构成组合作品、如何满足 GPL 的对应源码要求，需要结合具体分发方式由权利人/法务确认。当前仓库按独立组件目录分发，并在 `source/` 提供完整源码和重建说明。
- 运行时按“原样”提供，不附带担保；学生 HDL 的隔离和防篡改边界见 `tools/alu-wasm/README.md`。

### mark.js 8.11.1

| 项 | 值 |
| --- | --- |
| 目录 | `components/material-annotation/vendor/` |
| 上游 | <https://markjs.io/>，npm `mark.js@8.11.1` |
| 许可证 | MIT，Copyright (c) 2014–2018 Julian Kühnel |
| 文件 | `mark.min.js`（16917 字节，SHA-256 `21d62e1053f7589fe6365cccd7c636d1781abf7879a605d8ce5f1f5b81a7b8fa`） |
| 许可证文件 | `LICENSE-mark.js`；来源和复现步骤见 `vendor/README.md` |

该文件按组件清单的不可变资源分发，不通过 CDN 或运行时下载；修改图形或字节会破坏清单摘要。

### 字体

| 项 | 值 |
| --- | --- |
| 字体 | 霞鹜文楷（LXGW WenKai）/ Klee |
| 文件 | `packages/ui/src/assets/fonts/`、`apps/web/public/fonts/lxgw-wenkai-regular.woff2` |
| 版权 | Copyright 2021-2023 LXGW；Copyright 2020 The Klee Project Authors |
| 许可证 | SIL Open Font License 1.1 |
| 许可证文件 | `packages/ui/src/assets/fonts/OFL.txt`、`apps/web/public/fonts/OFL.txt` |

OFL 允许嵌入和再分发，但保留字体名称，不得单独销售字体，不得用保留字体名称命名修改版。界面中的字体子集由 `scripts/generate-ui-font-subsets.py` 生成，不改变字体许可。

### 图标与图形

| 来源 | 许可证 | 版权/归属 | 位置 |
| --- | --- | --- | --- |
| Solar Icon Set（480 Design） | CC BY 4.0 | 480 Design | `packages/ui/src/icons/svg/` 中的 Solar 图形 |
| Kubai Icons | MIT | Kubai087 与贡献者 | `packages/ui/src/icons/svg/` 中的 Kubai 图形 |
| OpenMoji | CC BY-SA 4.0 | HfG Schwäbisch Gmünd 与 OpenMoji 贡献者 | 徽章和表情图形 |
| 循阶自绘图形 | Apache-2.0 | 循阶项目贡献者 | `packages/ui/src/icons/svg/` 中未列为上三项的图形 |

完整清单、修改说明和来源链接见 `packages/ui/src/icons/ATTRIBUTION.md`。使用 Solar 和 OpenMoji 图形时应保留署名；修改 OpenMoji 图形后，修改版按 CC BY-SA 4.0 分发。品牌 Logo、芽形象和应用图标不在此表，见 [TRADEMARKS.md](TRADEMARKS.md)。

`apps/web/src/teacher-space/AnimatedSendIcon.tsx` 改编自 Kubai Icons 的 line-motion 运行时（MIT，<https://github.com/kubai087/kubai-icons>），文件头保留来源和许可证说明；`send` 动效使用其 `keys` 效果。

### UI 组件与供应商标识

`packages/ui/THIRD_PARTY_NOTICES.md` 记录了以下组件的来源、适配范围和许可证全文：

- shadcn/ui Empty、Sonner、Trace、Attachment、Questionnaire 等组合，MIT，Copyright (c) 2023 shadcn；
- Base UI Select、Combobox、Menu 等，MIT，Copyright (c) 2019 Material-UI SAS；
- Astryx `ChatComposerTokenElement`、`Banner`、`Button`、`ResizeHandle` 等，MIT，Copyright (c) Meta Platforms, Inc. and affiliates；
- LobeHub provider SVG（`@lobehub/icons-static-svg@1.102.0`），MIT，Copyright (c) 2023 LobeHub；
- GitHub Octicons `mark-github-16.svg`，MIT，Copyright GitHub Inc.，并受 GitHub logo guidelines 约束。

当前 `packages/ui/package.json` 解析到的 Astryx 版本为 `0.7.14`；`THIRD_PARTY_NOTICES.md` 中记录的是适配时的版本和来源，升级依赖时应同步复核。

### 技能

| 范围 | 许可证 | 证据与说明 |
| --- | --- | --- |
| `skills/` 中来自 Matt Pocock 技能集的技能 | MIT | `skills/LICENSE-mattpocock-skills.txt`，Copyright (c) 2026 Matt Pocock；上游 <https://github.com/mattpocock/skills> |
| `skills/fix-layout-shift/` | MIT | `LICENSE-emilkowalski-skills.txt`，Copyright (c) 2026 Emil Kowalski |
| `.agents/skills/shadcn/` | MIT | `LICENSE.md` 和 `SOURCE.md`，上游 commit `b8d7baa15b1dca5716f13153e63795fc3d741f6b` |
| `.agents/skills/phoenix-*` | Apache-2.0 | 各 `SKILL.md` frontmatter 声明，作者 `oss@arize.com`；这些目录由本机安装，不随 Git 仓库分发 |
| `skills/xunjie-*`、`skills/project-lesson-design` | Apache-2.0 | 循阶原创技能 |
| `skills/loading-ux/` | 未确认 | 内容注明来自 Vibe Design Tips（@kubai087），仓库无许可证；见[未确认与阻塞项](#未确认与阻塞项) |
| `.agents/skills/impeccable/` | 未确认 | 无许可证或来源声明；见[未确认与阻塞项](#未确认与阻塞项) |

`.agents/skills/` 中除 `shadcn` 和 `impeccable` 外，其他目录由本机安装，不进入 Git 仓库；本表只记录其许可证来源，发布包不应包含这些本地目录。


### 教学产物处理代码

`apps/web/src/teaching-artifacts/partial-html.ts` 改编自 CopilotKit/OpenIntelligentUI 的 `process-partial-html.ts`（commit `8391a94c1c3939c679e40ddd7bfc08a9ef690e70`），MIT，Copyright (c) Atai Barkai。文件头保留完整 MIT 声明，运行时也会输出来源声明。

### 发布包中的 PDF 原生组件

产品发布包包含 PDF.js 和原生 Canvas 组件。它们不在仓库内单独分发，但打包时会复制许可证和声明：

- PDF.js 6.5.438：Apache-2.0，保留 `LICENSE`、`cmaps/`、`standard_fonts/`、`wasm/`、`iccs/` 下的许可证文件；
- `@napi-rs/canvas` 1.1.0：MIT，保留 `LICENSE` 和目标平台原生包的 `sbom.cdx.json`；
- Skia 及随附依赖：见 `scripts/pdf-licenses/NOTICE-canvas-skia-1.1.0.txt`；
- Rust 依赖（含 MPL-2.0 的 cssparser、cssparser-macros、dtoa-short、selectors）：见 `scripts/pdf-licenses/NOTICE-canvas-rust-1.1.0.txt` 和 `sources-*.json`。

打包脚本把这些材料放到发布包的 `app/licenses/pdf-native/`，并在 `licenses.json` 中记录。

### 桌面运行时：Electron 与 Chromium

桌面版由 `apps/desktop` 启动，运行时使用 Electron 45.5.0（MIT，<https://github.com/electron/electron>）及其内嵌的 Chromium（BSD 风格许可证和大量第三方组件声明）。Electron 是 `apps/desktop` 的开发依赖，源代码不随仓库分发；DMG/EXE 中包含 Electron 运行时和 Chromium 的第三方许可证材料。

发布检查：

- `electron-builder@26.18.0` 的 `ElectronFramework.cleanupAfterUnpack` 会保留 `LICENSE.electron.txt` 和 `LICENSES.chromium.html`（macOS 将两者移入 `Contents/Resources`，Windows/Linux 保留在可执行文件旁）。打包后仍应确认这些文件实际存在于成品中。
- 如果更换打包器、使用自定义 Electron 发行版或手工组装应用，应从对应 Electron 发行版补齐许可证文件到应用资源目录，并在发布记录中注明版本。
- 不要用本项目的 Apache-2.0 LICENSE 代替 Electron/Chromium 的许可证和第三方声明。

### 发布介质中的 OCR 与本地模型组件

以下组件不随 Git 仓库分发，但可能进入 Windows x64 发布介质，分发前应按各自条款保留许可证：

- `tools/ocr-component`：CPython、RapidOCR、ONNX Runtime CPU、PP-OCRv6 模型、Visual C++ 运行库。`recipe.py` 在组装时保留 wheel 中的 `LICENSE`、`COPYING`、`NOTICE`、`COPYRIGHT` 文件，并写入组件清单；固定输入见 `win-x64.lock.json`。
- `tools/local-model`：CPython 嵌入包、PyTorch/Transformers 环境、llama.cpp 原生库（MIT）和模型权重。`build-pack.py` 随包保留 llama.cpp 的 MIT 许可证；模型权重的授权以发布方条款为准，仓库不对权重再授权。

这些介质不进入源码仓库；发布负责人应在生成介质时核对许可证文件和模型条款，不要把仓库的 Apache-2.0 视为对介质中全部内容的授权。

## npm 生产依赖

发布包只打包生产依赖；开发依赖由贡献者从 npm 安装，不随发布包分发。下表由 `package-lock.json` 和已安装包的元数据生成，覆盖当前锁定的全部生产依赖。完整许可证文本在发布包的 `app/licenses/<package>/` 中。

- 依赖总数和许可证分布以下方生成清单为准；清单由 `node scripts/check-licenses.mjs --write` 更新。
- 需要选择的复合许可证：`jszip`（MIT OR GPL-3.0-or-later，选择 MIT）、`dompurify`（MPL-2.0 OR Apache-2.0，选择 Apache-2.0）、`json-schema`（AFL-2.1 OR BSD-3-Clause，选择 BSD-3-Clause）、`pako`（MIT AND Zlib，两者同时遵守）。
- 检查脚本按生产依赖逐一校验许可证表达式；出现 AGPL、SSPL、CC BY-NC/ND 或没有宽松选项的 GPL/LGPL 时失败。

<!-- npm-production:start -->
_共 366 个生产依赖。许可证分布：MIT 269、Apache-2.0 56、BSD-3-Clause 17、ISC 14、BSD-2-Clause 2、Unlicense 2、(AFL-2.1 OR BSD-3-Clause) 1、(BSD-3-Clause OR GPL-2.0) 1、(MIT AND Zlib) 1、(MIT OR GPL-3.0-or-later) 1、(MPL-2.0 OR Apache-2.0) 1、0BSD 1。_

| 组件 | 版本 | 许可证 | 来源 |
| --- | --- | --- | --- |
| `@ai-sdk/deepseek` | 3.0.63 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/deepseek/v/3.0.63> |
| `@ai-sdk/gateway` | 4.0.110 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/gateway/v/4.0.110> |
| `@ai-sdk/otel` | 1.0.187 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/otel/v/1.0.187> |
| `@ai-sdk/otel/node_modules/@ai-sdk/gateway` | 4.0.160 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/otel/node_modules/@ai-sdk/gateway/v/4.0.160> |
| `@ai-sdk/otel/node_modules/@ai-sdk/provider` | 4.0.40 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/otel/node_modules/@ai-sdk/provider/v/4.0.40> |
| `@ai-sdk/otel/node_modules/@ai-sdk/provider-utils` | 5.0.87 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/otel/node_modules/@ai-sdk/provider-utils/v/5.0.87> |
| `@ai-sdk/otel/node_modules/@opentelemetry/api` | 1.9.1 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/otel/node_modules/@opentelemetry/api/v/1.9.1> |
| `@ai-sdk/otel/node_modules/ai` | 7.0.187 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/otel/node_modules/ai/v/7.0.187> |
| `@ai-sdk/provider` | 4.0.26 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/provider/v/4.0.26> |
| `@ai-sdk/provider-utils` | 5.0.58 | Apache-2.0 | <https://www.npmjs.com/package/@ai-sdk/provider-utils/v/5.0.58> |
| `@anthropic-ai/sandbox-runtime` | 0.0.83 | Apache-2.0 | <https://www.npmjs.com/package/@anthropic-ai/sandbox-runtime/v/0.0.83> |
| `@anthropic-ai/sandbox-runtime/node_modules/commander` | 12.1.0 | MIT | <https://www.npmjs.com/package/@anthropic-ai/sandbox-runtime/node_modules/commander/v/12.1.0> |
| `@anthropic-ai/sandbox-runtime/node_modules/zod` | 3.25.76 | MIT | <https://www.npmjs.com/package/@anthropic-ai/sandbox-runtime/node_modules/zod/v/3.25.76> |
| `@anthropic-ai/sdk` | 1.1.0 | Apache-2.0 | <https://www.npmjs.com/package/@anthropic-ai/sdk/v/1.1.0> |
| `@arizeai/openinference-core` | 2.9.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-core/v/2.9.1> |
| `@arizeai/openinference-core/node_modules/@opentelemetry/api` | 1.9.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-core/node_modules/@opentelemetry/api/v/1.9.1> |
| `@arizeai/openinference-core/node_modules/@opentelemetry/core` | 2.12.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-core/node_modules/@opentelemetry/core/v/2.12.1> |
| `@arizeai/openinference-genai` | 0.4.5 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-genai/v/0.4.5> |
| `@arizeai/openinference-instrumentation-anthropic` | 1.0.6 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-instrumentation-anthropic/v/1.0.6> |
| `@arizeai/openinference-instrumentation-anthropic/node_modules/@opentelemetry/api` | 1.9.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-instrumentation-anthropic/node_modules/@opentelemetry/api/v/1.9.1> |
| `@arizeai/openinference-instrumentation-anthropic/node_modules/@opentelemetry/core` | 2.12.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-instrumentation-anthropic/node_modules/@opentelemetry/core/v/2.12.1> |
| `@arizeai/openinference-instrumentation-openai` | 4.7.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-instrumentation-openai/v/4.7.1> |
| `@arizeai/openinference-instrumentation-openai/node_modules/@opentelemetry/api` | 1.9.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-instrumentation-openai/node_modules/@opentelemetry/api/v/1.9.1> |
| `@arizeai/openinference-instrumentation-openai/node_modules/@opentelemetry/core` | 2.12.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-instrumentation-openai/node_modules/@opentelemetry/core/v/2.12.1> |
| `@arizeai/openinference-semantic-conventions` | 2.18.0 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-semantic-conventions/v/2.18.0> |
| `@arizeai/openinference-vercel` | 3.3.6 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-vercel/v/3.3.6> |
| `@arizeai/openinference-vercel/node_modules/@opentelemetry/core` | 2.12.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-vercel/node_modules/@opentelemetry/core/v/2.12.1> |
| `@arizeai/openinference-vercel/node_modules/@opentelemetry/sdk-trace-base` | 2.12.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-vercel/node_modules/@opentelemetry/sdk-trace-base/v/2.12.1> |
| `@arizeai/openinference-vercel/node_modules/@opentelemetry/sdk-trace-base/node_modules/@opentelemetry/resources` | 2.12.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-vercel/node_modules/@opentelemetry/sdk-trace-base/node_modules/@opentelemetry/resources/v/2.12.1> |
| `@arizeai/openinference-vercel/node_modules/@opentelemetry/sdk-trace-base/node_modules/@opentelemetry/sdk-trace` | 2.12.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/openinference-vercel/node_modules/@opentelemetry/sdk-trace-base/node_modules/@opentelemetry/sdk-trace/v/2.12.1> |
| `@arizeai/phoenix-config` | 0.5.2 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/phoenix-config/v/0.5.2> |
| `@arizeai/phoenix-otel` | 3.1.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/phoenix-otel/v/3.1.1> |
| `@arizeai/phoenix-otel/node_modules/@opentelemetry/instrumentation` | 0.301.2 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/phoenix-otel/node_modules/@opentelemetry/instrumentation/v/0.301.2> |
| `@arizeai/phoenix-otel/node_modules/cjs-module-lexer` | 2.3.0 | MIT | <https://www.npmjs.com/package/@arizeai/phoenix-otel/node_modules/cjs-module-lexer/v/2.3.0> |
| `@arizeai/phoenix-otel/node_modules/es-module-lexer` | 3.0.5 | MIT | <https://www.npmjs.com/package/@arizeai/phoenix-otel/node_modules/es-module-lexer/v/3.0.5> |
| `@arizeai/phoenix-otel/node_modules/import-in-the-middle` | 3.7.1 | Apache-2.0 | <https://www.npmjs.com/package/@arizeai/phoenix-otel/node_modules/import-in-the-middle/v/3.7.1> |
| `@arizeai/phoenix-otel/node_modules/require-in-the-middle` | 8.0.1 | MIT | <https://www.npmjs.com/package/@arizeai/phoenix-otel/node_modules/require-in-the-middle/v/8.0.1> |
| `@astryxdesign/core` | 0.7.14 | MIT | <https://www.npmjs.com/package/@astryxdesign/core/v/0.7.14> |
| `@babel/runtime` | 7.29.10 | MIT | <https://www.npmjs.com/package/@babel/runtime/v/7.29.10> |
| `@base-ui/react` | 1.9.0 | MIT | <https://www.npmjs.com/package/@base-ui/react/v/1.9.0> |
| `@base-ui/utils` | 0.5.0 | MIT | <https://www.npmjs.com/package/@base-ui/utils/v/0.5.0> |
| `@codemirror/commands` | 6.11.1 | MIT | <https://www.npmjs.com/package/@codemirror/commands/v/6.11.1> |
| `@codemirror/language` | 6.13.1 | MIT | <https://www.npmjs.com/package/@codemirror/language/v/6.13.1> |
| `@codemirror/state` | 6.7.6 | MIT | <https://www.npmjs.com/package/@codemirror/state/v/6.7.6> |
| `@codemirror/streamparser` | 6.0.0 | MIT | <https://www.npmjs.com/package/@codemirror/streamparser/v/6.0.0> |
| `@codemirror/view` | 6.43.15 | MIT | <https://www.npmjs.com/package/@codemirror/view/v/6.43.15> |
| `@fastify/ajv-compiler` | 4.0.6 | MIT | <https://www.npmjs.com/package/@fastify/ajv-compiler/v/4.0.6> |
| `@fastify/cookie` | 11.1.3 | MIT | <https://www.npmjs.com/package/@fastify/cookie/v/11.1.3> |
| `@fastify/cookie/node_modules/cookie` | 2.0.1 | MIT | <https://www.npmjs.com/package/@fastify/cookie/node_modules/cookie/v/2.0.1> |
| `@fastify/error` | 4.2.0 | MIT | <https://www.npmjs.com/package/@fastify/error/v/4.2.0> |
| `@fastify/fast-json-stringify-compiler` | 5.1.0 | MIT | <https://www.npmjs.com/package/@fastify/fast-json-stringify-compiler/v/5.1.0> |
| `@fastify/forwarded` | 3.0.2 | MIT | <https://www.npmjs.com/package/@fastify/forwarded/v/3.0.2> |
| `@fastify/merge-json-schemas` | 0.2.1 | MIT | <https://www.npmjs.com/package/@fastify/merge-json-schemas/v/0.2.1> |
| `@fastify/proxy-addr` | 5.1.1 | MIT | <https://www.npmjs.com/package/@fastify/proxy-addr/v/5.1.1> |
| `@fastify/session` | 11.1.4 | MIT | <https://www.npmjs.com/package/@fastify/session/v/11.1.4> |
| `@floating-ui/core` | 1.8.0 | MIT | <https://www.npmjs.com/package/@floating-ui/core/v/1.8.0> |
| `@floating-ui/dom` | 1.8.0 | MIT | <https://www.npmjs.com/package/@floating-ui/dom/v/1.8.0> |
| `@floating-ui/react-dom` | 2.1.9 | MIT | <https://www.npmjs.com/package/@floating-ui/react-dom/v/2.1.9> |
| `@floating-ui/utils` | 0.2.12 | MIT | <https://www.npmjs.com/package/@floating-ui/utils/v/0.2.12> |
| `@formatjs/fast-memoize` | 3.1.7 | MIT | <https://www.npmjs.com/package/@formatjs/fast-memoize/v/3.1.7> |
| `@formatjs/icu-messageformat-parser` | 3.5.18 | MIT | <https://www.npmjs.com/package/@formatjs/icu-messageformat-parser/v/3.5.18> |
| `@formatjs/icu-skeleton-parser` | 2.1.11 | MIT | <https://www.npmjs.com/package/@formatjs/icu-skeleton-parser/v/2.1.11> |
| `@koromix/koffi-android-arm64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-android-arm64/v/3.4.1> |
| `@koromix/koffi-android-x64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-android-x64/v/3.4.1> |
| `@koromix/koffi-darwin-arm64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-darwin-arm64/v/3.4.1> |
| `@koromix/koffi-darwin-x64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-darwin-x64/v/3.4.1> |
| `@koromix/koffi-freebsd-arm64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-freebsd-arm64/v/3.4.1> |
| `@koromix/koffi-freebsd-ia32` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-freebsd-ia32/v/3.4.1> |
| `@koromix/koffi-freebsd-x64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-freebsd-x64/v/3.4.1> |
| `@koromix/koffi-linux-arm` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-linux-arm/v/3.4.1> |
| `@koromix/koffi-linux-arm64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-linux-arm64/v/3.4.1> |
| `@koromix/koffi-linux-ia32` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-linux-ia32/v/3.4.1> |
| `@koromix/koffi-linux-loong64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-linux-loong64/v/3.4.1> |
| `@koromix/koffi-linux-ppc64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-linux-ppc64/v/3.4.1> |
| `@koromix/koffi-linux-riscv64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-linux-riscv64/v/3.4.1> |
| `@koromix/koffi-linux-x64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-linux-x64/v/3.4.1> |
| `@koromix/koffi-openbsd-arm64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-openbsd-arm64/v/3.4.1> |
| `@koromix/koffi-openbsd-ia32` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-openbsd-ia32/v/3.4.1> |
| `@koromix/koffi-openbsd-x64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-openbsd-x64/v/3.4.1> |
| `@koromix/koffi-win32-arm64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-win32-arm64/v/3.4.1> |
| `@koromix/koffi-win32-ia32` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-win32-ia32/v/3.4.1> |
| `@koromix/koffi-win32-x64` | 3.4.1 | MIT | <https://www.npmjs.com/package/@koromix/koffi-win32-x64/v/3.4.1> |
| `@larksuite/channel` | 0.7.1 | MIT | <https://www.npmjs.com/package/@larksuite/channel/v/0.7.1> |
| `@larksuite/channel/node_modules/agent-base` | 9.0.0 | MIT | <https://www.npmjs.com/package/@larksuite/channel/node_modules/agent-base/v/9.0.0> |
| `@larksuite/channel/node_modules/https-proxy-agent` | 9.1.0 | MIT | <https://www.npmjs.com/package/@larksuite/channel/node_modules/https-proxy-agent/v/9.1.0> |
| `@larksuiteoapi/node-sdk` | 1.77.0 | MIT | <https://www.npmjs.com/package/@larksuiteoapi/node-sdk/v/1.77.0> |
| `@lezer/common` | 1.5.6 | MIT | <https://www.npmjs.com/package/@lezer/common/v/1.5.6> |
| `@lezer/highlight` | 1.2.5 | MIT | <https://www.npmjs.com/package/@lezer/highlight/v/1.2.5> |
| `@lezer/lr` | 1.4.12 | MIT | <https://www.npmjs.com/package/@lezer/lr/v/1.4.12> |
| `@marijn/find-cluster-break` | 1.0.4 | MIT | <https://www.npmjs.com/package/@marijn/find-cluster-break/v/1.0.4> |
| `@microsoft/mxc-sdk` | 1.2.0 | MIT | <https://www.npmjs.com/package/@microsoft/mxc-sdk/v/1.2.0> |
| `@napi-rs/canvas` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas/v/1.1.0> |
| `@napi-rs/canvas-android-arm64` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-android-arm64/v/1.1.0> |
| `@napi-rs/canvas-darwin-arm64` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-darwin-arm64/v/1.1.0> |
| `@napi-rs/canvas-darwin-x64` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-darwin-x64/v/1.1.0> |
| `@napi-rs/canvas-linux-arm-gnueabihf` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-arm-gnueabihf/v/1.1.0> |
| `@napi-rs/canvas-linux-arm64-gnu` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-arm64-gnu/v/1.1.0> |
| `@napi-rs/canvas-linux-arm64-musl` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-arm64-musl/v/1.1.0> |
| `@napi-rs/canvas-linux-riscv64-gnu` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-riscv64-gnu/v/1.1.0> |
| `@napi-rs/canvas-linux-x64-gnu` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-x64-gnu/v/1.1.0> |
| `@napi-rs/canvas-linux-x64-musl` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-x64-musl/v/1.1.0> |
| `@napi-rs/canvas-win32-arm64-msvc` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-win32-arm64-msvc/v/1.1.0> |
| `@napi-rs/canvas-win32-x64-msvc` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-win32-x64-msvc/v/1.1.0> |
| `@opentelemetry/api` | 1.10.0 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/api/v/1.10.0> |
| `@opentelemetry/context-async-hooks` | 3.1.1 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/context-async-hooks/v/3.1.1> |
| `@opentelemetry/core` | 3.1.1 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/core/v/3.1.1> |
| `@opentelemetry/exporter-trace-otlp-proto` | 0.301.2 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/exporter-trace-otlp-proto/v/0.301.2> |
| `@opentelemetry/instrumentation` | 0.46.0 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/instrumentation/v/0.46.0> |
| `@opentelemetry/otlp-exporter-base` | 0.301.2 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/otlp-exporter-base/v/0.301.2> |
| `@opentelemetry/otlp-transformer` | 0.301.2 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/otlp-transformer/v/0.301.2> |
| `@opentelemetry/resources` | 3.1.1 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/resources/v/3.1.1> |
| `@opentelemetry/sdk-logs` | 3.1.1 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/sdk-logs/v/3.1.1> |
| `@opentelemetry/sdk-metrics` | 3.1.1 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/sdk-metrics/v/3.1.1> |
| `@opentelemetry/sdk-trace` | 3.1.1 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/sdk-trace/v/3.1.1> |
| `@opentelemetry/semantic-conventions` | 1.45.0 | Apache-2.0 | <https://www.npmjs.com/package/@opentelemetry/semantic-conventions/v/1.45.0> |
| `@pinojs/redact` | 0.4.0 | MIT | <https://www.npmjs.com/package/@pinojs/redact/v/0.4.0> |
| `@pondwader/socks5-server` | 1.0.10 | MIT | <https://www.npmjs.com/package/@pondwader/socks5-server/v/1.0.10> |
| `@protobufjs/aspromise` | 1.1.2 | BSD-3-Clause | <https://www.npmjs.com/package/@protobufjs/aspromise/v/1.1.2> |
| `@protobufjs/base64` | 1.1.2 | BSD-3-Clause | <https://www.npmjs.com/package/@protobufjs/base64/v/1.1.2> |
| `@protobufjs/codegen` | 2.0.5 | BSD-3-Clause | <https://www.npmjs.com/package/@protobufjs/codegen/v/2.0.5> |
| `@protobufjs/eventemitter` | 1.1.1 | BSD-3-Clause | <https://www.npmjs.com/package/@protobufjs/eventemitter/v/1.1.1> |
| `@protobufjs/fetch` | 1.1.1 | BSD-3-Clause | <https://www.npmjs.com/package/@protobufjs/fetch/v/1.1.1> |
| `@protobufjs/float` | 1.0.2 | BSD-3-Clause | <https://www.npmjs.com/package/@protobufjs/float/v/1.0.2> |
| `@protobufjs/path` | 1.1.2 | BSD-3-Clause | <https://www.npmjs.com/package/@protobufjs/path/v/1.1.2> |
| `@protobufjs/pool` | 1.1.0 | BSD-3-Clause | <https://www.npmjs.com/package/@protobufjs/pool/v/1.1.0> |
| `@protobufjs/utf8` | 1.1.2 | BSD-3-Clause | <https://www.npmjs.com/package/@protobufjs/utf8/v/1.1.2> |
| `@radix-ui/primitive` | 1.1.7 | MIT | <https://www.npmjs.com/package/@radix-ui/primitive/v/1.1.7> |
| `@radix-ui/react-compose-refs` | 1.1.5 | MIT | <https://www.npmjs.com/package/@radix-ui/react-compose-refs/v/1.1.5> |
| `@radix-ui/react-context` | 1.2.2 | MIT | <https://www.npmjs.com/package/@radix-ui/react-context/v/1.2.2> |
| `@radix-ui/react-dialog` | 1.1.23 | MIT | <https://www.npmjs.com/package/@radix-ui/react-dialog/v/1.1.23> |
| `@radix-ui/react-dismissable-layer` | 1.1.19 | MIT | <https://www.npmjs.com/package/@radix-ui/react-dismissable-layer/v/1.1.19> |
| `@radix-ui/react-focus-guards` | 1.1.6 | MIT | <https://www.npmjs.com/package/@radix-ui/react-focus-guards/v/1.1.6> |
| `@radix-ui/react-focus-scope` | 1.1.16 | MIT | <https://www.npmjs.com/package/@radix-ui/react-focus-scope/v/1.1.16> |
| `@radix-ui/react-id` | 1.1.4 | MIT | <https://www.npmjs.com/package/@radix-ui/react-id/v/1.1.4> |
| `@radix-ui/react-portal` | 1.1.17 | MIT | <https://www.npmjs.com/package/@radix-ui/react-portal/v/1.1.17> |
| `@radix-ui/react-presence` | 1.1.10 | MIT | <https://www.npmjs.com/package/@radix-ui/react-presence/v/1.1.10> |
| `@radix-ui/react-primitive` | 2.1.10 | MIT | <https://www.npmjs.com/package/@radix-ui/react-primitive/v/2.1.10> |
| `@radix-ui/react-slot` | 1.3.3 | MIT | <https://www.npmjs.com/package/@radix-ui/react-slot/v/1.3.3> |
| `@radix-ui/react-use-callback-ref` | 1.1.4 | MIT | <https://www.npmjs.com/package/@radix-ui/react-use-callback-ref/v/1.1.4> |
| `@radix-ui/react-use-controllable-state` | 1.2.6 | MIT | <https://www.npmjs.com/package/@radix-ui/react-use-controllable-state/v/1.2.6> |
| `@radix-ui/react-use-effect-event` | 0.0.5 | MIT | <https://www.npmjs.com/package/@radix-ui/react-use-effect-event/v/0.0.5> |
| `@radix-ui/react-use-layout-effect` | 1.1.4 | MIT | <https://www.npmjs.com/package/@radix-ui/react-use-layout-effect/v/1.1.4> |
| `@stablelib/base64` | 1.0.1 | MIT | <https://www.npmjs.com/package/@stablelib/base64/v/1.0.1> |
| `@standard-schema/spec` | 1.1.0 | MIT | <https://www.npmjs.com/package/@standard-schema/spec/v/1.1.0> |
| `@stylexjs/stylex` | 0.19.2 | MIT | <https://www.npmjs.com/package/@stylexjs/stylex/v/0.19.2> |
| `@tanstack/query-core` | 5.104.0 | MIT | <https://www.npmjs.com/package/@tanstack/query-core/v/5.104.0> |
| `@tanstack/react-query` | 5.104.0 | MIT | <https://www.npmjs.com/package/@tanstack/react-query/v/5.104.0> |
| `@types/node` | 24.19.1 | MIT | <https://www.npmjs.com/package/@types/node/v/24.19.1> |
| `@types/react` | 19.3.0 | MIT | <https://www.npmjs.com/package/@types/react/v/19.3.0> |
| `@types/react-dom` | 19.3.0 | MIT | <https://www.npmjs.com/package/@types/react-dom/v/19.3.0> |
| `@types/shimmer` | 1.2.0 | MIT | <https://www.npmjs.com/package/@types/shimmer/v/1.2.0> |
| `@types/trusted-types` | 2.0.7 | MIT | <https://www.npmjs.com/package/@types/trusted-types/v/2.0.7> |
| `@vercel/oidc` | 3.2.0 | Apache-2.0 | <https://www.npmjs.com/package/@vercel/oidc/v/3.2.0> |
| `@web-ppt/core` | 0.8.0 | MIT | <https://www.npmjs.com/package/@web-ppt/core/v/0.8.0> |
| `@web-ppt/viewer-core` | 0.8.0 | MIT | <https://www.npmjs.com/package/@web-ppt/viewer-core/v/0.8.0> |
| `@workflow/serde` | 4.1.0 | Apache-2.0 | <https://www.npmjs.com/package/@workflow/serde/v/4.1.0> |
| `abstract-logging` | 2.0.1 | MIT | <https://www.npmjs.com/package/abstract-logging/v/2.0.1> |
| `acorn` | 8.19.0 | MIT | <https://www.npmjs.com/package/acorn/v/8.19.0> |
| `acorn-import-assertions` | 1.9.0 | MIT | <https://www.npmjs.com/package/acorn-import-assertions/v/1.9.0> |
| `ai` | 7.0.136 | Apache-2.0 | <https://www.npmjs.com/package/ai/v/7.0.136> |
| `ajv` | 8.20.0 | MIT | <https://www.npmjs.com/package/ajv/v/8.20.0> |
| `ajv-formats` | 3.0.1 | MIT | <https://www.npmjs.com/package/ajv-formats/v/3.0.1> |
| `ajv/node_modules/fast-uri` | 3.1.8 | BSD-3-Clause | <https://www.npmjs.com/package/ajv/node_modules/fast-uri/v/3.1.8> |
| `ansi-regex` | 5.0.1 | MIT | <https://www.npmjs.com/package/ansi-regex/v/5.0.1> |
| `ansi-styles` | 4.3.0 | MIT | <https://www.npmjs.com/package/ansi-styles/v/4.3.0> |
| `aria-hidden` | 1.2.6 | MIT | <https://www.npmjs.com/package/aria-hidden/v/1.2.6> |
| `asynckit` | 0.4.0 | MIT | <https://www.npmjs.com/package/asynckit/v/0.4.0> |
| `atomic-sleep` | 1.0.0 | MIT | <https://www.npmjs.com/package/atomic-sleep/v/1.0.0> |
| `avvio` | 9.3.0 | MIT | <https://www.npmjs.com/package/avvio/v/9.3.0> |
| `axios` | 1.22.0 | MIT | <https://www.npmjs.com/package/axios/v/1.22.0> |
| `axios/node_modules/agent-base` | 6.0.2 | MIT | <https://www.npmjs.com/package/axios/node_modules/agent-base/v/6.0.2> |
| `axios/node_modules/https-proxy-agent` | 5.0.1 | MIT | <https://www.npmjs.com/package/axios/node_modules/https-proxy-agent/v/5.0.1> |
| `better-sqlite3` | 13.0.3 | MIT | <https://www.npmjs.com/package/better-sqlite3/v/13.0.3> |
| `call-bind-apply-helpers` | 1.0.2 | MIT | <https://www.npmjs.com/package/call-bind-apply-helpers/v/1.0.2> |
| `call-bound` | 1.0.4 | MIT | <https://www.npmjs.com/package/call-bound/v/1.0.4> |
| `camelcase` | 5.3.1 | MIT | <https://www.npmjs.com/package/camelcase/v/5.3.1> |
| `cjs-module-lexer` | 1.4.3 | MIT | <https://www.npmjs.com/package/cjs-module-lexer/v/1.4.3> |
| `color-convert` | 2.0.1 | MIT | <https://www.npmjs.com/package/color-convert/v/2.0.1> |
| `color-name` | 1.1.4 | MIT | <https://www.npmjs.com/package/color-name/v/1.1.4> |
| `combined-stream` | 1.0.8 | MIT | <https://www.npmjs.com/package/combined-stream/v/1.0.8> |
| `commander` | 15.1.0 | MIT | <https://www.npmjs.com/package/commander/v/15.1.0> |
| `cookie` | 1.1.1 | MIT | <https://www.npmjs.com/package/cookie/v/1.1.1> |
| `core-util-is` | 1.0.3 | MIT | <https://www.npmjs.com/package/core-util-is/v/1.0.3> |
| `crelt` | 1.0.7 | MIT | <https://www.npmjs.com/package/crelt/v/1.0.7> |
| `csstype` | 3.2.3 | MIT | <https://www.npmjs.com/package/csstype/v/3.2.3> |
| `debug` | 4.4.3 | MIT | <https://www.npmjs.com/package/debug/v/4.4.3> |
| `decamelize` | 1.2.0 | MIT | <https://www.npmjs.com/package/decamelize/v/1.2.0> |
| `delayed-stream` | 1.0.0 | MIT | <https://www.npmjs.com/package/delayed-stream/v/1.0.0> |
| `dequal` | 2.0.3 | MIT | <https://www.npmjs.com/package/dequal/v/2.0.3> |
| `detect-node-es` | 1.1.0 | MIT | <https://www.npmjs.com/package/detect-node-es/v/1.1.0> |
| `dijkstrajs` | 1.0.3 | MIT | <https://www.npmjs.com/package/dijkstrajs/v/1.0.3> |
| `docx-preview` | 0.4.1 | Apache-2.0 | <https://www.npmjs.com/package/docx-preview/v/0.4.1> |
| `dompurify` | 3.4.15 | (MPL-2.0 OR Apache-2.0) | <https://www.npmjs.com/package/dompurify/v/3.4.15> |
| `dunder-proto` | 1.0.1 | MIT | <https://www.npmjs.com/package/dunder-proto/v/1.0.1> |
| `emoji-regex` | 8.0.0 | MIT | <https://www.npmjs.com/package/emoji-regex/v/8.0.0> |
| `es-define-property` | 1.0.1 | MIT | <https://www.npmjs.com/package/es-define-property/v/1.0.1> |
| `es-errors` | 1.3.0 | MIT | <https://www.npmjs.com/package/es-errors/v/1.3.0> |
| `es-object-atoms` | 1.1.2 | MIT | <https://www.npmjs.com/package/es-object-atoms/v/1.1.2> |
| `es-set-tostringtag` | 2.1.0 | MIT | <https://www.npmjs.com/package/es-set-tostringtag/v/2.1.0> |
| `eventsource-parser` | 3.1.1 | MIT | <https://www.npmjs.com/package/eventsource-parser/v/3.1.1> |
| `fast-decode-uri-component` | 1.0.1 | MIT | <https://www.npmjs.com/package/fast-decode-uri-component/v/1.0.1> |
| `fast-deep-equal` | 3.1.3 | MIT | <https://www.npmjs.com/package/fast-deep-equal/v/3.1.3> |
| `fast-json-stringify` | 7.0.1 | MIT | <https://www.npmjs.com/package/fast-json-stringify/v/7.0.1> |
| `fast-querystring` | 1.1.2 | MIT | <https://www.npmjs.com/package/fast-querystring/v/1.1.2> |
| `fast-sha256` | 1.3.0 | Unlicense | <https://www.npmjs.com/package/fast-sha256/v/1.3.0> |
| `fast-uri` | 4.2.1 | BSD-3-Clause | <https://www.npmjs.com/package/fast-uri/v/4.2.1> |
| `fastify` | 5.12.5 | MIT | <https://www.npmjs.com/package/fastify/v/5.12.5> |
| `fastify-plugin` | 6.0.0 | MIT | <https://www.npmjs.com/package/fastify-plugin/v/6.0.0> |
| `fastq` | 1.20.3 | ISC | <https://www.npmjs.com/package/fastq/v/1.20.3> |
| `fflate` | 0.8.3 | MIT | <https://www.npmjs.com/package/fflate/v/0.8.3> |
| `find-my-way` | 9.9.0 | MIT | <https://www.npmjs.com/package/find-my-way/v/9.9.0> |
| `find-up` | 4.1.0 | MIT | <https://www.npmjs.com/package/find-up/v/4.1.0> |
| `follow-redirects` | 1.16.3 | MIT | <https://www.npmjs.com/package/follow-redirects/v/1.16.3> |
| `form-data` | 4.0.6 | MIT | <https://www.npmjs.com/package/form-data/v/4.0.6> |
| `function-bind` | 1.1.2 | MIT | <https://www.npmjs.com/package/function-bind/v/1.1.2> |
| `get-caller-file` | 2.0.5 | ISC | <https://www.npmjs.com/package/get-caller-file/v/2.0.5> |
| `get-intrinsic` | 1.3.0 | MIT | <https://www.npmjs.com/package/get-intrinsic/v/1.3.0> |
| `get-nonce` | 1.0.1 | MIT | <https://www.npmjs.com/package/get-nonce/v/1.0.1> |
| `get-proto` | 1.0.1 | MIT | <https://www.npmjs.com/package/get-proto/v/1.0.1> |
| `gopd` | 1.2.0 | MIT | <https://www.npmjs.com/package/gopd/v/1.2.0> |
| `has-symbols` | 1.1.0 | MIT | <https://www.npmjs.com/package/has-symbols/v/1.1.0> |
| `has-tostringtag` | 1.0.2 | MIT | <https://www.npmjs.com/package/has-tostringtag/v/1.0.2> |
| `hasown` | 2.0.4 | MIT | <https://www.npmjs.com/package/hasown/v/2.0.4> |
| `immediate` | 3.0.6 | MIT | <https://www.npmjs.com/package/immediate/v/3.0.6> |
| `import-in-the-middle` | 1.7.1 | Apache-2.0 | <https://www.npmjs.com/package/import-in-the-middle/v/1.7.1> |
| `inherits` | 2.0.4 | ISC | <https://www.npmjs.com/package/inherits/v/2.0.4> |
| `intl-messageformat` | 11.2.15 | BSD-3-Clause | <https://www.npmjs.com/package/intl-messageformat/v/11.2.15> |
| `ipaddr.js` | 2.5.0 | MIT | <https://www.npmjs.com/package/ipaddr.js/v/2.5.0> |
| `is-core-module` | 2.18.0 | MIT | <https://www.npmjs.com/package/is-core-module/v/2.18.0> |
| `is-fullwidth-code-point` | 3.0.0 | MIT | <https://www.npmjs.com/package/is-fullwidth-code-point/v/3.0.0> |
| `isarray` | 1.0.0 | MIT | <https://www.npmjs.com/package/isarray/v/1.0.0> |
| `jpeg-js` | 0.4.4 | BSD-3-Clause | <https://www.npmjs.com/package/jpeg-js/v/0.4.4> |
| `json-schema` | 0.4.0 | (AFL-2.1 OR BSD-3-Clause) | <https://www.npmjs.com/package/json-schema/v/0.4.0> |
| `json-schema-ref-resolver` | 3.0.0 | MIT | <https://www.npmjs.com/package/json-schema-ref-resolver/v/3.0.0> |
| `json-schema-to-ts` | 3.1.1 | MIT | <https://www.npmjs.com/package/json-schema-to-ts/v/3.1.1> |
| `json-schema-traverse` | 1.0.0 | MIT | <https://www.npmjs.com/package/json-schema-traverse/v/1.0.0> |
| `jszip` | 3.10.2 | (MIT OR GPL-3.0-or-later) | <https://www.npmjs.com/package/jszip/v/3.10.2> |
| `katex` | 0.19.1 | MIT | <https://www.npmjs.com/package/katex/v/0.19.1> |
| `koffi` | 3.4.1 | MIT | <https://www.npmjs.com/package/koffi/v/3.4.1> |
| `lie` | 3.3.0 | MIT | <https://www.npmjs.com/package/lie/v/3.3.0> |
| `light-my-request` | 6.6.0 | BSD-3-Clause | <https://www.npmjs.com/package/light-my-request/v/6.6.0> |
| `light-my-request/node_modules/process-warning` | 4.0.1 | MIT | <https://www.npmjs.com/package/light-my-request/node_modules/process-warning/v/4.0.1> |
| `locate-path` | 5.0.0 | MIT | <https://www.npmjs.com/package/locate-path/v/5.0.0> |
| `lodash.identity` | 3.0.0 | MIT | <https://www.npmjs.com/package/lodash.identity/v/3.0.0> |
| `lodash.merge` | 4.6.2 | MIT | <https://www.npmjs.com/package/lodash.merge/v/4.6.2> |
| `lodash.pickby` | 4.6.0 | MIT | <https://www.npmjs.com/package/lodash.pickby/v/4.6.0> |
| `long` | 5.3.2 | Apache-2.0 | <https://www.npmjs.com/package/long/v/5.3.2> |
| `marked` | 18.1.0 | MIT | <https://www.npmjs.com/package/marked/v/18.1.0> |
| `math-intrinsics` | 1.1.0 | MIT | <https://www.npmjs.com/package/math-intrinsics/v/1.1.0> |
| `mime-db` | 1.52.0 | MIT | <https://www.npmjs.com/package/mime-db/v/1.52.0> |
| `mime-types` | 2.1.35 | MIT | <https://www.npmjs.com/package/mime-types/v/2.1.35> |
| `module-details-from-path` | 1.0.4 | MIT | <https://www.npmjs.com/package/module-details-from-path/v/1.0.4> |
| `monaco-editor` | 0.57.0 | MIT | <https://www.npmjs.com/package/monaco-editor/v/0.57.0> |
| `monaco-editor/node_modules/marked` | 14.0.0 | MIT | <https://www.npmjs.com/package/monaco-editor/node_modules/marked/v/14.0.0> |
| `ms` | 2.1.3 | MIT | <https://www.npmjs.com/package/ms/v/2.1.3> |
| `node-addon-api` | 8.9.2 | MIT | <https://www.npmjs.com/package/node-addon-api/v/8.9.2> |
| `node-forge` | 1.4.4 | (BSD-3-Clause OR GPL-2.0) | <https://www.npmjs.com/package/node-forge/v/1.4.4> |
| `node-pty` | 1.1.0 | MIT | <https://www.npmjs.com/package/node-pty/v/1.1.0> |
| `node-pty/node_modules/node-addon-api` | 7.1.1 | MIT | <https://www.npmjs.com/package/node-pty/node_modules/node-addon-api/v/7.1.1> |
| `object-inspect` | 1.14.0 | MIT | <https://www.npmjs.com/package/object-inspect/v/1.14.0> |
| `ogl` | 1.0.11 | Unlicense | <https://www.npmjs.com/package/ogl/v/1.0.11> |
| `on-exit-leak-free` | 2.1.2 | MIT | <https://www.npmjs.com/package/on-exit-leak-free/v/2.1.2> |
| `openai` | 7.42.0 | Apache-2.0 | <https://www.npmjs.com/package/openai/v/7.42.0> |
| `p-locate` | 4.1.0 | MIT | <https://www.npmjs.com/package/p-locate/v/4.1.0> |
| `p-locate/node_modules/p-limit` | 2.3.0 | MIT | <https://www.npmjs.com/package/p-locate/node_modules/p-limit/v/2.3.0> |
| `p-try` | 2.2.0 | MIT | <https://www.npmjs.com/package/p-try/v/2.2.0> |
| `pako` | 1.0.11 | (MIT AND Zlib) | <https://www.npmjs.com/package/pako/v/1.0.11> |
| `parse5` | 7.3.0 | MIT | <https://www.npmjs.com/package/parse5/v/7.3.0> |
| `parse5/node_modules/entities` | 6.0.1 | BSD-2-Clause | <https://www.npmjs.com/package/parse5/node_modules/entities/v/6.0.1> |
| `path-exists` | 4.0.0 | MIT | <https://www.npmjs.com/package/path-exists/v/4.0.0> |
| `path-parse` | 1.0.7 | MIT | <https://www.npmjs.com/package/path-parse/v/1.0.7> |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 | <https://www.npmjs.com/package/pdfjs-dist/v/6.5.438> |
| `pg` | 8.16.3 | MIT | <https://www.npmjs.com/package/pg/v/8.16.3> |
| `pg-cloudflare` | 1.4.1 | MIT | <https://www.npmjs.com/package/pg-cloudflare/v/1.4.1> |
| `pg-connection-string` | 2.14.1 | MIT | <https://www.npmjs.com/package/pg-connection-string/v/2.14.1> |
| `pg-int8` | 1.0.1 | ISC | <https://www.npmjs.com/package/pg-int8/v/1.0.1> |
| `pg-pool` | 3.14.0 | MIT | <https://www.npmjs.com/package/pg-pool/v/3.14.0> |
| `pg-protocol` | 1.16.1 | MIT | <https://www.npmjs.com/package/pg-protocol/v/1.16.1> |
| `pg-types` | 2.2.0 | MIT | <https://www.npmjs.com/package/pg-types/v/2.2.0> |
| `pgpass` | 1.0.5 | MIT | <https://www.npmjs.com/package/pgpass/v/1.0.5> |
| `pino` | 10.4.0 | MIT | <https://www.npmjs.com/package/pino/v/10.4.0> |
| `pino-abstract-transport` | 3.0.0 | MIT | <https://www.npmjs.com/package/pino-abstract-transport/v/3.0.0> |
| `pino-std-serializers` | 7.1.0 | MIT | <https://www.npmjs.com/package/pino-std-serializers/v/7.1.0> |
| `playwright-core` | 1.64.0 | Apache-2.0 | <https://www.npmjs.com/package/playwright-core/v/1.64.0> |
| `pngjs` | 7.0.0 | MIT | <https://www.npmjs.com/package/pngjs/v/7.0.0> |
| `postgres-array` | 2.0.0 | MIT | <https://www.npmjs.com/package/postgres-array/v/2.0.0> |
| `postgres-bytea` | 1.0.1 | MIT | <https://www.npmjs.com/package/postgres-bytea/v/1.0.1> |
| `postgres-date` | 1.0.7 | MIT | <https://www.npmjs.com/package/postgres-date/v/1.0.7> |
| `postgres-interval` | 1.2.0 | MIT | <https://www.npmjs.com/package/postgres-interval/v/1.2.0> |
| `process-nextick-args` | 2.0.1 | MIT | <https://www.npmjs.com/package/process-nextick-args/v/2.0.1> |
| `process-warning` | 5.1.0 | MIT | <https://www.npmjs.com/package/process-warning/v/5.1.0> |
| `protobufjs` | 7.6.6 | BSD-3-Clause | <https://www.npmjs.com/package/protobufjs/v/7.6.6> |
| `proxy-agent-negotiate` | 1.1.0 | MIT | <https://www.npmjs.com/package/proxy-agent-negotiate/v/1.1.0> |
| `qrcode` | 1.5.4 | MIT | <https://www.npmjs.com/package/qrcode/v/1.5.4> |
| `qrcode-terminal` | 0.12.0 | Apache-2.0 | <https://www.npmjs.com/package/qrcode-terminal/v/0.12.0> |
| `qrcode/node_modules/cliui` | 6.0.0 | ISC | <https://www.npmjs.com/package/qrcode/node_modules/cliui/v/6.0.0> |
| `qrcode/node_modules/pngjs` | 5.0.0 | MIT | <https://www.npmjs.com/package/qrcode/node_modules/pngjs/v/5.0.0> |
| `qrcode/node_modules/wrap-ansi` | 6.2.0 | MIT | <https://www.npmjs.com/package/qrcode/node_modules/wrap-ansi/v/6.2.0> |
| `qrcode/node_modules/y18n` | 4.0.3 | ISC | <https://www.npmjs.com/package/qrcode/node_modules/y18n/v/4.0.3> |
| `qrcode/node_modules/yargs` | 15.4.1 | MIT | <https://www.npmjs.com/package/qrcode/node_modules/yargs/v/15.4.1> |
| `qrcode/node_modules/yargs-parser` | 18.1.3 | ISC | <https://www.npmjs.com/package/qrcode/node_modules/yargs-parser/v/18.1.3> |
| `qs` | 6.17.1 | BSD-3-Clause | <https://www.npmjs.com/package/qs/v/6.17.1> |
| `quick-format-unescaped` | 4.0.4 | MIT | <https://www.npmjs.com/package/quick-format-unescaped/v/4.0.4> |
| `react` | 19.3.0 | MIT | <https://www.npmjs.com/package/react/v/19.3.0> |
| `react-dom` | 19.3.0 | MIT | <https://www.npmjs.com/package/react-dom/v/19.3.0> |
| `react-remove-scroll` | 2.7.2 | MIT | <https://www.npmjs.com/package/react-remove-scroll/v/2.7.2> |
| `react-remove-scroll-bar` | 2.3.8 | MIT | <https://www.npmjs.com/package/react-remove-scroll-bar/v/2.3.8> |
| `react-router` | 7.18.4 | MIT | <https://www.npmjs.com/package/react-router/v/7.18.4> |
| `react-router-dom` | 7.18.4 | MIT | <https://www.npmjs.com/package/react-router-dom/v/7.18.4> |
| `react-style-singleton` | 2.2.3 | MIT | <https://www.npmjs.com/package/react-style-singleton/v/2.2.3> |
| `readable-stream` | 2.3.8 | MIT | <https://www.npmjs.com/package/readable-stream/v/2.3.8> |
| `real-require` | 1.0.0 | MIT | <https://www.npmjs.com/package/real-require/v/1.0.0> |
| `remend` | 1.4.0 | Apache-2.0 | <https://www.npmjs.com/package/remend/v/1.4.0> |
| `require-directory` | 2.1.1 | MIT | <https://www.npmjs.com/package/require-directory/v/2.1.1> |
| `require-from-string` | 2.0.2 | MIT | <https://www.npmjs.com/package/require-from-string/v/2.0.2> |
| `require-in-the-middle` | 7.5.2 | MIT | <https://www.npmjs.com/package/require-in-the-middle/v/7.5.2> |
| `require-main-filename` | 2.0.0 | ISC | <https://www.npmjs.com/package/require-main-filename/v/2.0.0> |
| `reselect` | 5.3.0 | MIT | <https://www.npmjs.com/package/reselect/v/5.3.0> |
| `resolve` | 1.22.14 | MIT | <https://www.npmjs.com/package/resolve/v/1.22.14> |
| `ret` | 0.5.0 | MIT | <https://www.npmjs.com/package/ret/v/0.5.0> |
| `reusify` | 1.1.0 | MIT | <https://www.npmjs.com/package/reusify/v/1.1.0> |
| `rfdc` | 1.4.1 | MIT | <https://www.npmjs.com/package/rfdc/v/1.4.1> |
| `safe-buffer` | 5.1.2 | MIT | <https://www.npmjs.com/package/safe-buffer/v/5.1.2> |
| `safe-regex2` | 5.1.1 | MIT | <https://www.npmjs.com/package/safe-regex2/v/5.1.1> |
| `safe-stable-stringify` | 2.5.0 | MIT | <https://www.npmjs.com/package/safe-stable-stringify/v/2.5.0> |
| `saxes` | 6.0.0 | ISC | <https://www.npmjs.com/package/saxes/v/6.0.0> |
| `scheduler` | 0.28.0 | MIT | <https://www.npmjs.com/package/scheduler/v/0.28.0> |
| `secure-json-parse` | 4.1.0 | BSD-3-Clause | <https://www.npmjs.com/package/secure-json-parse/v/4.1.0> |
| `semver` | 7.8.5 | ISC | <https://www.npmjs.com/package/semver/v/7.8.5> |
| `set-blocking` | 2.0.0 | ISC | <https://www.npmjs.com/package/set-blocking/v/2.0.0> |
| `set-cookie-parser` | 2.7.2 | MIT | <https://www.npmjs.com/package/set-cookie-parser/v/2.7.2> |
| `setimmediate` | 1.0.5 | MIT | <https://www.npmjs.com/package/setimmediate/v/1.0.5> |
| `shimmer` | 1.2.1 | BSD-2-Clause | <https://www.npmjs.com/package/shimmer/v/1.2.1> |
| `side-channel` | 1.1.1 | MIT | <https://www.npmjs.com/package/side-channel/v/1.1.1> |
| `side-channel-list` | 1.0.1 | MIT | <https://www.npmjs.com/package/side-channel-list/v/1.0.1> |
| `side-channel-map` | 1.0.1 | MIT | <https://www.npmjs.com/package/side-channel-map/v/1.0.1> |
| `side-channel-weakmap` | 1.0.2 | MIT | <https://www.npmjs.com/package/side-channel-weakmap/v/1.0.2> |
| `sonic-boom` | 4.2.1 | MIT | <https://www.npmjs.com/package/sonic-boom/v/4.2.1> |
| `sonner` | 2.0.8 | MIT | <https://www.npmjs.com/package/sonner/v/2.0.8> |
| `split2` | 4.2.0 | ISC | <https://www.npmjs.com/package/split2/v/4.2.0> |
| `standardwebhooks` | 1.1.1 | MIT | <https://www.npmjs.com/package/standardwebhooks/v/1.1.1> |
| `string_decoder` | 1.1.1 | MIT | <https://www.npmjs.com/package/string_decoder/v/1.1.1> |
| `string-width` | 4.2.3 | MIT | <https://www.npmjs.com/package/string-width/v/4.2.3> |
| `strip-ansi` | 6.0.1 | MIT | <https://www.npmjs.com/package/strip-ansi/v/6.0.1> |
| `style-mod` | 4.1.5 | MIT | <https://www.npmjs.com/package/style-mod/v/4.1.5> |
| `styleq` | 0.2.1 | MIT | <https://www.npmjs.com/package/styleq/v/0.2.1> |
| `supports-preserve-symlinks-flag` | 1.0.0 | MIT | <https://www.npmjs.com/package/supports-preserve-symlinks-flag/v/1.0.0> |
| `thread-stream` | 4.2.0 | MIT | <https://www.npmjs.com/package/thread-stream/v/4.2.0> |
| `toad-cache` | 3.7.4 | MIT | <https://www.npmjs.com/package/toad-cache/v/3.7.4> |
| `ts-algebra` | 2.0.0 | MIT | <https://www.npmjs.com/package/ts-algebra/v/2.0.0> |
| `tslib` | 2.8.1 | 0BSD | <https://www.npmjs.com/package/tslib/v/2.8.1> |
| `undici` | 7.30.0 | MIT | <https://www.npmjs.com/package/undici/v/7.30.0> |
| `undici-types` | 7.24.6 | MIT | <https://www.npmjs.com/package/undici-types/v/7.24.6> |
| `use-callback-ref` | 1.3.3 | MIT | <https://www.npmjs.com/package/use-callback-ref/v/1.3.3> |
| `use-sidecar` | 1.1.3 | MIT | <https://www.npmjs.com/package/use-sidecar/v/1.1.3> |
| `use-sync-external-store` | 1.7.0 | MIT | <https://www.npmjs.com/package/use-sync-external-store/v/1.7.0> |
| `util-deprecate` | 1.0.2 | MIT | <https://www.npmjs.com/package/util-deprecate/v/1.0.2> |
| `w3c-keyname` | 2.2.8 | MIT | <https://www.npmjs.com/package/w3c-keyname/v/2.2.8> |
| `wechat-ilink-client` | 0.1.0 | MIT | <https://www.npmjs.com/package/wechat-ilink-client/v/0.1.0> |
| `which-module` | 2.0.1 | ISC | <https://www.npmjs.com/package/which-module/v/2.0.1> |
| `ws` | 8.22.1 | MIT | <https://www.npmjs.com/package/ws/v/8.22.1> |
| `xlsx` | 0.20.3 | Apache-2.0 | <https://www.npmjs.com/package/xlsx/v/0.20.3> |
| `xmlchars` | 2.2.0 | MIT | <https://www.npmjs.com/package/xmlchars/v/2.2.0> |
| `xtend` | 4.0.2 | MIT | <https://www.npmjs.com/package/xtend/v/4.0.2> |
| `yaml` | 2.8.2 | ISC | <https://www.npmjs.com/package/yaml/v/2.8.2> |
| `zod` | 4.6.5 | MIT | <https://www.npmjs.com/package/zod/v/4.6.5> |
<!-- npm-production:end -->

## 发布包中的许可材料

产品打包脚本 `scripts/package-product.mjs` 负责：

- 按 `package-lock.json` 收集全部生产依赖目录，覆盖 server 和 web 打包内容；esbuild metafile 仍用于识别实际进入 server 包的输入。复制每个包的 `LICENSE`、`COPYING`、`NOTICE` 等到 `app/licenses/<package>/`，并写入 `app/licenses.json`；
- 上游没有独立许可证文件的 Apache-2.0 包使用根目录 `LICENSE` 的标准文本补齐；MIT、ISC 等包保留 README（如有）并在 `licenses.json` 中记录 `licenseTextStatus`；
- 复制 PDF 原生组件的许可证和 Skia/Rust 声明到 `app/licenses/pdf-native/`；
- 按 `scripts/product-resources.json` 的 `license.preserve` 保留 Node.js 24.21.0（MIT 及内置第三方声明）和 PostgreSQL（PostgreSQL License 及 `dependency-notices` 等）的许可证与构建记录；
- 复制循阶根目录的 `LICENSE`、`NOTICE`、`LICENSING.md`、`THIRD_PARTY_NOTICES.md`、`TRADEMARKS.md` 和 `LICENSES/CC-BY-4.0.txt` 到 `app/licenses/xunjie/`；
- 在 `distribution.json` 中记录项目许可证入口，便于验收和再分发检查。

桌面版通过 `extraResources` 复制整个产品目录，因此上述材料随 DMG/EXE 一起分发。

课程组件包目前有单独的限制：`components/alu-experiment/package.mjs` 生成的目录包含 Icarus 运行资源，但组件导入接口只接收 `component.json`、`course.json` 和 `runtimeFiles`，不会自动上传额外的许可证文件。生成器会把 Icarus 的许可证、notices 和对应源码复制到 `dist/alu-experiment/licenses/icarus/`；分发课程包时必须同时发布该目录，或由发布方提供等效的书面源码获取方式。详见[未确认与阻塞项](#未确认与阻塞项)。

## 未确认与阻塞项

以下事项不能仅凭仓库现状判定为已获授权。未解决前，相关内容的开源授权状态保持未确认。

### 1. Digilent Nexys4 DDR 板卡照片

- 文件：`apps/web/src/course-tools/alu/nexys4-ddr.webp`
- 证据：图片中可见 “DIGILENT”“Copyright 2014”“Rev C” 等标识；仓库和代码注释中没有许可证、授权记录或替代来源。
- 影响：该图进入 Web 构建和产品界面，属于对外分发的第三方视觉素材。
- 处理：取得 Digilent 的书面许可，或替换为循阶自绘/自有授权的板卡图。替换前不得将该文件视为 Apache-2.0 内容。

### 2. `.agents/skills/impeccable/`

- 路径：`.agents/skills/impeccable/`
- 证据：目录中没有 `LICENSE`、`SOURCE.md` 或上游地址；`SKILL.md` 只记录版本 `4.7.1`。
- 影响：该目录被 Git 跟踪，可能被复制到开发环境或发布物中。
- 处理：补充上游来源和许可证，或从仓库移除并改为本地安装。确认前不纳入 Apache-2.0 授权，也不随发布包分发。

### 3. `skills/loading-ux/`

- 路径：`skills/loading-ux/`
- 证据：`SKILL.md` 注明“选型、阈值与七类等待的做法来自 Vibe Design Tips 第 017 期（@kubai087）”；仓库没有该来源的许可证文件。
- 影响：内容可能包含第三方表达和结构。
- 处理：取得授权或改写为独立内容；确认前不纳入 Apache-2.0 授权。

### 4. 文档中的第三方产品截图

- 路径：`docs/student-agent-implementation/references/probes/2026-10-27-observability/langfuse-*.png`、`phoenix-*.png`
- 证据：截图包含 Langfuse 和 Arize Phoenix 的界面、商标和图表；没有单独授权记录。
- 影响：仅在仓库内部研究文档中；如果对外发布文档站点或 PDF，会构成再分发。
- 处理：对外发布前替换为自制示意图、取得许可，或在发布说明中明确标注来源和合理使用范围。不要把这些截图纳入 CC BY 4.0 教学内容。

### 5. Logo 中的 PingFang SC 字形轮廓

- 文件：`packages/ui/src/assets/brand/xunjie-logo/master.json`
- 证据：`lettering.source` 记录 “local PingFang SC Semibold outlines; font file is not distributed”。
- 影响：Logo 的字形轮廓可能涉及字体许可；字体文件本身未分发。
- 处理：对外品牌使用和商业授权前，确认字体许可或改用自制字形；品牌资产本身不随 Apache-2.0 授权。

### 6. 历史贡献者的授权记录

- 证据：Git 历史包含多个作者和提交邮箱；仓库中没有 CLA、DCO 或贡献者授权记录。
- 影响：对外发布 Apache-2.0/CC BY 4.0 授权前，需要确认历史贡献者同意相应授权，或由权利人提供等效授权说明。
- 处理：由权利人确认并留存记录；新增贡献按 [CONTRIBUTING.md](CONTRIBUTING.md) 的 inbound 授权执行。

### 7. Icarus 组件的组合作品定性

- 证据：Icarus 为 GPL-2.0-or-later；循阶代码为 Apache-2.0；当前通过独立 Worker 和 WASM 资源交互，未把上游源码并入 Apache-2.0 文件。
- 影响：若某一分发方式把两者合并为单一作品，Apache-2.0 与 GPL-2.0-only 不兼容；GPL-2.0-or-later 允许按 GPLv3 处理，但会改变整体分发义务。
- 处理：保持独立组件边界；具体分发方式由权利人/法务确认。无论定性如何，Icarus 的许可证、版权和对应源码都应保留。

### 8. 芽形象原稿归档

- 证据：`packages/ui/src/assets/brand/sprout/registration.json` 的 `sources` 指向 `docs/research/brand-ip/round-03/sprout-flat.png` 和 `sprout-props-flat.png`；两份 PNG 已归档到该路径。
- 校验：两份原稿的 SHA-256 分别为 `e36865cbd4a52922bbfec77c3ca4f329ddc5e6aaf44648f13f806e40415adb9f` 和 `34e872e1468f9301f8634f3b72c3abb0fd3d417e3ab2679398b754f376f4ad3a`，与 `registration.json` 完全一致；`packages/ui/src/assets/brand/sprout/master.png`、`props.png` 的哈希也与注册表一致。
- 影响：原稿、注册表和成品资源现在可在同一仓库内复核，不再依赖外部路径。
- 处理：保留 `docs/research/brand-ip/round-03/` 下的两份原稿和 `registration.json`；对外品牌授权仍按 [TRADEMARKS.md](TRADEMARKS.md) 处理，不把这些品牌资产纳入 Apache-2.0 或 CC BY 4.0。

### 9. 课程组件包的许可证随包分发

- 证据：`components/alu-experiment/package.mjs` 生成 `component.json` 和 `runtime/`，其中包含 Icarus 的 WASM 和 JS；`apps/local-runtime/src/cli.ts` 的组件导入只处理 `runtimeFiles`，不读取额外的 `licenses/` 目录。
- 影响：仅导入 `component.json`/`course.json` 时，接收方不会自动获得 Icarus 的许可证和对应源码。
- 处理：生成器已复制 `licenses/icarus/`；发布方必须把该目录与课程包一起发布，或提供等效的书面源码获取方式。若要彻底消除该限制，需要扩展组件导入协议，使许可证和源码成为可上传资源；该协议变更不在本次授权落地范围内。

### 10. 部分 npm 包缺少独立许可证文件

- 证据：生产依赖中有 21 个包没有 `LICENSE`、`COPYING` 或 `NOTICE` 文件，但 `package.json` 声明了许可证。其中 9 个是 Apache-2.0（`@ai-sdk/provider-utils@5.0.58`、`@ai-sdk/provider-utils@5.0.87` 和 7 个 `@arizeai/*` 包），12 个是 MIT、ISC 或 Unlicense：
  `@astryxdesign/core@0.7.14`、`@napi-rs/canvas-darwin-arm64@1.1.0`、`@stylexjs/stylex@0.19.2`、`abstract-logging@2.0.1`、`acorn-import-assertions@1.9.0`、`isarray@1.0.0`、`ogl@1.0.11`、`pg-types@2.2.0`、`pgpass@1.0.5`、`react-remove-scroll-bar@2.3.8`、`saxes@6.0.0`、`standardwebhooks@1.1.1`。
- 影响：MIT、ISC 等许可证要求随副本保留版权声明和许可证文本；只有 `package.json` 的 SPDX 字段不足以满足全文要求。Apache-2.0 包可以用标准许可证文本补齐，但仍应核对上游 `NOTICE`。
- 处理：打包脚本为 Apache-2.0 包复制根目录 `LICENSE`，并对缺少文本的包记录 `licenseTextStatus` 和保留下来的 README。公开发布前应从上游补取完整许可证文本，或替换为随包提供许可证的版本；不要用本项目自己的版权声明代替上游声明。

### 11. `skills/pr/` 中的 show-me 段落

- 证据：`skills/pr/CREDITS.md` 明确说明 Summary 部分的视觉菜单和放置说明来自 Dex Horthy 的 `show-me` 技能（`humanlayer/humanlayer`），几乎逐字复制；上游仓库的 `LICENSE` 为 Apache-2.0。
- 影响：`skills/LICENSE` 将 `pr/` 归入 Matt Pocock 技能集的 MIT 范围，但该段内容带有 Apache-2.0 来源；仅保留 CREDITS 署名不足以满足 Apache-2.0 的许可证全文要求。
- 处理：补充 `show-me`/`humanlayer` 的 Apache-2.0 全文和版权声明，或在 `skills/LICENSE` 中把该段单独标为 Apache-2.0 并随技能目录分发；确认前不要把该段视为仅由 MIT 覆盖。

## 维护

- 更新依赖后运行 `node scripts/check-licenses.mjs`；生成清单不一致时，按提示运行 `node scripts/check-licenses.mjs --write`。
- 新增第三方文件时，先确认许可证，再更新本文件、`LICENSING.md` 的例外表和相应许可证文件。
- 发布前检查 `app/licenses/`、`app/licenses.json` 和 `distribution.json` 中的项目许可证入口。
