<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.png">
    <img src="assets/wordmark.png" alt="Verso" width="224">
  </picture>
</h1>

<p align="center"><strong>Open-source AI translation for web pages and video captions</strong></p>

<p align="center">
  <a href="https://github.com/realruian/verso/releases/latest"><strong>Download for Chrome</strong></a> ·
  <a href="#quick-start">Installation</a> ·
  <a href="#model-selection">Model selection</a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="../README.md">简体中文</a>
</p>

Verso displays each translated paragraph alongside the original in Chrome. It supports 17 target languages for web pages and translates existing video captions into Chinese.

Pages and captions can use different services. Options include Google Translate and models such as **DeepSeek, GPT and Claude** through an endpoint compatible with OpenAI Chat Completions.

![Bilingual, translation-only and original views of the same article](assets/page.gif)

## Quick start

Requires **Chrome 116 or later**. The default service, Google Translate, works without an API key.

1. Download and extract `Verso-x.y.z.zip` from [GitHub Releases](https://github.com/realruian/verso/releases/latest).
2. Open `chrome://extensions` and enable **Developer mode**.
3. Select **Load unpacked** and choose the directory containing `manifest.json`.

Press <kbd>⌥ W</kbd> on macOS or <kbd>Alt + W</kbd> on Windows or Linux to switch between the translation and the original. Translation is also available from the toolbar popup and the page context menu.

<details>
<summary>Updating and installing from source</summary>

To update, extract the new version into the original directory, reload Verso on the extensions page and refresh open tabs. To install from source, clone this repository and load [`extension/`](../extension/) directly. No dependency installation or build step is required.

</details>

## Features

| Feature | Description |
| --- | --- |
| Bilingual layout | Translations appear below each paragraph. Menus, buttons and compact cards use in-place translations. A translation-only mode is also available. |
| Dynamic pages | Scroll mode preloads nearby paragraphs and translates new content such as comments. Full-page translation is also available. |
| Video captions | YouTube prefetching adapts to playback speed. Pausing limits new requests to the current line. Seeking prioritizes captions at the new position. |
| Terminology | The [200-entry glossary](../extension/shared/glossary.js) covers six categories and common spelling and plural variants. Custom terms take priority. |
| Status and recovery | The toolbar shows progress. Completion messages dismiss automatically. Errors include a reason and an option to retry or review settings. |

![Chinese captions synchronized with video playback](assets/captions.gif)

<details>
<summary>Reading preferences, caption sources and compatibility</summary>

- **Pages.** Disable **Translate as you scroll** for full-page translation. After a provider, model or glossary change, existing page translations remain visible until the next manual translation. Shortcuts are configurable at `chrome://extensions/shortcuts`.
- **Captions.** Use the Verso button in the YouTube player or enable **Chinese captions** in the popup. Verso remembers this preference on YouTube. Other supported players require activation per page. Captions use Simplified Chinese unless the page target is set to Traditional Chinese.
- **Compatibility.** Verso requires an existing caption track or readable caption text. It does not record or transcribe audio. Browser settings, the extension store and the built-in PDF viewer are unsupported. Some cross-origin embeds may be inaccessible.
- **Preferences.** The interface supports English and Simplified Chinese. Settings exports include preferences, model selection, caption settings and custom terms. Importing and resetting preserve the local API endpoint and key. Resetting clears custom terms.

</details>

## AI translation

Save the API base URL and key under **Settings → Services → Manage connection**. Select a preset or enter a custom model ID. Set **Page translation** or **Caption translation** to **AI translation**. Both features share the selected model when AI is enabled for both.

### Model selection

Verso defaults to **DeepSeek V4.1 Flash** in AI mode for its balance of Chinese fluency, response time and cost. The comparison below covers **20 passages** translated through AIHubMix in December 2026.

| Model | Preset model ID | Observations from the sample |
| --- | --- | --- |
| DeepSeek V4.1 Flash | `deepseek-v4.1-flash` | Natural Chinese, quick responses and relatively low cost. |
| GPT-5.6 Luna | `gpt-5.6-luna` | Fastest response in this comparison, with consistent translations. |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | Nuanced phrasing, longer response times and higher cost. |

This was a small qualitative evaluation. Latency, pricing and model availability vary by provider and network conditions.

Across [600 regression samples](../tests/evaluation/README.md), the final prompts for 2.5.0 used **23.1% fewer input tokens** than 2.4.12 with DeepSeek V4.1 Flash. The total incorporates targeted retests of seven batches. The [2.5.0 report](../tests/evaluation/2.5.0.md) and [earlier 300-sample evaluation](../tests/evaluation/2.4.9.md) cover the methods, translation differences and limitations in Chinese.

<details>
<summary>API configuration, connection tests and glossary rules</summary>

- **API endpoint.** Verso appends `/chat/completions` to the base URL, for example `https://api.example.com/v1`. Remote endpoints require HTTPS. Model IDs must match the provider’s catalog.
- **Latency.** **Connection speed** measures one complete translation of a fixed English sentence into Simplified Chinese. It bypasses caching, retries and fallback, and leaves the active model unchanged. The result measures that request only. AI providers may charge for tests.
- **Recommended translations.** Enabled by default for AI translation into Simplified Chinese. For example, `AI Agent` and `AI Agents` share the suggestion “AI 智能体”. Verso matches variants locally and includes each matching entry once per batch. The model applies the suggestion in context.
- **Custom translations.** Enter one rule per line under **Settings → Glossary**. Custom terms apply to all AI target languages and remain active when recommendations are disabled. Google Translate does not use the glossary.

```text
Release Notes = 版本说明
Verso = KEEP
```

</details>

## Implementation

- **System prompts.** [Separate prompts](../extension/background/providers.js) guide page and caption translation. The page prompt uses the title, domain and description to resolve ambiguity. For short English controls, Verso can distinguish sections such as downloads and playback so identical labels on the same page can have different translations. The caption prompt uses adjacent lines to produce concise dialogue. All three presets use `reasoning_effort` to request no extra reasoning.
- **Translation checks.** Verso checks item counts, inline markup, URLs, placeholders and line breaks locally. It also checks common number, percentage, currency and date formats. Failed items stay out of the cache, and retries preserve completed translations.
- **Mixed-language controls.** When translating into Simplified Chinese with AI, Verso can isolate an English action label at the end of a Chinese sentence, such as “点击 Save changes”. It restores the surrounding text and quotation marks locally.
- **Scheduling.** Captions take priority over visible text, followed by offscreen prefetches. Once the first viewport is known, Verso can request stationary text while a sidebar scrolls. In scroll mode, Verso cancels batches entirely outside the prefetch range once scrolling stops. Showing the original, switching languages or closing a tab cancels page requests that no other page needs. When a service rate-limits page requests, they share a cooldown and gradually resume.
- **Dynamic pages.** As you navigate between articles, AI translation updates its context using the page title, main heading and description. Verso rechecks text and attributes when a list reuses DOM nodes. When a site removes rows in bulk, Verso cleans up only the affected items and keeps translations still in use.
- **Deduplication and caching.** Repeated fragments with the same configuration and context share pending requests and cached translations. In an [offline regression test](../tests/providers.test.js), eight concurrent inputs contained 32 fragments. Only 10 distinct fragments reached the simulated AI provider.
- **On-demand loading.** Verso uses Manifest V3 and plain JavaScript. Regular pages load the [content script](../extension/content/content.js) on demand. Only YouTube pages load the [YouTube caption module](../extension/content/youtube.js). Only the background worker and settings page load the glossary of recommended terms. The v2.5.0 ZIP is approximately 395 KiB.

## Data and privacy

The browser sends text directly to the selected provider. AI requests may include page context and matching glossary entries. API keys are stored locally and sent only to the configured AI endpoint. Settings exports exclude keys but may contain private terms. Google fallback is off by default. See [privacy and permissions](PRIVACY.md).

## Development and licensing

The [contributing guide](../.github/CONTRIBUTING.md) covers repository structure, testing and packaging. Demos use original sample content and prepared translations.

[MIT license](../LICENSE) · [Brand guidelines](BRAND.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Security](../.github/SECURITY.md)
