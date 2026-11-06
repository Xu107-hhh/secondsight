> 2026-11-06 最新要求已替代本文手动入口设计：前端仅保留原相机和输入区，提交后由同一次模型提取返回 entry_mode 自动分流，允许对话中切换；shopping_entry 仅兼容旧接口。

# 双入口与品类重点渐进追问

用户已授权：接入需求先行和商品先行，按每类三个重点逐步追问，复用已有信息、不重复已答问题，保留盲杖和助视器功能并测试。

## 范围

本轮实现两个入口与共同对话，不扩建线上商品搜索或线下库存服务。没有候选时整理选购条件，不虚构搜索结果。仍在当前 feature/purchase 工作区保留原有未提交修改；不提交、推送或部署。

## 设计

- 请求增加可选 shopping_entry=needs/product，恢复 scene 传递。入口不创建假商品；商品照片、名称或文字可进入共享任务。明确离开购物仍能切换。
- 当前购物启用 dialogue_enabled，入口选择记为 entry_mode。旧调用保持兼容。
- 每个品类恰有三个核对主题：盲杖（用途、尺寸路面、操作负担）；助视器（任务、阅读效果、操作环境）；听书机（内容来源、操作、听读场景）；点显器（设备软件、内容任务、触读操作）；穿戴设备（任务、操作、使用条件）；注射辅助用品（用途适配、关键状态确认、支持条件）；未知/其他（任务、操作、持续使用）。
- 增加 clarifications：稳定主题 key、用户原话 quote、原词 value、answered/unknown/declined 状态。个人回答按品类复用；商品说明不冒充个人需求。
- 每轮结合已有 needs/constraints/experiences/clarifications 选择一个尚未确认的重点。一次回答多个重点可同时记录；不知道/拒答保留缺口但不反复催问；更正替换相应回答，不清空其他品类或候选。
- 用户明确属性问题先答，保留原有盲杖依据和 Snow 所选配置/开通校验。新追问放入主回答及语音；信息够时收束成条件与缺口，不强制三问完再答。
- 候选、图片或类别变化不得把另一商品材料变成用户偏好；相同品类新候选可复用个人条件。未知品类转为已知时，明确通用目标可复用。

## 实现接口

- TaskTurnRequest.shopping_entry 可选 needs/product；前端 submit 原样透传，重试保留。
- shopping.ShoppingUpdate.clarifications 为本轮新增回答，字段 key/value/quote/status，具体 key 由 aid_dialogue.py 的 profiles/schema 定义。
- shopping.guide_reply(current, reply, update, text) -> (current, reply)，仅 dialogue_enabled 时生效；在旧核验答案合并之后调用。处理提问记录、主答与 next_steps，每轮最多一个新增用户问题。
- shopping.normalize_update / validate_update / apply_update 负责回答原话验证与记录，aid_dialogue.py 负责品类主题、已知信息匹配及下一问。
- 后端在提取前设置启用标记和入口，在有图开放问题中支持所有辅具分类，不将普通物品强制归为购物。

## 验收

无候选需求、多品类商品先行、仅预算但无用途、主动给全三个重点、一次答多项、简短跟答、不知道/不愿回答、更正、跨类别再返回、同类别两候选、属性问题插入、图片撤回、停止、新任务、语音提问可听见。原有盲杖和 Snow 回归必须通过。
