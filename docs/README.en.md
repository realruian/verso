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

Verso translates web pages into **17 target languages**. Read each translation below the original paragraph or show the translation alone. For video, Verso translates existing captions into Chinese as you watch.

Pages and captions share one AI connection. New installations default to **DeepSeek’s official API** and require your own key. Other OpenAI Chat Completions endpoints are supported. Google Translate and cross-provider fallback were removed in 2.6.0.

![Switching between bilingual, translation-only and original views of an article](assets/page.gif)

## Key features

- **Context-aware translation.** For short labels, the model can use the page title, description and section context. In the [evaluation samples](../tests/evaluation/2.5.0.md), it translated `Resume` as 继续播放 in a media player, 继续下载 in a download manager and 简历 on a job application.
- **Terminology.** The [built-in AI glossary for Simplified Chinese](../extension/shared/glossary.js) includes 200 entries across six categories and recognizes common plurals and spelling variants. Your own rules take priority and can keep product names unchanged.
- **Reading and playback priority.** Verso prioritizes captions over page text. On long pages, it translates visible paragraphs first, preloads nearby text and picks up new comments as they appear.
- **On-demand loading.** Regular pages load the translation script when you start translating. The YouTube player module loads only on YouTube.

In a [prompt evaluation on 600 public samples](#performance-and-evaluation), 2.5.0 used **23.1% fewer input tokens** than 2.4.12.

## Quick start

Requires **Chrome 116 or later**.

1. Download `Verso-x.y.z.zip` from [GitHub Releases](https://github.com/realruian/verso/releases/latest) and extract it.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and choose the folder containing `manifest.json`.

Save your API key under **Settings → Services → Manage connection** before translating.

Open a web page and press <kbd>⌥ W</kbd> on macOS or <kbd>Alt + W</kbd> on Windows or Linux. Press the shortcut again to restore the original. You can also choose **Translate page** in the toolbar popup or use the page context menu.


<details>
<summary>Updates, installation from source and keyboard shortcuts</summary>

- **Updates.** Back up the existing folder, extract the new files into the same folder, reload Verso on the extensions page and refresh open tabs.
- **Source installation.** Clone the repository and load [`extension/`](../extension/) directly. No dependencies or build step are required.
- **Shortcuts.** Find Verso at `chrome://extensions/shortcuts` to change the key combination.

</details>

## AI translation

1. Open **Settings → Services → Manage connection**. Enter your provider’s API base URL and key, then save the connection.
2. Under **Translation model**, select a preset or enter the model ID supplied by your provider.
3. Test the connection. Both tasks can incur charges. Expand **By service** in settings to compare requests, input and output tokens for official DeepSeek Flash, V4 Pro, AIHubMix and other groups. Counts include only valid usage reports. Check your provider’s statement for charges.

### Model selection

The official endpoint is `https://api.deepseek.com`. Choose `deepseek-flash` (default) or `deepseek-v4-pro`. To switch, use **Use DeepSeek API URL** and enter a new key. Existing connections stay on their original provider. See [DeepSeek API docs](https://api-docs.deepseek.com/) and [official usage](https://platform.deepseek.com/usage). GPT and Claude require compatible endpoints.

The observations below come from a small comparison of **20 passages** translated through AIHubMix in December 2026. Latency, pricing and model availability vary by provider and network conditions.

| Model | Tested model ID | Observations from the sample |
| --- | --- | --- |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash` | Natural Chinese, quick responses and relatively low cost. |
| GPT-5.6 Luna | `gpt-5.6-luna` | Fastest response in this comparison, with consistent translations. |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | Nuanced phrasing, longer response times and higher cost. |

**Connection speed** measures how long each service takes to translate the same English sentence into Simplified Chinese. It leaves your selected model unchanged and excludes page content and personal terms. AI providers may charge for tests.

<details>
<summary>API endpoint and glossary examples</summary>

**Base URL.** Enter a URL such as `https://api.example.com/v1`. Verso appends `/chat/completions` automatically. Remote endpoints require HTTPS.

**Recommended translations.** Enabled by default for AI translation into Simplified Chinese only. Verso matches terms locally and sends only the entries relevant to each batch. For example, `AI Agent` and `AI Agents` share the suggestion “AI 智能体”.

**Custom translations.** Add one rule per line under **Settings → Glossary**. Your rules apply to all AI target languages, even when recommendations are off.

```text
Release Notes = 版本说明
Verso = KEEP
```

</details>

## Reading and captions

**Web pages.** Bilingual mode places translations below paragraphs and translates menus, buttons and compact cards in place. Turn off **Translate as you scroll** to translate the entire page. After you change the service, model or glossary, existing translations remain visible until you translate the page again.

**Progress and recovery.** Progress appears at the top of the popup so the main button stays in place. On the page, confirmations allow more reading time for longer messages. Hovering over the status bar or moving keyboard focus into it pauses dismissal. Errors explain what happened and offer a retry or a link to settings when applicable.

**Chinese captions.** Click the Verso icon in the YouTube player or turn on **Chinese captions** in the popup. If you previously used Google captions, turn them back on manually. Verso preloads captions at your playback speed, translates only the current line while paused and prioritizes the new position after a seek. Captions move up when the player controls appear.

![Chinese captions following the playback position](assets/captions.gif)

<details>
<summary>Caption sources and compatibility</summary>

- Captions are off by default. Verso remembers your choice on YouTube. Other supported players require activation per page. Captions use Simplified Chinese unless the page target is Traditional Chinese.
- Videos need an existing caption track or readable caption text in the player. Verso does not capture or transcribe audio.
- Browser settings, the extension store and the built-in PDF viewer are unsupported. Some cross-origin embeds may be inaccessible.

</details>

## Performance and evaluation

[2.6.1 acceptance notes (Chinese)](ACCEPTANCE-2.6.1.md) cover the three services, caption playback and open checks.

[2.6.0 site audit (Chinese)](AUDIT-2.6.0.md). The benchmarks below are historical.

The evaluation used DeepSeek V4.1 Flash with Simplified Chinese as the target. The [600 public samples](../tests/evaluation/README.md) cover technical documentation, news, social posts, video dialogue, interface labels and multilingual passages. Verso preserved one item locally and sent 599 to the model per full run. A separate browser test used a simulated provider to measure how quickly Verso updated the visible paragraphs.

| Metric | 2.4.12 | 2.5.0 | Drop |
| --- | ---: | ---: | ---: |
| Input tokens | 15,671 | 12,056 | 23.1% |
| Total tokens | 20,040 | 16,360 | 18.4% |
| First view (mock, median) | 61.25 ms | 51.40 ms | 16.1% |

- **Token usage.** The 2.5.0 totals combine 62 batches using the final prompts, including targeted retests of seven batches. Token savings do not translate directly into cost savings.
- **First view.** Each version ran 20 times on a page with 500 paragraphs, 20 initially visible and a simulated 40 ms delay per batch. Timing ran from the translation command until Verso wrote the last visible translation to the DOM. It excludes live model calls and browser paint.

[Full report and translation examples](../tests/evaluation/2.5.0.md) · [Earlier 300-sample evaluation](../tests/evaluation/2.4.9.md) (both in Chinese)

<details>
<summary>Implementation and offline tests</summary>

- **System prompts.** [Separate prompts](../extension/background/providers.js) guide page and caption translation. Page requests use page metadata and can include a section category for short English controls. Caption requests use nearby dialogue for concise phrasing. Official DeepSeek requests use [non-thinking mode](https://api-docs.deepseek.com/guides/thinking_mode/).
- **Translation checks.** Verso checks item counts, inline markup, URLs, placeholders, line breaks and common numeric formats locally. Failed items stay out of the cache. Retries preserve completed translations.
- **Dynamic pages.** The [page script](../extension/content/content.js) updates context as you navigate between articles and rechecks text when a list reuses elements. Once scrolling stops, Verso cancels batches that have moved entirely outside the prefetch range.
- **Request reuse.** Identical fragments share requests and a session cache when settings and context match. In an [offline test](../tests/providers.test.js), the simulated provider received only 10 distinct fragments from 32 across eight concurrent batches.

</details>

## Data and privacy

Your browser sends text directly to the selected provider. AI requests may include page context and matching glossary entries. Verso stores API keys locally and sends them only to the configured AI endpoint. Page fragments that fail validation can be retried once with the same provider. See [privacy and permissions](PRIVACY.md).

Exported settings include preferences and custom terms but exclude the API endpoint and key. Check for private terms before sharing. Importing or resetting settings preserves the local endpoint and key. Resetting clears custom terms.

## Development and licensing

Verso uses Manifest V3 and plain JavaScript. The [contributing guide](../.github/CONTRIBUTING.md) covers repository structure, testing and packaging. Animated demos use original sample content and prepared translations. Interface screenshots use example settings.

[MIT license](../LICENSE) · [Brand guidelines](BRAND.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Security](../.github/SECURITY.md)
