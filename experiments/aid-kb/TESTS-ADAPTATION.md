# TESTS-ADAPTATION：实验分支需要的测试与代码适配清单

> 适用分支：`experiment/aid-kb`（基于 master `6669843`/rc.22）。以下改动**不进 master**，效果达标随实验 PR 一起评审。P0 需先在 rc.22 上逐项复核（本清单基于 rc.12 工作树探查，rc.22 的 `task_service.py`(+553/−52) 与新增 `shopping_service.py`/`aid_dialogue.py` 可能移动了行号但结构大概率不变）。

## 1. 代码改动（实验组专属，共 1 处）

**`task_service.py` 的 `_category()`（rc.12 位于 :327-331）**：aid 域在 magnifier/cane 之外新增两个桶的关键词映射：

```python
# 示意（以 rc.22 实际代码为准）：
if domain == "aid":
    if re.search(r"补贴|目录|申请|流程|年限|评估|集采|能补", text):
        return "policy-catalog"
    if re.search(r"怎么选|怎么定|适合|选型|比.{0,6}好|好在哪|区别|优势|康复|低视力|视力.{0,3}\d|分级|训练|弃用", text):
        return "knowledge-guide"
    if re.search(r"智能眼镜|助盲眼镜|rokid|天视", text, re.I):
        return "smart-glasses"
    # 原有 magnifier/cane 判断不动
```

- 检索上限 `[:8]` 不改；靠"条目按 基线→新产品→通用知识 顺序排列 + 型号提及排他"控制桶大小
- 若 P0 复核发现 rc.22 已重构检索（如 shopping_service 自带选源），以实际结构最小侵入实现同等路由

## 2. `tests/test_sources.py` 适配（3 处）

| 位置（rc.12 行号） | 原值 | 改为 |
|---|---|---|
| `:33-37 OFFICIAL_HOSTS` | 8 个域名 | **实测新增 6 个**（assembly-report.json）：`dx.doi.org`、`fuju.bdpf.org.cn`、`openstd.samr.gov.cn`、`www.fjsx.gov.cn`、`www.news.cn`、`www.shdpf.org.cn`（rokid.com 未被条目 url 使用，无需加） |
| `:87-89 category 集合` | 12 值 set 相等 | 增加 `policy-catalog`、`knowledge-guide`、`smart-glasses` |
| `:97-102 domain/category 耦合` | category∈{magnifier,cane}⇒aid 且 model 必填 | 扩展为 category∈{magnifier,cane,smart-glasses,policy-catalog,knowledge-guide}⇒aid；policy-catalog/knowledge-guide 的 model 必须为空串（通用条目），magnifier/cane/smart-glasses 的 model 必填 |

**不改**：REQUIRED_IDS（基线 26+ 个 id 全保留，实验只增不删）、text ≤500、verified_on ≥2026-10-28、禁词（100Wh/160Wh/所有航空公司）、既有内容事实断言（回归保障）。

## 3. 新增测试（随实验 PR）

- `tests/test_sources_experiment.py`（或并入现有）：对 `experiments/aid-kb/sources-experiment.json` 跑同款字段校验 + 新 category 断言；断言基线条目集合是其真子集（master 条目一字未动）
- `_category` 新路由的单测：policy/knowledge 关键词各 3 例 + 3 个反例（必须仍路由 magnifier/cane）

## 4. 词表与桶大小预算（已按 master@6669843 实测基线更新：31 条，aid 11 / travel 20）

| 桶 | 基线条目 | 实验新增 | 合计 | 上限 8 风险 |
|---|---|---|---|---|
| magnifier | 6（Zoomax Snow12×4 + Luna6×2） | T2 已交付 3：Luna S、Luna Eye（手册 v1.0 规格页）、EM-RV3V（北京平台双价） | 9 | 无型号提问时截断至前 8——**条目顺序：基线原序→Luna S→Luna Eye→EM-RV3V**；EM-RV3V 位次 9 仅靠型号提及排他命中（题库已确保带型号），无型号的选型题已路由 knowledge-guide |
| cane | 5（Ambutech×4 + Svarovsky Or F5 A） | T2 已交付 3：长度规则/杖尖技法/材质耐久（model 复用 "Mobility Cane（折叠型）"） | **8** | 恰好满桶，不再加 |
| smart-glasses | 0 | T2 已交付 1：Rokid（rokid.com 无公开价→只记产品线+新华网补贴目录事实） | 1 | 无 |
| policy-catalog | 0 | T1 进行中（6-8） | 6-8 | 临界，T1 控制在 ≤8 |
| knowledge-guide | 0 | T3 已交付 7（最长 text 296 字符） | 7 | 无 |

> 基线实测明细（6669843）：aid = zoomax-snow12×4 + zoomax-luna6×2 + ambutech-tip-attachment/storage/pas/pgs + svarovsky-or-f5-a；cane 桶已含 PAS/PGS 两条 rc.22 新条目。

## 5. 其余复核项（P0 清单）

- [ ] rc.22 `data/sources.json` 实际条目数与新增 Svarovsky 条目的 category/model（影响桶预算）
- [ ] rc.22 `_select_sources`/`_category` 行号与逻辑未本质变化
- [ ] `process_turn` 多轮 state 回传仍是 `{"state": <上轮响应的 state>, "text": ...}`（run_ab.py 依赖）
- [ ] `TaskService(complete, model=, timeout=, sources_path=)` 构造签名未变（run_ab.py 依赖）
- [ ] server.UPSTREAM / parse_config_csv 未变（run_ab.py 依赖）
