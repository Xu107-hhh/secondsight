# 看见文档索引

项目总览、安装与运行见[仓库首页](../README.md)，各版本变化见 [CHANGELOG](../CHANGELOG.md)。先查看 [rc.24 发布验证与历史记录](v3.3-verification.md)，其余过程记录按候选版本和历史阶段列出。

## 当前有效（V3.3 决赛）

| 文档 | 用途 |
| --- | --- |
| [V3.3 决赛交付计划](v3.3-plan.md) | 交付目标、阶段门槛与已核实基线 |
| [团队协作指南](团队协作指南.md) | 分支与 PR 流程、四人责任 |
| [V3.3 接口约定](v3.3-api.md) | 出行准备与历史行程的前后端接口 |
| [V3.3 来源迁移与有限覆盖](v3.3-sources.md) | `data/sources.json` 的整理结果与覆盖边界 |
| [V3.3 验证与阶段发布记录](v3.3-verification.md) | 源码、真实模型、浏览器模拟、真机分开记录 |
| [需求证据与产品边界](research-evidence.md) | 调研依据与引用边界（2026-11-05 核对） |
| [主产品边界](product-scope.md) | 辅具信息解读与出行查询的范围（V2 起沿用） |
| [V3 赛前交接](v3-prep.md) | 指定 Intel 电脑的安装与本机读字验收步骤 |
| [v1 隔离、检查与回退](v1-rollback.md) | worktree 隔离与回退方法 |

验收材料：[三任务验证包](validation-pack/README.md)（素材随仓库提供）、[人工评分依据](validation-pack/expected.md)（**不要上传给被测模型**）、[V3.3 20 题验收模板](validation-pack/v33-acceptance.md)（已公开给开发者，不是留出集）。

## V3.3 各候选过程记录

| 候选 | 记录 |
| --- | --- |
| rc.5 | [出行准备简化](v3.3-accessible-travel.md)、[手机体验修复](v3.3-mobile-repair.md) |
| rc.6 | [手机连续交互修复](v3.3-mobile-flow.md)、[分类出行与双端演示](v3.3-travel-modes.md) |
| rc.7 | [对话流验收](v3.3-conversation.md)、[实体 iPhone 测试与语音连接修复](v3.3-phone-test.md) |
| rc.8 | [语音与实时互动验收](v3.3-fluid-voice.md)、[出行依据展示与双端适配](v3.3-source-display.md)、[出行专项交接包](travel-handoff/README.md) |
| rc.9 | [公共能力整合与辅具接入](v3.3-shared-foundation.md) |
| rc.10 | [米白界面与手机自动取景](v3.3-look-camera.md) |
| rc.11 | [底栏与更多菜单精简](v3.3-compact-menu.md) |
| rc.12 | [网页相机视野与清晰度](v3.3-camera-field.md)（含 rc.17 真机取景验收） |
| rc.13–14 | [rc.13 云端发布与实时初始化兼容](v3.3-release-rc13.md)、[rc.14 魔搭发布记录](v3.3-release-rc14.md) |
| rc.15–16 | [实时认物与连接验收](v3.3-realtime-object.md) |
| rc.17 | [手机镜头选择与真机取景](v3.3-camera-field.md) |
| rc.18–21 | [三场景整合、播报限流、响度与分段衔接的发布记录](v3.3-verification.md)、[CHANGELOG](../CHANGELOG.md) |
| rc.22–24 | [选辅具整合与统一对话验证](v3.3-verification.md)、[CHANGELOG](../CHANGELOG.md) |

## superpowers 工作流记录

辅具选购（随 rc.18 并入）及手机语音改造的设计、实施计划与验证：

- 设计：[通用视障辅具选购流程](superpowers/specs/2026-11-06-generic-aid-shopping-design.md)、[双入口与品类重点渐进追问](superpowers/specs/2026-11-06-dual-entry-aid-dialogue-design.md)
- 验证：[通用辅具选购](superpowers/2026-11-06-generic-aid-shopping-verification.md)、[选购流程收敛](superpowers/2026-11-06-shopping-convergence-verification.md)、[双入口与简短反馈](superpowers/2026-11-06-dual-entry-verification.md)
- 实施计划：[plans/](superpowers/plans/)（11/5 手机对话与流式语音，11/6 公共基础整合与辅具选购）

## 历史版本（仅供追溯）

- **V3.3 rc.3**：[决赛物料历史草稿](finals-materials.md)（2026-11-05 编写，记录当时的介绍、演示、技术与答辩文案）。
- **V3.2**：[决赛交接](v3.2-finals.md)、[rc.3 验证与发布记录](v3.2-verification.md)、[电脑端连续对话改造](v3.2-desktop-chat-plan.md)、[输入栏与电脑端改进](v3.2-input-desktop-plan.md)、[决赛任务看板（历史草案）](决赛任务看板.md)；原始证据在 [verification/2026-11-04-v32/](verification/2026-11-04-v32/)。
- **V3.1 / V3**：[V3.1 手机候选版交接](v3.1-mobile.md)、[V3.1 本地轻版](v3.1-local-lite.md)、[V3 Mobile 决赛交接](v3-mobile.md)。
- **V2**：[执行方案](v2-plan.md)、[实施约定](v2-implementation-contract.md)、[简化修复计划](v2-repair-plan.md)、[官方证据目录](v2-sources.md)、[团队任务与验收](v2-team-board.md)、[修复验证记录](v2-verification.md)、[修复审查记录](verification/2026-11-02/review.md)。
- **初赛（2026-10）**：[作品介绍](作品介绍.md)与 [AI 实践说明](AI实践说明.md)（初赛提交表单版，描述 v1 的找物／读物／买对／出行）、[演示视频脚本](演示视频-脚本.md)、[20 场景评测结果](评测结果-2026-10-20.md)（其中“95%”不代表当前版本）、[产品审计](11-产品审计-差异性创造性与漏洞.md)、[实用性深度调研](12-实用性深度调研-正反取证.md)、[语音闭环实测](13-语音闭环三轮实测与产品赛道深挖.md)。
