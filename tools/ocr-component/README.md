# 学生端离线 OCR 组件

Windows x64 组件随包携带 CPython、RapidOCR、ONNX Runtime CPU、检测和识别模型、行方向模型以及运行所需的 Visual C++ 库。PP-OCRv6 small 识别模型内嵌字符字典。固定版本与 SHA-256 见 [输入清单](win-x64.lock.json)。

## 构建与验收

使用 Windows x64 和 Python 3.11 或以上构建。构建器从固定发行文件读取所需条目，核对输入和模型的 SHA-256。组件启动和识别使用随包的 Python 3.13。PNG 页图处理所需的依赖均包含在内，构建时会剔除 FFmpeg 视频读写库、Pillow 的 AVIF 解码扩展和 NumPy 的测试目录。许可和来源随包保留。

```powershell
Set-Location tools/ocr-component
$cache = Join-Path $env:TEMP 'xunjie-ocr-inputs'
$out = Join-Path (Get-Location) '../../.verification/ocr-0.1.1-win32-x64'
py -3.13 build.py --cache $cache --fetch-only
py -3.13 build.py --cache $cache --offline --out $out
py -3.13 verify.py "$out/xunjie-ocr-win32-x64-0.1.1.json"
```

输出目录须为新路径。构建器在临时目录运行离线自检，生成可导入的 ZIP 和包含其 SHA-256、长度、解压大小及所需空间的清单。维护者更新版本时，在第二条构建命令加 `--write-recipe ../../packages/product-runtime/src/ocr-component/win-x64-recipe.json` 同步生成学生端使用的组装清单。

验收脚本重新解压 ZIP，使用空用户目录和仅含系统目录的 PATH，从包内启动子进程。它核对样图、空白页、坏请求、缺失与超限页，以及出错后继续处理和再次识别的结果。输出包含一次新进程从启动到首个页结果的耗时、同进程重复识别耗时和峰值工作集。实际 CPU 型号、系统文件缓存和机器负载会影响测量。

## 首次进入学生项目

产品按目标平台打包。只有 Windows x64 学生端包含下载器、组装清单和 OCR 设置入口。macOS 学生端可以照常读取 PDF 自带的文字层。

Windows x64 本机宿主在确认学生与活动后后台准备组件。设置 → 模型 → 扫描资料文字识别可查看进度、重试，或导入与本版摘要一致的 ZIP。安装目录为当前 Windows 用户的 `%LOCALAPPDATA%\XunJie\components\ocr`，同一用户的不同窗口和项目共享安装。安装成功后断网重开可以继续使用。

Windows x64 客户端默认按内置清单从上游发行文件获取需要的字节段，在本机拼成与离线 ZIP 完全相同的文件。Python 和 PyPI 发行文件优先走华为云开源镜像，Python 备用源为 npmmirror，PyPI 备用源为阿里云。Visual C++ 库来自微软的固定版本 VSIX。三个 ONNX 模型直接取自固定的 RapidOCR wheel。主程序只携带组装清单，其中包含 ZIP 头、循阶脚本和自检样图。每一段与最终 ZIP 都校验 SHA-256，失败时尝试备用源，中断后从最近一个完整段继续。组件通过本机识别自检后才激活。

学校可用 `XUNJIE_OCR_RELEASE_URL` 指向字节相同的精简 ZIP，也可设为空字符串以仅导入离线包。打包器会按选定的联网方式实际生成或下载 ZIP 并核对摘要，在 `distribution.json` 中记录 `verified-assembly`、`verified-download` 或 `offline-import`。

### 组件回退

使用固定到上一版组件摘要的客户端重新打开学生项目。设备保留着已验证的旧组件时，安装器可离线切回；也可在模型设置导入对应旧版的 ZIP。升级或回退正在重建索引时，学生仍可搜索最近一次完整发布的识别结果。目标版本完成整份文件后，搜索才切换到该版本。两种情况下都按当前原件权限返回结果。

## 宿主调用

以解压目录为工作目录，从 `component.json` 读取程序与参数。附加 `--self-test` 会识别随包的中英数字样图，核对 CPU 后端和字典摘要，成功以 0 退出。

正常运行使用 UTF-8 JSON Lines。宿主按页写入本机临时 PNG 的绝对路径，以 `id` 对应响应。坐标是该输入页图的像素坐标，每行文字带置信度和四点边框。页图最多 4,194,304 像素、16 MiB。空白页返回空数组。单页输入错误有稳定的错误码，后续页可继续处理。

```json
{"protocolVersion":1,"id":"page-7","image":"C:\\Temp\\project-ocr\\page-7.png"}
```

同一进程顺序处理一个批次并复用模型。宿主结束批次时关闭标准输入，进程退出后由宿主清理临时页图。模型无法工作时进程报告 `engine-error` 并以非零状态退出。识别过程使用随包资源，标准输出专用于协议。
