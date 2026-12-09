# 产品机制与能力说明（`docs/product`）

本目录收录面向产品、教研与研发协作者的**概念速览与机制说明文档**，帮助新加入或跨模块协作的成员快速看清核心对象边界、运行机制与关键源码入口；深度架构决策与工程实施细节仍归档于 [docs/adr](../adr) 与 [student-agent-implementation](../student-agent-implementation/README.md)。

## 文档导航

| 主题 | 文档 | 说明 |
| --- | --- | --- |
| **Agent 插件体系** | [插件体系与运行机制](插件/plugin.md) | 讲清「插件是什么、与课程组件/教学产物有何区别、清单契约、安装校验、按消息锁版本、`plugin_skill_read` 强制先读门禁与观测 Hook」 |
| **课程组件设计插件** | [课程组件设计插件（teacher-component-design v6.2.0）](插件/teacher-component-design.md) | 拆解 `teacher-component-design` 的定位、v1–v6.2.0 演进、一键安装/升级机制、五阶段创作工作流、`formatVersion: 4` 契约、双层沙箱视觉工艺与真机发布门禁 |

## 相关上位资料

- 产品定位与核心原则：[PRODUCT.md](../../PRODUCT.md)
- 领域术语与设计规范：[CONTEXT.md](../../CONTEXT.md) · [GLOSSARY.md](../../GLOSSARY.md) · [DESIGN.md](../../DESIGN.md)
- 课程组件设计器实施规范：[WP10：课程组件设计流程规范与设计器整合实施方案](../student-agent-implementation/specs/wp10-course-component-design.md)
- 项目总文档入口：[docs/README.md](../README.md)
