---
name: xunjie-plugin-creator
description: 创建、校验或修订循阶 Agent 的本地插件目录。用于组合包内 Skill、登记的宿主工具和观测 Hook，并在循阶设置中试用。
---

# 创建循阶插件

1. 确认插件用途、适用 Agent 与目标目录。用小写连字符命名，选定一个固定版本。保留现有目录里的工作，更新同一个插件的内容时提高版本号。
2. 在插件根目录创建 `plugin.json`。从下方示例移除用不到的贡献。至少保留一项 Skill、工具声明或观测 Hook。
3. 每个声明的 Skill 放在 `skills/<name>/SKILL.md`。使用 YAML frontmatter 写 `name` 和 `description`，名称与目录名相同。示例和参考资料放在该 Skill 的 `references/` 中。写清何时用、需要什么输入、执行步骤和结果。参考文件使用包内相对路径。
4. 在循阶源码的 `packages/product-runtime/src/agent-plugins.ts` 核对可声明的工具键和处理器。工具必须已经获准用于目标场景。Hook 的工具需要出现在清单的 `tools` 中。首版事件是 `PreToolUse` 和 `PostToolUse`，处理器是 `record-tool-outcome`。
5. 进入「设置 → Agent 个性化 → 插件」，选择插件目录。安装预览使用实际宿主校验。遇到错误先修正目录和声明，再确认安装。在适用对话中打开「+」菜单或输入 `/`，从「插件」栏选用并发送。下一条不选用，核对不会触发该插件的 Hook。

```json
{
  "schemaVersion": 1,
  "id": "lesson-observation",
  "version": "1.0.0",
  "name": "备课观察",
  "description": "记录教师备课提案工具的运行状态。",
  "scenarios": ["teacher-assistant"],
  "tools": ["create_design_proposal"],
  "hooks": [
    {
      "event": "PostToolUse",
      "tool": "create_design_proposal",
      "handlerId": "record-tool-outcome"
    }
  ]
}
```

场景可选 `student-assistant`、`workspace-assistant`、`teacher-assistant`、`teacher-home-assistant`。包支持 UTF-8 文本，最多 96 个文件、512 KiB。坚持最小范围，工具输入和结果中的正文留在业务服务。目录只使用循阶清单定义与受控资料。安装并启用后，匹配场景的 Agent 可按需发现，也可逐消息显式选用。

一条消息的新执行或显式继续会使用该插件当前安装并启用的版本。执行期间固定该版本。重复提交已受理的同一请求只返回原回执。

若要给三个场景制作最小试用包，可只声明 `read_plugin_info`，请 Agent 查看本条选用的插件。它返回已固定的插件名称和版本，可用于核对运行时装配。
