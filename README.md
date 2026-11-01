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

以视障用户为核心，帮助读懂辅具商品信息、查清适用的出行规定。直接输入或粘贴问题，也可以添加商品截图、拍照或说话；两条主线共用一段对话，不要求先填写用户档案。

当前协作分支为 `feat/secondsight-v2`。它与初赛 v1 分开维护，GitHub 推送不等于线上发布；原参赛服务仍保留 v1。当前产品范围见 [产品边界](docs/product-scope.md)，实际测试结果和未完成项以 [验证记录](docs/v2-verification.md) 为准。

## 怎样使用

1. 输入一个具体问题，或粘贴已有商品资料。需要看材料时再添加照片／截图，等待“照片已添加”后发送。
2. 语音输入时点击“点击说话”，允许麦克风，等页面提示麦克风已就绪后再说话；说完再次点击结束录音。单次最长2分钟（120秒），识别文字会留在输入框，检查或更正后点击“发送”。
3. 先看或听回答，需要时再展开依据、查看待确认事项。补文字或图片可继续同一对话；换型号时明确说明当前候选。
4. 可随时“停止全部”；开始另一件事用“新对话”。正在使用读屏软件时，可在阅读与语音设置中关闭应用自动朗读。

已登记资料主要涉及 Snow 12、Luna 6、部分 Ambutech 盲杖信息和有限的铁路／航空规则。资料有型号、承运人、地区与核验日期边界，详见 [来源目录](docs/v2-sources.md)。首轮验收聚焦辅具信息与铁路条件变化，不能由此宣称覆盖全部辅具和全部出行政策。

## Windows 本地运行

需要 Python 3.12；前端为静态 HTML/CSS/JavaScript，无需构建。

```powershell
git clone --branch feat/secondsight-v2 https://github.com/Xu107-hhh/secondsight.git
Set-Location -LiteralPath 'secondsight'
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

真实问答、语音识别与语音合成需要百炼 API Key 及对应服务额度。服务读取进程环境变量，不自动加载 `.env` 文件。以下方式在当前终端输入密钥，不把密钥写入代码或命令历史：

```powershell
$secondSightKey = Read-Host '输入百炼 API Key' -AsSecureString
$env:DASHSCOPE_API_KEY = [System.Net.NetworkCredential]::new('', $secondSightKey).Password
$secondSightKey.Dispose()
.\.venv\Scripts\python.exe -m uvicorn server:app --host 127.0.0.1 --port 7862
```

打开 <http://127.0.0.1:7862>。端口已占用时选另一个空闲端口，避免误连旧服务。关闭终端会结束该终端环境；密钥不得进入截图、日志、CSV附件或 Git。

未配置密钥仍可查看页面和资料，但真实请求不会返回模拟答案。手机相机和麦克风需要 HTTPS 等安全上下文，普通局域网 HTTP 地址不能作为手机可用性验收环境。

### 录音与浏览器

本轮用户已确认外部 Edge、Chrome 中真人录音和转写正常。Codex 内置浏览器本次采集到约1.5秒全静音，不能认定该浏览器的真人语音可用；录音调试请先使用外部 Edge 或 Chrome，并检查网站麦克风权限及实际输入设备。前端沿用 v1 的浏览器原生采集与 Web Audio 重采样路径。具体测试范围见 [验证记录](docs/v2-verification.md)，不由此推定真实手机、读屏软件或所有设备均已通过。

## 测试与评测

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.cjs
```

自动测试验证软件行为，不是模型准确率或目标用户使用效果。真实复测包含辅具读参、补配置说明、换型号、铁路条件变化和真人语音；首次失败和复试分开留档，当前结果见 [验证记录](docs/v2-verification.md)。

队友拉取仓库后可直接使用 [三任务验证包](docs/validation-pack/README.md)：六张原始素材已随仓库提供，逐轮提问与人工评分分开。只向模型提交对应图片和任务原话，不上传评分文件。

`/eval-v2.html` 保留扩展评测与对照入口。v1提示词适配器不等于第一版整机体验；旧 `eval.html` 与历史“95%”报告不代表当前版本质量。

## 代码和协作入口

| 内容 | 入口 |
| --- | --- |
| 页面、图片与录音交互 | `web/index.html`、`web/app.js`、`web/style.css` |
| 请求与取消控制 | `web/task-api.js`、`web/task-client.js` |
| 模型网关、ASR/TTS | `server.py` |
| 对话状态、来源与回答组织 | `task_service.py` |
| 已核验资料 | `data/sources.json` |
| 团队同步和分支流程 | [协作指南](docs/团队协作指南.md) |
| 可领取任务和验收要求 | [团队看板](docs/v2-team-board.md) |
| 本轮修复范围 | [修复执行计划](docs/v2-repair-plan.md) |
| 需求依据与引用边界 | [研究证据](docs/research-evidence.md) |
| v1回退与隔离 | [回退说明](docs/v1-rollback.md) |

任务与照片只保留在当前页面，刷新或新对话后清空；浏览器仅保存字号、语速和自动朗读偏好。任务状态由单个服务进程签名，服务重启后需要新建对话。图片和转写需发送到配置的云服务；当前产品不具备离线AI、账号同步或系统级语音唤醒。

仓库保持私有。队友从 v2 协作分支工作，未经明确发布安排，不向 `deploy` 远端推送、不替换线上 v1。初赛代码与资料保留在 `v1-finalist-20261028` 标签（提交 `76aa96e`）及 Git 历史中。
