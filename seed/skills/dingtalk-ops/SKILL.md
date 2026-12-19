---
name: dingtalk-ops
description: 用本机 dws CLI 操作钉钉：收发消息、建待办、查日程、通讯录与审批。前置要求：本机已安装并登录 dws。
---

# DingTalk operations via dws

所有钉钉操作都通过本机 `dws` 命令完成（通常在 `~/.local/bin/dws`；`command -v dws` 找不到就用全路径）。

## 执行契约

1. 结构化读取一律加 `--format json`；事件流用 `--flatten -f ndjson`。按真实返回判断结果，不猜字段、不猜 ID。
2. ID 语义不可混用：`openConversationId` 是会话，`messageId/openMessageId` 是消息，`openTaskId` 是发送任务。ID 只来自真实返回，不从名字推断。
3. 目标解析（姓名/群名）零命中或多候选时停止并说明，禁止默认选第一项。
4. 写操作（发消息、建待办、改日程、审批处理）必须先核对目标与内容；dws 的 Runtime gate 要求确认时，确认意图已由任务明确授权后才加 `--yes`。
5. 同一任务内解析、读取、写入使用同一默认 profile；不跨组织搬运 ID。
6. 不输出、不记录任何 token / appSecret / webhook token；认证已由本机 dws 登录态处理，不要向用户索要。
7. 失败处理：仅 `retryable=true` 按原命令重试一次；认证、权限、多候选、`confirmation_required` 即停并汇报，不换命令绕过。

## 常用入口

| 意图 | 命令 |
| --- | --- |
| 发文本/Markdown 给人 | `dws chat +dm --to <姓名> --content <内容>` |
| 发文本/Markdown 到群 | `dws chat +send-to-group --group <群名或ID> --content <内容>` |
| 按稳定 ID 发送 | `dws chat +messages-send --as user --open-dingtalk-id <ID> / --group <cid> --text <内容> --yes --format json` |
| 读某个会话消息 | `dws chat +chat-messages --group <群名或ID> --no-reactions`（全量加 `--page-all`） |
| 查 @我的消息 | `dws chat +at-me --page-all --no-reactions` |
| 建/查待办 | `dws todo`（创建前确认执行人与截止时间） |
| 查/约日程 | `dws calendar`（订会议室先查闲忙） |
| 查人/部门 | `dws contact`（userId 反查、部门成员） |
| 审批查询与处理 | `dws oa` |
| 监听事件（长连接） | `dws event +listen-im ...`（仅在任务明确要求时使用；进程需可停止） |

## 汇报要求

任务结束时用 `_submit_result` 汇报：完成了什么、关键 ID（会话/消息/待办）、哪些步骤被跳过或待确认。消息类写操作要给出真实发送结果里的 messageId，不凭退出码宣称成功。
