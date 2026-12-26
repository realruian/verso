<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.png">
    <img src="assets/wordmark.png" alt="Verso" width="224">
  </picture>
</h1>

<p align="center"><strong>Open-source AI translation for web pages and video captions in Chrome</strong></p>

<p align="center">
  <a href="https://github.com/realruian/verso/releases/download/v3.0.1/Verso-3.0.1.zip"><strong>Download Verso 3.0.1</strong></a> ·
  <a href="#quick-start">Install or upgrade</a> ·
  <a href="#reading-and-captions">Pages and captions</a> ·
  <a href="#terminology">Terminology</a> ·
  <a href="#model-selection">Models</a> ·
  <a href="#performance-and-evaluation">Test results</a> ·
  <a href="../README.md">简体中文</a>
</p>

Press <kbd>⌥ W</kbd> on macOS or <kbd>Alt + W</kbd> on Windows or Linux to translate a page. Press it again to restore the original. Choose from **17 target languages** and read each translation below the original paragraph or on its own. For videos, Verso translates existing captions into Chinese as you watch.

Pages and captions share one AI connection. **Bring your own API key.** Verso defaults to the official DeepSeek API and also works with services compatible with OpenAI Chat Completions. Translation and connection tests may incur charges. [See what goes to your provider](PRIVACY.md#english).

![Verso switches between bilingual, translation-only and original views of the travel story “At first light”](assets/page.webp)

## What’s new in 3.0

- **Consistent names within an article.** If Verso translates the byline `Alice Woods` as 爱丽丝·伍兹, Verso can suggest that spelling when her name comes up again. Your own glossary takes priority.
- **Short phrases in context.** A paragraph or section heading can clarify a short phrase. Captions can draw on up to two preceding lines. Verso resets the context when you skip ahead or back, switch tracks or reach a long gap between lines.
- **Fewer repeat requests.** After a glossary edit, Verso can reuse unaffected translations. It prioritizes current captions and visible paragraphs and groups some nearby requests. When the service limits traffic, Verso sends fewer requests at once and gradually picks up speed as the service recovers.

**3.0.1** keeps the original visible when you choose another language. A caption with an incorrect unit stays in its original language while the next line translates. Verso recognizes adjacent paragraphs in simple layout wrappers and resumes caching when space becomes available.

[3.0.1 release notes](https://github.com/realruian/verso/releases/tag/v3.0.1) · [3.0.1 test report in Chinese](ACCEPTANCE-3.0.1.md) · [Compare 2.9.0 and 3.0.0](#performance-and-evaluation)

## Quick start

Requires **Chrome 116 or later**.

1. Download [Verso-3.0.1.zip](https://github.com/realruian/verso/releases/download/v3.0.1/Verso-3.0.1.zip) and extract it to a folder you plan to keep. [SHA-256 checksum](https://github.com/realruian/verso/releases/download/v3.0.1/Verso-3.0.1.zip.sha256)
2. Open `chrome://extensions`, enable **Developer mode** and click **Load unpacked**. Choose the folder containing `manifest.json`.
3. The **Services** tab opens automatically. Click **Set up connection**. For the official DeepSeek API, enter your key and save. For another provider, enter its key and use the corresponding [API URL and model](#model-selection).
4. Open an article, click Verso in the toolbar, choose a language under **Translate to** and click **Translate page**. You can also use the shortcut or the page context menu.

**Upgrading from 3.0.0 or 2.9**

Back up the existing folder and record any session totals you want to keep. Replace the contents with the new files, keeping `manifest.json` at the same path. Click **Reload** for Verso at `chrome://extensions`. Reloading resets session totals. The shortcut and installation permissions stay the same. Save your work before refreshing an existing tab.

<details>
<summary>Install from source, change the shortcut or upgrade from an earlier version</summary>

- Clone this repository and load [`extension/`](../extension/) directly. No build step is required.
- To change the shortcut, find Verso at `chrome://extensions/shortcuts`.
- If you use 2.5.x, [review the AI connection and billing changes](https://github.com/realruian/verso/releases/tag/v2.6.1) first. Version 2.6.0 removed Google Translate and cross-provider fallback. If you previously used Google captions, turn captions back on manually.

</details>

## Reading and captions

Verso starts with **Bilingual** and **Translate as you scroll** enabled. Translations appear below paragraphs. Menus, buttons and compact cards change in place. Choose **Translation only** in the popup to hide the original. Turning off scroll translation covers the whole page and may increase usage.

Changing languages in the popup while reading a translation starts a new translation immediately. While reading the original, choose another language and click **Translate page** or press the shortcut to start. Select the previous language to show the existing translation again.

Expand **Translation scope and usage** in the popup for a local count of sections and source characters before translating. Once translation starts, you can see how many sections are complete or queued. Even if only some sections finish, you can switch back to the original.

**Video captions** are off by default. Click Verso in the YouTube control bar to turn them on for this and subsequent videos. On other sites, open Verso from the browser toolbar and enable **Chinese captions**. Some players also show a Verso button next to CC, settings or fullscreen.

![Chinese captions above the YouTube player controls](assets/captions.webp)

Still from NASA’s [Down to Earth (07:52)](https://www.youtube.com/watch?v=DIkqs9_FK28&t=472s), with Chinese captions by Verso.

<details>
<summary>Site preferences, embedded players and caption support</summary>

- Outside YouTube, the switch applies to the current page. Choose **Remember captions on this site** and grant access to keep the last setting, including off. An embedded player from another site may need separate access. Automatic translation sends captions to your provider and may incur charges.
- Open **Settings → General → Video captions → Remembered sites** and choose **Forget** to stop automatic loading. You can remove browser permissions separately in the extension manager.
- Captions use Simplified Chinese unless the page target is Traditional Chinese. Verso reads text tracks and recognizable caption layers. Some players require you to turn on CC first. Verso cannot translate text burned into the video or transcribe audio.
- Verso preloads captions at your playback speed. When you pause a video with a native caption track, only active cues can trigger new translations. Seeking gives priority to the new position.

</details>

## Terminology

**Within an article**

When translating into Simplified Chinese in a regular window, Verso can temporarily remember up to 48 names or brands that appear on their own. This feature follows the **Recommended translations** setting, which is on by default. Switching articles, topics or services can clear the names. They can also expire when the background worker goes idle. These names stay out of your personal glossary.

**Across articles**

Open **Settings → Glossary → Custom translations**. Enter one rule per line. Use `KEEP` to leave a term unchanged.

```text
Alice Woods = 爱丽丝
Release Notes = 版本说明
Verso = KEEP
```

After the glossary saves automatically, return to the translated page and click **Translate again** in the popup. The previous translation stays visible while you wait. If you only edited the glossary, sections with unchanged text, context and matching terms can use cached translations. Custom rules apply to all target languages, even with recommendations off.

<details>
<summary>Recommended terms, search and editing across tabs</summary>

- Verso includes [200 recommended translations for Simplified Chinese](../extension/shared/glossary.js). Expand **All terms** to search by original, variant, translation or category. For example, `AI Agent` and `AI Agents` share the suggestion “AI 智能体”. Verso also suggests specialized meanings for terms in filmmaking, image generation and version control.
- Verso matches terms on your device and sends only the entries relevant to a batch. For some stand-alone names that exactly match a personal entry, including case, it can apply `KEEP` or a short Simplified Chinese translation locally. Full sentences still go to your provider.
- Edits to different entries can merge automatically across tabs. If two tabs change the same entry, choose **This draft** or **Other tab**, check the preview and click **Save merged glossary**.

</details>

## Model selection

In **Settings → Services**, set the API URL and key. For a custom URL, enter the model ID in the same dialog. Choose **Test connection** to check the draft before saving it. You can also change presets under **Translation model**.

| Connection | Settings |
| --- | --- |
| Official DeepSeek API | The default URL is `https://api.deepseek.com`. Choose `deepseek-flash` (default) or `deepseek-v4-pro`. [API docs](https://api-docs.deepseek.com/) · [Usage](https://platform.deepseek.com/usage) |
| AIHubMix | With `https://aihubmix.com/v1`, the DeepSeek Flash preset requests `deepseek-v4.1-flash`. This is the connection used for the 3.0 translation examples. |
| Other compatible services | Enter a base URL such as `https://api.example.com/v1`. Verso appends `/chat/completions`. Use HTTPS for remote endpoints. Check that your provider supports the model ID before choosing a GPT or Claude preset. |

Changing the model, URL or key keeps the current page translation visible. Click **Translate again** to apply the change. Captions can resume at the current playback position.

<details>
<summary>Test a connection, check usage or remove a key</summary>

- **Manage connection → Test connection** checks the selected model. In **Advanced → Connection speed**, each test translates the same English sentence with the specified model at your current endpoint. Tests leave your selected model unchanged and exclude page content and personal terms. Both types of test may incur charges.
- In **Services**, expand **View details** for session requests and tokens grouped by purpose or by service. Totals include only valid usage reports. Check your provider’s bill for actual charges.
- In **Manage connection**, clear the API key field and click **Remove key**. Revoke exposed keys with your provider as well.

</details>

## Troubleshooting

| Problem | What to try |
| --- | --- |
| Some sections failed | Use the retry button, such as **Retry 2 sections**, to request just the missing sections. If rate limited, follow the countdown. |
| Insufficient quota | Check your provider balance and usage limit. Once access is restored, retry the missing sections or turn captions back on. |
| Key or model error | Choose **Check services**. Open **Connection diagnostics** to see what failed. Before sharing anything, choose **Preview redacted report** and review the result. |
| No captions | Turn on CC in the player, then check the Verso popup for readable captions. An embedded player may need separate access. |
| A tab stopped responding after an update | Save your work and choose **I’ve saved my work. Reload**. Only the affected tab reloads. |
| Unsupported page | Browser settings, the extension store and the built-in PDF viewer restrict translation. Try the regular web version. |

## Performance and evaluation

### The same words in different contexts

These are actual Simplified Chinese translations from `deepseek-v4.1-flash` on AIHubMix. The text in parentheses explains the meaning in English.

| Source | First context → translation | Second context → translation |
| --- | --- | --- |
| The crane was back. | Wetland → 那只鹤回来了。 (bird) | Construction site → 那台起重机回来了。 (machine) |
| The mouse was gone. | Footprints by a cage → 那只老鼠不见了。 (animal) | Computer desk → 鼠标不见了。 (device) |
| I am good. | More coffee? → 不用了 谢谢 (No thanks) | How are you? → 我挺好的 (I’m well) |

We compared 2.9 and 3.0 on 10 ambiguous web phrases in two contexts each. Both blind AI reviews favored 3.0 on 10 of the 20 items. The first favored 2.9 twice and found 8 ties. The second favored 2.9 once and found 9 ties. Some translations still sounded literal. These results apply only to this sample.

### Glossary edits and long articles

| Browser test | 2.9.0 | 3.0.0 |
| --- | ---: | ---: |
| Paragraphs sent after changing a term found in 7 of 100 paragraphs | 100 | **7** |
| Requests for 23 visible and nearby items | 6 | **5** |
| Median time to the first translated paragraph | 238.4 ms | 237.9 ms |
| Median bytes in instructions and user messages | 6,329 | 7,148 |

We tested a 44-section article 16 times per version with a local mock service set to a 180 ms delay. The first paragraph appeared at about the same time with one fewer request per run. Context increased message bytes by about 13%. Actual charges depend on the model and provider.

[Full 3.0.0 test report in Chinese](ACCEPTANCE-3.0.0.md) · [Public samples](../tests/evaluation/)

<details>
<summary>Offline checks and previous evaluations</summary>

Run these commands from the repository root. Choose a fresh output directory for the second command.

```sh
node tests/evaluation/run.js
node tests/evaluation/review.js --build dist/review
```

The first command checks 600 samples offline. The second generates `译文盲评.html`. Use the template to import two sets of translations. The page randomizes the sides. Rate all 30 pairs to reveal the versions and export your results before reloading. Offline checks make no model calls.

- [2.8.1 setup and recovery](ACCEPTANCE-2.8.1.md) · [2.8.0 caching and initial display](ACCEPTANCE-2.8.0.md)
- [2.7.0 page performance](ACCEPTANCE-2.7.0.md) · [2.6.1 services and captions](ACCEPTANCE-2.6.1.md) · [2.6.0 site audit](AUDIT-2.6.0.md)
- [2.5.0 on 600 samples](../tests/evaluation/2.5.0.md) · [2.4.9 on 300 samples](../tests/evaluation/2.4.9.md)

</details>

## Data and privacy

Your browser sends text directly to your chosen provider. Translate only content you can share with that service. Requests may include the page title, domain, nearby text and matching terms. Page fragments that fail validation can be retried once with the same provider. Verso stores your key locally and sends it to the configured endpoint for translation and connection tests. [Privacy and permissions](PRIVACY.md#english).

<details>
<summary>Disk cache, settings exports and reset</summary>

- Disk caching is off by default. In **Services → Advanced → Keep translations between sessions**, enter one exact public hostname per line, such as `docs.example.com`, and click **Save sites**. Only top-level pages on standard HTTPS qualify. Add subdomains separately. Private windows, embedded pages and captions skip the disk cache.
- Up to 2,000 plain-text translations can be reused for 24 hours. Avoid sites with sensitive content. Changing the list clears disk entries. Save an empty list to turn caching off.
- Exports include preferences, the selected model, the YouTube caption switch and custom terms. They exclude the API URL, key, remembered sites, cache hostnames and translations. Check your terms before sharing and review the caption switch before importing.
- Importing or resetting settings keeps the local API URL and key. Resetting clears custom terms and remembered caption sites and disables disk caching.

</details>

## Development and licensing

[Report a bug](https://github.com/realruian/verso/issues/new/choose) · [Security](../.github/SECURITY.md) · [Tests and packaging](../.github/workflows/ci.yml)

The page demo uses an original travel story, an AI-generated lake scene and prepared translations. The extension UI uses example settings.

[MIT license](../LICENSE) · [Brand guidelines](BRAND.md) · [Icon source](assets/icon.svg) · [Third-party notices](THIRD_PARTY_NOTICES.md)
