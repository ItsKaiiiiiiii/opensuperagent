# OpenSuperAgent

**A self-hosted platform of 24/7 agents for enterprise teams.**

[English](README.en.md) | [简体中文](README.md)

Teammates hand work to agents anytime through Feishu, DingTalk, Discord, Telegram, or GitHub; the agents stay online 24/7 — accepting, executing, and reporting progress continuously. You set the goal, steer along the way, and review results when it suits you. Inspired by the DeepSeek Harness team's [Super-agent Design Exploration](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg).

The project is still in its early stages. Join in to explore and improve it.

## Quick start

Requires **Node.js >= 22.19.0** and access to a model API.

```sh
npm install -g opensuperagent
opensuperagent init
opensuperagent serve
```

Open [http://127.0.0.1:7420](http://127.0.0.1:7420) and follow the first-run wizard to create the owner account and connect a model provider (every step except the account can be skipped). For headless installs set `OPENSUPERAGENT_SETUP_SKIP=1`; reset a forgotten password with `opensuperagent passwd`.

## Extend it

Seed Workers and Skills cover development, testing, review, documentation, and data analysis. Define your own roles and working methods:

| Extension | Start here |
| --- | --- |
| Worker: role, tools, and model | [`seed/definitions`](seed/definitions) |
| Skill: reusable instructions and resources | [`seed/skills`](seed/skills) |
| Instance configuration | [`config.example.yaml`](config.example.yaml) |

```sh
opensuperagent def import ./my-worker.json
opensuperagent skill import ./my-skill
```

## Develop locally

```sh
npm ci && npm ci --prefix web
npm run dev -- serve   # run npm run dev:web in another terminal
```

## License

[Apache License 2.0](LICENSE) · Copyright 2026 OpenSuperAgent contributors.
