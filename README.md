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

Verso 把网页译成 **17 种语言**。读文章时，可以逐段对照原文和译文，也可以只看译文。看视频时，它会跟随播放进度，把已有字幕译成中文。

网页和字幕共用一个 AI 连接。首次安装默认使用 **DeepSeek 官方 API**，需要自备密钥，也可接入兼容 OpenAI Chat Completions 的服务。翻译和测速可能产生费用。

**[2.8.1](https://github.com/realruian/verso/releases/tag/v2.8.1)** 首次安装直接打开「翻译服务」。翻译中断时，弹窗会显示可以重试的段落数。遇到密钥或模型权限问题，可以直接检查连接。本版没有新增扩展权限。[查看验收记录](docs/ACCEPTANCE-2.8.1.md)

![Verso 在游记《晨光初现》中切换双语对照、仅译文和原文三种阅读模式](docs/assets/page.webp)

## 核心特性

- **结合语境翻译。** AI 根据页面标题、简介和所在区块判断短词的含义。在[公开样本评测](tests/evaluation/2.5.0.md)中，`Resume` 在播放器、下载管理和求职表单中分别译为「继续播放」「继续下载」和「简历」。
- **统一术语。** 内置 [200 条简体中文推荐译法](extension/shared/glossary.js)，涵盖六类术语及常见单复数与拼写变体。AI 翻译优先采用自定义译法，可保留产品名原文。
- **优先翻译正在看的内容。** 播放中的字幕优先于网页正文。阅读长文时，Verso 先翻译可见段落，再预译相邻内容，并处理陆续加载的评论。
- **按需加载。** 普通网页在启动翻译时加载脚本，播放器专用模块仅在 YouTube 加载。

## 快速开始

适用于 **Chrome 116 及以上版本**。

1. 在 [GitHub Releases](https://github.com/realruian/verso/releases/latest) 的 **Assets** 下下载 `Verso-x.y.z.zip` 并解压。
2. 打开 `chrome://extensions`，启用「开发者模式」，点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的文件夹。
3. 在自动打开的「翻译服务」页点击「配置连接」，填写并保存 API 密钥。也可以从弹窗点击「配置翻译服务」。
4. 打开普通网页，按 <kbd>⌥ W</kbd>（macOS）或 <kbd>Alt + W</kbd>（Windows / Linux）翻译，再按一次恢复原文。也可用工具栏弹窗中的「翻译此页」或网页右键菜单。

**从旧版升级**　可以直接升级到 2.8.1。先记录需要保留的本次会话用量，备份原目录，再把新版文件解压到同一路径。在扩展管理页重新加载 Verso 并刷新已打开的网页。2.5.x 用户请先查看 [AI 服务与计费变化](https://github.com/realruian/verso/releases/tag/v2.6.1)。从 2.6.0 起已移除 Google 翻译和跨服务补译。

<details>
<summary>从源码安装与修改快捷键</summary>

- **从源码安装**　克隆仓库后直接加载 [`extension/`](extension/) 目录，无需安装依赖或构建。
- **修改快捷键**　在 `chrome://extensions/shortcuts` 中找到 Verso，重新指定按键。

</details>

## AI 翻译

1. 打开「设置 → 翻译服务」，点击「配置连接」。填写服务商提供的 API 基础地址和密钥，保存连接。已配置时，按钮显示为「管理连接」。
2. 在「翻译模型」中选择预设，或填写服务商提供的模型 ID。
3. 在「管理连接」中点击「测试连接」，检查所选模型能否使用。

**会话用量**　在「翻译服务」中查看本次浏览器会话的请求数和 Token 数。展开「查看明细」，可以按用途区分网页、预取、补译、字幕和测速，也可以按服务核对同一批请求。仅统计服务返回有效用量的请求。用过 DeepSeek 官方服务或 AIHubMix 时，明细中会提供对应的用量页或控制台入口。实际扣费以服务商账单为准。

**移除密钥**　在「管理连接」中清空 API Key，点击「移除本机密钥」。保存前按 Esc 可取消。移除本机副本后，仍需在服务商处撤销泄露的密钥。

### 模型选型

官方地址为 `https://api.deepseek.com`，默认模型为 `deepseek-flash`，也可选 `deepseek-v4-pro`。从其他服务切换时，点击「使用 DeepSeek 官方地址」并填写官方密钥。原连接不会自动迁移。参见 [DeepSeek API 文档](https://api-docs.deepseek.com/) 和 [官方用量页](https://platform.deepseek.com/usage)。GPT 与 Claude 需要支持相应模型的兼容服务。

以下观察来自 2026 年 12 月通过 AIHubMix 进行的 **20 段文本**对比。样本量有限，实际延迟、价格和模型可用性取决于服务商与网络环境。

| 模型 | 测试模型 ID | 样本表现 |
| --- | --- | --- |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash` | 中文表达自然，响应较快，调用成本较低。 |
| GPT-5.6 Luna | `gpt-5.6-luna` | 本次对比中响应最快，译文质量稳定。 |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | 措辞细腻，响应时间较长，调用成本较高。 |

「翻译服务 → 高级设置 → 连接测速」用同一句英文测量各服务完成一次简体中文翻译的耗时。测速不切换当前模型，不使用浏览内容或个人词表。AI 服务商可能收取费用。

<details>
<summary>API 地址与术语表示例</summary>

**API 地址**　填写基础地址，如 `https://api.example.com/v1`。Verso 自动追加 `/chat/completions`。远程服务须使用 HTTPS。

**推荐译法**　默认开启，仅用于 AI 翻译为简体中文。Verso 在本机匹配术语，每批只发送命中的词条。例如 `AI Agent` 与 `AI Agents` 共享「AI 智能体」这一译法。

**自定义译法**　在「设置 → 术语表」中每行填写一条规则。输入法选词期间暂停自动保存，确认后再保存。自定义译法适用于所有 AI 目标语言，关闭推荐译法后仍然有效。

```text
Release Notes = 版本说明
Verso = 保留
```

</details>

## 网页阅读与视频字幕

**网页阅读**　双语模式将译文放在原段落下方，菜单、按钮和紧凑卡片直接替换文字。关闭「随滚动翻译」可翻译整页。更换服务、模型或术语后，当前译文保留到下一次手动翻译。

**翻译反馈**　弹窗顶部显示主页面与可访问嵌入页的合并进度。部分失败时，点击「重试失败的 2 段」等按钮补译失败内容。密钥或权限出错时，先点「检查翻译服务」。更换目标语言或配置失效时需要重新翻译。页内提示会自动收起，鼠标悬停或键盘聚焦时暂停计时。

**跨会话缓存**　在「翻译服务 → 高级设置」中展开「跨会话译文缓存」，可为公开网站单独开启。每行填一个完整域名，如 `docs.example.com`，再点「保存域名」。仅匹配标准 HTTPS 顶层网页，不自动包含子域名。最多保留 2,000 条明文译文，24 小时内可复用。隐私窗口、嵌入页和字幕不使用磁盘缓存。请避开含私人信息的网站。更改清单会清空磁盘缓存，留空保存可关闭。

**中文字幕**　在 YouTube 播放器中点击 Verso 图标，或在弹窗中开启「中文字幕」。旧版使用 Google 字幕的用户需要主动重新开启。Verso 根据播放倍速预译字幕，暂停时只补译当前句，跳转后优先处理新位置。控制栏出现时，字幕随之上移。

![从太空俯瞰地球，Verso 的中文字幕显示在 YouTube 播放器控制栏上方](docs/assets/captions.webp)

截图来自 NASA [《Down to Earth》07:52](https://www.youtube.com/watch?v=DIkqs9_FK28&t=472s "Down to Earth: The Astronaut’s Perspective")，中文字幕由 Verso 翻译。

<details>
<summary>字幕来源与兼容范围</summary>

- 字幕默认关闭。Verso 会记住 YouTube 上的开关状态，其他支持的播放器需按页面开启。字幕默认译为简体中文，网页目标语言设为「繁體中文」时使用繁体。
- 视频需要已有字幕轨或播放器中可读取的字幕文字。Verso 不采集或转录音频。
- 浏览器内部页面、扩展商店及内置 PDF 阅读器不支持翻译。部分跨域嵌入内容可能无法访问。

</details>

## 性能与评测

### 2.7.1 与 2.8.0

在同一台设备上交替测试两个版本，使用官方 `deepseek-flash` 将同一篇文章译成简体中文。下表的时间从发出翻译指令算到译文写入页面，取中位数。

| 阅读场景 | 2.7.1 | 2.8.0 |
| --- | ---: | ---: |
| 仅缓存标题，主标题显示时间（每版 12 轮） | 640 ms | **24.5 ms** |
| 仅缓存标题，首段显示时间（每版 12 轮） | 640 ms | 653 ms |
| 首次访问，主标题显示时间（每版 10 轮） | 715 ms | 743 ms |
| 全文命中缓存，主标题显示时间（每版 2 轮） | 23 ms | 17 ms |

这次提速主要出现在部分内容命中缓存时。首次访问和正文没有稳定提速。扣除预热，两版各发出 46 次请求，输入均为 13,760 Token。

字幕测试中，播放器暂停 60 秒，模拟服务持续返回 401 或 403 时，每种情况的请求次数从 2.7.0 的 12 次降至 1 次。收到 30 秒限流要求时，两个新版都等满 30 秒才重试。

[完整实测与局限](docs/ACCEPTANCE-2.8.0.md) · [公开样本与复测步骤](tests/evaluation/README.md) · [发布检查](docs/RELEASE_CHECKS.md)

<details>
<summary>2.6.3 与 2.7.0 的性能对照</summary>


在同一台设备上交替运行两个版本，使用官方 `deepseek-flash` 译为简体中文。每轮网页测试都从空会话开始，关闭跨会话缓存。耗时从内容脚本收到指令算到译文写入网页，表中列出中位数。

| 实测项目 | 2.6.3 | 2.7.0 | 变化 |
| --- | ---: | ---: | ---: |
| 9to5Mac 文章首段，每版 6 次 | 1,083.5 ms | 775 ms | 耗时减少 28.5% |
| W3C 页首段，每版 4 次 | 1,073.5 ms | 645.5 ms | 耗时减少 39.9% |
| W3C 整页 191 项全部完成 | 2,567.5 ms | 2,170.5 ms | 耗时减少 15.5% |
| 600 条公开样本的输入 Token | 12,243 | 11,255 | 少 8.1% |
| 同批样本的总 Token | 16,602 | 15,590 | 少 6.1% |

9to5Mac 只测标题和三个指定段落。标题与首段一起返回时，标题单独出现的时间从 430.5 ms 延至 775 ms。纯正文测试页的三段全部译完也慢了 246.5 ms。两版都返回了固定语料中的全部待译项，单批 P95 耗时从 875 ms 增至 972 ms。样本有限，Token 降幅不能直接换算为费用降幅。

[实测方法、译文检查与局限](docs/ACCEPTANCE-2.7.0.md) · [公开样本与复测步骤](tests/evaluation/README.md) · [发布检查](docs/RELEASE_CHECKS.md)
</details>

<details>
<summary>历次评测</summary>

- [2.6.1 服务对比与字幕验收](docs/ACCEPTANCE-2.6.1.md)
- [2.6.0 真实网站审计](docs/AUDIT-2.6.0.md)
- [2.5.0 与 2.4.12 的 600 条样本对照](tests/evaluation/2.5.0.md)
- [2.4.9 的 300 条样本评测](tests/evaluation/2.4.9.md)

</details>

<details>
<summary>技术实现与离线验证</summary>

- **系统提示词**　[网页与字幕使用独立提示词](extension/background/providers.js)。网页翻译参考页面元数据及部分英文控件的区块类别。字幕翻译结合相邻语句精简口语表达。官方 DeepSeek 请求使用 [非思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)。
- **译文校验**　在本机检查条数、行内标记、网址、占位符、换行和常见数字格式。未通过校验的片段不写入缓存，重试时保留已完成的译文。
- **动态页面**　[网页脚本](extension/content/content.js)在站内切换文章时更新语境，列表复用节点时重新核对文字。随滚动翻译时，优先处理标题和导语。连续滚动时推迟预取，停下后取消整批已远离视口的请求。慢连接下减少可见内容的批次大小。
- **请求复用**　配置和上下文一致时，重复片段共享请求与会话缓存。在[离线测试](tests/providers.test.js)的 8 组并发请求中，32 个片段经过去重，模拟服务只收到 10 个不同片段。

</details>

## 数据与隐私

浏览器直接将待译文本发送给所选服务。AI 请求还可能包含页面上下文和命中的术语。API 密钥保存在本机，仅发送至配置的 AI 服务地址。校验失败的网页片段最多向同一服务补译一次。详见[隐私说明与权限清单](docs/PRIVACY.md)。

导出的配置包含偏好设置与自定义译法，不含 API 地址、密钥、缓存域名清单或缓存译文。分享前请检查私人术语。导入配置和恢复默认均保留本机 API 地址与密钥。恢复默认会清空自定义译法并关闭跨会话缓存。

## 开发与许可

Verso 基于 Manifest V3 和原生 JavaScript。[贡献指南](.github/CONTRIBUTING.md)介绍项目结构、测试与打包流程。

网页演示使用原创游记、AI 生成的湖景和预设译文。扩展界面采用示例配置。

[MIT 许可](LICENSE) · [品牌使用说明](docs/BRAND.md) · [第三方声明](docs/THIRD_PARTY_NOTICES.md) · [安全反馈](.github/SECURITY.md)
