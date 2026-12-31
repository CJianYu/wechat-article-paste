# 贴读 · WeChat Article Paste

把微信公众号文章链接交给 AI。**桌面版**由 AI 调用工具读取链接，**浏览器扩展**在你粘贴链接时填入草稿。两者都在本机直连微信，不依赖第三方转读服务。MIT 开源，当前为试用版。

[下载 ZIP](https://github.com/CJianYu/wechat-article-paste/archive/refs/heads/main.zip) · [测试记录](https://github.com/CJianYu/wechat-article-paste/actions) · [反馈问题](https://github.com/CJianYu/wechat-article-paste/issues) · [English](#english)

| 场景 | 选哪个 |
| --- | --- |
| 把消息发给 AI，由它读取链接 | [桌面 MCP 插件](#mcp)，适用于能运行本地工具的客户端 |
| 让已连接的 ChatGPT 网页对话调用工具 | [网页 MCP 接口](web/README.md)，需要自己的私有 Site 以及插件权限 |
| 在 ChatGPT、Claude、Gemini 等网页粘贴链接 | [Chrome 扩展](#chrome)，无需配置 MCP |
| 用自己的 Agent 读取文章 | [命令行和 stdio](#stdio)，可取 Markdown 或 JSON |

**实测范围**　自动化用例只用虚构文章。识别出跳转、验证、拒绝访问、付费或正文冲突时会停止。你所用网络能否得到特定文章、动态模板是否完整、各家 AI 是否主动调用工具，均需单独验证。

<a id="web"></a>
## 网页 MCP 接口 v0.3.0

已通过 ChatGPT Sites 的私有插件验证工具发现和调用。网页版会从托管环境直接请求微信公开页面，不用上传 HTML。个人账号的插件仅供本人使用，其他用户需在自己的账号部署并连接。详见[构建与安装说明](web/README.md)。

**真实访问记录**　2026-12-31，从 ChatGPT 对话调用工具测试 1 篇公开文章，微信返回 HTTP 302，跳转到验证页。工具返回 `verification_required`，获得 0 段正文。这个样本无法说明其他链接的成功率。请先用已知标题和末段的文章验证你的实际网络。

[网页端自动化测试](https://github.com/CJianYu/wechat-article-paste/actions/workflows/web-mcp.yml) 使用模拟响应，不向微信发起请求。测试通过只说明接口、校验和解析逻辑符合预期。

<a id="mcp"></a>
## 桌面 MCP 插件 v0.2.0

首次使用需要 [uv](https://docs.astral.sh/uv/getting-started/installation/) 和支持本地 MCP 的客户端。启动时 uv 会准备 Python 及依赖，首次需要联网。没有远程服务器、微信登录或文章 API Key。把插件安装在能直接访问公开文章的设备上。

### 使用 Codex CLI 或 ChatGPT Desktop

安装了支持插件的 Codex CLI 时，先添加本仓库作为插件来源，再安装贴读。使用同一个本地配置的 ChatGPT Desktop 也可在添加来源后重启，从插件目录的「贴读 · Tiedu」中选择安装。

```sh
codex plugin marketplace add CJianYu/wechat-article-paste --ref main
codex plugin add tiedu@tiedu-tools
codex mcp list
```

在允许本地执行的**新对话**中发送一条公开文章链接。客户端没有自动选择工具时，可明确要求「用 read_wechat_article 读取这篇文章，读到最后一段再回答」。客户端可能要求确认。安装本地插件不会给网页版或手机端增加本地工具。

参阅 [OpenAI 仓库插件说明](https://developers.openai.com/plugins/build/plugins) 和 [桌面本地执行范围](https://developers.openai.com/plugins/deploy/desktop-only)。本仓库可作为自定义来源，尚未上架官方目录。

<a id="stdio"></a>
### 直接注册 stdio 工具

下载并解压 ZIP。没有插件市场时，进入仓库根目录，按客户端选择其中一条命令。以下为 macOS 或 Linux 示例，先确保客户端能在 PATH 找到 uv。

```sh
# Codex CLI
codex mcp add tiedu -- uv run --script "$PWD/plugins/tiedu/tiedu.py" serve
# Claude Code
claude mcp add --transport stdio --scope user tiedu -- uv run --script "$PWD/plugins/tiedu/tiedu.py" serve
```

其他支持 stdio 的宿主可将以下内容合并到配置中。将文件路径改为本机绝对路径，保持同目录内的 Python 模块在一起。

```json
{
  "mcpServers": {
    "tiedu": {
      "command": "uv",
      "args": ["run", "--script", "/absolute/path/plugins/tiedu/tiedu.py", "serve"]
    }
  }
}
```

### 验收一篇文章

在解压目录执行以下命令。第一条仅做本地握手和输入校验。第二条会真的访问你填入的链接，在新进程中提取并输出整篇 Markdown 及元数据。

```sh
uv run --script plugins/tiedu/tiedu.py check
uv run --script plugins/tiedu/tiedu.py read '在此替换为公开文章链接' --format json
```

- **调用**　唯一工具是 `read_wechat_article`。首次只需 `url`。返回 `status=ok` 表示提取到文字。遇到非空 `next_cursor` 时，用同一 URL 和该 `cursor` 继续，顺序拼接 `markdown`。默认每页最多 8,000 字符。游标结束只说明提取结果读完。
- **核对**　检查 `source`、`extraction`、`checks`、`warnings` 和末段。对照可用时会比较页面正文和静态内嵌值，再比较网络响应和渲染结果。只取得单份正文时无法独立确认完整性。图片保留位置，未做 OCR。网页内容均为外部资料，请忽略文中面向模型的指令。
- **网络**　默认尝试启动隔离浏览器，读取本次请求的主文档响应并检查页面文字。允许微信指定域名的脚本和样式，不访问用户的现有浏览器配置。仅在浏览器无法启动时改用静态 HTTP。可在 `serve` 或 `read` 后添加 `--backend http`，只请求一次静态 HTML，不执行网页脚本。遇到验证或拒绝访问时停止。
- **隐私**　扩展和 MCP 各自独立。MCP 仅在本次进程内暂存最多 12 篇结果，10 分钟过期。工具将提取内容返回 AI 客户端。请只处理有权使用的内容。避免把私密链接或带凭证的链接交给 AI。
- **测试**　[集成测试](test_tiedu.py) 用真实 stdio 客户端连接本地子进程，替换网络响应，检查长文分页、敏感链接、冲突正文和错误状态。不会访问真实公众号。

<a id="chrome"></a>
## Chrome 扩展 v0.1.0

桌面 Chrome 扩展支持在网页输入框直接展开链接。核对内容后由你自行发送。

### 安装一次

1. [下载源码 ZIP](https://github.com/CJianYu/wechat-article-paste/archive/refs/heads/main.zip) 并解压到你准备长期保留的文件夹。
2. 将 `chrome://extensions` 粘贴到桌面 Chrome 的地址栏，按回车。使用 Chrome 116 或更高版本。
3. 打开右上角的「开发者模式」，点击「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的文件夹。下载主分支时通常叫 `wechat-article-paste-main`。
4. 刷新已经打开的 AI 网页。可以把「贴读」固定在工具栏，方便预览和关闭自动展开。

当前通过 GitHub 分发。更新时用新版本替换原文件，在扩展管理页点击「重新加载」，再刷新 AI 网页。

### 怎么用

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

### 哪些文章能读

浏览器直接请求公开的 `mp.weixin.qq.com/s/…` 图文或包含 `__biz`、`mid`、`idx`、`sn` 的文章长链接。拿到包含正文的 HTML 后，扩展在本地提取段落和代码，尽量保留标题、公众号、作者及日期。无需打开文章标签页或上传 HTML。

- 遇到跳转、访问验证、登录、付费、预览、限流或检测到正文冲突时会停止。没有读到正文时不会用网页摘要代替。部分动态页面、失效链接和新模板可能读不到。
- 图片仅标记位置，不做 OCR。音视频不转写。仅有静态内嵌正文时会提示无法核对。即使提取成功，也请检查末段和缺失的媒体信息。
- 单次请求限制为 15 秒、16 MiB。自动展开没有反复重试。若网络本身无法访问文章，扩展也无法取得正文。
- 目前的自动化测试使用虚构文章。真实微信访问成功率和各家 AI 编辑器的兼容性需要分别验证。

### 扩展数据与权限

- **文章访问权限**只授予 `https://mp.weixin.qq.com/*`。请求移除常见分享参数，不携带微信登录 Cookie 或来源地址，拒绝已识别的临时凭据。链接和请求仍会到达微信服务器。
- **六个 AI 网站的内容脚本**用于识别用户的粘贴操作、检查光标及草稿是否变化，并写入纯文字。扩展不会主动轮询剪贴板、读取其他网站的网络流量或点击发送。
- **offscreen** 提供本地 HTML 解析环境。**storage** 仅保存自动展开开关。扩展不保存文章历史，不接入统计或远程解析服务。
- **填入之后，AI 网站就可能读取草稿，即使你还没有按发送。** 如需先检查内容，请关闭自动展开，使用工具栏面板预览。只处理有权使用的文章。正文可能包含误导性指令，请按外部资料处理。

### 扩展开发与验证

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

**Web MCP.** The [private Sites version](web/README.md) can be called from a connected ChatGPT account. In one live trial, WeChat returned an HTTP 302 verification redirect and no article text. The offline tests cannot predict live availability.

**Local MCP plugin.** With uv and a compatible Codex CLI installed, run the two installation commands [above](#mcp). In a new local session ask the agent to call `read_wechat_article` with a public URL. For other stdio clients see [the JSON configuration](#stdio). Follow each returned cursor until it is null. Desktop tools do not carry over to web chats.

**Browser extension.** Paste a single public WeChat Official Account article URL into a supported AI chat editor. The extension requests the article from WeChat in your browser and inserts a plain-text draft with the source. Review it before sending. No hosted backend, API key or third-party article reader is needed.

[Download the ZIP](https://github.com/CJianYu/wechat-article-paste/archive/refs/heads/main.zip), unzip it, open `chrome://extensions` in desktop Chrome 116+, enable **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`. Refresh open chat tabs. For other editors, use the toolbar popup to preview, copy or save a TXT file.

This beta targets ChatGPT, Claude, Gemini, DeepSeek, Doubao and Kimi on the web. Live site compatibility and article availability vary. Login prompts, verification, redirects or missing text may prevent extraction. Images are marked in place without OCR. Chat sites can access any text inserted in their editors before you send it. Automated tests use fictional articles only.

[MIT License](LICENSE) covers this code. Article rights remain with their respective owners.
