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

# 看见 SecondSight v2

面向能够使用智能手机的视障成年人，用语音、图片及可核查资料完成辅具理解、比较和出行准备。辅具首版覆盖助视器、盲杖；出行首版覆盖铁路和民航。

**这是独立的 v2 开发版本，尚未替换线上 v1。** 分支 `feat/secondsight-v2`；v1 回退标签 `v1-finalist-20261028`，提交 `76aa96e`。原 `secondsight` 目录和线上空间继续保留。

## Windows 本地运行

建议使用已安装的 Python 3.12。当前机器默认 `python` 指向的 Anaconda SSL 环境有故障，请用 `py -3.12` 建立隔离环境：

```powershell
cd 'D:\Xu Data\竞赛\天猫ai黑客松\secondsight-v2'
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:PORT = '7862'
# 真实调用需要在当前 PowerShell 环境设置 DASHSCOPE_API_KEY，不要保存到代码或提交到 Git。
.\.venv\Scripts\python.exe server.py
```

打开 http://localhost:7862 。不配置模型密钥时，页面、资料及评测标准可以查看，真实问答会明确提示服务未配置，不会返回模拟答案。语音还需要可用的百炼 ASR/TTS 模型额度。手机相机和麦克风要求安全上下文；手机访问普通局域网 HTTP 地址通常无法授权，真实手机验收需使用 HTTPS 测试部署或浏览器认可的安全上下文。

## 实现与资料

- `POST /task/turn`：统一任务服务；保存目标、条件、图片版本、缺失信息和依据。条件或图片更新后重新判断，切换任务域不会直接清空已确认用户条件。
- `GET /task/health`：是否配置在线模型；`GET /task/sources`：可核验资料登记表。
- `/asr`、`/tts`、`/llm`：保留既有服务；新任务默认模型为 `qwen3.8-flash`，可用服务端 `TASK_MODEL` 环境变量调整。
- 图片和任务不写浏览器持久存储或服务端文件，只在当前页面内存保留。浏览器仅保存字号、语速、自动朗读偏好，可清除。
- 任务快照有服务端签名；当前单进程重启后旧任务失效，页面会提示新建。首版不支持多进程负载均衡或账号云同步。
- 来源和引用位置见 [资料核验记录](docs/v2-sources.md)；英文资料的中文转述有明确标识。引用通过登记编号和原文匹配检查，不等于语义正确性保证。

## 验证与交付边界

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.cjs
```

新评测入口 http://localhost:7862/eval-v2.html ：20个任务（辅具8、出行8、跨任务4），支持 v2、同资料通用 Qwen、v1提示词适配器。运行后逐项人工判定，导出 JSON / Markdown。图片案例需按说明上传素材。每次真实调用都会消耗所配置服务额度；在隔离测试服务连续跑多组时可按需要设置 `RATE_LIMIT_PER_HOUR`，不要改线上 v1 的配置。

v1提示词适配器不是旧前端整机体验，对照结果应明确说明。旧 `eval.html` 和20场景报告保留为历史资产，不能代表当前模型表现。真实模型20场景成绩、真实手机读屏、三次现场连续演示及真实用户验证，只有实际执行后才能记为通过。

协作见 [v2团队任务与验收](docs/v2-team-board.md)，回退及部署隔离见 [v1回退说明](docs/v1-rollback.md)。

---

<details>
<summary>v1 README 归档（历史状态，以下模型、数据及线上链接不代表 v2 已上线）</summary>

# 看见 SecondSight（v1 归档）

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

</details>
