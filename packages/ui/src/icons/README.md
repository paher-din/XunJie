# 图标

从 `@xunjie/ui/icons` 导入 `Icon`、`IconText`、`iconCatalog` 与图标类型。图形、变体和来源以 [catalog.ts](catalog.ts)、[SVG 资源](svg/) 和 [ATTRIBUTION.md](ATTRIBUTION.md) 为准；资产摘要保存在 [provenance.json](provenance.json)。图标随包本地分发。

文件与课程材料统一用 `fileIconName(name, mediaType)` 解析：先看扩展名，再看 MIME，无法识别回退 `file-unknown`。不要再按业务 `kind` 手写文件类型映射。

有相邻文字或按钮名称时使用默认装饰态；独立表达含义的图形传入 `label`。需要新图标时沿用已确认的 Solar Linear 线条、画布和圆角体系，并同步登记来源与摘要。
