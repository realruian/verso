# 参与 Verso · Contributing

## 目录结构 · Repository layout

| 路径 · Path | 内容 · Contents |
| --- | --- |
| [`extension/`](../extension/) | Chrome 扩展和清单 · Unpacked extension and manifest |
| `extension/background/` | 后台服务、翻译请求和工具栏 · Service worker, providers and toolbar |
| `extension/content/` | 网页和字幕翻译 · Page and caption translation |
| `extension/popup/` · `extension/options/` | 弹窗和设置页 · Popup and settings |
| `extension/offscreen/` | 系统明暗外观检测 · System appearance detection |
| `extension/shared/` | 通用脚本与样式 · Shared scripts and styles |
| `extension/icons/` · `extension/vendor/` | 品牌图标与第三方资源 · Icons and third-party assets |
| [`docs/`](../docs/) | 产品文档、许可声明与演示 · Documentation, notices and demos |
| [`scripts/`](../scripts/) · [`tests/`](../tests/) | 开源检查、打包和测试 · Checks, packaging and tests |

## 本地开发

在 Chrome 116 或更新版本的扩展管理页开启开发者模式，选择「加载已解压的扩展程序」，选择仓库中的 [`extension/`](../extension/) 文件夹。修改后重新加载扩展并刷新测试页。开发不依赖第三方构建工具。

自动检查使用 Node.js 22 及以上版本和 Python 3.9 及以上版本。请在仓库根目录运行以下命令。

```sh
python3 scripts/check.py
node --test tests/*.test.js
python3 scripts/package.py
```

- `scripts/check.py` 检查常见密钥格式、敏感文件名和符号链接。提交前仍需检查暂存的差异、截图和测试数据。
- 在浏览器打开 `tests/page.html?suite`（在地址栏追加 `?suite`），自动运行所有场景并汇总到 `window.suiteReport`。单独测试可打开 `tests/page.html`，或加上 `?latency`、`?bench`、`?lazy`、`?sidebar`、`?fling`、`?late`、`?recycle`、`?empty`、`?fields`、`?dynamic`、`?repeated`、`?areas`、`?topics`、`?interrupt`、`?churn`、`?retry`、`?opening`、`?crowded`、`?addresses`、`?summary`、`?slowScroll`、`?diskCache`、`?childErrors`、`?removedErrors`、`?mirroredHeadings`、`?reading`、`?viewport`、`?services`、`?toast`、`?speed`、`?position` 和 `?memory`。页面输出断言，控制台中的 `window.report` 给出明细。这些测试用模拟服务，不需要 API Key。
- 运行 `node tests/evaluation/run.js` 离线检查 [600 条翻译样本](../tests/evaluation/README.md)。实际模型评测需显式启用，可能产生费用。
- 在仓库根目录运行 `python3 -m http.server 8000 --bind 127.0.0.1`，打开 `http://127.0.0.1:8000/tests/layout.html`，分别在浅色和深色模式下检查中英文弹窗与设置页的控件位置。
- `scripts/package.py` 按文件清单生成 `dist/Verso-x.y.z.zip` 和 SHA-256 校验文件。新增运行资源时须更新清单。安装包内的 `manifest.json` 放在顶层。

## 提交改动

问题反馈请注明浏览器、系统和扩展版本，附最短复现步骤、期望结果和实际结果。优先提供公开页面或最小示例。敏感问题请先读[安全反馈](SECURITY.md)。

一个 PR 尽量只解决一个问题。修复缺陷请补充回归测试。涉及页面读取、网络请求或权限变动时，请同步更新[隐私说明](../docs/PRIVACY.md)。图标和字体等第三方资产请注明来源和许可。

## 发布

维护者先在 `extension/manifest.json` 更新版本，从干净的检出目录运行 `python3 scripts/package.py --tag vX.Y.Z`，再解压安装包进行试装。标签须与清单版本一致。分支推送和 PR 只运行检查。推送版本标签后，[工作流](workflows/ci.yml) 在检查通过时创建 GitHub Release 并附上安装包及校验文件。

---

## Local development

Load the [`extension/`](../extension/) folder as an unpacked extension in Chrome 116 or later. Reload the extension and refresh the test tab after editing. There is no frontend build step.

Use Node.js 22+ and Python 3.9+ to run the three commands above. Append `?suite` to the URL of `tests/page.html` to run all browser scenarios. See `window.suiteReport` for results. Use a single query suffix listed above to run just one scenario. Inspect the on-page assertions and `window.report`. These tests use simulated providers and require no credentials.

Run `node tests/evaluation/run.js` to validate the [600-sample translation corpus](../tests/evaluation/README.md) offline. Live evaluations are opt-in and may incur charges.

For layout tests, run `python3 -m http.server 8000 --bind 127.0.0.1` at the repository root. Open `http://127.0.0.1:8000/tests/layout.html` in both light and dark modes to check control positions in Chinese and English.

The packaging script uses an explicit list of runtime files. Update it when adding assets. The output ZIP and SHA-256 file appear in `dist/`. Review staged diffs, screenshots and fixtures manually, even after automated checks pass.

## Proposals and releases

Include browser, OS and extension versions, minimal reproduction steps, expected behavior and observed results. Use a public example. Follow the [security guidance](SECURITY.md) for sensitive reports.

Keep changes focused and add regression tests for fixes. Update the [privacy notice](../docs/PRIVACY.md) when changing permissions, page access or network behavior. Include the source and license for third-party assets.

Maintainers should update `extension/manifest.json`, build with `python3 scripts/package.py --tag vX.Y.Z` from a clean checkout and try the unpacked ZIP. Branch pushes and pull requests run checks. A matching version tag triggers the [release workflow](workflows/ci.yml) to publish the checked installer and checksum after tests pass.
