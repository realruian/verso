<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.png">
    <img src="assets/wordmark.png" alt="Verso" width="224">
  </picture>
</h1>

<p align="center"><strong>Open-source AI translation for web pages and video captions in Chrome</strong></p>

<p align="center">
  <a href="https://github.com/realruian/verso/releases/latest"><strong>Download for Chrome</strong></a> ·
  <a href="#quick-start">Installation</a> ·
  <a href="#model-selection">Model selection</a> ·
  <a href="#performance-and-evaluation">Benchmarks</a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="../README.md">简体中文</a>
</p>

Verso translates web pages into **17 languages**. Read a translation below each paragraph or switch to the translation alone. For videos, Verso translates existing captions into Chinese as you watch.

Pages and captions share one AI connection. New installations default to **DeepSeek’s official API**. Bring your own key or use a compatible OpenAI Chat Completions endpoint. Translation and connection tests may incur charges.

**[2.8.1](https://github.com/realruian/verso/releases/tag/v2.8.1)** opens Services on first install. If a translation stops partway through, the popup shows how many sections you can retry. If the provider rejects your key or model access, you can go straight to your connection settings. No new extension permissions are required. [Test results in Chinese](ACCEPTANCE-2.8.1.md)

![Verso switches between bilingual, translation-only and original views of the travel story “At first light”](assets/page.webp)

## Key features

- **Context-aware translation.** For short labels, the model can use the page title, description and section context. In the [evaluation samples](../tests/evaluation/2.5.0.md), it translated `Resume` as 继续播放 in a media player, 继续下载 in a download manager and 简历 on a job application.
- **Terminology.** The [built-in AI glossary for Simplified Chinese](../extension/shared/glossary.js) includes 200 entries across six categories and recognizes common plurals and spelling variants. Your own rules take priority and can keep product names unchanged.
- **Reading and playback priority.** Verso prioritizes captions over page text. On long pages, it translates visible paragraphs first, preloads nearby text and picks up new comments as they appear.
- **On-demand loading.** Regular pages load the translation script when you start translating. The YouTube player module loads only on YouTube.

## Quick start

Requires **Chrome 116 or later**.

1. Download `Verso-x.y.z.zip` under **Assets** on [GitHub Releases](https://github.com/realruian/verso/releases/latest) and extract it.
2. Open `chrome://extensions`, enable **Developer mode** and click **Load unpacked**. Choose the folder containing `manifest.json`.
3. The **Services** tab opens automatically. Choose **Set up connection**, enter your API key and save. You can also choose **Set up translation** in the popup.
4. On a web page, press <kbd>⌥ W</kbd> on macOS or <kbd>Alt + W</kbd> on Windows or Linux. Press it again to restore the original. You can also choose **Translate page** in the toolbar popup or use the page context menu.

**Upgrading an existing installation.** You can upgrade directly to 2.8.1. Record any session counters you need, back up the existing folder and extract the new files into the same location. Reload Verso on the extensions page and refresh open tabs. If you use 2.5.x, [review the AI connection and billing changes](https://github.com/realruian/verso/releases/tag/v2.6.1). Version 2.6.0 removed Google Translate and cross-provider fallback.

<details>
<summary>Installation from source and keyboard shortcuts</summary>

- **Source installation.** Clone the repository and load [`extension/`](../extension/) directly. No dependencies or build step are required.
- **Shortcuts.** Find Verso at `chrome://extensions/shortcuts` to change the key combination.

</details>

## AI translation

1. In **Settings → Services**, choose **Set up connection**. Enter your provider’s API base URL and key, then save. For an existing connection, choose **Manage connection**.
2. Under **Translation model**, select a preset or enter the model ID supplied by your provider.
3. In **Manage connection**, click **Test connection** to check the selected model.

**Session usage.** In **Services**, expand **View details** to see the same requests grouped by purpose and by service. The totals include only requests with valid usage data. When DeepSeek or AIHubMix reports usage, a link appears to the corresponding usage page or console. Check your provider’s statement for charges.

**Removing a key.** In **Manage connection**, clear the API key field and click **Remove key**. Press Esc before saving to cancel. Removing the local copy leaves the key active with the provider. Revoke exposed keys with your provider.

### Model selection

The official endpoint is `https://api.deepseek.com`. Choose `deepseek-flash` (default) or `deepseek-v4-pro`. To switch, use **Use DeepSeek API URL** and enter a new key. Existing connections stay on their original provider. See [DeepSeek API docs](https://api-docs.deepseek.com/) and [official usage](https://platform.deepseek.com/usage). GPT and Claude require compatible endpoints.

The observations below come from a small comparison of **20 passages** translated through AIHubMix in December 2026. Latency, pricing and model availability vary by provider and network conditions.

| Model | Tested model ID | Observations from the sample |
| --- | --- | --- |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash` | Natural Chinese, quick responses and relatively low cost. |
| GPT-5.6 Luna | `gpt-5.6-luna` | Fastest response in this comparison, with consistent translations. |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | Nuanced phrasing, longer response times and higher cost. |

**Services → Advanced → Connection speed** measures how long each service takes to translate the same English sentence into Simplified Chinese. It leaves your selected model unchanged and excludes page content and personal terms. AI providers may charge for tests.

<details>
<summary>API endpoint and glossary examples</summary>

**Base URL.** Enter a URL such as `https://api.example.com/v1`. Verso appends `/chat/completions` automatically. Remote endpoints require HTTPS.

**Recommended translations.** Enabled by default for AI translation into Simplified Chinese only. Verso matches terms locally and sends only the entries relevant to each batch. For example, `AI Agent` and `AI Agents` share the suggestion “AI 智能体”.

**Custom translations.** Add one rule per line under **Settings → Glossary**. Autosave pauses while you choose a candidate with an input method editor. Your rules apply to all AI target languages, even when recommendations are off.

```text
Release Notes = 版本说明
Verso = KEEP
```

</details>

## Reading and captions

**Web pages.** Bilingual mode places translations below paragraphs and translates menus, buttons and compact cards in place. Turn off **Translate as you scroll** to translate the entire page. After you change the service, model or glossary, existing translations remain visible until you translate the page again.

**Progress and recovery.** The top of the popup shows progress across the page and accessible frames. If two sections fail, choose **Retry 2 sections** to translate just those sections. For key or access errors, choose **Check services**. Changing the target language or invalidating the current translation requires a new translation. Hover over the on-page status bar or focus it with the keyboard to keep a message visible.

**Keep translations between sessions.** Expand **Keep translations between sessions** in **Services → Advanced**. Enter one exact public hostname per line, such as `docs.example.com`. Click **Save sites**. The cache is off by default. It covers only top-level pages on standard HTTPS and excludes subdomains unless you list them separately. It can reuse up to 2,000 plain-text translations for 24 hours. Private windows, embedded pages and captions skip this cache. Avoid sites with sensitive information. Changing the list clears the disk cache. Save an empty list to turn it off.

**Chinese captions.** Click the Verso icon in the YouTube player or turn on **Chinese captions** in the popup. If you previously used Google captions, turn them back on manually. Verso preloads captions at your playback speed, translates only the current line while paused and prioritizes the new position after a seek. Captions move up when the player controls appear.

![Earth seen from orbit, with Chinese captions from Verso above the YouTube player controls](assets/captions.webp)

Still from NASA’s [Down to Earth (07:52)](https://www.youtube.com/watch?v=DIkqs9_FK28&t=472s "Down to Earth: The Astronaut’s Perspective"), with Chinese captions by Verso.

<details>
<summary>Caption sources and compatibility</summary>

- Captions are off by default. Verso remembers your choice on YouTube. Other supported players require activation per page. Captions use Simplified Chinese unless the page target is Traditional Chinese.
- Videos need an existing caption track or readable caption text in the player. Verso does not capture or transcribe audio.
- Browser settings, the extension store and the built-in PDF viewer are unsupported. Some cross-origin embeds may be inaccessible.

</details>

## Performance and evaluation

### Versions 2.7.1 and 2.8.0

We alternated between versions on the same device, using the official `deepseek-flash` API to translate the same article into Simplified Chinese. Times are medians from the translation command to the text appearing on the page.

| Reading scenario | 2.7.1 | 2.8.0 |
| --- | ---: | ---: |
| Only headings cached, time to headline, 12 runs each | 640 ms | **24.5 ms** |
| Only headings cached, time to first paragraph, 12 runs each | 640 ms | 653 ms |
| First visit, time to headline, 10 runs each | 715 ms | 743 ms |
| Fully cached, time to headline, 2 runs each | 23 ms | 17 ms |

The biggest improvement came when only part of the page was cached. First visits and body text showed no consistent speedup. Excluding cache warmup, each version made 46 requests and used 13,760 input tokens.

With playback paused for 60 seconds, repeated simulated 401 or 403 responses led to 12 requests in 2.7.0 and one in each new version. Both new versions waited the full 30 seconds when instructed to do so by the simulated service.

[Results and limitations](ACCEPTANCE-2.8.0.md) (in Chinese) · [Public samples](../tests/evaluation/README.md) · [Release checks](RELEASE_CHECKS.md) (in Chinese)

<details>
<summary>Performance in versions 2.6.3 and 2.7.0</summary>


We alternated between the two versions on the same device, translating into Simplified Chinese with the official `deepseek-flash` API. Each page run started with an empty session and disk caching disabled. Latency is the median time from the page script receiving a command to writing the translation into the page.

| Measurement | 2.6.3 | 2.7.0 | Reduction |
| --- | ---: | ---: | ---: |
| First paragraph on 9to5Mac, 6 runs per version | 1,083.5 ms | 775 ms | 28.5% |
| First paragraph on W3C, 4 runs per version | 1,073.5 ms | 645.5 ms | 39.9% |
| All 191 items on the W3C page | 2,567.5 ms | 2,170.5 ms | 15.5% |
| Input tokens on 600 public samples | 12,243 | 11,255 | 8.1% |
| Total tokens on the same samples | 16,602 | 15,590 | 6.1% |

The 9to5Mac test covered the titles and three selected paragraphs. Waiting for the first paragraph delayed the headline from 430.5 ms to 775 ms. In a text-only layout, finishing all three paragraphs took 246.5 ms longer. Neither version missed an item on the fixed corpus, but the 95th percentile for batch latency rose from 875 ms to 972 ms. These are small samples. Token savings do not directly predict cost savings.

[Methods, translation checks and limitations](ACCEPTANCE-2.7.0.md) · [Public samples](../tests/evaluation/README.md) · [Release checks](RELEASE_CHECKS.md) (in Chinese)
</details>

<details>
<summary>Previous evaluations (in Chinese)</summary>

- [2.6.1 provider comparisons and caption tests](ACCEPTANCE-2.6.1.md)
- [2.6.0 live site audit](AUDIT-2.6.0.md)
- [2.5.0 and 2.4.12 comparison on 600 samples](../tests/evaluation/2.5.0.md)
- [2.4.9 evaluation on 300 samples](../tests/evaluation/2.4.9.md)

</details>

<details>
<summary>Implementation and offline tests</summary>

- **System prompts.** [Separate prompts](../extension/background/providers.js) guide page and caption translation. Page requests use page metadata and can include a section category for short English controls. Caption requests use nearby dialogue for concise phrasing. Official DeepSeek requests use [non-thinking mode](https://api-docs.deepseek.com/guides/thinking_mode/).
- **Translation checks.** Verso checks item counts, inline markup, URLs, placeholders, line breaks and common numeric formats locally. Failed items stay out of the cache. Retries preserve completed translations.
- **Dynamic pages.** The [page script](../extension/content/content.js) updates context as you navigate between articles and rechecks text when a list reuses elements. Once scrolling stops, Verso cancels batches that have moved entirely outside the prefetch range.
- **Request reuse.** Identical fragments share requests and a session cache when settings and context match. In an [offline test](../tests/providers.test.js), the simulated provider received only 10 distinct fragments from 32 across eight concurrent batches.

</details>

## Data and privacy

Your browser sends text directly to the selected provider. AI requests may include page context and matching glossary entries. Verso stores API keys locally and sends them only to the configured AI endpoint. Page fragments that fail validation can be retried once with the same provider. See [privacy and permissions](PRIVACY.md).

Exported settings include preferences and custom terms but exclude the API endpoint, key, cache hostnames and cached translations. Check for private terms before sharing. Importing or resetting settings preserves the local endpoint and key. Resetting clears custom terms and disables the disk cache.

## Development and licensing

Verso uses Manifest V3 and plain JavaScript. The [contributing guide](../.github/CONTRIBUTING.md) covers repository structure, testing and packaging.

The web page demo uses an original travel story, an AI-generated lake scene and prepared translations. The extension UI uses example settings.

[MIT license](../LICENSE) · [Brand guidelines](BRAND.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Security](../.github/SECURITY.md)
