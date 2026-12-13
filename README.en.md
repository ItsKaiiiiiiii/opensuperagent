# OpenSuperAgent

**A self-hosted platform of 24/7 cloud agents for enterprise teams.**

[English](README.en.md) | [简体中文](README.md)

OpenSuperAgent is inspired by the DeepSeek Harness team's [Super-agent Design Exploration: Toward More Autonomous Agent Systems](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg) — one entry point that picks up messages, keeps track of each task's context, and moves multiple jobs forward in parallel. We turned that concept into an open-source platform any enterprise can self-host: teammates hand work to agents anytime through Feishu, Discord, Telegram, or GitHub, and the agents stay online 24/7 — accepting, executing, and reporting progress continuously.

Give it a goal, add direction along the way, and check in to review progress and results. The agents never clock out, so your team never has to wait.

The project is still in its early stages. Join in to explore and improve it.

## Try it

Requires **Node.js >= 22.19.0** and access to a model API.

```sh
npm install -g opensuperagent
opensuperagent init
opensuperagent serve
```

Open [http://127.0.0.1:7420](http://127.0.0.1:7420). A first-run wizard greets you: create the owner account (sign-in is required locally afterwards), connect a model provider and a message channel, and pick the Workers and Skills to import — everything except the account step can be skipped and finished later.

Other auth options: headless installs may set `OPENSUPERAGENT_SETUP_SKIP=1` to skip the wizard and keep using `console.admin_token`. If you forget the password, stop the server and run `opensuperagent passwd` to reset it.

## Make it yours

Start with 10 Workers and 13 Skills as an optional seed catalog (picked during the wizard or created in the console) covering development, testing, review, documentation, data analysis, and more. Add your own roles and working methods:

| Extension | Start here |
| --- | --- |
| Worker: role, tools, and model | [`seed/definitions`](seed/definitions) |
| Skill: reusable instructions and resources | [`seed/skills`](seed/skills) |
| Instance configuration | [`config.example.yaml`](config.example.yaml) |

```sh
opensuperagent def import ./my-worker.json
opensuperagent skill import ./my-skill
```

Configuration and runtime data live in `~/.opensuperagent` by default. Select another configuration file with `--config <path>`.

All CLI commands, including `init`, select configuration in this order: `--config <path>` > `OPENSUPERAGENT_CONFIG` > `./config.yaml` > `~/.opensuperagent/config.yaml`. A missing explicitly selected file or a missing `--config` value causes an error. `init` creates the default config only when no config was selected or discovered.

## Develop locally

```sh
npm ci
npm ci --prefix web
npm run dev -- serve
# In another terminal
npm run dev:web
```

Checks and build: `npm run typecheck`, `npm --prefix web run lint`, `npm test`, `npm run build`.

Try it in your workflow, [open an issue](https://github.com/thefullgc/opensuperagent/issues), or contribute code to help turn these ideas into a useful everyday tool.

## License

[Apache License 2.0](LICENSE) · Copyright 2026 OpenSuperAgent contributors.
