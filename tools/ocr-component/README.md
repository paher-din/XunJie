# 学生端离线 OCR 组件

Windows x64 组件随包携带 CPython、RapidOCR、ONNX Runtime CPU、检测和识别模型、行方向模型以及运行所需的 Visual C++ 库。PP-OCRv6 small 识别模型内嵌字符字典。固定版本与 SHA-256 见 [输入清单](win-x64.lock.json)。

## 构建与验收

在 Windows x64 构建机上使用 64 位 CPython 3.13 和 pip。将 `$crt` 指向与输入清单匹配的 Visual Studio 2022 x64 `Microsoft.VC143.CRT` 可分发目录。构建器逐项验证摘要，并将两个可分发库放在组件自己的解释器旁边。打包输入只从固定地址获取。许可正文和模型归属随包保留，入口为 `THIRD-PARTY-NOTICES.txt`。

```powershell
Set-Location tools/ocr-component
$cache = Join-Path $env:TEMP 'xunjie-ocr-inputs'
$out = Join-Path (Get-Location) '../../.verification/ocr-release-0.1.0'
$crt = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\2022\BuildTools\VC\Redist\MSVC\14.44.35112\x64\Microsoft.VC143.CRT"
py -3.13 build.py --cache $cache --fetch-only
py -3.13 build.py --cache $cache --offline --vc-redist $crt --out $out
py -3.13 verify.py "$out/xunjie-ocr-win32-x64-0.1.0.json"
```

输出目录须为新路径。构建器先运行固定样图自检，再一起交付 ZIP 和对应清单。清单记录压缩包长度、解压文件总字节数、SHA-256 和安装所需空间估算。正式分发时由宿主的可信版本清单绑定下载地址与摘要。

验收脚本重新解压 ZIP，使用空用户目录和仅含系统目录的 PATH，从包内启动子进程。它核对样图、空白页、坏请求、缺失与超限页，以及出错后继续处理和再次识别的结果。输出包含一次新进程从启动到首个页结果的耗时、同进程重复识别耗时和峰值工作集。实际 CPU 型号、系统文件缓存和机器负载会影响测量。

## 首次进入学生项目

Windows x64 本机宿主在确认学生与活动后后台准备组件。设置 → 模型 → 扫描资料文字识别可查看进度、重试，或导入与本版摘要一致的 ZIP。安装目录为当前 Windows 用户的 `%LOCALAPPDATA%\XunJie\components\ocr`，同一用户的不同窗口和项目共享安装。安装成功后断网重开可以继续使用。

Windows x64 客户端默认从项目的 GitHub Releases 下载匹配版本的组件。学校镜像可通过 `XUNJIE_OCR_RELEASE_URL` 指定提供相同 ZIP 的固定 HTTPS 地址。打包器用学生端下载器校验文件长度和 SHA-256，并把交付地址与摘要写入 `distribution.json`。构建纯离线包时可将该变量显式设为空字符串，此时清单记录 `offline-import`。开发时可用回环地址验证下载和断点续传。[下载 Windows x64 OCR 组件 0.1.0](https://github.com/paher-din/XunJie/releases/download/ocr-v0.1.0-win32-x64/xunjie-ocr-win32-x64-0.1.0.zip)

### 组件回退

使用固定到上一版组件摘要的客户端重新打开学生项目。设备保留着已验证的旧组件时，安装器可离线切回；也可在模型设置导入对应旧版的 ZIP。升级或回退正在重建索引时，学生仍可搜索最近一次完整发布的识别结果。目标版本完成整份文件后，搜索才切换到该版本。两种情况下都按当前原件权限返回结果。

## 宿主调用

以解压目录为工作目录，从 `component.json` 读取程序与参数。附加 `--self-test` 会识别随包的中英数字样图，核对 CPU 后端和字典摘要，成功以 0 退出。

正常运行使用 UTF-8 JSON Lines。宿主按页写入本机临时 PNG 的绝对路径，以 `id` 对应响应。坐标是该输入页图的像素坐标，每行文字带置信度和四点边框。页图最多 4,194,304 像素、16 MiB。空白页返回空数组。单页输入错误有稳定的错误码，后续页可继续处理。

```json
{"protocolVersion":1,"id":"page-7","image":"C:\\Temp\\project-ocr\\page-7.png"}
```

同一进程顺序处理一个批次并复用模型。宿主结束批次时关闭标准输入，进程退出后由宿主清理临时页图。模型无法工作时进程报告 `engine-error` 并以非零状态退出。识别过程使用随包资源，标准输出专用于协议。
