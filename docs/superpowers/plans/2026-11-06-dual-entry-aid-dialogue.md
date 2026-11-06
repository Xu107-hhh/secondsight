> 2026-11-06 最新要求已替代本文手动入口设计：前端仅保留原相机和输入区，提交后由同一次模型提取返回 entry_mode 自动分流，允许对话中切换；shopping_entry 仅兼容旧接口。

# Dual Entry Aid Dialogue Implementation Plan

> **For agentic workers:** 按文件所有权并行实现；先失败用例，后实现，最终独立审阅。

**Goal:** 两个入口共用按品类三个重点驱动的渐进对话，避免重复追问。

**Architecture:** 现有购物状态保留，新增有原话依据的回答记录与独立品类问题模块；后端在原核验后补一个问题，前端显式传递入口与场景。

**Tech Stack:** Python/Pydantic/unittest、原生 JavaScript/Node、Chromium 受控集成。

**Spec:** ../specs/2026-11-06-dual-entry-aid-dialogue-design.md

## Global Constraints

保留现有未提交代码，不提交/推送/部署；无全网搜索或库存承诺；缺信息不猜；保留来源和图片失效约束；医疗用品仅核对适配条件，不输出剂量或操作处方。

## Review Focus

- 仅预算或型号不能当已明确用途；卖家说法不能成为个人回答。
- 简短跟答和一次回答多项都不重复问；不知道/拒答不假装已满足。
- 换候选复用用户条件，换品类不套旧问题；更正不得抹掉其他记录。
- 图片入口、实时转交、重试和新任务一致；普通看物/出行可离开。
- 主回答与语音都有问题，不将问题藏在 next_steps；原证据判断不被追问覆盖。

## Task 1: 品类问题与回答记录

Files: aid_dialogue.py, shopping_service.py, tests/test_aid_dialogue.py.

Interfaces: ShoppingUpdate.clarifications；guide_reply(current, reply, update, text) -> (current, reply)。根代理负责启用标记及 TaskService 调用。

- [ ] RED：覆盖各品类三重点、已有信息跳过、简答、多答、未知/拒答、更正及类别隔离。
- [ ] GREEN：问题配置、原话验证、保存与下一问；普通说明不能填用户答案。
- [ ] 跑模块及原购物回归，记录结果。

## Task 2: 后端共同入口及语音衔接

Files: task_service.py, tests/test_dual_entry_tasks.py, scripts/verify_generic_shopping_live.py, Dockerfile if required.

Interfaces: shopping_entry=needs/product、scene、shopping.guide_reply。

- [ ] RED：需求入口、未知商品图、通用品类逐问、不重复、可听见、旧功能回归。
- [ ] GREEN：入口传递、提取提示与问题调用，保留旧核验，补部署文件打包。
- [ ] 全 Python 回归及可用的真实模型文字检查。

## Task 3: 前端入口

Files: web/app.js, web/index.html, web/task-client.js, styles as necessary, tests/task-client.test.cjs, tests/task-ui.test.cjs, tests/browser-dual-entry-shopping.js.

Interfaces: submit接收scene及shopping_entry；响应shopping.clarifications可以用于摘要，但不强制新卡片结构。

- [ ] RED：请求透传、重试、新任务、图片商品入口及两个入口的浏览器行为。
- [ ] GREEN：两种起点共用对话；不强制图片；实时购物转交；保留普通看物。
- [ ] Node 全套和受控浏览器检查。

## Integration

- [ ] 独立审阅与必要修复。
- [ ] 最终 Python/Node/浏览器验证，记录真实模型与受控测试区别。
- [ ] 写验证记录并更新本计划。

## Execution record

- 用户已明确授权执行，不重复要求方案确认。
- 基线保存在 /tmp/secondsight-dual-entry-baseline-20261106；任务期间按所有权修改，不覆盖其他工作。
