# v2 官方证据目录

`data/sources.json` 是人工筛选的 12 条短证据，核验日期为 **2026-10-28**。范围是成人低视力/全盲用户使用电子助视器、白杖以及申请铁路/航空协助；不是完整的商品库或运输政策库。

## 字段与引用

每条记录使用实现契约的全部字段：`id,title,url,domain,category,provider,region,model,location,verified_on,effective_on,text`。所有值均为字符串。`id` 稳定且唯一；同一官方页面可以按不同主题拆为多条证据。

| 字段 | 约定 |
| --- | --- |
| `domain` / `category` | `aid` 对应 `magnifier`、`cane`；`travel` 对应 `rail`、`air`。 |
| `provider` | 精确区分 Zoomax、Ambutech、中国铁路12306、中国东方航空、中国国际航空；不能拿一家的条款回答另一家。 |
| `region` / `model` | 明示资料适用范围；产品资料的全球站点不代表中国销售或运输承诺。旅行条目的 `model` 为空。Ambutech 的条目限定折叠 Mobility Cane 系列，不冒充已识别的具体单品。 |
| `location` | 章节、问答或条款位置，以及原文/转述方式、已知版本。页面未标版本时明确记录。 |
| `verified_on` | 本次访问并核对页面内容的日期，不是政策发布日期，也不保证此后仍适用。 |
| `effective_on` | 只有原文给出明确生效日才填写。当前 12 条均为空；“2026年4月版”不推定为 4 月 1 日生效。 |
| `text` | 有限的事实证据，不含 HTML、脚本、页面导航或模型指令。中文官方页面保留原文短节选；非连续片段以换行隔开。英文厂家页面明确标注“中文转述”，不能把译文当作英文原文逐字引文。 |

返回的 `quote` 必须是所选记录 `text` 的子串，并同时展示 `source_id`、标题、链接、`location` 和核验日。子串校验只证明引用来自这份目录，不能证明整段回答与证据相符。英文转述的引用仍须保留位置中的“中文转述”说明。

## 已收录的原始来源

| 记录 ID | 官方页面与位置 | 证据范围 |
| --- | --- | --- |
| `aid-zoomax-snow12` | [Zoomax Snow 12](https://zoomax.com/low-vision-aids/portable-electronic-video-magnifier-snow-12/)，产品页 OCR/TTS 段及 FAQ 1–2 | 此型号的屏幕、分场景倍率、显示辅助、语音、续航和标配支架。 |
| `aid-zoomax-luna6` | [Zoomax Luna 6](https://zoomax.com/low-vision-aids/handheld-electronic-video-magnifier-luna-6/)，FAQ 1、3、4 | 此型号的尺寸相关参数、重量、配色、续航和充电。 |
| `aid-ambutech-tip-attachment` | [FAQ – Ambutech](https://ambutech.com/pages/faq)，杖尖连接方式与更换兼容性两个问答 | 区分连接方式，避免把任意杖尖视为通用配件。 |
| `aid-ambutech-storage` | [Canes – Ambutech](https://ambutech.com/pages/canes)，Please note | 厂家公差及折叠杖存放提示。 |
| `rail-12306-eligibility` | [重点旅客预约服务说明](https://kyfw.12306.cn/otn/view/icentre_qxyyInfo.html)，可见说明第 2、3 条 | 服务对象定义及部分协助项目；节选不代表无需申请或无条件获批。 |
| `rail-12306-appointment-time` | [重点旅客预约服务说明](https://kyfw.12306.cn/otn/view/icentre_qxyyInfo.html)，可见说明第 4 条 | 网上与临近出发时现场申请的不同时间要求。 |
| `rail-12306-transfer` | [重点旅客预约服务说明](https://kyfw.12306.cn/otn/view/icentre_qxyyInfo.html)，可见说明第 6 条 | 中转行程分段预约。 |
| `air-ceair-visual-assistance` | [视觉/听觉障碍旅客服务须知 — 中国东方航空](https://global.ceair.com/global/static/Announcement/TravelTips/SpecialPassengerServiceNotice/Deafmuteblind/)，二、三、五、六节 | 承运人与航班号范围、渠道、打印材料及建议值机时间。 |
| `air-ceair-domestic-guide-dog` | [服务犬运输服务须知 — 中国东方航空](https://global.ceair.com/global/static/Announcement/TravelTips/SpecialPassengerServiceNotice/ServiceDogs/)，四节国内项、八节第 4 条、九节第 5 条 | **仅国内**的服务申请要求；提交订单不代表申请成功。 |
| `air-airchina-visual-assistance` | [残疾人及行动不便旅客运输规定 — 中国国际航空](https://m.airchina.com.cn/c/invoke/ystjnextpage/disability@pgzhcn)，2026 年 4 月版第二节 | 符合条件的单独出行视觉残疾旅客的协助与值机；所在完整段落另列申请及机型限额。 |
| `air-airchina-guide-dog` | [残疾人及行动不便旅客运输规定 — 中国国际航空](https://m.airchina.com.cn/c/invoke/ystjnextpage/disability@pgzhcn)，2026 年 4 月版第三节 | 服务犬申请与证明文件；美国及出入境规则仍需单独核实。 |
| `air-airchina-cabin-aids` | [行李运输 — 中国国际航空](https://m.airchina.com.cn/c/invoke/ystjnextpage/homebackpack06@pgzhcn)，6.3.1 末段 | 小型助残设备客舱携带的安全条件与无存放空间时的处理。 |

Zoomax 参数另与厂家 [Snow 12 User Guide V1.5](https://zoomax.com/wp-content/uploads/2026/01/Snow-12-User-Guide-V1.5.pdf) 第 32 页（PDF 第 36 页）、[Luna 6 User Guide V1.4](https://zoomax.com/wp-content/uploads/2026/01/Luna-6-User-Guide-V1.4.pdf) 第 22 页（PDF 第 27 页）的倍率、屏幕数据交叉核对。手册入口来自厂家 [User Guide & Brochure](https://zoomax.com/support-resource/user-guide-brochure/)。目录的产品记录仍以其 `url` 所列产品页为引用对象。

## 本次核验发现与边界

- 12306 当前可见条款使用线上提前 6 小时、临近出发现场办理且不晚于开车前 60 分钟的要求；原始 HTML 注释里仍留有旧说明。核验与目录均采用可见正文，未提取被注释的旧时限。[原始页面](https://kyfw.12306.cn/otn/view/icentre_qxyyInfo.html)
- 国航桌面入口的搜索缓存与当前移动版在视觉残疾旅客段落存在排列差异。目录采用可完整读取的官方移动版，按第二节普通视觉协助、第三节服务犬分别引用，避免把服务犬申请时限套到所有视障旅客。[官方移动版](https://m.airchina.com.cn/c/invoke/ystjnextpage/disability@pgzhcn)
- 国航小型设备条款另与官网 [2026 年 4 月版运输总条件](https://webresource.airchina.com.cn/zh-CN/content/trans_conditions/lk-xlysztj2023n9yb/) 的 6.3.1 核对；移动分章页未独立标明版本，所以目录没有给它补写版本或生效日。
- 东航服务犬记录只覆盖国内，不能据此回答国际、美国或其他航空公司；视觉协助页面还要求确认始发与到达机场的保障能力。[东航服务犬](https://global.ceair.com/global/static/Announcement/TravelTips/SpecialPassengerServiceNotice/ServiceDogs/)、[东航视觉协助](https://global.ceair.com/global/static/Announcement/TravelTips/SpecialPassengerServiceNotice/Deafmuteblind/)

未收录价格、库存、医疗适配结论、飞行适宜性诊断、轮椅电池规定或电子助视器电池额定能量。厂家续航和充电时间不能用来推定设备可上任意航班。照片只能补充可观察事实，不能替代型号铭牌、航空公司确认或官方政策。具体航班、日期、承运人与协助需求缺失时，应继续补齐信息。

## 验证与更新

离线命令：`py -3.12 -m unittest discover -s tests -p test_sources.py -v`。

测试先运行并因目录尚不存在而失败，再添加目录后通过。六项检查覆盖字段、ID 唯一性、HTTPS 官方域名、分类、范围与日期、明示转述、文本边界及本次重点参数。测试不访问网络，也不声称完成政策自动刷新或语义事实核验。

本次还通过一次性联网核验，直接读取五个中文官方页面，排除 HTML 注释与脚本后，对八条中文记录的每个换行片段进行空白归一化子串比对，全部匹配。该联网核验没有加入离线测试；四条英文资料转述逐项人工核对支持点。

人工核验时逐项打开官方页面，定位 `location`，检查每个中文原文片段或英文转述支持点；不得只核对搜索摘要、忽略注释、或用供应商二手页面填补。政策、型号或日期发生变化时重新访问正文，更新对应记录及 `verified_on`，并检查跨条目是否仍保持承运人和适用范围一致。
