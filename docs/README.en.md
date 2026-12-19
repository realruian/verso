<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.png">
    <img src="assets/wordmark.png" alt="Verso" width="224">
  </picture>
</p>

<p align="center"><strong>Read translations alongside the original text. Watch videos with Chinese subtitles.</strong></p>

<p align="center">
  <a href="https://github.com/realruian/verso/releases/latest">Download</a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="../README.md">简体中文</a>
</p>

![Verso switching between bilingual, translated and original text on a sample article](assets/page.gif)

## Install

Verso supports Chrome 116 and later. The interface supports English and Simplified Chinese. Choose from 17 target languages for web pages. Google translation works without an API key.

1. Download `Verso-x.y.z.zip` from the **Assets** section of the [latest release](https://github.com/realruian/verso/releases/latest). Extract it to a folder you plan to keep.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and choose the folder that directly contains `manifest.json`.

**Updates** • Extract the new release to the same folder, reload Verso on the extensions page and refresh your tabs.

**From source** • Clone the repository and load the [`extension/`](../extension/) folder directly. No dependencies or build step are required.

## Read a page

Press **⌥ W** on macOS or **Alt + W** on Windows or Linux to show translations below the original paragraphs. Press again to return to the original. You can also click **Translate page** in the popup or choose **Translate this page with Verso** from the context menu.

- **Long articles** • Verso sends visible paragraphs first, then nearby text. Turn off **Translate as you scroll** to translate the entire page at once.
- **Changing providers** • Switching the page provider or editing the active AI model or glossary keeps existing translations on screen. Click **Translate again** or press the shortcut to apply the new settings.
- **Translation only** • Choose **Translation only** under **Display** in the popup.
- **Keyboard shortcut** • Assign a new shortcut at `chrome://extensions/shortcuts`.

The toolbar symbol lights up in stages as translation progresses. Success messages disappear automatically. If a request fails, use the suggested action to retry or check your provider. Browser settings, the extension store and the built-in PDF viewer are unsupported. Some cross-origin embeds may remain untranslated.

## Manage preferences

In **Settings → General**, choose an interface language independently of the translation target. Under **Manage settings** you can export preferences, model selection, the captions switch and your glossary as JSON. Keep the file private if it contains sensitive terms.

Review the settings before confirming an import. Resetting preferences clears the glossary. Both operations preserve the API URL and key on this device. Set up the connection separately on another device.

## Watch a video

![Chinese captions following the demo video](assets/captions.gif)

Click the Verso symbol in the YouTube player or turn on **Chinese captions** in the popup. Verso remembers this choice on YouTube. Enable it per page for other supported players.

On YouTube, Verso translates a short stretch ahead based on playback speed. When paused, it only requests the current caption. After a seek, it prioritizes the new position. Requests already sent can still finish.

Verso needs a caption track or readable caption text from the player. For best results, select an English track first. It cannot transcribe audio. Captions use Simplified Chinese unless the page target is **Traditional Chinese**.

## Connect an AI provider

Open **Settings → Services**. You can choose different providers for pages and captions.

1. Under **Manage connection**, check the provider address, enter its API key and save. Use an OpenAI Chat Completions compatible base URL such as `https://api.example.com/v1`.
2. Choose a supported model or enter its exact ID under **Custom model**. You can test the connection in **Manage connection**.
3. Set **Page translation** or **Caption translation** to **AI translation**. For preferred translations, add one entry per line under **Glossary**, such as `Milky Way = 银河系`.

In **Services → Connection speed**, click **Test** next to Google, a preset model or your current custom model. Each test times one translation of the same sentence without changing the active model. AI providers may charge for these requests.

> Translation sends text to the selected provider. AI requests may also include page context and matching glossary entries. Google fallback is off by default. Avoid sensitive content and check your provider’s rates and limits. Read the [privacy notice](PRIVACY.md).

## Contribute

Reproducible reports and improvements are welcome. See the [contributing guide](../.github/CONTRIBUTING.md) for development, testing and packaging. The demos use original illustrations, sample text and prepared translations.

[MIT license](../LICENSE) · [Brand guidelines](BRAND.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Security](../.github/SECURITY.md)
