<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.png">
    <img src="assets/wordmark.png" alt="Verso" width="224">
  </picture>
</p>

<p align="center"><strong>Translate in Chrome with the AI model you choose.</strong><br>
Read web pages in two languages and watch videos with Chinese captions.</p>

<p align="center">
  <a href="https://github.com/realruian/verso/releases/latest">Download</a> ·
  <a href="#choosing-an-ai-model">Model comparison</a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="../README.md">简体中文</a>
</p>

Connect **DeepSeek, GPT, Claude** or another model through an OpenAI Chat Completions compatible endpoint. Choose AI or Google separately for pages and captions. For example, use AI for technical articles and Google for fast-paced dialogue. Both start with Google, which works without an API key.

![Verso switching between bilingual, translated and original text on a sample article](assets/page.gif)

## Install

Verso supports Chrome 116 and later. The interface is available in English and Simplified Chinese, with 17 target languages for web pages.

1. Download `Verso-x.y.z.zip` from **Assets** in the [latest release](https://github.com/realruian/verso/releases/latest). Extract it to a folder you plan to keep.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and choose the folder that directly contains `manifest.json`.

To update, extract the new release to the same folder, reload Verso on the extensions page and refresh your tabs. You can also clone the repository and load the [`extension/`](../extension/) folder directly.

## Choosing an AI model

In December 2026, we compared Chinese translations and response times for **20 passages** using three models through AIHubMix. For everyday reading, we wanted natural Chinese, short waits across many paragraphs and a low cost per request. That balance led us to preselect **DeepSeek V4.1 Flash** when you switch to AI translation.

| Model | What we observed in this sample | Where to try it |
| --- | --- | --- |
| **DeepSeek V4.1 Flash** | The most natural Chinese in our review, with quick responses and a relatively low cost at the time | Long articles and technical documentation |
| **GPT-5.6 Luna** | The fastest responses of the three, with consistent translation quality | Skimming news and following captions |
| **Claude Sonnet 5.5** | More nuanced phrasing, with slightly longer waits and a higher cost at the time | Close reading where tone and word choice matter |

These observations are specific to the sample and service at the time. Speed, pricing and model availability depend on your provider and network.

**Test your own connection.** Under **Settings → Services → Connection speed**, click **Test** next to Google, a preset or the current custom model. Each click times one translation of the same English sentence into Simplified Chinese, bypassing the cache, automatic retries and fallback. Your model selection stays unchanged. This measures short-sentence latency only. AI providers may charge for requests.

### Connect your model

1. In **Settings → Services → Manage connection**, enter a compatible base URL such as `https://api.example.com/v1` and your API key. Save the connection. Remote endpoints require HTTPS.
2. Choose a preset your provider supports or enter the exact model ID under **Custom model**. You can test the connection in **Manage connection**.
3. Set **Page translation** or **Caption translation** to **AI translation**. If both use AI, they share the same model.

### Keep terminology consistent

In **Settings → Glossary**, **Recommended translations** is on by default for AI translation of pages and captions into Simplified Chinese. Expand **All terms** to browse [200 entries in six categories](../extension/shared/glossary.js) covering AI, software development, design, media production, digital products and brands.

For example, `AI Agent` and `AI Agents` share the suggestion “AI 智能体”. Both `Text-to-Video` and `text to video` map to “文生视频”. Verso matches listed forms locally and sends each matching entry once per batch. The model uses context to decide whether the suggestion fits.

**Custom translations** take priority and work for all AI target languages. Enter one per line, such as `Release Notes = 版本说明` or `Verso = KEEP`. Turning off recommendations keeps your custom translations active. Google translation does not use the glossary.

## Reading and watching

Press **⌥ W** on macOS or **Alt + W** on Windows or Linux to translate a page. Press again to restore the original. You can also click **Translate page** in the popup or choose **Translate this page with Verso** from the context menu. Change the shortcut at `chrome://extensions/shortcuts`.

- **Keep the page layout.** Bilingual mode places translations below paragraphs. Buttons, menus and cards with limited space use in-place translations to avoid crowding. Choose **Translation only** under **Display** to hide the original.
- **Read as you scroll.** Verso translates visible paragraphs, preloads nearby text and picks up new paragraphs and comments as they appear. Turn off **Translate as you scroll** for the entire page.
- **Switch services without losing your place.** Existing translations stay on screen when you change the provider, model or glossary. Click **Translate again** or press the shortcut to apply your changes.
- **Follow progress.** The toolbar symbol lights up in stages. Success messages disappear automatically. Errors such as an invalid key, a rate limit or a timeout include a reason and a way to retry or review settings.

Browser settings, the extension store and the built-in PDF viewer are unsupported. Some cross-origin embeds may remain untranslated.

### Watch a video

![Chinese captions following the demo video](assets/captions.gif)

Click the Verso symbol in the YouTube player or turn on **Chinese captions** in the popup. Verso remembers this choice on YouTube. Enable it per page for other supported players.

On YouTube, Verso translates a short stretch ahead based on playback speed. When paused, it only requests the current caption. After a seek, it prioritizes the new position. Requests already sent can still finish.

Verso needs a caption track or readable caption text from the player. Try an English track first. Verso does not transcribe audio. Captions use Simplified Chinese unless the page target is **Traditional Chinese**.

## Engineering and performance

- **Separate system prompts.** The [page prompt](../extension/background/providers.js) uses the title, domain, main heading and description when available to guide word choice. It asks the model to preserve link markers, code and numbers. The caption prompt groups neighboring lines, asks for concise speech without fillers and keeps one output per timestamped input. Verso checks the item count to keep captions aligned.
- **Adaptive batches.** Early AIHubMix requests took about 1.4 seconds for 64 characters and 2.2 seconds for 900. This informed how Verso groups text by character and item count, using small batches for short passages and larger ones for long pages. All three presets request no extra reasoning to reduce latency.
- **Shared requests.** Repeated text in the same context can reuse pending requests and cached results during the browser session. In an [offline regression test](../tests/providers.test.js), eight concurrent messages contained 32 fragments. Only 10 distinct fragments reached the simulated AI provider. When page requests fill all slots, captions get the next available slot.
- **Lightweight loading.** Verso uses plain JavaScript, HTML and CSS with no dependency installation or build step. Translation starts on demand on regular pages. YouTube loads player controls early. The [page script](../extension/content/content.js) watches for dynamic changes. Only the background worker and settings page load the recommended glossary. The 2.4.6 ZIP is about 359 KiB.

## Preferences and privacy

In **Settings → General**, select an interface language independently of the translation target. **Manage settings** lets you export preferences, model selection, the captions switch and custom terms. Review imports before confirming. Importing and resetting both preserve your local endpoint and key. Resetting clears custom terms. Keep the exported JSON private if it contains sensitive terminology.

Your browser sends text directly to the selected provider. AI requests may also include page context and matching glossary entries. Google fallback is off by default. Avoid sensitive content and check your provider’s rates and limits. Read the [privacy notice](PRIVACY.md).

## Contribute

Reproducible reports and improvements are welcome. See the [contributing guide](../.github/CONTRIBUTING.md) for development, testing and packaging. The demos use original illustrations, sample text and prepared translations.

[MIT license](../LICENSE) · [Brand guidelines](BRAND.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Security](../.github/SECURITY.md)
