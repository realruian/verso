# Verso 翻译回归评测

固定 600 条原创样本，目标语言为简体中文。每次更换模型或调整提示词时，可比较同一批原文的译文、术语、耗时和用量。评测工具仅在开发环境运行，不随扩展分发。

| 样本 | 数量 | 检查重点 |
| --- | ---: | --- |
| [AI 与技术文档](tech.tsv) | 100 | 缩写、技术词组、单复数 |
| [新闻与长文节选](news.tsv) | 100 | 否定、推测、时间与数字 |
| [社交内容](social.tsv) | 100 | 习语、语气、账号与话题 |
| [YouTube 对话](youtube.tsv) | 100 | 上下文、说话人切换、口语和声音标记 |
| [界面文案](ui.tsv) | 100 | 短标签、操作含义与占位符 |
| [多语言与混排](mixed.tsv) | 100 | 日韩及其他语种、链接、代码和行内标记 |

每行按制表符分隔原文、参考译文及可选的检查项。多个检查项用半角分号分隔。`# ` 开头的标题为一组输入提供场景信息。共 62 组，每组 5 或 10 条。咖啡店对话中，面对续杯和问候时的两句 “I am good.” 使用不同参考译文。

[2.5.0 评测](2.5.0.md)覆盖全部 600 条样本，区分完整对照与定向复测，并列出网页首屏计时和兼容性验证的范围。

[2.4.9 提示词评测](2.4.9.md)使用各类的前 50 条样本，记录了 DeepSeek V4.1 Flash 的完整对照、定向复测和已知局限。

## 离线检查

在仓库根目录使用 Node.js 22 或更高版本运行。

```sh
node tests/evaluation/run.js
node tests/evaluation/run.js --profile
node --test tests/evaluation.test.js
```

默认模式通过扩展的[翻译服务代码](../../extension/background/providers.js)生成请求，使用本地参考译文模拟响应，检查解析、顺序与样本完整性。此模式不读取服务密钥，不联网，不生成模型成绩。

`--profile` 按整体及各类别输出模拟请求数、系统消息字节数（`instructionBytes`）和原文 JSON 数组字节数（`sourceBytes`）。统计范围为两条消息正文的 UTF-8 编码，排除传输头和外层请求结构。离线回放无法测量实际 Token 或费用。

## 运行实际模型

仅在明确允许将上述样本发给服务商并承担调用费用时使用。通过安全的环境变量设置 `VERSO_API_BASE`（兼容 Chat Completions 的 HTTPS 基础地址）、`VERSO_API_KEY` 和 `VERSO_MODEL`。不要将密钥写入仓库。此工具不读取浏览器配置。

```sh
mkdir -p dist
node tests/evaluation/run.js --live --max-requests 70 > dist/before.json
# 仅更改待评估的一项，例如模型 ID 或提示词
node tests/evaluation/run.js --live --max-requests 70 > dist/after.json
node tests/evaluation/run.js --compare dist/before.json dist/after.json > dist/comparison.json
```

依次处理各组，启用推荐译法，关闭自定义译法、会话缓存和 Google 补译。YouTube 组走字幕提示词，其余组走网页提示词。仅发送原文、标题、模型参数、翻译指令和命中的词条。参考译文和检查项留在本机。分批和重试均计入请求数。`--max-requests N` 为单次运行设置正整数上限，示例中两轮合计最多 140 次。省略时不设上限。认证失败或需要超出上限继续请求时，程序会中止，无法生成完整报告。

## 结果解读

- `overall` 汇总全部样本，`byCategory` 按类别统计，`batches` 保留每组译文及失败信息。对比报告的 `review` 列出译文发生变化的样本。两次报告必须使用相同的原文、参考译文、检查项和分组。
- `missing` 统计无有效译文的样本，包含服务错误及扩展拦截的无效返回。`echo` 统计仍与原文相同、但参考译文不同的结果。两者都不能识别所有句内漏译。
- `missedChecks / checks` 统计未命中的指定字符串及检查总数。`consistent / repeated` 统计每次都命中的重复检查项及重复项总数。除术语外，检查项也可包含数字、标记和占位符。
- `bigramF1` 是译文与参考译文按相邻字符对计算的平均 F1，忽略标记、空白和标点。合理的同义改写也可能降低分数。请人工复核语义、数字、语气和字幕可读性。
- `p50ms` 与 `p95ms` 以整组为单位，含调度、请求、重试与解析时间，未计入浏览器渲染。建议在相似网络条件下重复测量。
- `tokens`、`inputTokens`、`outputTokens` 和 `cachedInputTokens` 分别汇总服务商报告的总量、输入、输出和已缓存输入。缓存命中包含在输入中。任一请求缺少某个字段时，该字段的分组与整体合计为 `null`，其他字段独立统计。
