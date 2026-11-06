# 辅具会话调度第一版

仅在买对辅具内，沿用FastAPI/Pydantic及现有模型。aid_dispatcher.plan统一选择finish/correction/needs/attributes/decision，解析当前属性及动作/展示反馈对上轮取证目标的继承。每轮计划保存在shopping.dispatch。状态和已验证材料仍由原服务负责，不新增模型调用。

同一模型提取可返回visual_guidance（target、instruction、action、image_ids）。调度器检查当前图片、动作限制、重复建议与要求用户自行定位信息的措辞。只在商品证据缺口时使用，不形成商品事实或证据。不合格时回退现有引导。专业核验提供结论，展示请求统一经调度引导出口。

验证：Python630项，620通过、10跳过；Node365通过（本轮未改前端）。新增5项覆盖图片归属、限制与错误动作标签、切回需求保留候选、不可让用户自行找价格、真实任务单次调用接入。已有助视器/盲杖回归保留。

真实图像调用记录 outputs/verification/aid-dispatcher-live.json、aid-dispatcher-live-rejected.json。真实模型仍出现漏shopping_update及不当展示建议，不能将接通闭环解释为视觉引导稳定性已验收；规则拒绝和旧引导回退是保底。未完成真实用户连续转动物品与新画面多轮验收，也未声称响应速度提升。

本地7893更新，未提交、推送或部署。已同步Docker和候选部署模块清单。
