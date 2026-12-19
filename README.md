<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.png">
    <img src="docs/assets/wordmark.png" alt="Verso" width="224">
  </picture>
</h1>

<p align="center"><strong>面向网页与视频字幕的开源 AI 翻译扩展</strong></p>

<p align="center">
  <a href="https://github.com/realruian/verso/releases/latest"><strong>下载 Chrome 扩展</strong></a> ·
  <a href="#快速开始">安装</a> ·
  <a href="#模型选型">模型选型</a> ·
  <a href="docs/PRIVACY.md">隐私说明</a> ·
  <a href="docs/README.en.md">English</a>
</p>

Verso 在 Chrome 中按段对照显示网页原文与译文，支持 17 种目标语言，并可将视频字幕同步译为中文。

网页与字幕可分别使用 Google 翻译或 AI 翻译。AI 模式通过兼容 OpenAI Chat Completions 的接口接入 **DeepSeek、GPT、Claude** 等模型。

![同一篇文章的双语对照、仅译文与原文模式](docs/assets/page.gif)

## 快速开始

适用于 **Chrome 116 及以上版本**。默认使用 Google 翻译，无需 API Key。

1. 从 [GitHub Releases](https://github.com/realruian/verso/releases/latest) 下载 `Verso-x.y.z.zip` 并解压。
2. 打开 `chrome://extensions`，启用「开发者模式」。
3. 选择「加载已解压的扩展程序」，指定包含 `manifest.json` 的目录。

按 <kbd>⌥ W</kbd>（macOS）或 <kbd>Alt + W</kbd>（Windows / Linux）翻译当前网页，再次按下恢复原文。也可通过工具栏弹窗或网页右键菜单启动翻译。

<details>
<summary>版本更新与源码安装</summary>

更新时将新版解压至原目录，在扩展管理页重新加载 Verso，再刷新已打开的网页。使用源码时，克隆仓库后直接加载 [`extension/`](extension/) 目录，无需安装依赖或构建。

</details>

## 功能概览

| 功能 | 说明 |
| --- | --- |
| 双语排版 | 正文按段对照，菜单、按钮及紧凑卡片原位替换文字。支持仅显示译文。 |
| 动态网页 | 支持随滚动翻译和整页翻译。自动预译相邻段落，并处理动态加载的评论。 |
| 视频字幕 | YouTube 字幕按播放倍速预译。暂停时仅补译当前句，跳转后优先翻译新位置的字幕。 |
| 术语管理 | 内置六类共 [200 条推荐译法](extension/shared/glossary.js)，支持常见单复数与拼写变体。自定义译法优先。 |
| 翻译状态 | 工具栏显示进度，完成提示自动收起。翻译失败时显示原因，并提供重试或设置入口。 |

![中文字幕随视频播放进度同步显示](docs/assets/captions.gif)

<details>
<summary>阅读设置、字幕来源与兼容范围</summary>

- **网页**　关闭「随滚动翻译」可翻译整页。更改网页翻译服务、模型或术语表后，当前译文保留至手动重新翻译。快捷键可在 `chrome://extensions/shortcuts` 修改。
- **字幕**　通过 YouTube 播放器中的 Verso 按钮或弹窗中的「中文字幕」开关启用。YouTube 保留开关状态，其他支持的播放器按页面启用。字幕默认译为简体中文，网页目标语言设为「繁體中文」时使用繁体。
- **兼容范围**　字幕翻译依赖已有字幕轨或播放器中可读取的字幕文字，不采集或转录音频。浏览器内部页面、扩展商店及内置 PDF 阅读器不支持翻译，部分跨域嵌入内容可能无法访问。
- **偏好设置**　界面支持简体中文和英文。配置文件可迁移偏好、模型选择、字幕开关及自定义译法。导入和恢复默认均保留本机 API 地址与密钥，恢复默认会清空自定义译法。

</details>

## AI 翻译

在「设置 → 翻译服务 → 管理连接」中保存 API 基础地址和密钥，选择预设模型或填写自定义模型 ID。将「网页翻译」或「字幕翻译」设为「AI 翻译」。两项同时启用 AI 时共用所选模型。

### 模型选型

Verso 的 AI 模式默认使用 **DeepSeek V4.1 Flash**，兼顾中文译文的自然度、响应速度与调用成本。下表为 2026 年 12 月通过 AIHubMix 翻译 **20 段文本**的对比结果。

| 模型 | 预设模型 ID | 样本观察 |
| --- | --- | --- |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash` | 中文表达自然，响应较快，调用成本较低。 |
| GPT-5.6 Luna | `gpt-5.6-luna` | 本次对比中响应最快，译文质量稳定。 |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | 措辞细腻，响应时间较长，调用成本较高。 |

以上为小样本定性评估，实际延迟、费用及模型可用性取决于服务商和网络环境。

使用 DeepSeek V4.1 Flash 对照测试 [600 条回归样本](tests/evaluation/README.md)时，2.5.0 按最终提示词汇总的输入 Token 较 2.4.12 减少 **23.1%**。结果包含 7 组定向复测。详细方法、译文差异与局限见 [2.5.0 评测](tests/evaluation/2.5.0.md)和[早期 300 条样本评测](tests/evaluation/2.4.9.md)。

<details>
<summary>接口配置、连接测速与术语规则</summary>

- **接口**　基础地址示例为 `https://api.example.com/v1`。Verso 自动追加 `/chat/completions`。远程服务须使用 HTTPS，模型 ID 以服务商提供的名称为准。
- **测速**　「连接测速」使用固定英文短句，测量一次完整的简体中文翻译请求，跳过缓存、重试和补译。测试保留当前模型选择，AI 服务可能收费。短句耗时仅反映该次请求的延迟。
- **推荐译法**　默认启用，仅适用于 AI 译为简体中文的场景。`AI Agent` 与 `AI Agents` 共享「AI 智能体」这一译法。扩展在本机匹配变体，每批仅附上命中的词条，供模型结合上下文使用。
- **自定义译法**　适用于所有 AI 目标语言，在「设置 → 术语表」中逐行填写。关闭推荐译法后仍然有效。Google 翻译不使用术语表。

```text
Release Notes = 版本说明
Verso = 保留
```

</details>

## 技术实现

- **系统提示词**　[网页与字幕使用独立提示词](extension/background/providers.js)。网页翻译结合标题、域名和简介判断词义。部分英文按钮会根据区块标题区分下载、播放等场景，同一页上的同名按钮也可分别翻译。字幕翻译结合相邻语句精简口语表达。三个预设模型均通过 `reasoning_effort` 参数请求关闭额外推理。
- **译文校验**　扩展在本机检查返回条数、行内标记、网址、占位符和换行，并核对常见数字、百分比、金额和日期格式。未通过校验的片段不写入缓存，重试时保留已完成的译文。
- **中英混排**　AI 翻译为简体中文时，可单独翻译中文句末的英文操作名称，例如「点击 Save changes」。扩展在本地拼回中文原句，并保留原有引号。
- **请求调度**　字幕、当前视口、屏外预取依次优先。首屏位置确定后立即请求可见段落，局部滚动时优先翻译静止区域。随滚动翻译时，停止滚动后撤销整批都已远离视口的请求。显示原文、切换语言或关闭标签页时，撤销不再使用的网页请求。遇到服务限流，同一服务的网页请求共同等待，再逐步恢复并发。
- **动态页面**　站内切换文章时，AI 翻译根据页面标题、主标题和简介更新语境。列表复用节点时，重新核对正文与提示文字。大批内容移出页面后，扩展只清理相关段落，保留仍在使用的译文。
- **去重与缓存**　配置与上下文一致时，重复片段共享请求和会话缓存。[离线回归测试](tests/providers.test.js)中，8 组并发输入共含 32 个片段，模拟 AI 服务仅收到 10 个不同片段。
- **按需加载**　基于 Manifest V3 和原生 JavaScript。[内容脚本](extension/content/content.js)在普通网页按需加载，[YouTube 字幕模块](extension/content/youtube.js)只随 YouTube 页面加载。推荐词表仅在后台和设置页加载。v2.5.1 安装包约 397 KiB。

## 数据与隐私

浏览器直接向所选服务发送待译文本。AI 请求还可能包含页面上下文及命中的术语。API 密钥保存在本机，仅发送至配置的 AI 服务地址。导出的配置不含密钥，但可能包含私人术语。「允许 Google 补译」默认关闭。详见[隐私说明与权限清单](docs/PRIVACY.md)。

## 开发与许可

[贡献指南](.github/CONTRIBUTING.md)包含项目结构、测试与打包流程。演示使用原创示例内容与预设译文。

[MIT 许可](LICENSE) · [品牌使用说明](docs/BRAND.md) · [第三方声明](docs/THIRD_PARTY_NOTICES.md) · [安全反馈](.github/SECURITY.md)
