# Verso 隐私说明 · Privacy notice

适用于 Verso 3.0.1。英文版见下方。
Applies to Verso 3.0.1. English follows below.

## 哪些内容会离开浏览器

Verso 在浏览器里提取文字，直接向你选择的翻译服务发出请求。扩展没有开发者运营的中转服务器、统计 SDK 或广告追踪。**网页和字幕共用同一 AI 连接。** 请勿翻译不应传给服务商的资料。

| 操作 | 数据与接收方 |
| --- | --- |
| 翻译网页 | 当前网页及可访问的嵌入页面中待译的文字和目标语言会发给所选服务。文字可能包括标题、正文、行内标记、按钮文字、图片替代文字、提示文字及输入框占位符。即使跳过输入框和可编辑区，页面显示的私人消息、订单和账户资料仍可能被选中。 |
| 随滚动翻译 | 会预取视口附近的内容，也会处理动态加载的文字。关闭此选项后，翻译范围扩大到整页。 |
| 开启中文字幕 | 字幕默认关闭。开启后，Verso 读取播放器字幕，并可能向 YouTube 同站点请求已有字幕轨。播放中可能将后续字幕分批发送给所选服务。暂停后，原生 TextTrack 仅为当前显示的字幕发起新翻译，已发出的请求仍可能计费。AI 请求可能附带紧邻的上句。遇到简短追问时可再向前参考一句。两句合计最多 120 个 UTF-16 码元。YouTube 会记住开关，在后续视频中自动生效。其他播放器默认按当前页开启。主动记住站点后，扩展可在已授权站点及选定的嵌入来源自动加载播放器脚本。Verso 不采集麦克风、音频或视频画面。 |
| 使用 AI | 密钥、模型、翻译指令和文字发到配置的服务地址。还可能包含页面或视频标题、域名、主标题、简介和命中的术语。自 2.5.0 起，部分英文短按钮会附带由待译区块标题在本机推断的类别，如下载、播放或求职申请。类别取自固定列表。预填地址是 `https://api.deepseek.com`。只有选择 AI 翻译或测试连接才会向 AI 服务发送请求。 |
| 正文语境 | 翻译段落时，Verso 可附上同一阅读区内已选入翻译队列的上段原文、小标题或同一长段的相邻片段，每个待译片段最多附带 160 个 UTF-16 码元。同批已有的文字可以用序号引用。原文片段可能再次发送，服务商可能对这些输入计费。 |
| 测试连接 | 仅在点击测试时发送固定英文例句和目标语言。测试 AI 时还向所选服务发送密钥、模型和翻译指令，可能产生费用。测速不附带网页文字或术语表。 |

服务商还可以看到 IP 地址等网络信息。其保留和删除规则由各自政策决定。请查看你所选 AI 服务商的条款。切回原文或关闭开关无法撤回已经发出的请求。收起进度提示不会停止翻译。

普通网站只有在打开扩展弹窗或已选择记住的站点上才会探测视频。启用后，Verso 会读取字幕轨或播放器中的文字字幕层。自动识别可能误判，因此请避免在含敏感文字的播放器中使用。打开隐私窗口时，普通网站不会自动沿用或保存字幕开关。

普通播放器与 YouTube 会结合相邻上文区分重复的短句。原生字幕轨只引用本次已选中翻译的相邻台词。服务拒绝访问或明确提示额度不足时，播放器停止自动重试。检查连接和账户额度后，可重新开启字幕。服务明确要求等待超过 10 秒时，同一连接的网页、字幕和连接测试共用该等待期限。

网页校验失败时，扩展可能向同一服务重发缺失片段一次。网络异常、限流或数组条数不符也可能触发重试，产生额外费用。不会自动切换到另一家服务商。会话用量明细根据服务返回的用量显示 DeepSeek 用量页或 AIHubMix 控制台入口。点击时才会打开，链接不含密钥或本机统计。

网页送译前会复查编辑区、隐藏状态和局部免译标记。用户主动翻译时，页面根部 html 或 body 的整体免译标记不阻止翻译。可见正文和未排除的标题、摘要仍可能包含隐私。

## 本机存储和清除

- 本地设置限扩展的受信任上下文访问。内容脚本只接收必要偏好与变更信号。推荐译法的搜索在本机完成，搜索词不会发送给翻译服务。
- 记住字幕的站点及其嵌入来源保存在本机，不随配置导出。在「通用 → 视频字幕 → 已记住的网站」选择「忘记」会移除该站点的字幕偏好及其嵌入来源记录。浏览器主机授权可能覆盖同一协议和主机下的其他路径和端口，仍可在扩展管理页移除。
- 服务变更会停止旧任务并隔离缓存。已发出的请求仍可能计费。网页等待你手动重译，已开启的字幕可以从当前播放位置继续。会话内保存连接、个人术语和推荐译法的版本计数，供后台恢复后识别旧任务。这些计数不含服务地址、密钥、术语或网页内容。
- 弹窗直接使用网页现有的队列计数显示待译段数。计数不需要发送额外正文，也不代表实际请求数或费用。会话内还会保存限流截止时间、服务状态码和固定类别故障计数。修改缓存域名或恢复默认后，清库若被中断，缓存保持停用，后台下次启动时继续清理。

- 本次会话用量在 `chrome.storage.session` 中保存请求次数及输入、输出和总 Token 数。除合计外，计数按 DeepSeek 官方 Flash、官方 V4 Pro、官方其他模型、AIHubMix 和其他服务分组。还可按网页优先内容、网页后台预取、网页校验补译、字幕翻译和连接测速查看同一批用量。旧计数可能显示为未分类。计数项不保存自定义地址、模型名或密钥。未返回有效用量的请求不会计入。
- 导出的 JSON 文件包含偏好、所选模型、字幕开关和自定义译法，请妥善保存。导入和恢复默认设置会保留本机 API 地址和密钥，恢复默认同时会清空自定义译法并关闭跨会话缓存。
- **临时术语**　启用简体中文推荐译法时，Verso 可根据当前主题提供专业译法。在普通窗口，扩展后台还可暂存同一文档内独立出现的部分专名及其已通过格式校验的译文。后文再次出现时，仅将匹配的译法作为参考发给当前服务。每个文档最多 48 条。切换主题、连接或关闭页面后不再沿用，后台休眠也可能使其失效。临时词条不写入个人词表或导出文件。最终译文仍按下述缓存规则处理。
- 自 2.4.6 起，推荐译法默认开启。词表随扩展提供，在本机匹配，仅在 AI 译成简体中文时附上匹配的词条。导出的偏好中只记录推荐译法开关。
- 扩展通过 `chrome.storage.local` 保存选项、服务地址、API Key、模型、术语和 YouTube 字幕开关。Verso 不做额外加密，也不通过浏览器同步这些设置。请使用限额密钥。在「管理连接」中清空密钥并点击「移除本机密钥」，即可删除本机副本。泄露的密钥应在服务商处撤销。
- 为恢复工具栏图标，Verso 在当前浏览器会话中记录用过独立图标的标签页 ID 和明暗偏好。默认情况下，译文缓存在内存中的 `chrome.storage.session`，不同标签页可复用。原文和译文也可能留在当前页面。关闭相关标签页并完全退出浏览器可清理会话数据。卸载扩展会删除它的本地设置。见 [Chrome 存储说明](https://developer.chrome.com/docs/extensions/reference/api/storage)。
- **跨会话缓存默认关闭。** 在「翻译服务」中保存域名后，仅指定域名的标准 HTTPS 顶层网页可将译文写入扩展的 IndexedDB。不会自动覆盖子域名，隐私窗口、嵌入页面和字幕不使用此磁盘缓存。域名清单只保存在本机，不参与配置导入导出。
- 磁盘最多保存 2,000 条译文、到期时间和用于匹配的散列标识。不会另存完整网址、原文或密钥。**译文以明文保存，可能含有原文中的敏感信息。** 请只填写内容公开的网站。每条记录 24 小时后不再使用，在浏览器启动或后续写入时清理。修改域名清单会清除已有磁盘记录，也可以点「清除磁盘缓存」。清除磁盘缓存后，当前页面的译文和浏览器会话缓存仍可能存在。
- 显示在网页中的译文可能被该网页的脚本读取。关闭字幕或切回原文后，刷新网页可结束该页面的翻译会话。

### 本机统计、诊断与更新

- **翻译范围与用量**　翻译前展开详情，Verso 才会按所选语言在本机统计当前网页和可访问嵌入页的段数与原文字符数。统计沿用现有访问权限，不向服务商发送正文。隐藏、未加载或无法访问的内容可能未计入。缓存和重试会影响实际用量，无法从计数确定费用。
- **术语冲突**　不同标签页的修改在本机合并。冲突词条须逐条选择，核对预览并确认保存。「复制草稿」会将自定义译法复制到剪贴板，分享前请检查私人词条。
- **连接诊断**　查看诊断只读取本机设置和会话记录。可按需显示隐藏的服务域名和生效模型。「测试连接」会联系服务商，可能收费。
- **诊断报告**　先预览，再选择是否复制到剪贴板。报告可包含扩展版本、故障分类与次数、等待时长和上次测试结果，不含网址、服务地址、模型名、密钥、网页正文、字幕、个人术语或服务原始响应。Verso 不会自动发送报告。
- **更新后保留的旧页面**　遇到提示时，请先保存未提交的输入。确认刷新只针对提示所指的旧页面。

## 为什么需要这些权限

- `activeTab` 和 `scripting` 用于检查当前页的视频和执行翻译。`contextMenus` 提供右键入口。`storage` 用于偏好与缓存。`offscreen` 用于让工具栏图标适应系统明暗外观。
- 在 `www.youtube.com` 和 `m.youtube.com` 上会预先加载脚本，提供播放器按钮并恢复字幕偏好。普通网页翻译由用户触发。记住字幕偏好的站点可能自动加载播放器脚本。
- 安装清单预先声明 DeepSeek 官方接口与 AIHubMix 及其子域的访问权限。可选 HTTP/HTTPS 权限用于自定义服务、记住字幕开关和访问跨站播放器。字幕授权按单一协议和主机请求。取消「记住本站的字幕开关」或恢复默认设置会清除相应字幕记忆，可能与其他功能共享的浏览器授权仍可在扩展管理页移除。保存或测试自定义服务时，扩展按所填站点申请授权。远程地址需要 HTTPS，仅本机回环地址可用 HTTP。更改地址不会自动撤回已授予的站点权限，可在浏览器扩展管理页检查并移除。

## English

Verso extracts text in your browser and sends translation requests directly to the provider you select. There is no developer-operated relay, analytics SDK or advertising tracker. **Pages and captions share one AI connection.** Avoid translating content you cannot share with a provider.

### What leaves your browser

- **Pages.** The provider receives text and the target language. Text can include titles, paragraphs, inline markup, button labels, image descriptions, tooltips and placeholders from the page and accessible frames. Verso skips editable areas, but private messages, order details and account information displayed on a page can still be included. Scroll mode preloads nearby text and processes dynamic content. Turning it off covers the entire page.
- **Captions.** Off by default. Once enabled, Verso reads captions and may fetch an existing track from the same YouTube site. During playback it may send upcoming lines in batches. While a native TextTrack is paused, only active cues can trigger new translations. Requests already sent may still incur charges. AI requests may include part of the preceding line. For a short follow-up, they may use one more preceding line within the same total limit of 120 UTF-16 code units. YouTube remembers this setting across videos. Other players default to per-page activation. Remembering a site allows player scripts on that site and selected embedded origins. Verso does not capture microphone input, audio or video frames.
- **AI.** The configured endpoint receives the key, model, translation instructions and text. It may also receive the page or video title, domain, main heading, description and matching glossary entries. Starting in 2.5.0, short English controls may include a category such as downloads, playback or job applications. Verso selects it locally from a fixed list using a section heading already eligible for translation. The suggested base URL is `https://api.deepseek.com`. Only AI translation and connection tests contact this provider. Charges may apply.
- **Reading context.** Each item may include up to 160 UTF-16 code units of nearby source text. This can be the preceding paragraph or section heading selected for translation in the same reading area, or an adjacent part of the same long paragraph. Verso can reference an item already in the batch by number. Repeated context can count toward billed input.
- **Connection tests.** Each click sends a fixed English sample and a target language to the chosen service. AI tests also send your key, model and instructions to the configured endpoint or the address in the dialog. Tests omit page content and glossary entries.

Providers can see network information including your IP address. Their own policies govern retention and deletion. See your AI provider’s terms. Restoring the original or disabling an option cannot recall requests already sent. Dismissing a progress message does not stop translation.

Outside YouTube, Verso checks for videos when you open the popup or on sites you have chosen to remember, including linked player origins. When enabled, it reads caption tracks or text layers within the player. Detection can be mistaken. Avoid players containing sensitive text. Private windows do not automatically apply or store these site preferences.

Verso uses nearby dialogue to distinguish repeated short replies on YouTube and other players. For native tracks, it takes context only from adjacent lines already selected for translation. Automatic retries stop when the provider denies access or reports insufficient quota. Check your connection and account balance, then turn captions back on. When the provider requests a delay longer than 10 seconds, pages, captions and connection tests share that wait on the same connection.

Page validation can trigger one retry of missing items with the same provider. Network failures, rate limits and wrong array lengths may also trigger retries and additional charges. Session details link to DeepSeek usage or the AIHubMix console when that provider reports usage. These links open only when clicked and include no API key or local counters.

Page translation checks for editable areas, hidden content and local exclusions. A document-wide translate=no on html or body does not prevent a manual translation. Visible text, titles and descriptions may still include private information.

### Storage and control

Local settings are restricted to trusted extension contexts. Content scripts receive selected preferences and change signals. Searches of the recommended glossary run locally. Search terms are never sent to your translation service.

Remembered caption sites and embedded origins stay local and are excluded from exports. In **General → Video captions → Remembered sites**, choose **Forget** to remove a site's caption preference and its list of embedded players. Browser grants may cover other paths and ports for the same scheme and host. You can remove them in the extension manager.

Service changes cancel outstanding work and isolate cached translations. Already submitted requests may incur charges. Session data includes retry deadlines, status codes and categorized error counts. Interrupted cache deletion keeps disk caching off until cleanup succeeds. The background worker retries on startup.

Session counters in `chrome.storage.session` include requests and input, output and total tokens. They group valid usage reports under official DeepSeek Flash, V4 Pro, other DeepSeek models, AIHubMix and other providers. A second view groups the same totals by priority page text, background prefetch, validation retries, captions and connection tests. Older counts may appear as unclassified. The counters omit custom hostnames, model IDs and keys.

Settings, endpoint, API key, model, glossary and YouTube caption preference live in `chrome.storage.local`. Verso does not apply additional encryption or sync them across browsers. Use a limited key. In **Manage connection**, clear the API key field and click **Remove key** to delete the local copy. Revoke exposed keys with your provider.

Exported JSON includes preferences, the selected model, the caption switch and your custom terms. Store it privately. Importing or resetting preferences keeps your local endpoint and key. A reset clears custom terms and turns off disk caching.

**Temporary terminology.** With Simplified Chinese recommendations enabled, topic cues can suggest domain-specific meanings. In regular windows the worker may also keep up to 48 stand-alone names and their format-checked translations per document in memory. It sends only matching suggestions to the current provider when those names recur. Changing the topic or connection, closing the page or suspending the worker can end this reuse. These temporary entries are excluded from your glossary and exports. The final translations follow the cache rules below.

Since 2.4.6, recommended translations are on by default. The list ships with the extension. Verso matches entries on your device and includes only matching recommendations in AI requests targeting Simplified Chinese. Exports record only the on/off setting for recommendations.

To restore toolbar icons, Verso keeps the tab IDs and tones of per-tab icons for this browser session. By default, translated text is cached across tabs in `chrome.storage.session`. Original and translated text can also remain on the page, where site scripts may read it. Close the relevant tabs and quit the browser completely to clear session data. Uninstalling removes local preferences. See [Chrome storage](https://developer.chrome.com/docs/extensions/reference/api/storage).

**Disk caching is off by default.** In Translation services, you can list exact hostnames for public sites. Only top-level pages using standard HTTPS on those hosts are eligible. Subdomains require separate entries. Private windows, embedded pages and captions do not use this disk cache. The list is local and excluded from exports and imports.

The extension stores up to 2,000 translations in IndexedDB with expiry times and hashed lookup keys. It does not separately store full URLs, source strings or credentials in this cache. **Translations are plain text and may contain sensitive parts of the source.** Entries stop being used after 24 hours. Cleanup runs at browser startup and on subsequent writes. Changing the list clears disk entries. You can also use the clear button at any time. Clearing disk entries does not remove translations already on a page or in session storage.

### Local counts, diagnostics and updates

- **Translation scope and usage.** Before translation, expanding the details starts a local count of sections and source characters for the selected language. It covers the page and accessible frames using existing permissions. Counting sends no page text to the provider. Hidden, unloaded or inaccessible content may be missing. Cache hits and retries affect usage, so counts cannot predict charges.
- **Glossary conflicts.** Verso merges edits from different tabs on your device. Choose a version for each conflict, review the preview and confirm before saving. **Copy draft** places your custom translations on the clipboard. Check for private terms before sharing.
- **Connection diagnostics.** Viewing diagnostics reads local settings and session records. You can reveal a hidden service host or active model on demand. **Test connection** contacts the provider and may incur charges.
- **Diagnostic report.** Preview the report before deciding whether to copy it to the clipboard. It can include the extension version, error categories and counts, wait times and the last test result. It excludes URLs, service addresses, model names, keys, page text, captions, personal terms and raw service responses. Verso does not send it automatically.
- **Tabs left open during an update.** If prompted, save your work before confirming a reload. The confirmation applies only to the affected tab.

### Permissions

`activeTab` and `scripting` support video detection and translation. `contextMenus` adds the page command. `storage` holds preferences and cached translations. `offscreen` follows the system appearance for the toolbar icon. Scripts load automatically on `www.youtube.com` and `m.youtube.com` to add the player button and restore caption preferences.

The manifest includes access to the DeepSeek API, AIHubMix and its subdomains. Optional HTTP/HTTPS access supports custom endpoints, remembering captions and accessing cross-site players. Each caption request for access covers one scheme and host. Forgetting a site or resetting preferences clears the corresponding caption settings. Browser grants can be shared with other features. You can remove them in the extension manager. Verso requests the configured site when saving or testing a connection. Remote endpoints require HTTPS. Only loopback addresses may use HTTP. Changing the endpoint does not revoke previous grants. Review site access in the browser’s extension settings.
