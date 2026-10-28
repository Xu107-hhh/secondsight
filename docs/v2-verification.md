# v2 开发版验证记录 · 2026-10-28

## 已实现

- 统一手机Web入口与任务上下文；补条件、换图、换型号及交通方式后更新判断。
- `POST /task/turn`、健康检查、来源登记查询；既有ASR/TTS与旧评测接口保留。
- 12条官方来源，区分产品型号、实际承运方、航线适用条件与核验日期。
- 签名任务快照、用户原话与图片观察区分、引用编号/摘录校验、按产品主体归一化数字比较。
- 辅具信息及旧照片用于出行需要明确授权；停止/新建任务阻止迟到问答、ASR、TTS恢复。
- 可听依据和下一步、限制优先播报及长内容分段；偏好清除保留v1配置。
- 20个新评测任务与三类对照入口；导出原始结果，人工判定，不自动生成成功率。

## 已执行检查

|检查|结果及边界|
|---|---|
|Python unittest|74项通过：任务服务59、来源6、服务集成9；包括模型桩、超时、上下文和引用等行为测试，不是74个真实AI任务|
|Node内置测试|28项通过：前端22、评测及取消6|
|语法检查|server.py/task_service.py编译；app.js/task-api.js/task-client.js/eval-v2.js语法通过|
|真实浏览器|无头Microsoft Edge，390×844视口与特大字号无横向溢出，弹窗焦点、输入保留、结束/新建、迟到响应、原v1偏好保留均通过|
|浏览器接口桩|5次受控请求，20案例展示及缺密钥禁用运行检查通过；测试桩仅在独立浏览器会话路由中使用，不在产品代码中返回预制答案|
|运行中HTTP服务|`/task/health`返回ok=false；来源数量12；未配置模型的任务请求503；新旧评测页均200|
|v1隔离|原secondsight目录Git状态干净，HEAD与v1-finalist-20261028均为76aa96e|

运行命令：

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.cjs
npx --yes --package @playwright/cli playwright-cli -s=secondsight-v2 open http://127.0.0.1:7862 --browser msedge
npx --yes --package @playwright/cli playwright-cli -s=secondsight-v2 run-code --filename tests/browser-smoke.js
npx --yes --package @playwright/cli playwright-cli -s=secondsight-v2 run-code --filename tests/browser-layout.js
```

当前依赖会发出Starlette TestClient未来弃用httpx适配器的警告；现有测试通过。截图为本地`outputs/v2-desktop.png`和`outputs/v2-mobile.png`，没有截图伪造的真实AI回答。

## 必须继续完成的实际验收

- 当前进程没有DASHSCOPE_API_KEY或MS_TOKEN，因此没有执行真实Qwen/ASR/TTS调用，也没有真实模型20场景成绩。请在服务端环境配置后重启，从eval-v2.html执行。
- 16/20任务完成门槛、真实手机读屏和核心演示连续三次通过仍待执行。浏览器视口模拟不等于真机或读屏通过。
- 未执行真实视障用户研究；不要将团队代理测试写成用户采访。
- 未连接线上部署环境，未替换原魔搭空间，也未演练真实线上回滚。Docker打包文件已更新，尚未执行Docker镜像构建。
- 连续音视频不在主版本中；尚未验证此账号的模型权限和目标手机网络表现。

## 当前限制

引用摘录匹配不保证语义蕴含，图片观察仍可能误识别，需在实际任务里人工复核。资料库是有限的官方快照；未知型号、未知承运人及未确认航线应进一步核实。首版任务快照按单服务进程签名，重启后需要新建任务；没有多进程共享状态或云历史。

不同版本对照必须分别统计。v1提示词适配器保留旧检索和1024输出预算，并非v1整机复刻；同资料通用Qwen与v2使用同一模型及4096输出上限。所有结果需保留人工判定、原始问答及所用资料，不能将离线测试数写为模型成功率。
