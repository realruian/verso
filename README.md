<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.png">
    <img src="docs/assets/wordmark.png" alt="Verso" width="224">
  </picture>
</p>

<p align="center"><strong>在 Chrome 里双语阅读网页，把视频字幕译成中文。</strong></p>

<p align="center">
  <a href="https://github.com/realruian/verso/releases/latest">下载扩展</a> ·
  <a href="docs/PRIVACY.md">隐私说明</a> ·
  <a href="docs/README.en.md">English</a>
</p>

![Verso 在同一篇文章上切换双语对照、仅译文和原文](docs/assets/page.gif)

## 安装

适用于 Chrome 116 及以上版本。界面支持简体中文和英文，网页可译成 17 种语言。默认使用 Google 翻译，无需填写 API Key。

1. 在 [Releases](https://github.com/realruian/verso/releases/latest) 的 **Assets** 中下载 `Verso-版本号.zip`，解压到一个会保留的文件夹。
2. 在 Chrome 地址栏打开 `chrome://extensions`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的文件夹。

**更新扩展**　将新版解压到原来的位置，在扩展管理页重新加载 Verso，再刷新要翻译的网页。

**从源码安装**　克隆仓库后，直接加载 [`extension/`](extension/) 文件夹，无需安装依赖或构建。

## 阅读网页

在外文页面按 **⌥ W**（Mac）或 **Alt + W**（Windows / Linux），译文就会出现在原文下方。再按一次，回到原文。也可以点击工具栏里的「翻译此页」，或在右键菜单选择「用 Verso 翻译此页」。

- **读长文**　先翻译屏幕内的段落，再提前翻译附近的内容。想一次翻完整页，关闭「随滚动翻译」。
- **切换翻译服务**　切换网页翻译服务，或修改当前使用的 AI 模型、术语表后，页面会保留已有译文。点击「重新翻译」或按快捷键即可应用新设置。
- **只读译文**　在弹窗的「显示方式」里选择「仅译文」。
- **修改快捷键**　打开 `chrome://extensions/shortcuts`，为 Verso 重新分配按键。

翻译期间，工具栏标志随进度逐段点亮。成功提示会自动收起。遇到翻译失败，可按提示重试或检查服务设置。浏览器内部页面、扩展商店和内置 PDF 阅读器不支持翻译。部分跨域嵌入内容可能保持原文。

## 管理偏好

在「设置 → 通用」选择界面语言，网页目标语言单独设置。下方的「配置管理」可以导出和导入偏好、模型选择、字幕开关和术语表。JSON 文件中可能包含私人术语，请妥善保存。

导入前可以查看服务选择并确认。恢复默认会清空术语表并重置偏好。两项操作都会保留本机 API 地址和密钥。换设备时请单独配置连接。

## 看视频

![Verso 在演示播放器中显示随画面切换的中文字幕](docs/assets/captions.gif)

在 YouTube 播放器里点击 Verso 标志，或在扩展弹窗里打开「中文字幕」。YouTube 会记住这个开关。其他支持的网页播放器需要在当前页面开启。

YouTube 播放时会按倍速提前翻译一小段字幕。暂停后只补译当前句，拖动进度条后优先翻译新位置的字幕。已经发出的请求仍会继续。

字幕来自播放器已有的字幕轨或可读取的字幕文字。建议先选英文字幕。没有字幕的视频无法生成译文。字幕默认译为简体中文，网页目标语言选「繁體中文」时使用繁体。

## 换用自己的 AI 服务

打开「设置 → 翻译服务」，网页和字幕可以分别选择服务。

1. 在「管理连接」中核对服务地址，填写该服务的 API Key 并保存。使用兼容 OpenAI Chat Completions 的接口，地址填到基础路径，如 `https://api.example.com/v1`。
2. 选择服务商支持的模型，或用「自定义模型」填入实际的模型 ID。可在「管理连接」中测试连接。
3. 将「网页翻译」或「字幕翻译」切换为「AI 翻译」。需要固定译法时，在「术语表」里每行填一条，如 `Milky Way = 银河系`。

在「翻译服务 → 连接测速」中点击服务或模型旁的「测试」，可以比较 Google、预设模型和当前自定义模型翻译同一句话的耗时。每次只测试所选一项，保留当前默认模型。测试会产生真实请求，AI 服务可能收费。

> 翻译时，所选服务会收到待译文字。AI 还可能收到页面上下文和命中的术语。「允许 Google 补译」默认关闭。请避免翻译敏感内容，并留意服务商的费用和使用限制。详见[隐私说明](docs/PRIVACY.md)。

## 参与项目

欢迎提交可复现的问题或改进。开发、测试和打包方式见[贡献指南](.github/CONTRIBUTING.md)。演示使用原创示例文章、插画和预设译文。

[MIT 许可](LICENSE) · [品牌使用说明](docs/BRAND.md) · [第三方声明](docs/THIRD_PARTY_NOTICES.md) · [安全反馈](.github/SECURITY.md)
