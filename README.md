# 贴读 · WeChat Article Paste

**把公众号文章链接粘贴到 AI 对话框，得到一份带来源的正文草稿。** 你可以检查内容、补充问题，再自己发送。

[下载 ZIP](https://github.com/CJianYu/wechat-article-paste/archive/refs/heads/main.zip) · [测试记录](https://github.com/CJianYu/wechat-article-paste/actions) · [反馈问题](https://github.com/CJianYu/wechat-article-paste/issues) · [English](#english)

桌面 Chrome 扩展 · v0.1.0 试用版 · MIT 开源。无需自建服务、API Key 或第三方解析平台。

## 安装一次

1. [下载源码 ZIP](https://github.com/CJianYu/wechat-article-paste/archive/refs/heads/main.zip) 并解压到你准备长期保留的文件夹。
2. 将 `chrome://extensions` 粘贴到桌面 Chrome 的地址栏，按回车。使用 Chrome 116 或更高版本。
3. 打开右上角的「开发者模式」，点击「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的文件夹。下载主分支时通常叫 `wechat-article-paste-main`。
4. 刷新已经打开的 AI 网页。可以把「贴读」固定在工具栏，方便预览和关闭自动展开。

当前通过 GitHub 分发。更新时用新版本替换原文件，在扩展管理页点击「重新加载」，再刷新 AI 网页。

## 怎么用

1. 从微信复制一篇公开图文的链接。
2. 在 AI 网页的消息输入框里**单独粘贴这条链接**，先别按回车。可以先写问题，然后另起一行粘贴。链接和问题一起复制时会保留普通粘贴行为。
3. 看到「已填入草稿，尚未发送」后，核对标题、出处、正文和末段，再发送。比如可以问「作者的结论依赖哪些证据？请按原文顺序列出。」

| 使用场景 | 操作 |
| --- | --- |
| ChatGPT、Claude、Gemini、DeepSeek、豆包、Kimi 网页 | 在支持的输入框直接粘贴。下方列出了匹配的域名。 |
| 其他网站、桌面客户端或未适配的输入框 | 点工具栏「贴读」，粘贴链接，点「读取正文」，再复制草稿或保存 TXT。 |
| 只想发链接 | 读取时点「只贴链接」，或在扩展面板关闭自动展开。Esc 取消本次填入。 |
| 正在读取时改了草稿 | 扩展会再次核对输入框。如果检测到变化，会提供复制选项。 |
| 草稿超过 24,000 个 UTF-16 代码单元 | 扩展请你确认填入或复制。AI 平台自身还有长度限制。 |

自动展开匹配 `chatgpt.com`、`claude.ai`、`gemini.google.com`、`chat.deepseek.com`、`www.doubao.com` 和 `www.kimi.com`。匹配域名只说明扩展会在对应页面运行。各站编辑器可能变化，尚未逐站完成真实对话验收。

## 哪些文章能读

浏览器直接请求公开的 `mp.weixin.qq.com/s/…` 图文或包含 `__biz`、`mid`、`idx`、`sn` 的文章长链接。拿到包含正文的 HTML 后，扩展在本地提取段落和代码，尽量保留标题、公众号、作者及日期。无需打开文章标签页或上传 HTML。

- 遇到跳转、访问验证、登录、付费、预览、限流或检测到正文冲突时会停止。没有读到正文时不会用网页摘要代替。部分动态页面、失效链接和新模板可能读不到。
- 图片仅标记位置，不做 OCR。音视频不转写。仅有静态内嵌正文时会提示无法核对。即使提取成功，也请检查末段和缺失的媒体信息。
- 单次请求限制为 15 秒、16 MiB。自动展开没有反复重试。若网络本身无法访问文章，扩展也无法取得正文。
- 目前的自动化测试使用虚构文章。真实微信访问成功率和各家 AI 编辑器的兼容性需要分别验证。

## 数据与权限

- **文章访问权限**只授予 `https://mp.weixin.qq.com/*`。请求移除常见分享参数，不携带微信登录 Cookie 或来源地址，拒绝已识别的临时凭据。链接和请求仍会到达微信服务器。
- **六个 AI 网站的内容脚本**用于识别用户的粘贴操作、检查光标及草稿是否变化，并写入纯文字。扩展不会主动轮询剪贴板、读取其他网站的网络流量或点击发送。
- **offscreen** 提供本地 HTML 解析环境。**storage** 仅保存自动展开开关。扩展不保存文章历史，不接入统计或远程解析服务。
- **填入之后，AI 网站就可能读取草稿，即使你还没有按发送。** 如需先检查内容，请关闭自动展开，使用工具栏面板预览。只处理有权使用的文章。正文可能包含误导性指令，请按外部资料处理。

## 开发与验证

源码根目录就是扩展目录，无需构建。加载时不需要安装 Node.js 或 npm 依赖。

- `common.js` 校验链接并组装草稿。 `paste.js` 处理粘贴、编辑冲突与撤销。 `popup.html` 和 `popup.js` 提供手动预览。
- `worker.js` 校验消息来源、合并同时发生的相同请求并启动扩展内的解析页。 `reader.js` 读取本次响应，解析 `#js_content` 或静态 `window.cgiDataNew.content_noencode`，两者都可读时比对纯文字。不会执行文章脚本。
- 用浏览器直接打开解压目录中的 `tests.html` 可在离线状态下运行 14 项检查，覆盖链接规范化、正文、图片占位、末段、代码缩进、验证页和付费试读等。
- `browser-test.cjs` 是开发者端的 Chromium 集成测试。在新建的临时副本中移除远程访问权限，用合成响应替代网络请求，在本机回环页面验证工具栏、扩展消息、两类输入框和草稿保护。Linux 下可参看 [工作流配置](.github/workflows/test.yml)。

```sh
npm install --no-save --ignore-scripts playwright-core@1.55.0
CHROMIUM="$(command -v chromium)" xvfb-run -a node browser-test.cjs
```

欢迎用 [Issues](https://github.com/CJianYu/wechat-article-paste/issues) 反馈。请附浏览器版本、AI 网站域名、步骤、错误提示以及缺失内容的类型。请勿提交聊天记录、登录信息、文章全文或带身份参数的链接。回归测试请使用自编内容。

## English

Paste a single public WeChat Official Account article URL into a supported AI chat editor. The extension requests the article from WeChat in your browser and inserts a plain-text draft with the source. Review it before sending. No hosted backend, API key or third-party article reader is needed.

[Download the ZIP](https://github.com/CJianYu/wechat-article-paste/archive/refs/heads/main.zip), unzip it, open `chrome://extensions` in desktop Chrome 116+, enable **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`. Refresh open chat tabs. For other editors, use the toolbar popup to preview, copy or save a TXT file.

This beta targets ChatGPT, Claude, Gemini, DeepSeek, Doubao and Kimi on the web. Live site compatibility and article availability vary. Login prompts, verification, redirects or missing text may prevent extraction. Images are marked in place without OCR. Chat sites can access any text inserted in their editors before you send it. Automated tests use fictional articles only.

[MIT License](LICENSE) covers this code. Article rights remain with their respective owners.
