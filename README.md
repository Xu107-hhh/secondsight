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

# 看见 SecondSight V3.3 候选版

看见帮助视障用户读懂辅具商品信息、查询出行规定。手机和电脑共用三个入口：**帮我看、选辅具、查出行**。同一页面内切换会保留各场景的对话和草稿，离开时停止收音与播报；刷新页面会结束这次会话。

手机进入「帮我看」会取景；「选辅具」在点「拍商品」时才开相机，点「连续聊」才开麦。「查出行」可直接说话或输入问题，也可按交通方式查询。手机按住说话后松手发送，电脑点击麦克风开始、再点一次发送；原有文字草稿单独保留。

本轮协作候选为 `3.3.0-rc.18`，已整合 rc.17 相机修复与辅具选购分支。队友可用 `git fetch origin`、`git switch --track origin/integrate/v33-rc18` 获取，之后从该提交新建自己的功能分支。[四人总入口#8](https://github.com/Xu107-hhh/secondsight/issues/8)、[V3.3计划](docs/v3.3-plan.md)和[协作指南](docs/团队协作指南.md)记录任务与验收。指定 Intel 电脑的安装步骤见 [V3 赛前交接](docs/v3-prep.md)。

本地rc.8降低对话气泡背景不透明度，移除手机悬浮停止按钮及过程小字，接入边录边转写和统一Serena流式播报。实时视觉问题在原对话中核对本轮取景，主语音键可打断；普通模型经同题比较暂保留3.8 Flash。[rc.8本地验收记录](docs/v3.3-fluid-voice.md)说明真实云端与手机验收的边界。此前[rc.7对话流记录](docs/v3.3-conversation.md)和[rc.6修复记录](docs/v3.3-mobile-flow.md)保留。

源码版本与魔搭部署版本独立记录。[候选体验空间](https://www.modelscope.cn/studios/XuYi137/secondsight-v31-mobile?mode=full)提供决赛候选预览。部署对应的版本与源码提交见运行页面的 `release.json`。具体边界见 [验证与发布记录](docs/v3.2-verification.md)。[V3 原体验链接](https://www.modelscope.cn/studios/XuYi137/secondsight-v3-mobile?mode=full)保持不变。

## 出行专项交接

本分支整合出行专项与队长已验收的帮我看、公共流式语音，形成 rc.9 本地候选。主项目接入请从[出行专项交接包](docs/travel-handoff/README.md)开始，包含功能边界、接口、官方依据、双端截图、变化文件和复验步骤。

## V3.3 本轮新增

- rc.8 增加可直接查看的八类“依据与来源”目录；每条显示正式文件名、制定机构、层级、适用范围、核验日期及官方原文链接。电脑与手机共用适配卡片，准备建议和摘要按需展开，详情见 [出行依据展示与双端适配](docs/v3.3-source-display.md)。

- rc.7 修复普通语音转写及问答的系统代理连接问题，支持失败后重试同一段录音。取得用户同意后，可通过临时 HTTPS 分享在 iPhone Safari 测试，无需安装证书；同 Wi-Fi 证书入口仍可选。启动、配对和停止说明见 [手机测试与语音修复](docs/v3.3-phone-test.md)。电脑上的 `preview.html` 只是布局模拟，手机不能用电脑的 `127.0.0.1` 地址访问应用。
- rc.6 出行按「市内出行」「跨城出行」「步行接驳」分组，涵盖地铁、公交、出租车／网约车、高铁／火车、飞机、长途客车、轮渡和步行。选择方式和帮助主题即可查看准备清单；航空继续区分实际承运航司。
- 已移除“已有行程”、行程表单和独立“申请时限”入口；申请提前量放入对应服务说明，不再要求输入车票或日期。旧行程记录仍可阅读，重新核对会返回出行分类。
- 新方式依据全国无障碍及公共交通规范提供准备建议，具体站点、车辆、预约方式和材料需向当地运营方确认。航空有限覆盖东航／上航、国航国内行程；国际航线、轮椅电池和代预约未覆盖。步行准备不提供实时过街或避障指令。
- 普通在线朗读统一使用 `qwen3-tts-flash-realtime / Serena` 流式播报；手机中央语音键可打断，桌面保留停止入口。通用知识查询不调用问答模型，语音合成仍使用语音服务。
- 主动保存阅读版结果后，可在同一浏览器查看、逐条删除或导出文本。保存带来源和核验时间，不包含签名会话、照片、录音；重新核对新建任务并沿用已选主题。
- 厂家知识、图中观察、用户口述和卖家回复继续区分。详见[来源迁移账本](docs/v3.3-sources.md)和[20类验收模板](docs/validation-pack/v33-acceptance.md)，模板不代表通过成绩。

当前来源展示验证见[rc.8 出行依据展示](docs/v3.3-source-display.md)。语音与手机连接记录见[rc.7 手机测试与语音修复](docs/v3.3-phone-test.md)。历史记录：[rc.6 分类出行与双端验证](docs/v3.3-travel-modes.md)、[V3.3验证记录](docs/v3.3-verification.md)、[rc.5 出行简化](docs/v3.3-accessible-travel.md)。当前整合候选在本机验收；可选 HTTPS 手机测试通道按需另行开启。正式线上版本仍以其 `release.json` 为准。

**3.3.0-rc.17 的取景验收**：OPPO 系统浏览器、OPPO 夸克和华为 Edge 已完成 USB 取景验收，见[镜头选择与真机记录](docs/v3.3-camera-field.md)。本版也包含[实时连接恢复与按当前画面认物](docs/v3.3-realtime-object.md)。魔搭最近一次发布记录为 [rc.14](docs/v3.3-release-rc14.md)，线上实际版本以其 `release.json` 为准。

帮我看与出行的[公共基础](docs/v3.3-shared-foundation.md)已通过 PR #19 交付；rc.18 已整合辅具选购。手机进入“帮我看”自动开启后置取景，优先选择可识别的常规主摄并按能力申请高清（[相机修复记录](docs/v3.3-camera-field.md)），底色与其他功能统一，取景底栏透明、更多菜单按状态精简（[rc.11说明](docs/v3.3-compact-menu.md)）；桌面保留手动开启。权限失败、后台恢复与上传照片的行为见[相机与米白界面记录](docs/v3.3-look-camera.md)。

## 怎样使用

本地电脑端已改为单列连续对话：标题「看见 SecondSight」，标语「你说话，我看见，事情就办完」。每轮问题、当时的图片、回答与依据保留在消息流中，图片可放大、回答可重听；相机与资料按需打开，没有常驻侧栏。示例只填入素材与问题，确认后真实提交。手机保留相机主屏和原位输入，空白显示麦克风、有文字切换发送。当前本地页面为 `http://127.0.0.1:18080/`；`http://127.0.0.1:18080/preview.html` 可切换手机／网页展示，两种尺寸都加载真实应用并可操作。窗口较窄时自动使用手机布局。

电脑底栏已收为工具与输入两行；有办理步骤才显示“下一步”，失败在对应消息内重试，编辑草稿或开始新请求后旧重试失效。后端重启后请刷新开始新对话。人工运行 `tests/browser-desktop-live-flow.js` 会调用两次真实模型，其余布局和失败回归使用固定测试返回。

1. 取景时点「看一眼」描述、点「读文字」读原文，相机继续取景。也可以选图；线上候选使用「联网读图」，本地安装OCR依赖后可用「本机读字」。多图时选择要读的照片，原文可停止、重听或继续提问。
2. 手机可以按住说话键，等录音就绪再说，松手结束。读屏和键盘可以激活主语音键开始／结束录音；文字输入栏内也可点按麦克风录音。相机开着时会用结束录音时的画面回答。需要核对型号或转写时，可编辑后发送。相册和文字都在底栏。

   文字输入栏内的麦克风采用点按录音，结束后回填转写，确认后发送；清空文字可恢复麦克风，已有草稿也可返回语音入口继续说。中文输入法选字不触发发送，Enter 发送、Shift+Enter 换行。键盘可视区域适配已做模拟检查，真实 Android 软键盘与 TalkBack 尚待单独验收。
3. 先看或听回答，需要时再展开依据、查看待确认事项。补文字或图片可继续同一对话；换型号时明确说明当前候选。
4. 手机回答期间短按中央语音键可打断，长按可继续提问；桌面使用“停止”或“停止朗读”。开始另一件事用“新对话”。正在使用读屏软件时，可在阅读与语音设置中关闭普通回答自动朗读；此设置不会静音主动开启的实时通话。

三个场景均可点「实时互动」，确认后直接说话；「出行准备」只使用麦克风，其他场景也传输相机画面。开口、手机中央语音键或桌面「打断回答」可打断，点「结束互动」关闭麦克风和连接、保留取景；切后台或断网关闭全部媒体。开始实时互动会停止普通观察、录音和播报。物品、文字与包装日期在当前对话里核对清晰画面；精确辅具规格、配置或出行规则进入材料确认流程，避免直接播报低清视频中的错误参数。更多菜单仅保留当前可用的重听、新对话和阅读语音设置；保存清单在辅具与出行场景中可用。

已登记资料主要涉及 Snow 12、Luna 6、部分 Ambutech 盲杖信息、有限铁路／航空规则，以及全国无障碍和城市公共交通规范。资料有型号、承运人、地区与核验日期边界，详见 [V3.3来源目录](docs/v3.3-sources.md)和 [rc.6 新增方式说明](docs/v3.3-travel-modes.md)，不代表覆盖全部辅具和各地全部出行政策。

## Windows 本地运行

需要 Python 3.12；前端为静态 HTML/CSS/JavaScript，无需构建。

```powershell
git clone https://github.com/Xu107-hhh/secondsight.git
Set-Location -LiteralPath 'secondsight'
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt -r requirements-ocr.txt -c requirements-lock.txt
```

如持有控制台导出的业务空间CSV，可用启动器：

~~~powershell
.\.venv\Scripts\python.exe scripts/run_local.py --config-csv 'C:\私有目录\业务空间-apiKey.csv' --port 7893
~~~

启动器按字段读取完整Key，校验专属地址、业务空间和地域，只注入服务进程，不保存或打印秘密。不要用正则截取新格式Key，也不要把CSV提交Git或打入备份。服务只监听127.0.0.1。

本机读字使用 OCR 依赖中的预置模型，无需百炼 API Key。云端问答、语音转写和回答播报需要百炼 API Key 及服务额度。服务读取进程环境变量。可在当前终端输入密钥后启动：

```powershell
$secondSightKey = Read-Host '输入百炼 API Key' -AsSecureString
$env:DASHSCOPE_API_KEY = [System.Net.NetworkCredential]::new('', $secondSightKey).Password
$secondSightKey.Dispose()
.\.venv\Scripts\python.exe -m uvicorn server:app --host 127.0.0.1 --port 7862
```

打开 <http://127.0.0.1:7862>。端口已占用时选另一个空闲端口，避免误连旧服务。关闭终端会结束该终端环境；密钥不得进入截图、日志、CSV附件或 Git。

实时互动另需设置 `REALTIME_WORKSPACE_ID` 为百炼业务空间 ID，`REALTIME_REGION` 默认 `cn-beijing`；空间、地域和 `DASHSCOPE_API_KEY` 必须相互匹配。普通问答及SDK语音也使用该业务空间专属网关；可用 `DASHSCOPE_WORKSPACE` / `DASHSCOPE_REGION` 显式指定。当前实时模型为 `qwen3.8-omni-flash-realtime`。设置环境变量后重启服务；`/realtime/health` 的配置就绪仅表示必要配置存在，不证明真实连接或实际出声已通过。未配置时仍可使用原有功能。

若托管平台重写内部 Host，设置 `REALTIME_PUBLIC_ORIGIN` 为该应用精确的 HTTPS 来源（不含路径），例如候选应用的 `.ms.show` 域名；发布脚本从已核对的候选配置自动设置。本地运行不必配置，不接受通配来源或客户端指定上游地址。

只试本机读字时，直接运行启动命令即可。原文朗读依赖浏览器中的对应语言本地语音，原文可用读屏读取。手机相机和麦克风需要 HTTPS 等安全上下文，普通局域网 HTTP 地址不能作为手机可用性验收环境。默认 Docker 构建只安装云端服务依赖。V3 的本机读字验收使用上面的 Windows 环境。

### 录音与浏览器

普通录音沿用浏览器采集与 Web Audio 重采样，实时通话使用 WebRTC 音视频轨道。用户已分别确认桌面和手机能获得实时回答并插话打断。历史内置浏览器曾采集到静音，人工验证优先使用外部 Edge 或 Chrome。当前结果见 [V3.3验证记录](docs/v3.3-verification.md)；手机连续10轮、读屏和其他设备仍需独立验收。

临时手机分享使用 `scripts/run_phone_share.py`，只监听本机 7898，由单独启动的 Cloudflared 提供公网 HTTPS；必须先征得用户同意，并指定当次精确公开域名。Safari 打开私有连接文件中的配对链接，先点“连接这台手机”，成功后再点“打开应用”。GET 打开或链接预览不消耗口令，同源按钮提交才配对；链接一小时内一次有效，会话最多十二小时，有效 cookie 再次打开可继续。电脑需保持开机联网，测试结束分别停止分享入口和隧道。详细命令及可选证书方案见 [手机入口说明](docs/v3.3-phone-test.md)。

最新公网手机布局测试已完成录音、真实转写、回答和播报，三路接口均为 HTTP 200，无证书绕过、未配对请求被拦截；本次转写约 27.7 秒。证据见 `outputs/phone-share/public-voice-result.json`。该自动测试使用浏览器模拟尺寸和合成公共语音。配对流程修复后，用户另在实体 iPhone 确认“能进入，语音也正常”；VoiceOver 和长时间使用仍待单独验收。

## 测试与评测

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.cjs
```

自动测试验证软件行为，不是模型准确率或目标用户使用效果。真实复测包含辅具读参、补配置说明、换型号、铁路条件变化和真人语音；首次失败和复试分开留档。本轮证据与未完成项见 [V3.3计划](docs/v3.3-plan.md)，较早结果见 [V2 验证记录](docs/v2-verification.md)和 [V3.1 验证记录](docs/v3.1-mobile.md)。

队友拉取仓库后可直接使用 [三任务验证包](docs/validation-pack/README.md)：六张原始素材已随仓库提供，逐轮提问与人工评分分开。只向模型提交对应图片和任务原话，不上传评分文件。

`/eval-v2.html` 保留扩展评测与对照入口。v1提示词适配器不等于第一版整机体验；旧 `eval.html` 与历史“95%”报告不代表当前版本质量。

## 代码和协作入口

| 内容 | 入口 |
| --- | --- |
| 页面、图片与录音交互 | `web/index.html`、`web/app.js`、`web/style.css` |
| 请求与取消控制 | `web/task-api.js`、`web/task-client.js` |
| 模型网关、ASR/TTS | `server.py` |
| 实时音视频连接 | `realtime_service.py`、`web/realtime.js` |
| 对话状态、来源与回答组织 | `task_service.py` |
| 已核验资料 | `data/sources.json` |
| 团队同步和分支流程 | [协作指南](docs/团队协作指南.md) |
| 四人任务、现场安排和验收要求 | [V3.3计划](docs/v3.3-plan.md) |
| 当前测试记录与真机待验收 | [V3.3验证记录](docs/v3.3-verification.md) |
| 需求依据与引用边界 | [研究证据](docs/research-evidence.md) |
| v1回退与隔离 | [回退说明](docs/v1-rollback.md) |

任务与照片只保留在当前页面，刷新或新对话后清空；浏览器保存阅读偏好，以及用户主动保存的核对结果副本。副本仅供阅读，不能恢复旧签名会话。任务状态由单个服务进程签名，服务重启后需要新建对话。联网问答、转写和实时互动使用云服务；安装OCR依赖的本机版可离线读字，手机线上版仍联网处理。当前不提供账号同步或系统级语音唤醒。

仓库保持私有。队友从 `master` 开工作分支，提交 PR 后由队长统一审核、合并和发布。魔搭部署单独记录其源码提交。V3.2 实施前回退点为 `v3.1.0-local-baseline-20261104`（`d98379e`），本机备份位置见决赛交接。初赛代码与资料保留在 `v1-finalist-20261028` 标签（`76aa96e`）及 Git 历史中。
