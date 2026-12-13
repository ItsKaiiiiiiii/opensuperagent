# OpenSuperAgent

**面向企业团队的 7×24 小时云端智能体自部署平台。**

[English](README.en.md) | [简体中文](README.md)

OpenSuperAgent 的设计受 DeepSeek Harness 团队[《Super-agent 设计探索：迈向更自主的 Agent 系统》](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg)启发——一个入口接收消息、记住任务来龙去脉、并行推进多个任务，在此理念上落地为一套企业可自部署的开源平台：团队成员在飞书、Discord、Telegram、GitHub 等渠道里随时给智能体派活，它 7×24 小时在线承接、拆解执行、持续汇报进展。

你提出需求、补充方向，在需要时查看进展、验收结果。智能体不打烊，团队不等候。

项目还在早期，欢迎一起探索和改进。

![flow](./resource/flow.png)

## 试试看

需要 **Node.js >= 22.19.0**，以及可用的模型 API。

```sh
npm install -g opensuperagent
opensuperagent init
opensuperagent serve
```

打开 [http://127.0.0.1:7420](http://127.0.0.1:7420)，首次访问会进入初始化向导：创建管理员账户（之后本地访问也需要登录），再依次接入模型 Provider、消息渠道，并勾选要导入的 Worker 与 Skill——除账户外每一步都可以跳过，之后随时可以补齐。

其他认证方式：headless 部署可用 `OPENSUPERAGENT_SETUP_SKIP=1` 跳过向导并沿用 `console.admin_token`；忘记密码时停服后运行 `opensuperagent passwd` 重置。


## 按你的方式扩展

内置 10 个 Worker 和 13 个 Skill 作为可选种子（初始化向导里勾选导入，或在控制台直接创建），覆盖开发、测试、审查、文档、数据分析等任务。你也可以定义自己的角色和工作方法：

| 扩展 | 从这里开始 |
| --- | --- |
| Worker：角色、工具权限与模型 | [`seed/definitions`](seed/definitions) |
| Skill：可复用的操作说明与资源 | [`seed/skills`](seed/skills) |
| 实例配置 | [`config.example.yaml`](config.example.yaml) |

```sh
opensuperagent def import ./my-worker.json
opensuperagent skill import ./my-skill
```

默认配置与运行数据保存在 `~/.opensuperagent`，可通过 `--config <路径>` 指定配置文件。

所有 CLI 命令（包括 `init`）按以下优先级选择配置：`--config <路径>` > `OPENSUPERAGENT_CONFIG` > 当前目录的 `config.yaml` > `~/.opensuperagent/config.yaml`。显式指定的配置文件不存在，或 `--config` 缺少路径时，命令会报错退出；只有未指定且未发现配置时，`init` 才创建默认配置。

## 本地开发

```sh
npm ci
npm ci --prefix web
npm run dev -- serve
# 另一个终端
npm run dev:web
```

检查与构建：`npm run typecheck`、`npm --prefix web run lint`、`npm test`、`npm run build`。

欢迎带着自己的工作场景来试用、提 [Issue](https://github.com/thefullgc/opensuperagent/issues) 或贡献代码，一起把这套思路打磨成好用的工具。

## 许可证

[Apache License 2.0](LICENSE) · Copyright 2026 OpenSuperAgent contributors.
