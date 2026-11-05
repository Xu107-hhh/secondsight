# rc.8 出行专项接入说明

适用交付版本：`3.3.0-rc.8`。主项目承接时，以交付分支的实际提交与根目录 `VERSION` 为准。本说明不包含运行口令、个人设备地址或私有配置。

交付分支已融合主仓库 `master` 的 `da6f1e7f5073e26f69cee103e9ce66f57ffede4b`，保留 PR #17 的手机取景与实时稳定性修复，没有以出行专项文件整份覆盖主线改动。版本仍为 rc.8；合并后 Python 共 335 项，325 项通过、10 项可选 OCR 跳过，Node.js 223 项全部通过。既有实体设备记录对应专项版本，合并后浏览器与设备验证以交付记录为准。

本次交付完成的是现有出行准备流程的简化、官方依据展示与双端适配，并包含使其可用的共享语音连接、重试和播放修复。它沿用现有 FastAPI 服务、静态前端和资料注册表，不要求主项目重构，也不新增订票、代预约、路线规划或实时导航业务。

## 1. 接入范围与模块

| 模块 | 文件 | 接入职责 |
| --- | --- | --- |
| 方式与主题选择 | `web/travel-guide.js` | 八种方式、实际承运航司、帮助主题、“依据与来源”入口；导出 `SecondSightTravelGuide`。 |
| 来源展示 | `web/sources.js` | 回答、来源目录、保存结果共用的来源卡；导出 `SecondSightSources.createCard`、`createCatalog`。 |
| 页面协调 | `web/app.js` | 场景、请求取消、语音、目录弹窗、焦点恢复、保存重查的整合。 |
| 页面与样式 | `web/index.html`、`web/style.css`、`web/desktop.css`、`web/desktop-chat.js` | 出行入口和来源弹窗的 DOM、手机单列／桌面布局、连续对话中的来源卡。 |
| API 与客户端状态 | `web/task-api.js`、`web/task-client.js` | 同源请求、返回格式检查、AbortSignal、迟到响应丢弃、签名状态透传、朗读分段与队列。 |
| 来源与规则 | `data/sources.json`、`travel_rules.py` | 已登记资料、合法方式／航司／服务匹配、确定性准备清单及来源目录。 |
| 对话服务 | `task_service.py` | `travel_info` 分流、证据校验、普通文字兼容、状态签名、历史行程兼容。 |
| HTTP 与普通语音 | `server.py` | 出行与来源路由、普通问答、ASR、TTS；与其他场景共用。 |
| 实时互动 | `realtime_service.py`、`web/realtime.js` | 可选 WebRTC 互动、SDP 交换、权限与连接错误、媒体释放。 |
| 保存兼容 | `web/saved-results.js`、`web/journey.js` | 白名单阅读副本、旧行程描述与时间格式；当前界面不恢复个人行程编辑器。 |
| 可选测试入口 | `web/preview.html`、`scripts/run_local.py`、`scripts/run_phone.py`、`scripts/run_phone_share.py` | 布局预览、本机启动、同 Wi-Fi 证书测试、经同意的临时 HTTPS 测试；不是正式发布依赖。 |

前端没有构建步骤，使用普通脚本加载。保留 `index.html` 的依赖顺序：API／客户端、`journey.js`、`travel-guide.js`、`sources.js`、保存与其他共享模块，最后加载 `app.js`。`sources.js` 必须在使用它的保存详情、桌面对话和页面代码之前就绪。

主要浏览器接入点：

- `TaskAPI.createTaskAPI({fetch, timeoutMs})`：可注入 fetch；`travelSources()`、`turn()`、`transcribe()`、`synthesize()` 是本次相关方法。
- `TaskClient.createTaskClient(api, {onChange})`：`submit()`、`cancel()`、`newTask()`、`retry()` 和 `snapshot()` 管理请求与状态。切换方式、编辑输入或开始新任务时需保留取消与代次检查。
- `SecondSightTravelGuide.createUI({container, onNavigate, onQuery, onQuestion, onSources})`：`onQuery` 提供已校验的 `travel_info` 与可读主题文字；`onSources` 提供当前方式。
- `SecondSightSources.createCatalog({container, status, modes, load})`：通过 `open(mode)`／`close()` 管理只读目录；关闭后不接收旧请求结果。

API 使用根路径的同源 URL。若主项目将页面挂在子路径，应在网关或统一请求适配层同时处理 `/task/*`、`/travel/*`、`/asr`、`/tts`、`/realtime/*`；现代码没有独立的 API 基址配置。静态页面、目录、语音和实时请求必须保持一致的来源关系。

## 2. 八种方式与覆盖边界

| 分组 | `mode` | 当前界面主题 | 来源绑定数及范围 |
| --- | --- | --- | --- |
| 市内 | `metro` | 协助、导盲犬 | 3；全国无障碍原则、城市公共交通运营信息及服务犬便利，具体地铁安排另核。 |
| 市内 | `bus` | 协助、导盲犬 | 3；同类全国依据，具体线路、车辆和上下车服务另核。 |
| 市内 | `taxi` | 协助、导盲犬 | 2；全国原则整理的联系、接应建议，不保证某司机或平台已提供服务。 |
| 跨城 | `rail` | 协助、导盲犬、中转 | 5；国铁集团中国大陆铁路的服务说明、申请页面和企业运输规程。 |
| 跨城 | `air` | 协助、导盲犬、客舱辅具 | 6；东航／上航、国航的有限国内规则；辅具主题当前只有国航有匹配资料。 |
| 跨城 | `coach` | 协助、导盲犬 | 2；全国原则，实际客运站和承运人安排另核。 |
| 跨城 | `ferry` | 协助、导盲犬 | 2；全国原则，实际码头、船舶和航线安排另核。 |
| 步行接驳 | `walk` | 出发前准备 | 1；出发前确认与求助建议，不判断实时过街、障碍或道路安全。 |

注册表共有 19 条出行资料、53 项准备步骤。同一来源可以关联多种方式，表中绑定数不等于不同法律文件数量。当前没有收录具体城市的地方细则；`source_level: local` 仅作为类型预留。

当前流程不要求先买票或填写日期、出发地、目的地。“已有行程”、行程表单和独立时限核对入口已移除。申请时限属于相应规则说明，不等于本次服务已申请或获受理。未知航司、超范围线路或未收录组合应保留需核实的回答，不能借用另一航司或方式的材料。

## 3. 路由与数据契约

### 3.1 路由

| 方法与路径 | 用途 | 云服务要求 |
| --- | --- | --- |
| `GET /travel/sources` | 无需先提问的八方式来源目录 | 无问答模型调用。 |
| `POST /task/turn` | 通用出行查询、普通问题、下一步、依据、结束；兼容旧行程动作 | `travel_info` 确定性生成；任意自由问题可能调用模型。 |
| `GET /task/sources` | 既有完整注册表，包括其他场景资料 | 无；当前出行目录使用专用路由。 |
| `GET /task/health` | 普通模型配置、本机 OCR 可用性 | 仅配置检查，不等于云端连通成功。 |
| `GET /asr`、`POST /asr` | 转写配置检查、录音转文字 | 普通转写调用云 ASR。 |
| `GET /tts`、`POST /tts` | 合成配置检查、文本朗读 | 服务端合成调用云 TTS，缓存命中可复用。 |
| `GET /realtime/health`、`POST /realtime/session` | 实时配置检查、SDP 协商 | 可选实时云服务；媒体使用 WebRTC。 |

`/task/visual`、`/local-ocr`、旧 `/llm` 与其他场景仍存在；它们不是本次新建的出行业务接口。将 `server.py` 的相关差异合入主服务时，保留主项目的其他路由。FastAPI API 路由必须注册在根目录静态挂载之前。

### 3.2 通用准备查询

```json
{
  "action": "travel_info",
  "text": "高铁／火车：携带导盲犬",
  "travel_info": {
    "mode": "rail",
    "service": "guide_dog",
    "operator": "CR"
  }
}
```

| 字段 | 类型与含义 |
| --- | --- |
| `state` | 可选，原样传回上次服务端签名状态；新任务省略。客户端不修改其内容。 |
| `travel_info.mode` | `metro/bus/taxi/rail/air/coach/ferry/walk`。 |
| `travel_info.service` | 请求模型接受 `visual_assistance/guide_dog/transfer/cabin_aids`，实际覆盖按上表及登记资料决定。接受枚举不等于该组合一定有资料。 |
| `travel_info.operator` | `CR/MU/FM/CA/OTHER/null`；航空指实际承运人。铁路界面发送 `CR`，其余六种方式发送 `null`。未知航司使用 `null` 或 `OTHER`。 |
| `text` | 可读主题，便于显示对话历史；明确的 `travel_info` 选择是查询依据，不用此文字推导或确认行程。 |

响应保留 `state`、`answer`、`speech`、`evidence`、`missing`、`next_steps`、`changes`、`warnings`、`comparisons`、`meta`，并返回 `travel_info`、主题 `title` 和 `journey_view`。通用主题的 `meta.llm_calls` 为 0；`state.goal` 使用具体主题名称，供保存列表命名。

`speech` 包含准备步骤和必要提醒，避免只朗读摘要遗漏材料；`action: next` 可读完整当前步骤，`action: evidence` 读取已选来源，不反复只给第一个步骤。两种动作继续使用签名 `state`。结束使用 `action: end`。

明确的新方式文字，例如“地铁带导盲犬”“坐公交需要协助”，进入确定性清单；多方式、实时导航、境外范围会明确提示。辅具选购与比较继续走原辅具流程。不要把所有 `action: turn` 或任意语音问题都标为“无需模型”。

### 3.3 来源目录与证据

`GET /travel/sources` 返回完整目录，无筛选参数要求：

```json
{
  "modes": [
    {
      "mode": "rail",
      "label": "高铁／火车",
      "scope_note": "<该方式的适用边界>",
      "sources": []
    }
  ]
}
```

上例仅表示结构；实际返回八个方式及各自来源。目录由 `travel_source_catalogue()` 沿用 `travel_information()` 的合法方式／航司／主题组合生成，按 `source_id` 去重。不要改为把整个注册表直接塞进每个分类。

每条 `sources[]` 与回答的 `evidence[]` 共用以下字段：

| 字段 | 使用规则 |
| --- | --- |
| `source_id` | 注册表稳定 ID；API 来自注册项 `id`。 |
| `document_title`、`title` | 前者是正式文件／官方页面名称；后者可含应用主题，不能把主题当法条标题。 |
| `issuer`、`provider` | 前者是发布／制定机构；后者兼作规则路由标签。优先展示 `issuer`，不把转载网站或路由标签当制定机关。 |
| `source_level` | `national/operator/local`；只按登记值显示，不根据域名或交通方式猜测。 |
| `legal_level` | 法律、行政法规、企业运输规则、服务说明等明确性质；运营方服务说明不是法律法规。 |
| `region`、`route_scope`、`service_type` | 可读适用范围、机器匹配范围、服务类别，防止跨方式／跨航司套用。 |
| `url`、`location` | 官方原文链接及对应条款／页面位置；前端只生成允许协议的链接，文字用字面文本渲染。 |
| `verified_on`、`effective_on` | 项目核验日期与官方生效日期，后者可能为空，两者不能互相代替。 |
| `quote` | 登记正文；可能是原文节选，也可能是中文转述，性质以 `location` 为准。 |
| `preparation_steps`、`preparation_label` | 应用依据该来源整理的准备建议；不是逐字法条，也不是自动获得服务的保证。 |

`source_evidence()` 统一从注册表填充元数据；模型提供的机构、来源层级等不能覆盖注册值。`TaskService._evidence()` 仍核对来源 ID 和引用范围。目录失败显示重试，旧回答保持可读，不生成虚构来源补位。

## 4. 来源维护

`data/sources.json` 是共享数组，还包含辅具资料。按稳定 ID 合并条目，并保留其他场景数据。新增或修改规则时：

1. 打开对应官方文件，核对制定机构、正文、版本和适用范围。全国法规与运营方规则分别标注；网页转载机关不作为法律制定机关。
2. 更新同一来源的 `text`、`location`、`region`、元数据与 `preparation_steps`。保留“原文节选／中文转述／应用建议”的区别。动态页面无法重新取得正文时，如实记录核验限制，不虚改日期。
3. 只有原文明示申请提前量时才填 `deadline_hours`、`deadline_event`；值机／登记到场提前量不能变成申请截止时间。
4. 在 `travel_rules.py` 中将新资料接入准确的主题与范围。`route_scope` 当前为 `mainland_rail/domestic_air/mainland_general`；新增来源仅写入 JSON 不会自动成为目录或答案依据。
5. 同步来源允许域名、元数据与绑定测试，运行定向测试。发布时重启应用进程并刷新前端目录；服务启动时加载注册表，页面目录也有当前页面缓存。

当前全国依据为《中华人民共和国无障碍环境建设法》和《城市公共交通条例》；铁路、航空使用各运营方登记文件。完整链接和层级审查见 [rc.8 来源展示记录](../v3.3-source-display.md)。法律的一般义务不证明某站、某车或某班次此刻具备某项服务。

## 5. 普通语音与实时互动依赖

### 普通录音 → 转写 → 核对 → 朗读

1. 浏览器申请麦克风权限，采集后转换为 16 kHz、单声道 PCM16 WAV。
2. `web/task-api.js` 以 `audio/wav` 原始字节调用 `/asr`。较长 WAV 按最多 6 MiB 安全分段；后端校验静音、时长与 WAV 格式，再使用固定业务空间的 `qwen3-asr-flash` compatible 接口。JSON `audio` data URI 保留兼容，不能传任意下载 URL。
3. `/asr` 成功返回 `{ "text": "..." }`。普通转写可先回填输入框核对；提交的文字进入同一个 `/task/turn`。网络类失败支持重试当前录音，无效录音要求重录。
4. `/tts` 接收 `{text, rate}`，每次 1–300 字，`rate` 限制为 0.5–2.0。前端请求 `?fmt=bin`／`Accept: audio/mpeg`，取得 MP3；既有 JSON data URI 返回保留兼容。
5. 普通回答使用 `cosyvoice-v2`、默认音色 `longxiaochun_v2`。首段最多 70 字，随后保留完整文本，播放时最多预取下一段；停止、新任务和切换场景应取消请求并丢弃迟到音频。短提示可优先设备本地语音，服务端 `quick` 路径尝试 Sambert 后回退普通合成。

普通问答默认 `qwen3.8-flash`。问答与 ASR 的 HTTPX 客户端明确 `trust_env=False`，TLS 校验仍开启；实时有独立直连客户端。TTS 继续沿用 DashScope SDK。这不是对系统代理的修改；若部署网络必须经代理，应由主项目明确评估网络接入方式后调整客户端并复测。

录音只在当前页面内存中为重试暂存；编辑、重录、新任务或刷新会清除。不要将录音、转写、照片或凭据加入诊断日志。ASR 的超时、鉴权、繁忙和连接错误继续使用已清洗的固定响应。

### 可选实时互动

`web/realtime.js` 创建 WebRTC 媒体和 data channel，以 `application/sdp` 向 `/realtime/session` 提交 offer，服务端返回 SDP answer。模型为 `qwen3.8-omni-flash-realtime`。出行场景只用麦克风；其他场景的相机逻辑沿用主项目。

需要匹配的 API 凭据、业务空间、地域及可用的浏览器 WebRTC。用户先同意持续收音／相机处理；结束、切后台、断网或取消后应关闭媒体和连接。具体规则或规格问题仍进入核对流程，不能将实时自由回答当作已登记政策依据。

`/realtime/health` 的 `configured` 仅表示配置齐全，`connection_tested` 为 false，不代表握手、实际声音或插话已验证。实时 SDP 上限为 64 KiB、握手上限为 20 秒；保留 `Origin`／同源检查、固定上游、请求取消与 `X-Realtime-Error` 错误码。临时测试或代理重写 Host 时，只允许部署方配置精确 `REALTIME_PUBLIC_ORIGIN`，不得从请求转发头自动建立信任。

## 6. 环境与配置

按仓库 CI 使用 Python 3.12、Node.js 22。前端无需打包；服务依赖见 `requirements.txt`，版本约束见 `requirements-lock.txt`，可选本机 OCR 另见 `requirements-ocr.txt`。`cryptography` 用于可选手机测试证书，不是出行清单的计算依赖。

从仓库根目录安装和启动，以下路径均为占位：

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt -c requirements-lock.txt
.venv/bin/python scripts/run_local.py --config-csv '/path/to/private/workspace.csv' --port 7893
```

Windows 使用 `.venv\Scripts\python.exe` 替换 Python 路径。启动器读取业务空间导出的双列 CSV，校验完整凭据、业务空间、地域和专属端点，只注入子进程环境，监听本机回环接口。CSV 不属于交付资料，不进入仓库或压缩包。

主项目使用已有部署配置系统时，在导入 `server`／`realtime_service` 前设置：

| 变量 | 占位示例／默认 | 作用 |
| --- | --- | --- |
| `DASHSCOPE_API_KEY` | `<由部署密钥系统注入>` | 仅后端读取，浏览器不接收。 |
| `UPSTREAM_PROVIDER` | `dashscope` | 本交付语音链路使用的后端。旧 `ms` 后端不具备同等 ASR/TTS 能力。 |
| `DASHSCOPE_WORKSPACE` | `<workspace-id>` | 普通问答与 SDK 对应业务空间。 |
| `DASHSCOPE_REGION` | `cn-beijing` 或 `ap-southeast-1` | 与凭据和空间一致。 |
| `REALTIME_WORKSPACE_ID` | `<同一workspace-id>` | 实时服务空间。 |
| `REALTIME_REGION` | `<同一region>` | 实时服务地域。 |
| `REALTIME_PUBLIC_ORIGIN` | `https://app.example.com` | 需要时指定精确应用 HTTPS 来源，不含路径或末尾斜杠；本机原始运行可省略。 |
| `TASK_MODEL`、`ASR_MODEL` | `qwen3.8-flash`、`qwen3-asr-flash` | 普通问答与转写模型。 |
| `TTS_MODEL`、`TTS_VOICE` | `cosyvoice-v2`、`longxiaochun_v2` | 普通朗读模型及音色。 |
| `HOSTED_PREVIEW` | 本机启动器设为 `0` | 影响本机 OCR 和托管限额逻辑，不是身份验证开关。 |

上表不是可直接使用的凭据文件；当前服务不自动读取 `.env`。本机目录和确定性 `travel_info` 不依赖可用模型凭据，普通自由问答、转写和云朗读依然需要服务配置及额度。

正式手机环境需要可信 HTTPS、用户媒体授权及正确的应用来源。手机测试脚本是可选工具：证书方案只面向同 Wi-Fi；临时分享方案须先取得用户同意，单独开启和停止通道。两者都有独立配对门禁，不应把测试用配对脚本当主项目的账号／鉴权体系。主项目正式公开服务沿用自身访问控制与限流策略；现有普通服务的限流不等于用户认证。

## 7. 合并与接入顺序

1. 在主项目工作分支记录接入前提交和运行版本；检查交付 `VERSION`、变更记录及相关测试，并确认上述主线修复已包含在分支中。若主线继续前进，对共享语音、取景与实时文件做三方合并并复测。GitHub 分支上传与正式部署是两步，上传不自动改变托管应用。
2. 合并 `travel_rules.py`、`task_service.py` 的出行与证据差异，按 ID 合并 `data/sources.json`。保留原辅具知识、对话字段、图片边界和其他主项目模块。
3. 在主服务中接入 `GET /travel/sources` 与 `POST /task/turn` 的 `travel_info` 分流；保持相同返回结构。若复用 `TaskService`，初始化时传正确 `sources_path` 和原有 completion 回调。
4. 将方式选择、来源卡和保存元数据接入主页面，合并 `app.js` 中的相关协调代码与需要的 DOM／CSS。页面存在的 `travel-guide`、来源 dialog、状态区域及焦点目标须与代码一致；同时检查桌面对话来源渲染。
5. 将共享语音修复合并到主项目已有录音、API、播放及实时模块，保持原有其他场景行为。不要仅替换某个端点而丢失前端分段、错误恢复或取消语义。
6. 配置同源路由、环境变量及媒体 HTTPS 条件，重启后开启新任务；更新静态资源版本并刷新页面，防止新旧接口／脚本混用。
7. 执行离线回归、来源目录及双端交互测试，再在授权的配置环境完成普通语音和可选实时检查。通过主项目审核后发布，不在合并时自动开通临时隧道或上传私有文件。

没有数据库迁移要求。若主项目与本交付共享文件分歧较大，按上述边界合并差异；分类界面、来源数据、后端契约与对应测试应作为同一次接入交付，避免前后端不同步。

## 8. 旧状态、保存兼容与回退

- 当前界面不提交 `travel_draft`／`travel_update`。后端保留其最多两段 rail／air 行程契约供旧客户端兼容，普通问题不会自动转成草稿。
- `journey_visible` 控制当前结果是否展示旧个人行程。通用查询保留签名状态中的已确认输入，但 `journey_view.legs` 为空；保存时只取当前展示条件，不从隐藏旧行程恢复卡片。
- 浏览器阅读副本仍使用 `secondsight_saved_results_v1`，`schema: 1`。保留白名单 `travel_info`、回答、出处和核验日期，不持久化签名状态、照片、录音或完整对话历史。
- 通用结果重查新建任务，再发送原 `travel_info`；旧具体行程记录仍可读，重查返回原方式选择，不自动复用旧日期。旧来源缺元数据时展示缺失提示，不凭空补机构、范围或日期。
- 签名状态当前使用进程内密钥；重启失效，多进程之间也不能假定可互相验签。现版本应使用单服务进程或保持会话路由一致；跨进程会话方案属于主项目另行设计的范围。

回退使用事先记录的接入前提交或发布制品，将后端、注册表与静态前端一起回退，重启并刷新开始新任务。不删除用户浏览器阅读副本；必要时先导出文本。回退期间停止新建请求、播放和实时媒体，避免旧请求写入新界面。临时手机通道若已启用，单独停止其进程；证书信任由测试设备用户自行移除。

## 9. 检查命令与验收

以下为仓库根目录的离线检查，不读取真实凭据，也不调用云端：

```sh
.venv/bin/python -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.cjs
```

仅复核出行接入时可先运行：

```sh
.venv/bin/python -m unittest tests.test_sources tests.test_travel_info tests.test_travel_rules tests.test_travel_journey tests.test_task_service tests.test_server_integration
node --test tests/travel-guide.test.cjs tests/sources.test.cjs tests/saved-results.test.cjs tests/task-api.test.cjs tests/task-client.test.cjs tests/task-ui.test.cjs tests/speech-pipeline.test.cjs tests/realtime.test.cjs
```

CI 的完整步骤见 [checks.yml](../../.github/workflows/checks.yml)。交付提交形成后可运行 `python scripts/check_runtime.py --ref HEAD` 检查该提交的运行制品；它检查 Git 引用，不代表未提交工作区的内容。

`tests/browser-travel-preparation.js`、`tests/browser-travel-sources.js`、`tests/browser-device-preview.js` 是接受已打开 Playwright `page` 的异步场景函数，不是独立 `node 文件名` 命令。将页面导航到接入后的应用，用项目浏览器测试驱动加载场景；按需传入本地输出目录。两份出行场景使用真实本地登记资料，并包含明确的失败／迟到请求注入。

可复用浏览器运行器的最终命令见本交接目录的 README。Playwright 是复测工具；个人电脑上的工具安装路径、截图输出和日志不是应用启动依赖。

人工接入检查至少包括：

1. 不提问即可按八方式打开来源目录；机构、范围、日期和原文链接可达，目录加载失败可重试且不破坏当前回答。
2. 铁路和已登记航司主题有对应来源；未知航司不借用规则；地铁、公交等清单明确当地确认事项。
3. 电脑、手机及窄屏大字布局不溢出，键盘与弹窗焦点可预测；重听、停止、来源展开和返回按钮可触达。
4. 保存后查看／导出保留来源，重新核对生成新任务，旧个人行程不重新出现。
5. 普通录音的转写、编辑、发送、朗读和原录音重试；取消后不接收旧文字或音频。实时功能如启用，另测开始、打断、结束和麦克风轨道释放。

真实语音脚本 `tests/browser-voice-live.js` 和 `tests/browser-realtime-connect.js` 会访问实际云服务，必须在允许的测试环境运行并预留额度；使用公共合成语音或获同意的测试输入。接口 HTTP 200、模拟麦克风和布局通过不能单独证明实体设备出声或读屏可用。

## 10. 已知限制与证据入口

- 资料有限覆盖中国大陆全国性原则、国铁及部分国内航司规则；没有完整城市细则、所有航司、国际行程、轮椅电池或代预约覆盖。实际受理、资格、站点设施和服务安排仍需向运营方核实。
- 普通语音依赖网络与服务额度；一次实测时延不代表稳定性能。健康检查只反映配置。实时互动是可选功能，与普通录音的 ASR/TTS 不是同一连接链路。
- 保存仅限当前浏览器来源与本地存储；没有账号同步、跨设备历史或跨部署签名恢复。不同测试域名的保存内容也不自动迁移。
- rc.8 已有实体 iPhone 基本语音及来源标题／链接展示正常的用户反馈；VoiceOver、TalkBack、长期多设备／并发与完整目标用户任务验收仍未完成。
- 本地回归通过不等于 GitHub CI 已通过，也不等于主项目合并后或正式托管环境已经验证。

详细核对依据见 [rc.8 来源展示与验证](../v3.3-source-display.md)、[接口及旧行程兼容](../v3.3-api.md)、[普通语音与手机测试](../v3.3-phone-test.md)。`outputs/` 中的本地截图、诊断和连接文件受 Git 忽略，不应作为主项目启动依赖；交付资料只携带经过整理的非秘密说明与允许分享的验证摘要。
