# 出行专项改造交接包

本分支交付已确认的无障碍出行准备改造：按交通方式直接查准备事项，移除已有行程表单；规则附带官方依据；手机、电脑共用界面。版本为 `3.3.0-rc.8`，目标主仓库为 `Xu107-hhh/secondsight`，交付分支为 `feat/accessible-travel-preparation`。

接入主项目时从本分支整体审阅、合并，不只复制前端按钮。本次同时保留主项目 `master` 的手机取景、实时稳定性和包装日期核对修复，不修改主分支或自动发布正式站点。

## 先读这些资料

| 材料 | 用途 |
| --- | --- |
| [产品与界面说明](PRODUCT-AND-UI.md) | 最终行为、八类出行、双端截图、交互和验收清单 |
| [接入与维护说明](INTEGRATION.md) | 文件职责、接口与状态、配置、资料维护、合并和回退 |
| [验证记录](VALIDATION.md) | 自动测试、源资料审计、实体iPhone反馈及尚未验证的范围 |
| [机器可读验证汇总](validation-summary.json) | 整理后的检查结果，不含用户配置或临时连接信息 |
| [最终变化文件清单](changed-files.json) | 相对本次主分支基线的文件列表、变更类型和内容哈希 |
| [官方来源与适用范围](../v3.3-source-display.md) | 铁路、航空及其他交通方式的原文链接、机构和覆盖边界 |
| [实际来源库](../../data/sources.json) | 运行时使用的19条出行依据；同文件内还保留主项目辅具资料 |
| [接口说明](../v3.3-api.md) | 出行查询、来源目录与既有API约定 |
| [手机与语音说明](../v3.3-phone-test.md) | 录音修复、可选手机测试方式；正式部署无需安装本地证书或启动临时通道 |

## 范围与边界

- 市内：地铁、公交、出租车／网约车；跨城：高铁／火车、飞机、长途客车、轮渡；另有步行接驳。
- 航空只覆盖已收录的东航／上航、国航国内服务；未知航司不会套用别家的规定。其他六种方式的国家规范和本地询问建议，不冒充地方细则或实时服务保障。
- 页面不要求已购票或填写行程；查询准备信息不表示代预约、已受理或已获批准。保存的旧行程仍能读，重新核对回到方式与主题。
- 规则引用来自登记资料；法律、行政法规与企业规则分开标记，应用建议与原文分开。核验日期不等于生效日期。
- VoiceOver／TalkBack的完整用户验收、连续多轮和更多机型仍需主项目继续验证。已有iPhone反馈只证明基本进入、语音与来源展示可用。

## 本地运行

运行环境：Python 3.12；前端无构建步骤。使用主项目自己的有效配置，CSV或密钥放在仓库之外。

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt -c requirements-lock.txt
.venv/bin/python scripts/run_local.py --config-csv '/path/to/private-config.csv' --port 7893
```

打开 `http://127.0.0.1:7893/`；同站点的 `/preview.html` 可切换手机和电脑布局。实体手机使用主项目已有可信HTTPS入口；仅布局模拟不代表真机测试。具体模型、同源接口、网关与可选手机启动器见接入说明。

## 可复跑检查

```sh
.venv/bin/python -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.cjs
.venv/bin/python scripts/check_runtime.py --ref HEAD
```

可选浏览器检查使用 Playwright 1.58.2。它不是服务端生产依赖，以下示例把工具单独放在临时目录；`TMPDIR` 未设置时将路径换为系统临时目录。

```sh
npm install --prefix "${TMPDIR:-/tmp}/secondsight-browser-check" playwright@1.58.2
node "${TMPDIR:-/tmp}/secondsight-browser-check/node_modules/playwright/cli.js" install chromium
NODE_PATH="${TMPDIR:-/tmp}/secondsight-browser-check/node_modules" \
BROWSER_CHECK_URL='http://127.0.0.1:7893/' \
node scripts/run_browser_check.cjs \
  browser-travel-sources browser-travel-preparation browser-device-preview \
  browser-camera-framing browser-asr-retry browser-realtime-connect
```

运行前先启动本地应用。检查结果默认写入忽略目录 `outputs/browser-checks/`；这些检查使用模拟麦克风、合成画面、离线来源和受控错误，不能代替实际读屏或真实服务商稳定性验收。

## 与主项目的整合

最初开发基线为 `a12f591f314c7addf55a26fe9aee9784c3deb836`。交付前已与主项目 `master` 的 `da6f1e7f5073e26f69cee103e9ce66f57ffede4b`（PR #17）做三方整合：保留完整取景、相机切换、短暂断线恢复、语音转写失败隔离、包装日期核对和浏览器语音未启动回退；保留本专项的录音直连、取消保护、播放期间预取队列和详细连接错误分类。

交付分支基于上述主线提交创建，主项目应以PR差异为审阅范围。若主分支继续变化，先正常合并最新主线并复跑检查，不用旧快照覆盖整仓。外部引用、模型网关和已有部署权限不由本分支提供；正式上线由主项目决定。

本包不包含API Key、私人CSV、证书私钥、配对口令、临时HTTPS域名或用户媒体；仅提交代码、公开依据、说明、合成界面截图和整理后的验证结果。
