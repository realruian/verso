# Verso 隐私说明 · Privacy notice

适用于 Verso 2.8.2。英文版见下方。
Applies to Verso 2.8.2. English follows below.

## 哪些内容会离开浏览器

Verso 在浏览器里提取文字，直接向你选择的翻译服务发出请求。扩展没有开发者运营的中转服务器、统计 SDK 或广告追踪。**网页和字幕共用同一 AI 连接。** 请勿翻译不应传给服务商的资料。

| 操作 | 数据与接收方 |
| --- | --- |
| 翻译网页 | 当前网页及可访问的嵌入页面中待译的文字和目标语言会发给所选服务。文字可能包括标题、正文、行内标记、按钮文字、图片替代文字、提示文字及输入框占位符。即使跳过输入框和可编辑区，页面显示的私人消息、订单和账户资料仍可能被选中。 |
| 随滚动翻译 | 会预取视口附近的内容，也会处理动态加载的文字。关闭此选项后，翻译范围扩大到整页。 |
| 开启中文字幕 | 字幕默认关闭。开启后，Verso 读取播放器字幕，并可能向 YouTube 同站点请求已有字幕轨。播放中可能将后续字幕分批发送给所选服务。暂停后，原生 TextTrack 仅为当前显示的字幕发起新翻译，已发出的请求仍可能计费。自 2.4.7 起，AI 请求可能附带上一句字幕的末尾片段（最多 120 个 UTF-16 码元），用于理解对话。YouTube 会记住开关，在后续视频中自动生效。其他播放器按当前页开启。Verso 不采集麦克风、音频或视频画面。 |
| 使用 AI | 密钥、模型、翻译指令和文字发到配置的服务地址。还可能包含页面或视频标题、域名、主标题、简介和命中的术语。自 2.5.0 起，部分英文短按钮会附带由待译区块标题在本机推断的类别，如下载、播放或求职申请。类别取自固定列表。预填地址是 `https://api.deepseek.com`。只有选择 AI 翻译或测试连接才会向 AI 服务发送请求。 |
| 测试连接 | 仅在点击测试时发送固定英文例句和目标语言。测试 AI 时还向所选服务发送密钥、模型和翻译指令，可能产生费用。测速不附带网页文字或术语表。 |

服务商还可以看到 IP 地址等网络信息。其保留和删除规则由各自政策决定。请查看你所选 AI 服务商的条款。切回原文或关闭开关无法撤回已经发出的请求。收起进度提示不会停止翻译。

普通播放器与 YouTube 会结合相邻上文区分重复的短句。原生字幕轨只引用本次已选中翻译的相邻台词。服务返回 401 或 403 时，播放器停止自动重试。检查连接后，可重新开启字幕。限流时，播放器会按服务提供的等待时间重试。

网页校验失败时，扩展可能向同一服务重发缺失片段一次。网络异常、限流或数组条数不符也可能触发重试，产生额外费用。不会自动切换到另一家服务商。会话用量明细根据服务返回的用量显示 DeepSeek 用量页或 AIHubMix 控制台入口。点击时才会打开，链接不含密钥或本机统计。

## 本机存储和清除

- 本次会话用量在 `chrome.storage.session` 中保存请求次数及输入、输出和总 Token 数。除合计外，计数按 DeepSeek 官方 Flash、官方 V4 Pro、官方其他模型、AIHubMix 和其他服务分组。还可按网页优先内容、网页后台预取、网页校验补译、字幕翻译和连接测速查看同一批用量。旧计数可能显示为未分类。计数项不保存自定义地址、模型名或密钥。未返回有效用量的请求不会计入。
- 导出的 JSON 文件包含偏好、所选模型、字幕开关和自定义译法，请妥善保存。导入和恢复默认设置会保留本机 API 地址和密钥，恢复默认同时会清空自定义译法并关闭跨会话缓存。
- 自 2.4.6 起，推荐译法默认开启。词表随扩展提供，在本机匹配，仅在 AI 译成简体中文时附上匹配的词条。导出的偏好中只记录推荐译法开关。
- 扩展通过 `chrome.storage.local` 保存选项、服务地址、API Key、模型、术语和 YouTube 字幕开关。Verso 不做额外加密，也不通过浏览器同步这些设置。请使用限额密钥。在「管理连接」中清空密钥并点击「移除本机密钥」，即可删除本机副本。泄露的密钥应在服务商处撤销。
- 为恢复工具栏图标，Verso 在当前浏览器会话中记录用过独立图标的标签页 ID 和明暗偏好。默认情况下，译文缓存在内存中的 `chrome.storage.session`，不同标签页可复用。原文和译文也可能留在当前页面。关闭相关标签页并完全退出浏览器可清理会话数据。卸载扩展会删除它的本地设置。见 [Chrome 存储说明](https://developer.chrome.com/docs/extensions/reference/api/storage)。
- **跨会话缓存默认关闭。** 在「翻译服务」中保存域名后，仅指定域名的标准 HTTPS 顶层网页可将译文写入扩展的 IndexedDB。不会自动覆盖子域名，隐私窗口、嵌入页面和字幕不使用此磁盘缓存。域名清单只保存在本机，不参与配置导入导出。
- 磁盘最多保存 2,000 条译文、到期时间和用于匹配的散列标识。不会另存完整网址、原文或密钥。**译文以明文保存，可能含有原文中的敏感信息。** 请只填写内容公开的网站。每条记录 24 小时后不再使用，在浏览器启动或后续写入时清理。修改域名清单会清除已有磁盘记录，也可以点「清除磁盘缓存」。清除磁盘缓存后，当前页面的译文和浏览器会话缓存仍可能存在。
- 显示在网页中的译文可能被该网页的脚本读取。关闭字幕或切回原文后，刷新网页可结束该页面的翻译会话。

## 为什么需要这些权限

- `activeTab` 和 `scripting` 用于检查当前页的视频和执行翻译。`contextMenus` 提供右键入口。`storage` 用于偏好与缓存。`offscreen` 用于让工具栏图标适应系统明暗外观。
- 在 `www.youtube.com` 和 `m.youtube.com` 上会预先加载脚本，提供播放器按钮并恢复字幕偏好。普通网页由用户触发。
- 安装清单预先声明 DeepSeek 官方接口与 AIHubMix 及其子域的访问权限。可选 HTTP/HTTPS 权限用于自定义服务。保存或测试时，扩展按所填站点申请授权。远程地址需要 HTTPS，仅本机回环地址可用 HTTP。更改地址不会自动撤回已授予的站点权限，可在浏览器扩展管理页检查并移除。

## English

Verso extracts text in your browser and sends translation requests directly to the provider you select. There is no developer-operated relay, analytics SDK or advertising tracker. **Pages and captions share one AI connection.** Avoid translating content you cannot share with a provider.

### What leaves your browser

- **Pages.** The provider receives text and the target language. Text can include titles, paragraphs, inline markup, button labels, image descriptions, tooltips and placeholders from the page and accessible frames. Verso skips editable areas, but private messages, order details and account information displayed on a page can still be included. Scroll mode preloads nearby text and processes dynamic content. Turning it off covers the entire page.
- **Captions.** Off by default. Once enabled, Verso reads captions and may fetch an existing track from the same YouTube site. During playback it may send upcoming lines in batches. While a native TextTrack is paused, only active cues can trigger new translations. Requests already sent may still incur charges. Starting in 2.4.7, AI requests may include the end of the preceding caption (up to 120 UTF-16 code units) for context. YouTube remembers this setting across videos. Other players require activation per page. Verso does not capture microphone input, audio or video frames.
- **AI.** The configured endpoint receives the key, model, translation instructions and text. It may also receive the page or video title, domain, main heading, description and matching glossary entries. Starting in 2.5.0, short English controls may include a category such as downloads, playback or job applications. Verso selects it locally from a fixed list using a section heading already eligible for translation. The suggested base URL is `https://api.deepseek.com`. Only AI translation and connection tests contact this provider. Charges may apply.
- **Connection tests.** Each click sends a fixed English sample and a target language to the chosen service. AI tests also send your key, model and instructions to the configured endpoint or the address in the dialog. Tests omit page content and glossary entries.

Providers can see network information including your IP address. Their own policies govern retention and deletion. See your AI provider’s terms. Restoring the original or disabling an option cannot recall requests already sent. Dismissing a progress message does not stop translation.

Verso uses nearby dialogue to distinguish repeated short replies on YouTube and other players. For native tracks, it takes context only from adjacent lines already selected for translation. The player stops automatic retries after a 401 or 403. Check your connection and turn captions back on to retry. The player respects the provider’s retry delay when rate limited.

Page validation can trigger one retry of missing items with the same provider. Network failures, rate limits and wrong array lengths may also trigger retries and additional charges. Session details link to DeepSeek usage or the AIHubMix console when that provider reports usage. These links open only when clicked and include no API key or local counters.

### Storage and control

Session counters in `chrome.storage.session` include requests and input, output and total tokens. They group valid usage reports under official DeepSeek Flash, V4 Pro, other DeepSeek models, AIHubMix and other providers. A second view groups the same totals by priority page text, background prefetch, validation retries, captions and connection tests. Older counts may appear as unclassified. The counters omit custom hostnames, model IDs and keys.

Settings, endpoint, API key, model, glossary and YouTube caption preference live in `chrome.storage.local`. Verso does not apply additional encryption or sync them across browsers. Use a limited key. In **Manage connection**, clear the API key field and click **Remove key** to delete the local copy. Revoke exposed keys with your provider.

Exported JSON includes preferences, the selected model, the caption switch and your custom terms. Store it privately. Importing or resetting preferences keeps your local endpoint and key. A reset clears custom terms and turns off disk caching.

Since 2.4.6, recommended translations are on by default. The list ships with the extension. Verso matches entries on your device and includes only matching recommendations in AI requests targeting Simplified Chinese. Exports record only the on/off setting for recommendations.

To restore toolbar icons, Verso keeps the tab IDs and tones of per-tab icons for this browser session. By default, translated text is cached across tabs in `chrome.storage.session`. Original and translated text can also remain on the page, where site scripts may read it. Close the relevant tabs and quit the browser completely to clear session data. Uninstalling removes local preferences. See [Chrome storage](https://developer.chrome.com/docs/extensions/reference/api/storage).

**Disk caching is off by default.** In Translation services, you can list exact hostnames for public sites. Only top-level pages using standard HTTPS on those hosts are eligible. Subdomains require separate entries. Private windows, embedded pages and captions do not use this disk cache. The list is local and excluded from exports and imports.

The extension stores up to 2,000 translations in IndexedDB with expiry times and hashed lookup keys. It does not separately store full URLs, source strings or credentials in this cache. **Translations are plain text and may contain sensitive parts of the source.** Entries stop being used after 24 hours. Cleanup runs at browser startup and on subsequent writes. Changing the list clears disk entries. You can also use the clear button at any time. Clearing disk entries does not remove translations already on a page or in session storage.

### Permissions

`activeTab` and `scripting` support video detection and translation. `contextMenus` adds the page command. `storage` holds preferences and cached translations. `offscreen` follows the system appearance for the toolbar icon. Scripts load automatically on `www.youtube.com` and `m.youtube.com` to add the player button and restore caption preferences.

The manifest includes access to the DeepSeek API, AIHubMix and its subdomains. Optional HTTP/HTTPS access supports custom endpoints. Verso requests the configured site when saving or testing a connection. Remote endpoints require HTTPS. Only loopback addresses may use HTTP. Changing the endpoint does not revoke previous grants. Review site access in the browser’s extension settings.
