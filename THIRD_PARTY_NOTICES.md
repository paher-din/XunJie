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
_共 248 个生产依赖。许可证分布：MIT 181、Apache-2.0 46、ISC 7、BSD-3-Clause 5、BSD-2-Clause 2、Unlicense 2、(AFL-2.1 OR BSD-3-Clause) 1、(MIT AND Zlib) 1、(MIT OR GPL-3.0-or-later) 1、(MPL-2.0 OR Apache-2.0) 1、0BSD 1。_

| 组件 | 版本 | 许可证 | 来源 |
| --- | --- | --- | --- |
| `@ai-sdk/deepseek` | 3.0.63 | Apache-2.0 | <https://github.com/vercel/ai> |
| `@ai-sdk/gateway` | 4.0.110 | Apache-2.0 | <https://github.com/vercel/ai> |
| `@ai-sdk/gateway` | 4.0.160 | Apache-2.0 | <https://github.com/vercel/ai> |
| `@ai-sdk/otel` | 1.0.187 | Apache-2.0 | <https://github.com/vercel/ai> |
| `@ai-sdk/provider` | 4.0.26 | Apache-2.0 | <https://github.com/vercel/ai> |
| `@ai-sdk/provider` | 4.0.40 | Apache-2.0 | <https://github.com/vercel/ai> |
| `@ai-sdk/provider-utils` | 5.0.58 | Apache-2.0 | <https://github.com/vercel/ai> |
| `@ai-sdk/provider-utils` | 5.0.87 | Apache-2.0 | <https://github.com/vercel/ai> |
| `@anthropic-ai/sdk` | 1.1.0 | Apache-2.0 | <https://github.com/anthropics/anthropic-sdk-typescript> |
| `@arizeai/openinference-core` | 2.9.1 | Apache-2.0 | <https://github.com/Arize-ai/openinference> |
| `@arizeai/openinference-genai` | 0.4.5 | Apache-2.0 | <https://github.com/Arize-ai/openinference> |
| `@arizeai/openinference-instrumentation-anthropic` | 1.0.6 | Apache-2.0 | <https://github.com/Arize-ai/openinference> |
| `@arizeai/openinference-instrumentation-openai` | 4.7.1 | Apache-2.0 | <https://github.com/Arize-ai/openinference> |
| `@arizeai/openinference-semantic-conventions` | 2.18.0 | Apache-2.0 | <https://github.com/Arize-ai/openinference> |
| `@arizeai/openinference-vercel` | 3.3.6 | Apache-2.0 | <https://github.com/Arize-ai/openinference> |
| `@arizeai/phoenix-config` | 0.5.2 | Apache-2.0 | <https://github.com/Arize-ai/phoenix> |
| `@arizeai/phoenix-otel` | 3.1.1 | Apache-2.0 | <https://github.com/Arize-ai/phoenix> |
| `@astryxdesign/core` | 0.7.14 | MIT | <https://github.com/meta/astryx> |
| `@babel/runtime` | 7.29.10 | MIT | <https://github.com/babel/babel> |
| `@base-ui/react` | 1.9.0 | MIT | <https://github.com/mui/base-ui> |
| `@base-ui/utils` | 0.5.0 | MIT | <https://github.com/mui/base-ui> |
| `@codemirror/commands` | 6.11.1 | MIT | <https://code.haverbeke.berlin/codemirror/commands> |
| `@codemirror/language` | 6.13.1 | MIT | <https://code.haverbeke.berlin/codemirror/language> |
| `@codemirror/state` | 6.7.6 | MIT | <https://code.haverbeke.berlin/codemirror/state> |
| `@codemirror/streamparser` | 6.0.0 | MIT | <https://code.haverbeke.berlin/codemirror/streamparser> |
| `@codemirror/view` | 6.43.15 | MIT | <https://code.haverbeke.berlin/codemirror/view> |
| `@fastify/ajv-compiler` | 4.0.6 | MIT | <https://github.com/fastify/ajv-compiler> |
| `@fastify/cookie` | 11.1.3 | MIT | <https://github.com/fastify/fastify-cookie> |
| `@fastify/error` | 4.2.0 | MIT | <https://github.com/fastify/fastify-error> |
| `@fastify/fast-json-stringify-compiler` | 5.1.0 | MIT | <https://github.com/fastify/fast-json-stringify-compiler> |
| `@fastify/forwarded` | 3.0.2 | MIT | <https://github.com/fastify/forwarded> |
| `@fastify/merge-json-schemas` | 0.2.1 | MIT | <https://github.com/fastify/merge-json-schemas> |
| `@fastify/proxy-addr` | 5.1.1 | MIT | <https://github.com/fastify/proxy-addr> |
| `@fastify/session` | 11.1.4 | MIT | <https://github.com/fastify/session> |
| `@floating-ui/core` | 1.8.0 | MIT | <https://github.com/floating-ui/floating-ui> |
| `@floating-ui/dom` | 1.8.0 | MIT | <https://github.com/floating-ui/floating-ui> |
| `@floating-ui/react-dom` | 2.1.9 | MIT | <https://github.com/floating-ui/floating-ui> |
| `@floating-ui/utils` | 0.2.12 | MIT | <https://github.com/floating-ui/floating-ui> |
| `@formatjs/fast-memoize` | 3.1.7 | MIT | <https://github.com/formatjs/formatjs> |
| `@formatjs/icu-messageformat-parser` | 3.5.18 | MIT | <https://github.com/formatjs/formatjs> |
| `@formatjs/icu-skeleton-parser` | 2.1.11 | MIT | <https://github.com/formatjs/formatjs> |
| `@lezer/common` | 1.5.6 | MIT | <https://code.haverbeke.berlin/lezer/common> |
| `@lezer/highlight` | 1.2.5 | MIT | <https://code.haverbeke.berlin/lezer/highlight> |
| `@lezer/lr` | 1.4.12 | MIT | <https://code.haverbeke.berlin/lezer/lr> |
| `@marijn/find-cluster-break` | 1.0.4 | MIT | <https://code.haverbeke.berlin/marijn/find-cluster-break> |
| `@napi-rs/canvas` | 1.1.0 | MIT | <https://github.com/Brooooooklyn/canvas> |
| `@napi-rs/canvas-android-arm64` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-android-arm64/v/1.1.0> |
| `@napi-rs/canvas-darwin-arm64` | 1.1.0 | MIT | <https://github.com/Brooooooklyn/canvas> |
| `@napi-rs/canvas-darwin-x64` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-darwin-x64/v/1.1.0> |
| `@napi-rs/canvas-linux-arm-gnueabihf` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-arm-gnueabihf/v/1.1.0> |
| `@napi-rs/canvas-linux-arm64-gnu` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-arm64-gnu/v/1.1.0> |
| `@napi-rs/canvas-linux-arm64-musl` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-arm64-musl/v/1.1.0> |
| `@napi-rs/canvas-linux-riscv64-gnu` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-riscv64-gnu/v/1.1.0> |
| `@napi-rs/canvas-linux-x64-gnu` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-x64-gnu/v/1.1.0> |
| `@napi-rs/canvas-linux-x64-musl` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-linux-x64-musl/v/1.1.0> |
| `@napi-rs/canvas-win32-arm64-msvc` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-win32-arm64-msvc/v/1.1.0> |
| `@napi-rs/canvas-win32-x64-msvc` | 1.1.0 | MIT | <https://www.npmjs.com/package/@napi-rs/canvas-win32-x64-msvc/v/1.1.0> |
| `@opentelemetry/api` | 1.9.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/api` | 1.10.0 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/context-async-hooks` | 3.1.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/core` | 2.12.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/core` | 3.1.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/exporter-trace-otlp-proto` | 0.301.2 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/instrumentation` | 0.46.0 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/instrumentation` | 0.301.2 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/otlp-exporter-base` | 0.301.2 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/otlp-transformer` | 0.301.2 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/resources` | 2.12.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/resources` | 3.1.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/sdk-logs` | 3.1.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/sdk-metrics` | 3.1.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/sdk-trace` | 2.12.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/sdk-trace` | 3.1.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/sdk-trace-base` | 2.12.1 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@opentelemetry/semantic-conventions` | 1.45.0 | Apache-2.0 | <https://github.com/open-telemetry/opentelemetry-js> |
| `@pinojs/redact` | 0.4.0 | MIT | <https://github.com/pinojs/redact> |
| `@radix-ui/primitive` | 1.1.7 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-compose-refs` | 1.1.5 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-context` | 1.2.2 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-dialog` | 1.1.23 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-dismissable-layer` | 1.1.19 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-focus-guards` | 1.1.6 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-focus-scope` | 1.1.16 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-id` | 1.1.4 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-portal` | 1.1.17 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-presence` | 1.1.10 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-primitive` | 2.1.10 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-slot` | 1.3.3 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-use-callback-ref` | 1.1.4 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-use-controllable-state` | 1.2.6 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-use-effect-event` | 0.0.5 | MIT | <https://github.com/radix-ui/primitives> |
| `@radix-ui/react-use-layout-effect` | 1.1.4 | MIT | <https://github.com/radix-ui/primitives> |
| `@stablelib/base64` | 1.0.1 | MIT | <https://github.com/StableLib/stablelib> |
| `@standard-schema/spec` | 1.1.0 | MIT | <https://github.com/standard-schema/standard-schema> |
| `@stylexjs/stylex` | 0.19.2 | MIT | <https://github.com/facebook/stylex> |
| `@tanstack/query-core` | 5.104.0 | MIT | <https://github.com/TanStack/query> |
| `@tanstack/react-query` | 5.104.0 | MIT | <https://github.com/TanStack/query> |
| `@types/react` | 19.3.0 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> |
| `@types/react-dom` | 19.3.0 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> |
| `@types/shimmer` | 1.2.0 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> |
| `@types/trusted-types` | 2.0.7 | MIT | <https://github.com/DefinitelyTyped/DefinitelyTyped> |
| `@vercel/oidc` | 3.2.0 | Apache-2.0 | <https://github.com/vercel/vercel> |
| `@web-ppt/core` | 0.8.0 | MIT | <https://github.com/unStone/web-ppt> |
| `@web-ppt/viewer-core` | 0.8.0 | MIT | <https://github.com/unStone/web-ppt> |
| `@workflow/serde` | 4.1.0 | Apache-2.0 | <https://github.com/vercel/workflow> |
| `abstract-logging` | 2.0.1 | MIT | <https://github.com/jsumners/abstract-logging> |
| `acorn` | 8.19.0 | MIT | <https://github.com/acornjs/acorn> |
| `acorn-import-assertions` | 1.9.0 | MIT | <https://github.com/xtuc/acorn-import-assertions> |
| `ai` | 7.0.136 | Apache-2.0 | <https://github.com/vercel/ai> |
| `ai` | 7.0.187 | Apache-2.0 | <https://github.com/vercel/ai> |
| `ajv` | 8.20.0 | MIT | <https://github.com/ajv-validator/ajv> |
| `ajv-formats` | 3.0.1 | MIT | <https://github.com/ajv-validator/ajv-formats> |
| `aria-hidden` | 1.2.6 | MIT | <https://github.com/theKashey/aria-hidden> |
| `atomic-sleep` | 1.0.0 | MIT | <https://github.com/davidmarkclements/atomic-sleep> |
| `avvio` | 9.3.0 | MIT | <https://github.com/fastify/avvio> |
| `better-sqlite3` | 13.0.3 | MIT | <https://github.com/WiseLibs/better-sqlite3> |
| `cjs-module-lexer` | 1.4.3 | MIT | <https://github.com/nodejs/cjs-module-lexer> |
| `cjs-module-lexer` | 2.3.0 | MIT | <https://github.com/nodejs/cjs-module-lexer> |
| `commander` | 15.1.0 | MIT | <https://github.com/tj/commander.js> |
| `cookie` | 1.1.1 | MIT | <https://github.com/jshttp/cookie> |
| `cookie` | 2.0.1 | MIT | <https://github.com/jshttp/cookie> |
| `core-util-is` | 1.0.3 | MIT | <https://github.com/isaacs/core-util-is> |
| `crelt` | 1.0.7 | MIT | <https://code.haverbeke.berlin/marijn/crelt> |
| `csstype` | 3.2.3 | MIT | <https://github.com/frenic/csstype> |
| `debug` | 4.4.3 | MIT | <https://github.com/debug-js/debug> |
| `dequal` | 2.0.3 | MIT | <https://github.com/lukeed/dequal> |
| `detect-node-es` | 1.1.0 | MIT | <https://github.com/thekashey/detect-node> |
| `docx-preview` | 0.4.1 | Apache-2.0 | <https://github.com/VolodymyrBaydalka/docxjs> |
| `dompurify` | 3.4.15 | (MPL-2.0 OR Apache-2.0) | <https://github.com/cure53/DOMPurify> |
| `entities` | 6.0.1 | BSD-2-Clause | <https://github.com/fb55/entities> |
| `es-errors` | 1.3.0 | MIT | <https://github.com/ljharb/es-errors> |
| `es-module-lexer` | 3.0.5 | MIT | <https://github.com/guybedford/es-module-lexer> |
| `eventsource-parser` | 3.1.1 | MIT | <https://github.com/rexxars/eventsource-parser> |
| `fast-decode-uri-component` | 1.0.1 | MIT | <https://github.com/delvedor/fast-decode-uri-component> |
| `fast-deep-equal` | 3.1.3 | MIT | <https://github.com/epoberezkin/fast-deep-equal> |
| `fast-json-stringify` | 7.0.1 | MIT | <https://github.com/fastify/fast-json-stringify> |
| `fast-querystring` | 1.1.2 | MIT | <https://github.com/anonrig/fast-querystring> |
| `fast-sha256` | 1.3.0 | Unlicense | <https://github.com/dchest/fast-sha256-js> |
| `fast-uri` | 3.1.8 | BSD-3-Clause | <https://github.com/fastify/fast-uri> |
| `fast-uri` | 4.2.1 | BSD-3-Clause | <https://github.com/fastify/fast-uri> |
| `fastify` | 5.12.5 | MIT | <https://github.com/fastify/fastify> |
| `fastify-plugin` | 6.0.0 | MIT | <https://github.com/fastify/fastify-plugin> |
| `fastq` | 1.20.3 | ISC | <https://github.com/mcollina/fastq> |
| `fflate` | 0.8.3 | MIT | <https://github.com/101arrowz/fflate> |
| `find-my-way` | 9.9.0 | MIT | <https://github.com/delvedor/find-my-way> |
| `function-bind` | 1.1.2 | MIT | <https://github.com/Raynos/function-bind> |
| `get-nonce` | 1.0.1 | MIT | <https://github.com/theKashey/get-nonce> |
| `hasown` | 2.0.4 | MIT | <https://github.com/inspect-js/hasOwn> |
| `immediate` | 3.0.6 | MIT | <https://github.com/calvinmetcalf/immediate> |
| `import-in-the-middle` | 1.7.1 | Apache-2.0 | <https://github.com/DataDog/import-in-the-middle> |
| `import-in-the-middle` | 3.7.1 | Apache-2.0 | <https://github.com/nodejs/import-in-the-middle> |
| `inherits` | 2.0.4 | ISC | <https://github.com/isaacs/inherits> |
| `intl-messageformat` | 11.2.15 | BSD-3-Clause | <https://github.com/formatjs/formatjs> |
| `ipaddr.js` | 2.5.0 | MIT | <https://github.com/whitequark/ipaddr.js> |
| `is-core-module` | 2.18.0 | MIT | <https://github.com/inspect-js/is-core-module> |
| `isarray` | 1.0.0 | MIT | <https://github.com/juliangruber/isarray> |
| `json-schema` | 0.4.0 | (AFL-2.1 OR BSD-3-Clause) | <http://github.com/kriszyp/json-schema> |
| `json-schema-ref-resolver` | 3.0.0 | MIT | <https://github.com/fastify/json-schema-ref-resolver> |
| `json-schema-to-ts` | 3.1.1 | MIT | <https://github.com/ThomasAribart/json-schema-to-ts> |
| `json-schema-traverse` | 1.0.0 | MIT | <https://github.com/epoberezkin/json-schema-traverse> |
| `jszip` | 3.10.2 | (MIT OR GPL-3.0-or-later) | <https://github.com/Stuk/jszip> |
| `katex` | 0.19.1 | MIT | <https://github.com/KaTeX/KaTeX> |
| `lie` | 3.3.0 | MIT | <https://github.com/calvinmetcalf/lie> |
| `light-my-request` | 6.6.0 | BSD-3-Clause | <https://github.com/fastify/light-my-request> |
| `marked` | 14.0.0 | MIT | <https://github.com/markedjs/marked> |
| `marked` | 18.1.0 | MIT | <https://github.com/markedjs/marked> |
| `module-details-from-path` | 1.0.4 | MIT | <https://github.com/watson/module-details-from-path> |
| `monaco-editor` | 0.57.0 | MIT | <https://github.com/microsoft/monaco-editor> |
| `ms` | 2.1.3 | MIT | <https://github.com/vercel/ms> |
| `node-addon-api` | 8.9.2 | MIT | <https://github.com/nodejs/node-addon-api> |
| `ogl` | 1.0.11 | Unlicense | <https://github.com/oframe/ogl> |
| `on-exit-leak-free` | 2.1.2 | MIT | <https://github.com/mcollina/on-exit-or-gc> |
| `openai` | 7.42.0 | Apache-2.0 | <https://github.com/openai/openai-node> |
| `pako` | 1.0.11 | (MIT AND Zlib) | <https://github.com/nodeca/pako> |
| `parse5` | 7.3.0 | MIT | <https://github.com/inikulin/parse5> |
| `path-parse` | 1.0.7 | MIT | <https://github.com/jbgutierrez/path-parse> |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 | <https://github.com/mozilla/pdf.js> |
| `pg` | 8.16.3 | MIT | <https://github.com/brianc/node-postgres> |
| `pg-cloudflare` | 1.4.1 | MIT | <https://github.com/brianc/node-postgres> |
| `pg-connection-string` | 2.14.1 | MIT | <https://github.com/brianc/node-postgres> |
| `pg-int8` | 1.0.1 | ISC | <https://github.com/charmander/pg-int8> |
| `pg-pool` | 3.14.0 | MIT | <https://github.com/brianc/node-postgres> |
| `pg-protocol` | 1.16.1 | MIT | <https://github.com/brianc/node-postgres> |
| `pg-types` | 2.2.0 | MIT | <https://github.com/brianc/node-pg-types> |
| `pgpass` | 1.0.5 | MIT | <https://github.com/hoegaarden/pgpass> |
| `pino` | 10.4.0 | MIT | <https://github.com/pinojs/pino> |
| `pino-abstract-transport` | 3.0.0 | MIT | <https://github.com/pinojs/pino-abstract-transport> |
| `pino-std-serializers` | 7.1.0 | MIT | <https://github.com/pinojs/pino-std-serializers> |
| `postgres-array` | 2.0.0 | MIT | <https://github.com/bendrucker/postgres-array> |
| `postgres-bytea` | 1.0.1 | MIT | <https://github.com/bendrucker/postgres-bytea> |
| `postgres-date` | 1.0.7 | MIT | <https://github.com/bendrucker/postgres-date> |
| `postgres-interval` | 1.2.0 | MIT | <https://github.com/bendrucker/postgres-interval> |
| `process-nextick-args` | 2.0.1 | MIT | <https://github.com/calvinmetcalf/process-nextick-args> |
| `process-warning` | 4.0.1 | MIT | <https://github.com/fastify/process-warning> |
| `process-warning` | 5.1.0 | MIT | <https://github.com/fastify/process-warning> |
| `quick-format-unescaped` | 4.0.4 | MIT | <https://github.com/davidmarkclements/quick-format> |
| `react` | 19.3.0 | MIT | <https://github.com/react/react> |
| `react-dom` | 19.3.0 | MIT | <https://github.com/react/react> |
| `react-remove-scroll` | 2.7.2 | MIT | <https://github.com/theKashey/react-remove-scroll> |
| `react-remove-scroll-bar` | 2.3.8 | MIT | <https://github.com/theKashey/react-remove-scroll-bar> |
| `react-router` | 7.18.4 | MIT | <https://github.com/remix-run/react-router> |
| `react-router-dom` | 7.18.4 | MIT | <https://github.com/remix-run/react-router> |
| `react-style-singleton` | 2.2.3 | MIT | <https://github.com/theKashey/react-style-singleton> |
| `readable-stream` | 2.3.8 | MIT | <https://github.com/nodejs/readable-stream> |
| `real-require` | 1.0.0 | MIT | <https://github.com/pinojs/real-require> |
| `remend` | 1.4.0 | Apache-2.0 | <https://github.com/vercel/streamdown> |
| `require-from-string` | 2.0.2 | MIT | <https://github.com/floatdrop/require-from-string> |
| `require-in-the-middle` | 7.5.2 | MIT | <https://github.com/nodejs/require-in-the-middle> |
| `require-in-the-middle` | 8.0.1 | MIT | <https://github.com/nodejs/require-in-the-middle> |
| `reselect` | 5.3.0 | MIT | <https://github.com/reduxjs/reselect> |
| `resolve` | 1.22.14 | MIT | <https://github.com/browserify/resolve> |
| `ret` | 0.5.0 | MIT | <https://github.com/fent/ret.js> |
| `reusify` | 1.1.0 | MIT | <https://github.com/mcollina/reusify> |
| `rfdc` | 1.4.1 | MIT | <https://github.com/davidmarkclements/rfdc> |
| `safe-buffer` | 5.1.2 | MIT | <https://github.com/feross/safe-buffer> |
| `safe-regex2` | 5.1.1 | MIT | <https://github.com/fastify/safe-regex2> |
| `safe-stable-stringify` | 2.5.0 | MIT | <https://github.com/BridgeAR/safe-stable-stringify> |
| `saxes` | 6.0.0 | ISC | <https://github.com/lddubeau/saxes> |
| `scheduler` | 0.28.0 | MIT | <https://github.com/react/react> |
| `secure-json-parse` | 4.1.0 | BSD-3-Clause | <https://github.com/fastify/secure-json-parse> |
| `semver` | 7.8.5 | ISC | <https://github.com/npm/node-semver> |
| `set-cookie-parser` | 2.7.2 | MIT | <https://github.com/nfriedly/set-cookie-parser> |
| `setimmediate` | 1.0.5 | MIT | <https://github.com/YuzuJS/setImmediate> |
| `shimmer` | 1.2.1 | BSD-2-Clause | <https://github.com/othiym23/shimmer> |
| `sonic-boom` | 4.2.1 | MIT | <https://github.com/pinojs/sonic-boom> |
| `sonner` | 2.0.8 | MIT | <https://github.com/emilkowalski/sonner> |
| `split2` | 4.2.0 | ISC | <https://github.com/mcollina/split2> |
| `standardwebhooks` | 1.1.1 | MIT | <https://github.com/standard-webhooks/standard-webhooks> |
| `string_decoder` | 1.1.1 | MIT | <https://github.com/nodejs/string_decoder> |
| `style-mod` | 4.1.5 | MIT | <https://code.haverbeke.berlin/marijn/style-mod> |
| `styleq` | 0.2.1 | MIT | <https://github.com/necolas/styleq> |
| `supports-preserve-symlinks-flag` | 1.0.0 | MIT | <https://github.com/inspect-js/node-supports-preserve-symlinks-flag> |
| `thread-stream` | 4.2.0 | MIT | <https://github.com/mcollina/thread-stream> |
| `toad-cache` | 3.7.4 | MIT | <https://github.com/kibertoad/toad-cache> |
| `ts-algebra` | 2.0.0 | MIT | <https://github.com/ThomasAribart/ts-algebra> |
| `tslib` | 2.8.1 | 0BSD | <https://github.com/Microsoft/tslib> |
| `undici` | 7.30.0 | MIT | <https://github.com/nodejs/undici> |
| `use-callback-ref` | 1.3.3 | MIT | <https://github.com/theKashey/use-callback-ref/> |
| `use-sidecar` | 1.1.3 | MIT | <https://github.com/theKashey/use-sidecar> |
| `use-sync-external-store` | 1.7.0 | MIT | <https://github.com/react/react> |
| `util-deprecate` | 1.0.2 | MIT | <https://github.com/TooTallNate/util-deprecate> |
| `w3c-keyname` | 2.2.8 | MIT | <https://github.com/marijnh/w3c-keyname> |
| `ws` | 8.22.1 | MIT | <https://github.com/websockets/ws> |
| `xlsx` | 0.20.3 | Apache-2.0 | <https://git.sheetjs.com/SheetJS/sheetjs> |
| `xmlchars` | 2.2.0 | MIT | <https://github.com/lddubeau/xmlchars> |
| `xtend` | 4.0.2 | MIT | <https://github.com/Raynos/xtend> |
| `yaml` | 2.8.2 | ISC | <https://github.com/eemeli/yaml> |
| `zod` | 4.6.5 | MIT | <https://github.com/colinhacks/zod> |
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
