# OpenSuperAgent

**面向企业团队的 7×24 小时智能体自部署平台。**

[English](README.en.md) | [简体中文](README.md)

团队成员在飞书、钉钉、Discord、Telegram、GitHub 等渠道里随时给智能体派活，它 7×24 小时在线承接、拆解执行、持续汇报进展。你提出需求、补充方向，在需要时查看进展、验收结果。设计受 DeepSeek Harness 团队[《Super-agent 设计探索》](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg)启发。

项目还在早期，欢迎一起探索和改进。

![flow](./resource/flow.png)

## 快速开始

需要 **Node.js >= 22.19.0** 和可用的模型 API。

```sh
npm install -g opensuperagent
opensuperagent init
opensuperagent serve
```

打开 [http://127.0.0.1:7420](http://127.0.0.1:7420)，按初始化向导创建账户、接入模型和消息渠道即可（除账户外每步都可跳过）。Headless 部署用 `OPENSUPERAGENT_SETUP_SKIP=1` 跳过向导；忘记密码用 `opensuperagent passwd` 重置。

## 扩展

内置覆盖开发、测试、审查、文档、数据分析等场景的 Worker 与 Skill 种子。定义自己的角色和工作方法：

| 扩展 | 从这里开始 |
| --- | --- |
| Worker：角色、工具权限与模型 | [`seed/definitions`](seed/definitions) |
| Skill：可复用的操作说明与资源 | [`seed/skills`](seed/skills) |
| 实例配置 | [`config.example.yaml`](config.example.yaml) |

```sh
opensuperagent def import ./my-worker.json
opensuperagent skill import ./my-skill
```

## 本地开发

```sh
npm ci && npm ci --prefix web
npm run dev -- serve   # 另一个终端跑 npm run dev:web
```

## Fork 专属：dws 版钉钉接入（不上游）

本 fork 额外提供基于本机 dws CLI 的钉钉渠道 `dingtalk-dws`，适合无法创建钉钉自建应用、只能用 dws 操作钉钉的环境：

- **入站**：长驻 `dws event +listen-im` 子进程（默认 `@我 + 单聊`，可按人/按群订阅），消息经 ingress 进入 Router 调度。
- **出站**：回复通过 `dws chat +messages-send --as user` 以你本人身份发送（带 AI 角标），按 delivery 幂等键防重。
- **零凭据配置**：复用本机 dws 登录态；控制台「连接」页新建 DingTalk via dws 渠道即可，保存后点「测试」检查 dws 状态。
- 需在 `config.yaml` 的 `sources:` 加 `- source: dingtalk-dws`。
- 登录态过期时渠道状态会显示 failed，人工重新 `dws` 登录后在控制台点重连。

另附 `dingtalk-ops` worker（`seed/definitions/dingtalk-ops.json` + `seed/skills/dingtalk-ops`）：让任意渠道的 agent 通过 dws 主动操作钉钉（发通知、建待办、查日程、处理审批）。已有实例导入：

```sh
opensuperagent def import ./seed/definitions/dingtalk-ops.json
opensuperagent skill import ./seed/skills/dingtalk-ops
```

上游的官方 SDK 版钉钉渠道见 [issue #54](https://github.com/thefullgc/opensuperagent/issues/54) 与 `feat/dingtalk-channel` 分支；两者可并存。

## 许可证

[Apache License 2.0](LICENSE) · Copyright 2026 OpenSuperAgent contributors.
