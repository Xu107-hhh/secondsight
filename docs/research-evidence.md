# 看见需求证据与产品边界

资料核对日期为 2026-11-05。调研以中国大陆为主，香港用于核对跨境差异，海外调查用于比较服务方式。看见围绕阿里公益特别赛题的辅具商品信息解读和无障碍出行查询展开验证。现有产品已覆盖读字、看物、AI 导购和多种协助申请。看见需要验证的是，用户能否根据**实际选中的配置或实际行程**，独立核清证据并找到正确的下一步。

## 需求证据

| 资料 | 发现 | 适用范围 |
| --- | --- | --- |
| [CHI 2026 电商无障碍范围综述](https://doi.org/10.1145/3772363.3799042) | 纳入 21 篇研究，指出判断商品是否适合、交易风险以及能否独立决策，是电商无障碍的重要问题。 | 支持把辅具任务做成下单前核对。中国助视器用户选错配置的发生率仍缺直接统计。 |
| [ASSETS 2025 购物无障碍研究](https://experts.illinois.edu/en/publications/from-cluttered-to-clear-improving-the-web-accessibility-design-fo/)及[全文](https://arxiv.org/abs/2502.18701) | 6 位美国读屏用户参与访谈，另有 15 位参与评估。重整英文电商页面改善了导航效率和内容清晰度。 | 支持测量查找商品资料的操作负担。结果来自该研究的原型。 |
| [中国残联 2025 年统计公报](https://www.cdpf.org.cn/zwgk/zccx/tjgb/a3d72eba115440349dfd19c73104d548.htm)与[中国辅助技术六省市抽样研究](https://www.cjrtponline.com/CN/Y2023/V29/I4/373) | 公报于 2026 年发布，2025 年有 148.7 万名残疾人获得基本辅具适配服务。六省市的较早研究将缺乏相关知识列为获取辅助技术的首要障碍。 | 148.7 万是基本适配服务人数，包含多类残疾人。第三次全国残疾人抽样调查已启动，计划到 2028 年底结束。 [调查通知](https://www.cqdpf.org.cn/web/article/1509951789071822848/web/content_1509951789071822848.html) |
| [滴滴 2026 年 11 月披露](https://finance.people.com.cn/n1/2026/1104/c1004-40827677.html) | 截至 2026 年 9 月，两项视障无障碍服务累计提供超过 430 万次出行服务。 | 统计单位是服务次数，说明已有视障乘客实际使用平台提供的协助。 |
| [英国铁路监管机构 2025–2026 年调查，图 F.2](https://www.orr.gov.uk/media/28539/download#page=74)与[英国民航局 2025/26 年报告](https://www.caa.co.uk/newsroom/news/uk-airports-improve-accessibility-as-demand-for-assistance-reaches-record-levels/) | 76% 的受访视障旅客报告收到了预订的全部铁路协助。英国机场 2025 年有 590 万名旅客使用协助服务及设施。 | 海外对照。应分别记录查到规则、提交申请、确认受理及实际收到协助。国内因改签后走错渠道而耽误办理的比例仍缺直接数据。 |
| [腾讯 CDC《2023 年信息无障碍调研报告》](https://www.aar.org.cn/knowledge/accessibility-survey-2023)第 21、24 页 | 2022 年调查的视障样本为 2,268 人。57.7% 遇到无法获取物品说明书信息的障碍，50.7% 遇到无法获取外包装信息的障碍。消费购物和交通出行场景的障碍比例分别为 34.3% 和 37.6%。 | 历史背景，统计范围大于辅具网购及出行规则核对。 |

较早的 [InstaFetch 研究](https://digitalcommons.odu.edu/computerscience_fac_pubs/335/)（14 位盲人参与）记录了商品资料分散带来的查阅负担。[ASSETS 2024 研究](https://rahaf.info/data/ASSETS2024.pdf)（26 位盲人访谈）记录了用户借助自身经验、其他工具和人员核对 AI 结果的做法。[国内公开自述](https://dmq.dmrjkj.com/social/newforum/topic/?id=650517)提供了用现有 AI 解读淘宝商品图和客服尺寸图的个人案例。

## 已有产品与服务

| 用户任务 | 已有替代 |
| --- | --- |
| 看物、读字、实时问答 | [vivo 看见](https://accessibility.vivo.com/accessibility/see)支持实时描述和多轮对话，[豆芽看见](https://www.doyaspeak.com/doyamate/)有连续探索及相册问答，[好马](https://homer.om-ai.com/)有智能阅读、场景问答和出行辅助。[Google Lookout](https://support.google.com/accessibility/android/answer/9031274?hl=en-GB)有读字和图像描述等模式，部分能力受语言与地区限制。[Be My Eyes](https://www.bemyeyes.com/cn-terms-of-service/?lang=zh-hans)还提供志愿者协助。 |
| 读商品图、比较商品 | [淘宝天猫「听图购物」](https://ali-home.alibaba.com/document-1752073403914780672)可朗读商品图文字。[千问与淘宝于 2026 年 5 月全面互通](https://ali-home.alibaba.com/document-1991231293551017984)，可查商品、做选购问答并衔接订单等服务。 |
| 查出行规则和申请协助 | [12306](https://kyfw.12306.cn/otn/view/icentre_qxyy.html)和[部分航司](https://m.shenzhenair.com/webresource-micro/specialPassengerService.html)有官方申请入口。[中国航信 2026 年 10 月披露的平台案例](https://www.travelsky.cn/travelsky/xwzx/jtdt/2026/10/I1558046449755750400.html)包括航空政策解读。[大兴机场线与机场](https://www.beijing.gov.cn/fuwu/bmfw/sy/jrts/202605/t20260518_4654955.html)有预约联动护送，[英国 National Rail 的 Transreport](https://www.nationalrail.co.uk/help-and-assistance/passenger-assistance-app/)支持跨铁路运营商申请协助。 |

此处依据公开功能对照。答案准确性、读屏操作负担和独立完成率仍待同题实测。

## 出行规则覆盖

| 场景 | 需要核对的条件 | V3.2 状态 |
| --- | --- | --- |
| 国内铁路 | 实际乘车站、发车剩余时间、证明、申请渠道和换乘分段。[12306 服务说明](https://kyfw.12306.cn/otn/view/icentre_qxyyInfo.html)列出线上 6 小时和现场 60 分钟门槛，以及中转换乘的分段申请要求。 | 已验证 24 小时改 4 小时及门槛边界。 |
| 民航 | 分开核对视障引导、服务犬和辅具运输。国内航班携带服务犬，[东航](https://global.ceair.com/global/static/Announcement/TravelTips/SpecialPassengerServiceNotice/ServiceDogs/)列提前 24 小时，[国航 2026 年 4 月版](https://webresource.airchina.com.cn/zh-CN/content/trans_conditions/disability/)列提前 48 小时，还需核实际承运方、航线、机场及材料。[民航局 2026 年 7 月保障措施](https://www.caac.gov.cn/XXGK/XXGK/GFXWJ/202607/t20260709_231243.html)提供行业背景。 | 目录已收录部分东航、国航资料。换航司后的时限和渠道切换待专项验收。 |
| 地铁、公交、网约车 | 按城市、线路、站点及平台核对无障碍入口、预约、换乘交接、接驾和携犬安排。[公交及轨道交通国家标准](https://www.mot.gov.cn/gongkai/zcjd/202512/t20251226_4191450.html)及[2026 年网约车团体标准](https://www.ttbz.org.cn/standardDetail/363ba238a74349ffbeccb48533be03f3.html)可用于建立核对项。 | 调研范围。 |
| 跨境高铁、轮渡与口岸 | [港铁高铁乘车条款](https://www.highspeed.mtr.com.hk/tc/guide/carriage-of-luggage.html)有导盲犬乘车说明，[香港渔护署](https://www.afcd.gov.hk/english/quarantine/qua_ie/qua_ie_ipab/qua_ie_ipab_idc/qua_ie_ipab_idc.html)另有入境特别许可证和辅助犬安排。轮渡需按码头、线路及营运商核对。 [香港运输署公共交通指南](https://www.td.gov.hk/filemanager/sc/content_4963/Guidebook%202025%20TC%20for%20web.pdf) | 调研范围。 |

## 用户故事与验证

- **买辅具**。用户想确认所选 Snow 12 到手能否朗读纸质书。系列宣传、所选套餐和实机激活是不同的证据。用真实商品截图和厂家说明测试，记录用户能否找到缺失信息，并问到正确的问题。 [Snow 12 厂家手册第 18、21 页](https://zoomax.com/wp-content/uploads/2026/01/Snow-12-User-Guide-V1.5.pdf#page=22)
- **出行**。离国内航班起飞还有 30 小时，携带导盲犬的用户换了航司。用这个场景测试能否重新确认实际承运方、申请时限、材料和官方入口。分别记录查到的规则、下一步和航司受理结果。
- **对照方法**。同一任务分别用现有工具或官方入口与看见完成，记录正确下一步、独立完成率、总耗时、求助次数及错误类型。总耗时从用户寻找材料开始。记录参与者是目标用户还是团队成员，以及材料来自真实订单或行程还是模拟案例。

V3.2 记录了辅具 6 轮复测和铁路 7 个确定性规则用例，覆盖给定输入下的表现。实际用户能否独立完成、少花多少时间、是否减少买错或错过协助，仍需直接比较。 [V3.2 验证记录](v3.2-verification.md)

相关入口包括[产品边界](product-scope.md)、[当前来源目录](v2-sources.md)、[团队协作指南](团队协作指南.md)和[三任务验证包](validation-pack/README.md)。
