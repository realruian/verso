<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.png">
    <img src="docs/assets/wordmark.png" alt="Verso" width="224">
  </picture>
</h1>

<p align="center"><strong>面向网页与视频字幕的开源 AI 翻译扩展</strong></p>

<p align="center">
  <a href="https://github.com/realruian/verso/releases/latest"><strong>下载扩展</strong></a> ·
  <a href="#快速开始">安装</a> ·
  <a href="#模型选型">模型选型</a> ·
  <a href="#性能与评测">性能与评测</a> ·
  <a href="docs/PRIVACY.md">隐私说明</a> ·
  <a href="docs/README.en.md">English</a>
</p>

Verso 是一款轻量级 Chrome 扩展，支持将网页译为 **17 种语言**。阅读时可逐段对照原文与译文，也可只显示译文。观看视频时，Verso 可将已有字幕同步译为中文。

网页与字幕共用一个 AI 连接。新安装默认使用 **DeepSeek 官方 API**，需要自备密钥。也可使用兼容 OpenAI Chat Completions 的服务。2.6.0 已移除 Google 翻译和跨服务补译。

![同一篇文章在双语对照、仅译文和原文之间切换](docs/assets/page.gif)

## 核心特性

- **结合语境翻译。** AI 根据页面标题、简介和所在区块判断短词的含义。在[公开样本评测](tests/evaluation/2.5.0.md)中，`Resume` 在播放器、下载管理和求职表单中分别译为「继续播放」「继续下载」和「简历」。
- **统一术语。** 内置 [200 条简体中文推荐译法](extension/shared/glossary.js)，涵盖六类术语及常见单复数与拼写变体。AI 翻译优先采用自定义译法，可保留产品名原文。
- **优先翻译正在看的内容。** 播放中的字幕优先于网页正文。阅读长文时，Verso 先翻译可见段落，再预译相邻内容，并处理陆续加载的评论。
- **按需加载。** 普通网页在启动翻译时加载脚本，播放器专用模块仅在 YouTube 加载。

在 [600 条公开样本的提示词评测](#性能与评测)中，2.5.0 相比 2.4.12 减少了 **23.1% 的输入 Token**。

## 快速开始

适用于 **Chrome 116 及以上版本**。

1. 从 [GitHub Releases](https://github.com/realruian/verso/releases/latest) 下载 `Verso-x.y.z.zip` 并解压。
2. 打开 `chrome://extensions`，启用「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的文件夹。

首次使用请先在「设置 → 翻译服务 → 管理连接」中保存 API Key。

打开网页，按 <kbd>⌥ W</kbd>（macOS）或 <kbd>Alt + W</kbd>（Windows / Linux）翻译，再按一次恢复原文。也可使用工具栏弹窗中的「翻译此页」或网页右键菜单。


<details>
<summary>更新扩展、从源码安装与修改快捷键</summary>

- **更新扩展**　备份原目录，将新版文件覆盖到同一目录，在扩展管理页重新加载 Verso，再刷新已打开的网页。
- **从源码安装**　克隆仓库后直接加载 [`extension/`](extension/) 目录，无需安装依赖或构建。
- **修改快捷键**　在 `chrome://extensions/shortcuts` 中找到 Verso，重新指定按键。

</details>

## AI 翻译

1. 打开「设置 → 翻译服务 → 管理连接」，填写服务商提供的 API 基础地址和密钥，保存连接。
2. 在「翻译模型」中选择预设，或填写服务商提供的模型 ID。
3. 选择「测试」检查连接。网页和字幕都可能产生费用。「翻译服务」显示本次会话用量。展开「按服务查看」可分别核对 DeepSeek 官方 Flash、官方 V4 Pro、AIHubMix 等分组的请求数和输入、输出 Token 数。只计入服务返回有效用量的请求，实际扣费以服务商账单为准。

### 模型选型

官方地址为 `https://api.deepseek.com`，默认模型为 `deepseek-flash`，也可选 `deepseek-v4-pro`。从其他服务切换时，点击「使用 DeepSeek 官方地址」并填写官方密钥。原连接不会自动迁移。参见 [DeepSeek API 文档](https://api-docs.deepseek.com/) 和 [官方用量页](https://platform.deepseek.com/usage)。GPT 与 Claude 需要支持相应模型的兼容服务。

以下观察来自 2026 年 12 月通过 AIHubMix 进行的 **20 段文本**对比。样本量有限，实际延迟、价格和模型可用性取决于服务商与网络环境。

| 模型 | 测试模型 ID | 样本表现 |
| --- | --- | --- |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash` | 中文表达自然，响应较快，调用成本较低。 |
| GPT-5.6 Luna | `gpt-5.6-luna` | 本次对比中响应最快，译文质量稳定。 |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | 措辞细腻，响应时间较长，调用成本较高。 |

「连接测速」用同一句英文测量各服务完成一次简体中文翻译的耗时。测速不切换当前模型，不使用浏览内容或个人词表。AI 服务商可能收取费用。

<details>
<summary>API 地址与术语表示例</summary>

**API 地址**　填写基础地址，如 `https://api.example.com/v1`。Verso 自动追加 `/chat/completions`。远程服务须使用 HTTPS。

**推荐译法**　默认开启，仅用于 AI 翻译为简体中文。Verso 在本机匹配术语，每批只发送命中的词条。例如 `AI Agent` 与 `AI Agents` 共享「AI 智能体」这一译法。

**自定义译法**　在「设置 → 术语表」中每行填写一条规则。自定义译法适用于所有 AI 目标语言，关闭推荐译法后仍然有效。

```text
Release Notes = 版本说明
Verso = 保留
```

</details>

## 网页阅读与视频字幕

**网页阅读**　双语模式将译文放在原段落下方，菜单、按钮和紧凑卡片直接替换文字。关闭「随滚动翻译」可翻译整页。更换服务、模型或术语后，当前译文保留到下一次手动翻译。

**翻译反馈**　弹窗顶部显示进度，主按钮位置保持不变。网页上的文字确认提示根据内容长度自动收起，鼠标悬停或键盘聚焦时暂停计时。翻译失败时，Verso 会说明原因，并根据情况提供重试或设置入口。

**中文字幕**　在 YouTube 播放器中点击 Verso 图标，或在弹窗中开启「中文字幕」。旧版使用 Google 字幕的用户需要主动重新开启。Verso 根据播放倍速预译字幕，暂停时只补译当前句，跳转后优先处理新位置。控制栏出现时，字幕随之上移。

![播放进度变化时，中文字幕与视频同步显示](docs/assets/captions.gif)

<details>
<summary>字幕来源与兼容范围</summary>

- 字幕默认关闭。Verso 会记住 YouTube 上的开关状态，其他支持的播放器需按页面开启。字幕默认译为简体中文，网页目标语言设为「繁體中文」时使用繁体。
- 视频需要已有字幕轨或播放器中可读取的字幕文字。Verso 不采集或转录音频。
- 浏览器内部页面、扩展商店及内置 PDF 阅读器不支持翻译。部分跨域嵌入内容可能无法访问。

</details>

## 性能与评测

[2.6.1 实际使用验收](docs/ACCEPTANCE-2.6.1.md)记录官方 Flash、Pro 与 AIHubMix 同题对比、字幕实测和待核对项。

[2.6.0 真实网站审计](docs/AUDIT-2.6.0.md)覆盖首批响应、网页恢复、真实模型用量与已知局限。下表为历史评测。

模型评测选用 DeepSeek V4.1 Flash，目标语言为简体中文。[600 条公开样本](tests/evaluation/README.md)涵盖技术文档、新闻、社交内容、视频对话、界面文案和多语混排。其中 1 条由扩展在本机保留原文，每轮完整测试向模型发送 599 条。网页首屏耗时另用模拟服务测量。

| 指标 | 2.4.12 | 2.5.0 | 降幅 |
| --- | ---: | ---: | ---: |
| 输入 Token | 15,671 | 12,056 | 23.1% |
| 总 Token | 20,040 | 16,360 | 18.4% |
| 模拟首屏译文写入耗时中位数 | 61.25 ms | 51.40 ms | 16.1% |

- **模型用量**　2.5.0 按最终提示词汇总 62 组结果，其中 7 组经过定向复测。Token 降幅不能直接换算为费用降幅。
- **首屏耗时**　每版运行 20 次，每页 500 段，首屏可见 20 段，每批模拟等待 40 ms。从发出翻译指令计时，直到首屏译文全部写入 DOM，不含真实模型请求和浏览器最终绘制。

[完整评测与译文抽查](tests/evaluation/2.5.0.md) · [早期 300 条样本评测](tests/evaluation/2.4.9.md)

<details>
<summary>技术实现与离线验证</summary>

- **系统提示词**　[网页与字幕使用独立提示词](extension/background/providers.js)。网页翻译参考页面元数据及部分英文控件的区块类别。字幕翻译结合相邻语句精简口语表达。官方 DeepSeek 请求使用 [非思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)。
- **译文校验**　在本机检查条数、行内标记、网址、占位符、换行和常见数字格式。未通过校验的片段不写入缓存，重试时保留已完成的译文。
- **动态页面**　[网页脚本](extension/content/content.js)在站内切换文章时更新语境，列表复用节点时重新核对文字。随滚动翻译时，滚动停止后取消整批已远离视口的请求。
- **请求复用**　配置和上下文一致时，重复片段共享请求与会话缓存。在[离线测试](tests/providers.test.js)的 8 组并发请求中，32 个片段经过去重，模拟服务只收到 10 个不同片段。

</details>

## 数据与隐私

浏览器直接将待译文本发送给所选服务。AI 请求还可能包含页面上下文和命中的术语。API 密钥保存在本机，仅发送至配置的 AI 服务地址。校验失败的网页片段最多向同一服务补译一次。详见[隐私说明与权限清单](docs/PRIVACY.md)。

导出的配置包含偏好设置与自定义译法，不含 API 地址和密钥。分享前请检查私人术语。导入配置和恢复默认均保留本机 API 地址与密钥。恢复默认会清空自定义译法。

## 开发与许可

Verso 基于 Manifest V3 和原生 JavaScript。[贡献指南](.github/CONTRIBUTING.md)介绍项目结构、测试与打包流程。动图使用原创示例内容与预设译文，界面截图使用示例配置。

[MIT 许可](LICENSE) · [品牌使用说明](docs/BRAND.md) · [第三方声明](docs/THIRD_PARTY_NOTICES.md) · [安全反馈](.github/SECURITY.md)
