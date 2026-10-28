---
# 详细文档见https://modelscope.cn/docs/%E5%88%9B%E7%A9%BA%E9%97%B4%E5%8D%A1%E7%89%87
domain: #领域：cv/nlp/audio/multi-modal/AutoML
# - cv
tags: #自定义标签
-
datasets: #关联数据集
  evaluation:
  #- iic/ICDAR13_HCTR_Dataset
  test:
  #- iic/MTWI
  train:
  #- iic/SIBR
models: #关联模型
#- iic/ofa_ocr-recognition_general_base_zh

## 启动文件(若SDK为Gradio/Streamlit，默认为app.py, 若为Static HTML, 默认为index.html)
# deployspec:
#   entry_file: app.py
license: Apache License 2.0
---

# 看见 SecondSight

> 面向视障与低视力人群的任务式视觉助手 —— 拍一张照片，AI 帮你 **找物 · 读物 · 买对 · 出行**，语音播报答案。
> 天猫 AI 黑客松·高校挑战赛 2026 ｜ 科技无碍赛道 ｜ 决赛项目（11/5-7 杭州 48H 封闭开发，11/8 评审）

**线上体验（免 API Key，直接用）：https://modelscope.cn/studios/XuYi137/secondsight**

## 它解决什么问题

中国有 1700 万+ 视力障碍人士，其中约一半是低视力、67% 是 60 岁以上老人。"每日三次服药时哪瓶是降压药""快递单上是不是我的名字""这台轮椅的承重和尺寸适不适合我"——这些普通人"看一眼"的瞬间，对他们每次都是障碍。现有拍照识物 App 只做单次识别，而视障用户需要的是**任务式回答**：位置怎么说（上下左右+参照物）、关键数字读全、没看到就直说、必要时给行动建议。

看见 SecondSight 的答案四原则：**给依据（引用资料）、说位置（参照物定位）、读数字（承重/尺寸/批号全读）、诚实失败（不知道绝不编）**。

## 技术架构（零构建）

```
手机浏览器（web/，纯静态无构建）
   ├── 拍照/上传/语音输入(MediaRecorder→16k WAV)
   ├── 预置演示场景(scenes.js + scenes/*.jpg)
   └── RAG 检索(rag.js + rag-data.js 药品/辅具语料)
        ↓
server.py（FastAPI 网关，Key 只在服务端）
   ├── /llm   视觉+文本对话 → qwen3.8-flash（多模态读图）
   ├── /asr   语音转文字   → qwen3-asr-flash
   ├── /tts   语音播报     → cosyvoice-v2（LRU 缓存）
   └── 每小时限流 + 全站 no-cache
        ↓
魔搭创空间 Docker（2vCPU/8G，评委打开即用）
```

- 模型选型依据与对照实验：见 `docs/评测结果-2026-10-20.md`
- 生图流水线：场景图由 qwen-image-3.0 生成，**必须先过"qwen3.8-flash 真读图核对预置答案"验收门才能上线**（wanx2.1 中文文字全挂被淘汰的教训在评测文档里）

## 目录结构

```
web/            前端全部文件（index.html / app.js / api.js / scenes.js / rag.js / style.css / eval.html）
web/scenes/     12 张场景图（AI 生成 5 张 + 示意图 7 张，标注见 scenes/README.md）
server.py       FastAPI 网关（/llm /asr /tts + 限流）
Dockerfile      创空间部署（COPY web ./web）
docs/           团队文档（作品介绍 / 评测 / 答辩QA / 调研 / 演示脚本 / 协作指南 / 任务看板）
```

## 本地运行

```bash
pip install -r requirements.txt

# 密钥只放环境变量，问队长要（绝不写进任何文件）
export DASHSCOPE_API_KEY=sk-xxxx        # Git Bash / Linux
# set DASHSCOPE_API_KEY=sk-xxxx         # Windows CMD

python server.py                        # 打开 http://localhost:7860
```

不配 Key 也能起服务：页面可开，预置场景可看，实时问答/语音不可用。

## 发布到线上

**push 到本仓库 ≠ 上线。** 上线三步（详细 runbook 见 `docs/团队协作指南.md`）：

1. `git push deploy master`（推到魔搭空间仓库）
2. 魔搭空间页 → 空间管理 → 设置 → **重新部署** → 确认（构建约 10 分钟）
3. 手机无痕窗口打开线上链接验证（本地缓存会骗人，必须无痕）

## 团队文档索引

| 文档 | 用途 |
|---|---|
| `docs/团队协作指南.md` | Git 流程 / 部署 runbook / 安全红线，**队友先读这个** |
| `docs/决赛任务看板.md` | 入场前准备清单 + 48H 现场迭代优先级 |
| `docs/作品介绍.md` `docs/AI实践说明.md` | 提交表单原文（决赛口径以此为准） |
| `docs/评测结果-2026-10-20.md` | 20 场景 95%、模型对照实验、生图验收门 |
| `docs/11-产品审计….md` | 差异性/创造性分析 + **答辩防御问答**（答辩必背） |
| `docs/12-实用性调研….md` | 用户群证据库（正反取证） |
| `docs/13-语音闭环….md` | 语音输入+播报三轮实测、网关坑 |
| `docs/演示视频-脚本.md` | 2 分钟演示脚本 |

## 安全红线（三个人都要背）

1. **任何 Key/token 永不进仓库**——只存在于环境变量。看到 `sk-`/`ms-` 开头的字符串出现在代码、文档、截图、提交信息里，立刻停下来。
2. 本仓库保持**私有**直到比赛结束；赛后是否开源另行讨论（开源会是很好的作品集）。
3. 线上空间名 `secondsight`、用户名 `XuYi137` **不能改**（提交表单里的链接会 404）。
