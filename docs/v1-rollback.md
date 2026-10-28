# v1 隔离、检查与回退

## 已固定的基线

- 原工作目录：`D:\Xu Data\竞赛\天猫ai黑客松\secondsight`
- 原分支：`master`
- v1提交：`76aa96e`
- 本地标签：`v1-finalist-20261028`
- v2工作目录：`D:\Xu Data\竞赛\天猫ai黑客松\secondsight-v2`
- v2分支：`feat/secondsight-v2`

两个工作目录通过 Git worktree 共享提交数据库，已检出的文件和依赖环境各自独立。新标签、新分支或本地提交不会自动改变线上服务。标签目前仅在本地；本次实现不推送、不合并、不重新部署原魔搭空间。

## 检查 v1 未改变

```powershell
git -C 'D:\Xu Data\竞赛\天猫ai黑客松\secondsight' status --short
git -C 'D:\Xu Data\竞赛\天猫ai黑客松\secondsight' rev-parse HEAD
git -C 'D:\Xu Data\竞赛\天猫ai黑客松\secondsight' rev-parse v1-finalist-20261028
```

本次实现结束时原目录应保持干净，HEAD仍等于标签。之后若v1有人继续修复，先检查新增提交，再决定回退到哪个版本，不直接覆盖他人改动。

## 本地返回 v1

停止自己启动的 v2 服务，在原工作目录启动 v1 即可。两个版本若同时启动，分别使用不同端口；v2约定端口7862，v1维持原配置。

不要把 v2 文件手工复制进 v1，不需要执行硬重置或删除目录。

## 线上切换与恢复

v2应先在独立测试空间验证 HTTPS、相机/麦克风、模型权限、依赖和设备。测试空间使用独立的测试额度配置。原参赛链接保留给v1，未经完整验收不替换。

如果未来已经用v2替换线上，回退需要发布已固定的v1代码并重新部署；代码回退与线上构建恢复是两件事，不能承诺瞬时恢复。上线前必须通过平台界面确认目标提交和部署状态，完成后用无痕窗口及手机验证。

## 部署配置清单（只记录名称及非敏感值）

发布负责人在密码管理器或平台环境变量页保留实际值，禁止将密钥写入本文件：

|配置|回退前需要核对|
|---|---|
|空间所有者、空间名、Git提交|原参赛地址对应的目标是否正确|
|DASHSCOPE_API_KEY / MS_TOKEN|分别在哪个平台环境配置，不能用前端保存代替|
|UPSTREAM_PROVIDER / MODEL_OVERRIDE|v1实际使用的提供方和模型|
|ASR_MODEL / TTS_MODEL / TTS_VOICE|旧语音模型和音色是否仍可用|
|RATE_LIMIT_PER_HOUR / PORT|平台实际值|
|v2 TASK_MODEL|仅v2使用，不以此推断v1配置|
|v2 TRUSTED_PROXY_IPS|默认不信任转发头；需要真实客户端限流时，仅填写平台确认的代理IP|

本次没有读取线上秘密配置，也没有宣称已完成一次真实线上回滚。依赖按各版本的requirements安装；v2的隔离环境不修改v1的Python环境。
