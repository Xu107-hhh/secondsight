# Generic Aid Shopping Implementation Plan

> **For agentic workers:** Execute by file ownership in parallel; each component uses test-first checks, followed by integration and a fresh review.

**Goal:** 打通通用视障辅具购买决策支持，同时保留盲杖及助视器既有核验。

**Architecture:** 共享需求与候选状态，按候选品类组织核对项目；未知品类允许继续。前端 scene 传递购买上下文，后端保留原助视器核验并衔接购物记录。

**Tech Stack:** Python/Pydantic/unittest，原生 JavaScript/Node test，现有浏览器测试。

**Spec:** ../specs/2026-11-06-generic-aid-shopping-design.md

## Global Constraints

不猜商品属性、不替换已有改动、不自动下单、不提交/推送/部署。既有无 scene 请求保持兼容。最多比较两件，与商品目录容量独立。

## Review Focus

- 无候选需求不得虚构商品；空候选可正常更正、停止。
- 未知品类和跨品类切换不继承旧商品参数、体验或报价。
- 卖家信息和图片撤回后，相关判断同步失效。
- Snow 所选配置和实机开通不被厂家系列能力覆盖。
- 购物场景中的出行词与真正出行/看物切换可区分。

## Task 1: 通用购物状态与回答

Files: shopping_service.py, optional aid_profiles.py, tests/test_shopping_generic.py, tests/test_shopping_service.py, tests/test_aid_products.py.

Interfaces: 保持 normalize_update / validate_update / apply_update / choose_next_action / render_reply；新增 candidate_present 可选 bool；每个候选包含 category。category 为 cane/magnifier/audio_player/braille_display/wearable/other_aid/unknown/other。新增 infer_category(text) -> str。is_shopping_turn(text, shopping, scene=None) -> bool 兼容旧调用。

- [x] 先验证无候选、其他品类全流程、两候选隔离/替换、库扩容及未知属性的失败用例。
- [x] 实现通用状态和材料/体验结构，复用盲杖策略，补通用需求驱动回答。
- [x] 执行模块/目录测试与既有选购测试，记录实际输出。

## Task 2: 后端路由与助视器衔接

Files: task_service.py, tests/test_generic_shopping_tasks.py.

Interfaces: TaskTurnRequest.scene 可选 look/aid/travel；generic shopping 使用 Task 1 接口。助视器走原校验后同步购物记录并合并已核验结果。

- [x] 写跨品类完整任务、图片证据更新、无商品、明确切换及 Snow 配置回归用例并见证失败。
- [x] 修改购买任务路由、提示词、响应和旧助视器适配；保持签名、来源范围、图片失效规则。
- [x] 执行全部 Python 回归。

## Task 3: 共同入口和摘要

Files: web/app.js, web/task-client.js, web/index.html, tests/task-client.test.cjs, tests/browser-generic-shopping.js.

Interfaces: submit 接收可选 scene；app 发送 scene；state.shopping.needs/objects/category 字段按 Task 1 显示。

- [x] 先验证上下文传递、真实购买意图转交、非购物退出、两候选比较入口。
- [x] 更新通用欢迎文案、候选/需求摘要和操作；保持转写、重试和图片数量限制。
- [x] 执行全部 Node 测试及浏览器受控集成测试。

## Integration and review

- [x] 独立审阅新增改动，修复功能/回归缺口。
- [x] 最终全套 Python/Node 和针对性浏览器复测；若可用运行真实模型小样本并区分结果。
- [x] 文档记录实际能力、测试数量、尚未验证事项。

## Execution notes

- 用户已明确授权按方案修改，不重复询问实现方式。
- 在 feature/purchase 现有工作区完成以保留未提交基础；原始相关文件已备份到 /tmp/secondsight-generic-shopping-baseline-20261106。

- 实际验证结果见 `../2026-11-06-generic-aid-shopping-verification.md`；Python 471 通过、10 跳过，Node 229 通过，受控浏览器 3 项通过。真实模型小样本及服务波动单独记录。
