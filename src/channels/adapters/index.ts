import type { SettingsStore } from "../../settings/store.js";
import type { Store } from "../../storage/index.js";
import { GithubAdapter } from "./github.js";
import { FeishuAdapter } from "./feishu.js";
import { WebhookAdapter } from "./webhook.js";
import { DiscordAdapter } from "./discord.js";
import { TelegramAdapter } from "./telegram.js";
import { DingtalkAdapter } from "./dingtalk.js";
import { DingtalkDwsAdapter } from "./dingtalk-dws.js";
export class Adapters {
  readonly github: GithubAdapter;
  readonly feishu: FeishuAdapter;
  readonly webhook: WebhookAdapter;
  readonly discord: DiscordAdapter;
  readonly telegram: TelegramAdapter;
  readonly dingtalk: DingtalkAdapter;
  readonly dingtalkDws: DingtalkDwsAdapter;
  constructor(settings: SettingsStore, store: Store) {
    this.github = new GithubAdapter(settings, store);
    this.feishu = new FeishuAdapter(settings, store);
    this.webhook = new WebhookAdapter(settings);
    this.discord = new DiscordAdapter(settings);
    this.telegram = new TelegramAdapter(settings);
    this.dingtalk = new DingtalkAdapter(settings, store);
    this.dingtalkDws = new DingtalkDwsAdapter(settings, store);
  }
}
