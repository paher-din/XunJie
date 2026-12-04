# 授权范围

本目录同时包含循阶适配层和上游 Icarus Verilog 运行时，不能用一个许可证概括全部文件。

## 上游 Icarus Verilog

- 文件：`ivl.js`、`ivl.wasm`、`ivlpp.js`、`ivlpp.wasm`、`vvp.js`、`vvp.wasm`、`versions/0.3.0/` 中的对应文件，以及 `source/iverilog.tar.gz` 中的源码。
- 许可证：GPL-2.0-or-later。
- 版权：Copyright (c) 1998-2026 Stephen Williams 及上游贡献者；以源码中的版权声明为准。
- 许可证全文：`COPYING.icarus`。
- 随包材料：`notices/`（Emscripten、compiler-rt、libc++、libc++abi、musl）、`source/`（固定 commit 的源码、移植脚本、构建说明和工具链锁）。
- 修改：`source/port.py` 记录 WASM 移植修改；`source/README.md` 说明从自带源码重建的步骤。

分发这些文件时必须保留 `COPYING.icarus`、`notices/` 和对应源码，不得删除上游版权声明，不得把上游代码或编译产物改为 Apache-2.0。

## 循阶适配层

- 文件：`index.mjs`、`worker.mjs`、`identity.mjs`、`index.d.mts` 及 `versions/0.3.0/` 中的同名适配文件。
- 许可证：Apache-2.0，见根目录 [LICENSE](../../LICENSE)。
- 边界：适配层通过 Worker 消息和固定资源与 Icarus WASM 交互，不把上游源码并入 Apache-2.0 文件。

## 组合作品

本目录按独立组件分发，未把 Apache-2.0 代码与 GPL-2.0-or-later 代码合并为单一作品。具体分发方式是否构成组合作品，需要由权利人/法务结合链接、打包和分发边界确认；确认前不要假设 Apache-2.0 可以覆盖整个目录。

详细义务和发布检查见根目录 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md#icarus-verilog-webassembly-运行时)。
