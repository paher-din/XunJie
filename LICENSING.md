# 循阶授权范围

本文件说明循阶（XunJie）仓库的整体授权结构、适用范围和例外。许可证全文以根目录 [LICENSE](LICENSE)（Apache-2.0）和 [LICENSES/CC-BY-4.0.txt](LICENSES/CC-BY-4.0.txt)（CC BY 4.0）为准；本文件不修改任何许可证条款。

English summary: original software and technical documentation are Apache-2.0; original non-code teaching resources explicitly marked as such are CC BY 4.0; third-party components keep their own licenses; brand assets are not licensed with the software. See the sections below for the binding scope and exceptions.

## 快速判断

| 内容 | 许可证 | 说明 |
| --- | --- | --- |
| 项目自主研发的软件、Agent Runtime、工作区、SDK、官方工具包代码 | Apache-2.0 | 包括 `apps/`、`packages/`、`tools/`、`scripts/` 和 `components/` 中未另行声明的原创代码；第三方运行时、二进制和素材除外 |
| 项目自主研发的技术文档 | Apache-2.0 | 包括根目录与 `docs/` 下的架构、开发、部署和设计文档；文档中引用的第三方截图、界面和商标不随文档授权 |
| 经权利人明确授权公开的原创非代码教学资源 | CC BY 4.0 | 仅限文件或目录中明确标注为 CC BY 4.0 的内容；当前为 [ALU 课程学习材料](components/alu-experiment/learning.md) |
| 第三方组件、课程包、插件、字体、图标和素材 | 各自许可证 | 不因收录进本仓库而改为 Apache-2.0；见 [第三方声明](THIRD_PARTY_NOTICES.md) |
| 品牌名称、Logo、芽形象及其他品牌资产 | 不随软件许可授权 | 见 [品牌与标识使用规范](TRADEMARKS.md) |
| 学生数据、教学记录、私人课程材料、密钥和本机运行数据 | 不授权、不发布 | 不属于开源范围；不得提交到仓库或发布包 |

## 软件：Apache-2.0

除下方例外清单和文件内另行声明的内容外，本项目自主研发的软件代码、构建脚本、测试、Agent Runtime、工作区、SDK、官方工具包及相关技术文档采用 [Apache License 2.0](LICENSE)。

- SPDX 标识：`Apache-2.0`
- 各 workspace 的 `package.json` 使用同一 SPDX 标识。
- 你可以复制、修改、分发这些内容，但须遵守 Apache-2.0 的署名、许可证与声明保留、变更说明和专利条款。
- Apache-2.0 不授予商标或品牌使用权，见 [TRADEMARKS.md](TRADEMARKS.md)。

## 非代码教学资源：CC BY 4.0

经权利人明确授权公开的原创非代码教学资源采用 [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/)（CC BY 4.0），许可证全文见 [LICENSES/CC-BY-4.0.txt](LICENSES/CC-BY-4.0.txt)。

当前适用内容：

- [components/alu-experiment/learning.md](components/alu-experiment/learning.md)：4 位 ALU 实验的公开学习材料。
- 其他在文件或目录的 `LICENSE` 中明确标注 `CC-BY-4.0` 的原创教学内容。

使用时请保留以下署名，并注明是否修改：

> 循阶（XunJie）项目贡献者，CC BY 4.0，https://github.com/paher-din/XunJie

课程中的 SystemVerilog 骨架、验证支架、组件代码和页面代码属于软件，按 Apache-2.0 授权；不要把它们当作 CC BY 4.0 内容再授权。

## 第三方组件

第三方组件保留其原有许可证和版权声明，本项目不对其重新授权。第三方组件的名称、版本、来源、许可证和合规义务记录在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

需要特别注意的随仓库分发组件：

- [components/alu-icarus-runtime](components/alu-icarus-runtime)：Icarus Verilog 编译/仿真运行时按 GPL-2.0-or-later 分发，随包提供对应源码和上游许可证；同目录的循阶适配层是独立原创代码。
- [components/material-annotation/vendor](components/material-annotation/vendor)：mark.js 8.11.1，MIT。
- [skills](skills)：部分技能来自 Matt Pocock 和 Emil Kowalski 的 MIT 许可技能集；来源和适用文件见 [skills/LICENSE](skills/LICENSE)。
- [.agents/skills/shadcn](.agents/skills/shadcn)：MIT，附上游来源和许可证。
- [packages/ui](packages/ui)：字体、图标和 UI 组件的第三方来源见 [packages/ui/THIRD_PARTY_NOTICES.md](packages/ui/THIRD_PARTY_NOTICES.md) 与 [图标来源](packages/ui/src/icons/ATTRIBUTION.md)。

第三方课程包、插件和资源由其权利人自行选择许可证；收录或链接不代表本项目对其授权状态作出判断。

## 品牌资产

循阶、XunJie、循阶 Logo、芽（Sprout）形象、应用图标及其他品牌资产不随 Apache-2.0 或 CC BY 4.0 授权。允许事实性引用、项目来源说明和不暗示官方背书的合理使用；不得冒充官方项目、官方产品或官方合作伙伴。完整边界见 [TRADEMARKS.md](TRADEMARKS.md)。

## 不纳入开源范围的数据

以下内容不属于开源授权范围，也不应出现在仓库、构建产物或发布包中：

- 学生数据、学习记录、提交内容和教学评价；
- 教师和学校的私人课程材料、名册及未公开的课程发布内容；
- API Key、令牌、证书、私钥、`.env` 文件及本机数据库；
- 本机模型权重、OCR 组件运行时和其他按单独条款分发的二进制介质。

仓库中的示例、夹具和测试数据应为合成或已获授权的内容。发现真实数据或密钥时应按仓库安全流程移除，而不是依赖许可证解决。

## 商业模块

当前仓库没有独立商业模块。未来如新增独立商业模块，将在独立目录或独立包中单独授权，并在该目录明确标注；本仓库现有的 Apache-2.0 授权不因未来商业模块的加入而改变。

## 贡献

除非贡献者在提交时明确另行声明，提交到本仓库的贡献按以下方式授权：

- 代码、脚本和技术文档：Apache-2.0；
- 明确标注为非代码教学资源的原创内容：CC BY 4.0。

贡献者应确保自己有权提交相关内容，并披露第三方来源、许可证和必要的归属声明。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 例外与未决事项

以下内容不适用本文件前面的通用授权，或仍需权利人确认：

| 路径或事项 | 当前状态 | 处理 |
| --- | --- | --- |
| `components/alu-icarus-runtime/` 中的 Icarus 二进制、编译产物和上游源码 | GPL-2.0-or-later，已确认 | 按 GPL-2.0-or-later 分发；保留 `COPYING.icarus`、`notices/` 和 `source/`；不改为 Apache-2.0 |
| `components/alu-icarus-runtime/` 中的 `index.mjs`、`worker.mjs`、`identity.mjs` 等适配层 | 循阶原创，Apache-2.0 | 与上游 GPL 组件保持独立文件边界；见该目录 `LICENSE-SCOPE.md` |
| `apps/web/src/course-tools/alu/nexys4-ddr.webp` | 授权未确认 | 图片含 Digilent 版权标识；在确认许可或替换为原创图前，不视为已获开源授权 |
| `skills/loading-ux/` | 授权未确认 | 内容注明来自 Vibe Design Tips（@kubai087），仓库中没有相应许可证；在确认前不纳入 Apache-2.0 授权 |
| `.agents/skills/impeccable/` | 授权未确认 | 目录中没有许可证或来源声明；在确认前不纳入 Apache-2.0 授权，也不随发布包分发 |
| `skills/` 中来自 Matt Pocock 技能集的技能 | MIT，已确认 | 适用 `skills/LICENSE-mattpocock-skills.txt`；具体范围见该文件 |
| `skills/fix-layout-shift/` | MIT，已确认 | 适用该目录 `LICENSE-emilkowalski-skills.txt` |
| `.agents/skills/phoenix-*` | Apache-2.0，已确认 | 技能 frontmatter 声明 Apache-2.0，作者 `oss@arize.com` |
| `docs/` 中的第三方产品截图 | 授权未确认 | 仅作为内部研究记录；对外发布文档前应替换或取得许可 |
| 品牌 Logo 中的“循阶”字形轮廓 | 来源已记录、授权未确认 | `packages/ui/src/assets/brand/xunjie-logo/master.json` 记录字形轮廓取自本机 PingFang SC Semibold；字体文件未分发。对外使用前应确认字体许可或改用自制字形 |
| 历史贡献者的授权记录 | 未在仓库中找到 | 对外发布前由权利人确认历史贡献者同意 Apache-2.0/CC BY 4.0 授权，或取得书面同意 |
| `skills/pr/` 的 Summary 段落 | 来源已记录、材料缺口 | 内容来自 Dex Horthy 的 `show-me`（`humanlayer/humanlayer`，Apache-2.0），当前只有 `CREDITS.md` 署名；补充许可证全文后再视为完整合规 |
| 部分 npm 生产包缺少独立许可证文本 | 材料缺口 | 21 个包只在 `package.json` 声明许可证；发布前补取全文或替换依赖，详见第三方声明第 10 项 |

未解决的事项不影响其余已确认部分按本文件授权，但在对外发布、打包或再分发前必须逐项处理。详细证据见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md#未确认与阻塞项)。

## 版本适用性

本授权说明适用于当前仓库内容及此后按本说明发布的版本。此前已分发的产物不因本次新增许可证而自动获得 Apache-2.0 或 CC BY 4.0 授权；如需重新发布，应按当前版本重新打包并附带本文件、`LICENSE`、`NOTICE` 和第三方声明。
