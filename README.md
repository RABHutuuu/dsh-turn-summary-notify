# 完成摘要通知 · dsh-turn-summary-notify

DSH 一轮回复完成后弹一条系统通知，标题是「回复完成 · 会话名」，正文是「工作：…」加「结果：…」两行摘要。

它是 `dsh-system-notification` 的搭档插件：系统通知通道和 macOS/浏览器通知权限由 `@local/dsh-system-notification` 负责，本插件只负责在正确的时机组织摘要并调用它的 Host API。

## 会发出什么

```
回复完成 · 给 DSH 加完成通知
工作：我想让 dsh 工作完能有消息提示 包括哪条对话 做了什么工作 以及部分结果
结果：插件已经装好并生效了，下次回复结束时就会弹通知。
```

- 「会话名」取自 DSH 的 `sessionTitle` 服务；取不到时用任务开头或「未命名会话」兜底。
- 「工作」是本轮第一条用户文字的前 56 个字。
- 「结果」是本轮最后一条有文字的助手回复的前 150 个字。代码和 Markdown 会简化成纯文本，过长会加 `…`。
- 摘要只是文字截取，不会再调用一次模型。
- 两个长度可以在 bundle 的 `config` 里改：`maxRequestChars`（10–180）、`maxResultChars`（20–600）。`announceOnStart: true` 会在插件每次加载时发一条启用提示，用来确认权限和通道；默认 `false`。

## 触发规则

- 只监听 `session/event` 的 `turn/end`，且 `reason.kind === 'completed'` 才提醒；中断、出错、主动停止不会弹。
- 跳过 `origin === 'subagent'` 或 `delegationDepth > 0` 的子代理会话，避免一次任务弹出一串通知。
- 状态只在内存里按 session 保存，turn 开始重置、结束丢弃；不写文件、不发网络请求、不重放历史。
- 如果插件在一轮进行中被重载，它会在 `turn/end` 时用 `session.snapshotEvents()` 回放这一轮，补回本轮提问和结果；不会往回发旧通知。
- 没有用户文字或没有回答文字时，会退化成「本轮回复已完成（N 次工具调用）」或「本轮回复已完成」。

## 依赖与安装

需要 DSH `0.4.0-rc.1` 和已启用的 `@local/dsh-system-notification`（0.1.2；上游是 [hluica/dsh-system-notification](https://github.com/hluica/dsh-system-notification)，MIT）。companion 插件用的是它公开的 `ctx.systemNotifications.registerCaller(...)` / `caller.notify({ title, body })` Host API。

在 DSH 里安装本目录：

```
plugin_manager install_bundle target=/Users/huyihang/Documents/deepseek-harness/default-workspace/dsh-plugins/dsh-turn-summary-notify
```

或者用 DSH 的「插件」页面添加本目录。装好后到「系统通知」插件的设置里把内置的「模型回复全部输出完成」通知关掉，否则一条回复会收到两条（内置那条不带结果摘要）；「等待授权/回答」保持开启即可。

如果装好之后通知没有出现：检查 macOS 对 DSH 的通知权限、勿扰/专注模式，以及 DSH 是否在前台（macOS 通常不会给最前台的应用弹横幅）。至少保留一个打开的 DSH 页面接收通知；插件本身不发系统通知图标以外的任何内容。

本机实测（macOS 27.3 / DSH 0.4.0-rc.1，2026-12-29）：重载后 Host 日志返回 `{"ok":true,"recipients":1}`，系统日志也记录了 DSH 提交的通知请求，但 `notificationsAllowed:false`，所以屏幕上没有横幅。请到 **系统设置 → 通知 → DeepSeek Harness** 打开通知（选「横幅」或「提醒」）；页面里的 `Notification.permission` 不能代替这一步。

## 隐私

通知文字只走本机 DSH 页面和系统通知中心，不离开电脑；摘要不做持久化。会话内容敏感时请把 `maxResultChars` 调小，或在「系统通知」里关闭本插件对应的调用入口（卸载本插件）。

## 开发

```
node --test tests/*.test.mjs
```

`summary.js` 是纯函数：事件累积、文本提取和摘要格式都能脱离 DSH 单测；`index.js` 只做 Cordis 事件接线。
