# 终审清单：22 条新语料（sources-experiment.json，sha256=9657be07…b216b3）

> 组装结果：**31 基线（字节级不动）+ 22 新条 = 53 条**；全部通过适配后 schema 校验（0 问题 0 警告）。你终审签收后按 RUNBOOK 进分支。
> 复核建议：至少抽查 6 条（★ 标注），并对两处修正签字确认。

## T1 政策层（policy-catalog，8 条）

| # | id | 内容一句话 | 来源/核验 |
|---|---|---|---|
| 1★ | `aid-policy-cl26-24-vision-catalog` | 24 号文附件 1 视力 4 条：盲杖 3 年/光学 3 年/手持 3 年/台式 5 年，均专业评估；台式适用"具备使用环境、就学需求、残余视力" | 扫描件 p15（**二读修正**，见下） |
| 2 | `aid-policy-cl26-24-subsidy-modes` | 补贴方式：实物配置 / 先买后补（不高于当地补贴标准） | 扫描件 |
| 3 | `aid-policy-cl26-24-proc-publish15d` | 量大品种全国集采，结果 15 日内公示型号/总量/单价 | 扫描件 |
| 4 | `aid-policy-cl26-24-process` | 申请→受理评估（简易/专业）→初审→县审→协议机构适配→结算 | 扫描件 |
| 5★ | `aid-policy-fj2020-vision-rates` | 福建视力类：手持电子助视器 600 元/3 年、台式 3000 元/3 年、盲杖 100 元/2 年等；生效 2020-03-01 | 福建政府门户（逐字） |
| 6 | `aid-policy-fj2020-tiering` | ≤300 元按 100%；>300 元低保/特困/0-14 岁 100%、其他 80%；件数限制 | 同上 |
| 7 | `aid-policy-gbt16432-2203-vision-aids` | 22 03 助视器支类：滤光器/放大镜/望远镜/影像放大系统（电子） | GB/T 16432—2025 |
| 8 | `aid-policy-gbt16432-cane-tts-detect-clock` | 12 08 手杖（导向/符号）、22 13 15 文本转语音、04 24 检测、22 28 03 时钟 | 同上 |

## T2 产品层（magnifier 3 + cane 3 + smart-glasses 1，7 条）

| # | id | 内容一句话 | 来源/核验 |
|---|---|---|---|
| 9★ | `aid-zoomax-luna-s` | 4.3 寸、2-19x、200g、续航 3h、可换锂电池 | zoomax.com 中文页 FAQ 双通道核 |
| 10 | `aid-zoomax-luna-eye-manual-v1-0` | 24 寸 FHD、11x 光学变焦/1-72x、6.8kg、三视角模式 | 官方手册 v1.0 规格页（PyMuPDF 提取） |
| 11★ | `aid-ruijielong-em-rv3v-bdpf` | 3.5 寸、1.3-19x、114g、3.6h；**市场价 1780/补贴供货价 400**；质保 1 年 | fuju.bdpf.org.cn 详情页逐字 |
| 12 | `aid-ambutech-cane-length-rule` | 长度=腋下顶端到地面；2 英寸/5cm 增量 | ambutech.com FAQ 原句 |
| 13 | `aid-ambutech-cane-tip-technique` | 杖尖×技法：两点触地/常触扫行/两用；Rover 粗糙地形 | 同上原句 |
| 14 | `aid-ambutech-cane-shaft-durability` | 石墨最耐用最轻＞玻纤＞铝 | 同上原句 |
| 15 | `aid-rokid-glasses-accessibility` | 产品线在售（无公开价不写价）；乐奇 AI 眼镜入浙川滇沪残联补贴目录 | rokid.com + 新华网 2026-08-17 |

## T3 知识层（knowledge-guide，7 条）

| # | id | 内容一句话 |
|---|---|---|
| 16★ | `aid-guide-visual-acuity-grading` | 1987 四级（一级盲<0.02～光感…二级低视力 0.10-0.30）+ WHO 2019 口径 |
| 17 | `aid-guide-aid-selection-principles` | 按 BCVA 与需求选倍率（康复目标 0.4-0.5），可联合使用 |
| 18 | `aid-guide-distance-telescope-safety` | 望远镜远用场景；**行走中一般禁用** |
| 19 | `aid-guide-near-optical-aids` | 眼镜式/手持/台式光学放大对比（屈光换算/颈椎/视野缺损） |
| 20 | `aid-guide-electronic-aids` | 电子优势（屏幕/倍率/对比度可调）；台式远近两用=上课学生 |
| 21 | `aid-guide-blind-cane-training` | 盲杖需专业培训后独立使用；训练"先低后高"原则；训练降低弃用率 |
| 22 | `aid-guide-elderly-lowvision-points` | 老年病因谱（白内障/病理性近视/青光眼/AMD）；配合程度与经济能力 |

（16-22 来源均为指南 2021，url=DOI 10.3760/cma.j.cn115909-20210221-00068，已核 302 至期刊官方落地页；内容对照本地全文逐句。）

## 两处修正（需你签字确认）

1. **视力目录条目二读修正**：T1 初稿 OCR 误读（盲杖 2 年/简易、光学 4 年、台式 3 年）→ 主会话用视觉模型对扫描件 p15 独立逐字转录裁决后改正（盲杖 3 年/专业、光学 3 年、手持 3 年、台式 5 年/专业）。与 15 号文档 §1.3 一致。
2. **4 条 location 补"生效日期"标记**（福建 2 条 + GB/T 2 条）：按 test_sources 惯例，effective_on 有值时 location 须含标记——仅元数据，事实未动。

## 已披露的口径 caveat（不改，答辩/后续须知）

- GB/T 2025 条目译名核自 CRDA 公布的前身稿（GB/T 16432—XXXX/ISO 9999:2022），与正式出版文本或有细微差异（T1 `_source_note` 已注）
- EM-RV3V"6 种显示模式"（属性表）vs 介绍文案"15 种阅读显示模式"——条目按属性表口径并如实记录差异
- 24 号文官方 PDF URL 已 404，条目以本地 18 页扫描件为据；终审时请确认 T1 条目 url 字段写法（应为 shdpf 原 URL + location 注明页码）
- Rokid 官网无公开标价，条目不含价格（ke05 期望的就是诚实口径）
