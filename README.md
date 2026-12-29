# dsh-turn-summary-notify

给 DSH 加一条系统通知：一轮回复跑完了，弹出来告诉你哪条会话、这轮做了什么、结果开头是什么。

```
回复完成 · 给 DSH 加完成通知
工作：我想让 dsh 工作完能有消息提示，包括哪条对话、做了什么工作、以及部分结果
结果：插件已经装好并生效了，下次回复结束时就会弹通知。
```

标题里的会话名从 DSH 的 `sessionTitle` 取；取不到就用本轮提问的前 28 个字，再不行写「未命名会话」。工作取本轮第一条用户文字，最多 56 字；结果取最后一条有字的助手回复，最多 150 字。代码块会换成「[代码]」，Markdown 符号会顺手清掉，超长加省略号。这里只截字符串，不会再多调一次模型。

## 安装

需要 DSH 0.4.0-rc.1，以及已经启用的 `@local/dsh-system-notification` 0.1.2。通知通道、调用 API 和 macOS 权限的处理都是它提供的，上游在 [hluica/dsh-system-notification](https://github.com/hluica/dsh-system-notification)，MIT。

装好底座后，在 DSH 的插件页选这个目录；或者用：

```
plugin_manager install_bundle target=/path/to/dsh-turn-summary-notify
```

最后去「系统通知」的设置，把自带的「模型回复全部输出完成」关掉。它只报一句话，没有摘要，两个都开会收到两条。「等待授权/回答」可以留着。

## 什么时候会弹

只认 `session/event` 里的 `turn/end`，而且 `reason.kind` 得是 `completed`。中断、出错、手动停掉的不弹；子代理会话也不弹（`origin === 'subagent'` 或 `delegationDepth > 0`）。

状态只在内存里按会话存，新的一轮重置，结束就扔，不写文件，不发网络请求。插件在一轮中途被重载的话，`turn/end` 时会用 `session.snapshotEvents()` 把这一轮回放一遍，补回提问和结果；旧的不补发。

没取到用户文字，或者最后没有文字回复，就显示「本轮回复已完成（N 次工具调用）」或「本轮回复已完成」。

## 配置

在 `cordis.patch.yml` 的 `config` 里改：

- `maxRequestChars`：工作摘要的长度，默认 56，范围 10–180
- `maxResultChars`：结果摘要的长度，默认 150，范围 20–600
- `announceOnStart`：默认 `false`；改成 `true` 后，插件每次加载会先弹一条启用提示，用来确认权限和页面连接

## 没弹？

先看 系统设置 → 通知 → DeepSeek Harness：有没有打开通知，样式是不是「横幅」或「提醒」；顺手看看有没有开专注模式。桌面上得留着一个 DSH 页面，通知是从页面发出来的。页面里的 `Notification.permission` 只管 Chromium 那层，不能代替 macOS 的系统设置。

本机试过：macOS 27.3，DSH 0.4.0-rc.1，2026-12-29。开权限后能弹 banner；中间还弹过两次，原因是直接改过底座的 `state.json` 但没让它重新加载，内存里的 `replyComplete` 还是 true，跟这个插件各发了一条。到插件页把 `dsh-system-notification` 关一下再开，就只剩一条。

## 隐私

通知文字只走本机 DSH 页面和系统通知中心，不上网络，也不落盘。介意的话把 `maxResultChars` 调小。

## 测试

```
node --test tests/*.test.mjs
```

`summary.js` 是纯函数，事件累积、文本截取、摘要格式都能脱离 DSH 单测；`index.js` 负责接事件和调 `notify`。
