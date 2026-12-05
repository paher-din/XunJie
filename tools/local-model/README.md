# 循阶本地模型安装与联调

学生在 Windows x64 完整版循阶中进入**设置与帮助 → 模型 → 本地模型 → 配置本地模型**。默认使用个人工作区的安装目录。要换盘，点击**更改位置**，选择本机磁盘和文件夹，也可以直接输入新文件夹的完整路径。点击**使用此位置**后，页面按所选磁盘重新显示可用空间和安装预留。点击**下载并配置**才会创建模型目录、开始传输。下载中的文件、解包后的权重和推理运行环境都存到该位置，个人工作区保存位置和安装进度。

本机有配套介质时直接从介质读取，带有发布方 HTTPS 地址的清单也支持续传。页面显示实际字节和校验、解包、加载状态。下载期间可暂停或取消，已暂停的任务在重启后从原位置继续。要给未完成的下载换盘，可先取消再更改位置。看到「正在运行」和「个人空间已选用」后，即可进入原有活动、打开对话并提问。

## 制作机房安装介质

发布工程在已验证的 Windows x64 构建机运行以下 PowerShell 命令。学生电脑只需要循阶产品包、支持的硬件和可用磁盘。此次介质提供 4B 的 CUDA BF16 和 CPU GGUF Q4_K_M 两个配置。由硬件探测选其中一个。CUDA 试点配置为 RTX 5070 Ti Laptop，CPU 配置要求至少 15 GiB 系统内存。

准备 WePM 的固定 SDK、完整权重和已验收的 Python 3.13 轮子环境。构建脚本核对 PyTorch 2.10.0、Transformers 5.3.0 和 CPython 嵌入包 SHA-256。CUDA 环境使用 cu128。GGUF 环境使用 CPU 轮子、固定版本 llama.cpp 的五个原生 DLL 和对应 MIT 许可证。嵌入包取自 [Python 3.13.12 Windows x64](https://www.python.org/ftp/python/3.13.12/python-3.13.12-embed-amd64.zip)。

```powershell
# $embed 是上述 CPython zip，$cuda、$cpu 分别指向对应的已验证模型环境，$media 是交付目录。
python tools/local-model/build-pack.py --backend cuda --embed $embed --site "$cuda/.venv/Lib/site-packages" --sdk "$cuda/runtime/inference" --weights "$cuda/weights" --out $media
python tools/local-model/build-pack.py --backend gguf --embed $embed --site "$cpu/.venv/Lib/site-packages" --sdk "$cpu/WePocketModel/inference" --weights "$cpu/models/WePocketModel1.0-4B-GGUF-q4" --native "$cpu/runtime/bin" --native-license $llamaLicense --out $media
node scripts/package-product.mjs --platform win32-x64 --profile full --local-models $media --out dist/product-win32-x64-wepm-4b
```

以上两个模型构建依次写入同一个 `catalog.json`。若在不同机器构建，将各自清单中的一条记录合并到 `version: 1` 的 `profiles` 数组，并将两份以完整 SHA-256 命名的 zip 放在清单旁。产品打包时再次校验大小和摘要。可分发完整产品目录，从 `xunjie.cmd` 启动。安装到个人环境时，宿主先校验 SHA-256，再解包和启动回环服务，验证模型就绪后登记并选用。首次安装期间手动选用其他模型时保留该选择，可稍后点击「使用此模型」。

制作供学生在线下载模型的 Windows 桌面安装器时，先将上述离线介质转换为桌面发布清单。转换器核对原包及腾讯魔搭固定版本的权重摘要。若仅随安装器打包清单 `catalog.json` 并由国内 HTTPS 源（如魔搭公开仓库）按需托管 GGUF / CUDA 运行库压缩包，可追加 `--runtime-url-base`；对已转换好的 `.local-models/distribution/catalog.json` 可直接用 `--catalog` 生成仅含在线链接的清单。学生点击「下载并配置」后，本地模型运行库与权重同样按文件独立续传并校验 SHA-256：CPU 版从魔搭下载运行库、Q4_K_M 与多模态权重，CUDA 版从魔搭下载运行库与 BF16 权重，并从南京大学镜像下载固定的 PyTorch cu128 轮子。

```powershell
# 生成本地打包介质后直接附加魔搭运行库地址，或复用已有 distribution/catalog.json
python tools/local-model/prepare-downloads.py --media $media --out .local-models/distribution --runtime-url-base https://modelscope.cn/models/<owner>/<repo>/resolve/<rev>
python tools/local-model/prepare-downloads.py --catalog .local-models/distribution/catalog.json --out .local-models/online --runtime-url-base https://modelscope.cn/models/<owner>/<repo>/resolve/<rev>
npm run package:desktop -- --platform win32-x64 --local-models .local-models/online
```

发布前可在装有桌面 Chrome 的样机运行下列命令。验收器在独立的空白个人环境中点击设置，从实际制品传输到活动回答，检查取消、暂停、应用重启、续传、自动选用和会话恢复。模型制品需要的峰值安装盘空间约为 CUDA 26.26 GB、CPU 8.07 GB，完整离线介质本身另占空间。

```powershell
node tools/local-model/verify-install.mjs --resources dist/product-win32-x64-wepm-4b/resources.json --app dist/product-win32-x64-wepm-4b/app/product-runtime.js --out .verification/local-model-onboarding/result.json
```

追加 `--custom-location` 可验收换盘。验收器在系统临时目录创建工作区，在 `--out` 同盘创建临时模型目录，从 Chrome 选中该目录，核对暂停文件、权重、推理环境及取消时保留的用户文件。将输出放在与系统临时目录不同的磁盘即可验证跨盘安装。

## 已有推理环境的手动联调

使用模型环境中的 Python 运行 `wepm_server.py`，指定 `--model wepocketmodel-2b` 或 `--model wepocketmodel-4b`、`--backend cuda` 或 `--backend gguf`、`--weights`、`--sdk`、`--port`。GGUF 还需用 `--dll` 指向已有的 `wepm_gguf.dll`。进程使用 `XJ_ON_DEVICE_MODEL_TOKEN` 中的随机本机凭据，`ready` 事件表示权重已加载。服务监听 `127.0.0.1`。

在循阶现有模型设置中添加 Chat Completions 连接，Base URL 填 `http://127.0.0.1:<port>/v1/xunjie`，模型 ID 和凭据与桥接进程一致。连接选中后，工作区可以进行文本流式问答。RTX 4B 使用 4,096 上下文窗口，其他三组初测使用 8,192，输出上限为 384 token。

循阶本机运行时设置相同的 `XJ_ON_DEVICE_MODEL_PORT` 和 `XJ_ON_DEVICE_MODEL_TOKEN` 后，个人空间可调用 `/api/learning/models/on-device/status`、`decide` 和 `embed`。这些接口要求本机命名空间和当前个人身份。分流返回两项概率，嵌入返回 1,024 维归一化向量，调用方决定后续动作。

个人工作区同时有可用的本机 WePM 和已授权的云端连接时，Agent 在每轮首次生成前分类并固定本轮连接。默认选用云端时，该连接处理派云的提问。默认选用本机时，Agent 使用唯一满足本轮能力要求的云端连接。候选不明确或分类服务暂不可用时沿用默认选择。

## 实测

先用仓库要求的 Node 依次运行 `node scripts/build.mjs product-runtime` 和 `node scripts/build.mjs web:runtime`。用 `node tools/local-model/verify.mjs` 运行验收，参数如下。

| 参数 | 用途 |
| --- | --- |
| `--python`、`--model`、`--backend`、`--weights`、`--sdk`、`--dll` | 已安装的模型环境和后端。与服务参数含义相同。 |
| `--resources`、`--web` | 已有产品运行资源目录和当前正式页面构建目录。 |
| `--out` | 逐次数据的 JSON 文件路径。 |
| `--app` | 跨机验收时可指定同一份源码构建的产品运行时入口。 |
| `--cold-only` | 单独复测 Chrome 在模型加载期间发送的首问及连接状态。 |
| `--workspace-routing` | 在独立个人空间分别选用真实本地模型和回环模拟的云端连接，每种默认选择在同一 Chrome 工作区会话连续发一道回执查读题和一道 FIFO 推演题。要求每轮只调用一次 `decide`、只向预期模型生成一次，回复可见，默认模型及选择版本保持原值。`workspaceRouting.turns` 记录逐轮结果，`direct` 记录随后对同题单独分类的结果。 |

验收器为每组创建独立环境，使用桌面 Chrome 打开循阶工作区，在需要时通过 Agent 会话 API 运行合成画像请求。记录服务启动、模型首 token、首个可见正文、总耗时、实测 token 数、停止原因和内存。分流复用原 V2 题目及 0.30 阈值，嵌入复用同活动候选及标注。画像先检查完整 JSON 和来源，再核对协助与待复验信息。正式画像写回和工作区自动检索需要业务接线后另测。
