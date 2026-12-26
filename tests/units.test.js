const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { provider } = require('./evaluation/run');

const scope = { self: {} };
for (const file of ['shared/inline.js', 'background/validation.js']) {
  vm.runInNewContext(fs.readFileSync(require.resolve('../extension/' + file), 'utf8'), scope);
}
const { preserved } = scope.self.VersoValidation;

test('数值未变也要区分技术单位、大小写和数值对应关系', () => {
  for (const [source, output] of [
    ['Delay: 25 ms.', '延迟 25 秒。'],
    ['Wait 10 seconds.', '等待 10 毫秒。'],
    ['Wait 10 minutes.', '等待十微秒。'],
    ['4 GB of RAM', '4 MB 内存'],
    ['1 megabyte', '1 GB'],
    ['4 GiB', '4 MiB'],
    ['8 Gb/s', '8 GB/s'],
    ['8 Gbps', '8 GBps'],
    ['8 Gbps', '8 Gb'],
    ['32 MB/s', '32 MB'],
    ['The link sends 5 GB every second.', '该链路传输 5 GB。'],
    ['It handles 8 gigabits a second.', '它每秒处理 8 GB。'],
    ['Capacity: 2 TB.', '容量为每秒 2 TB。'],
    ['Clock: 2.4 GHz', '频率 2.4 兆赫兹'],
    ['Record at 24 fps.', '以 24 赫兹录制。'],
    ['24 ms', '每秒 24 帧'],
    ['4–8 GB', '4 至 8 MB'],
    ['Use 48 px at 24 FPS.', '每秒 48 帧时用 24 像素。'],
    ['4 GB, 4 MB and 4 GB', '4 MB、4 GB、4 MB'],
    ['<a i=0>Set to 25</a><a i=1>ms</a>', '<a i=0>设为 25</a><a i=1>秒</a>']
  ]) assert.equal(preserved(source, output, 'zh-CN'), false, source);
  assert.equal(preserved('4 MB', '4 GB', 'fr'), false);
});

test('允许技术单位别名、全角小数、短中文数词、区间省略和重排', () => {
  for (const [source, output] of [
    ['Delay: 25 ms.', '延迟二十五毫秒。'],
    ['A 2.5 millisecond delay', '延迟 ２，５ 毫秒'],
    ['25ms — 300ms', '25 到 300 毫秒'],
    ['25–300 ms', '25 毫秒到 300 毫秒'],
    ['4 GB and 4 MB', '4 MB、4 GB'],
    ['4 Gbps and 4 GBps', '4 GB/s 和 4 Gb/s'],
    ['8 Gbps', '8 Gb/s'],
    ['8 Gbps', '每秒 8 Gb'],
    ['Download 8 megabytes per second.', '每秒下载 8 MB。'],
    ['The link sends 5 GB every second.', '该链路每秒传输 5 GB。'],
    ['It handles 8 gigabits a second.', '它每一秒钟处理 8 Gb。'],
    ['Transfer 1 MB each second.', '每一秒传输 1 MB。'],
    ['Every second, 4 GB are transferred.', '每秒传输 4 GB。'],
    ['Speed: 64 KiB/s.', '速度为 64 KiB/秒。'],
    ['2 GB of RAM, 10 MB/s', '每秒 10 MB，内存 2 GB'],
    ['12 GBP', '12 英镑'],
    ['Use 48 px at 24 fps.', '每秒 24 帧时用 48 像素。'],
    ['24 frames per second', '24 幀/秒'],
    ['2.4 GHz', '2.4 吉赫兹'],
    ['After June 1, 2026 wait 10 seconds.', '在 2026 年 6 月 1 日后等待十秒。'],
    ['<a i=0 class="notranslate">--delay 15ms</a><a i=1> waits 15 ms.</a>',
      '<a i=1>等待 15 毫秒。</a><a i=0 class="notranslate">--delay 15ms</a>']
  ]) assert.equal(preserved(source, output, 'zh-CN'), true, source);
});

test('未知语言、重复数字、缩写和型号不作为单位冲突的证据', () => {
  for (const [source, output, target] of [
    ['Wait 25 ms.', '25ミリ秒待って。', 'ja'],
    ['25 seconds', '25 Sekunden', 'de'],
    ['25 ms', '25 millisecondes', 'fr'],
    ['4 GB', '4 Go', 'fr'],
    ['Choose 4 GB and 4 MB', 'Choisir 4 Go et 4 Mo', 'fr'],
    ['Air 2S: 2 ms', '2 毫秒，Air 2S', 'zh-CN'],
    ['25 msDelay', '25 秒延迟变量', 'zh-CN'],
    ['2 months', '2 个月', 'zh-CN'],
    ['See https://example.invalid/25ms', '参见 https://example.invalid/25ms', 'zh-CN']
  ]) assert.equal(preserved(source, output, target), true, source);
});

test('单位错译只走已有的单次网页补译，字幕不补发', async () => {
  const batches = [];
  const engine = provider({ aiBase: 'https://example.invalid', aiKey: 'test', aiModel: 'fixture' },
    async (_, init) => {
      const texts = JSON.parse(JSON.parse(init.body).messages[1].content);
      batches.push(texts);
      const values = texts.map(t => t === 'Buffer: 4 GB.' ? '缓冲区 4 GB。' :
        batches.length === 2 ? '延迟 25 毫秒。' : '延迟 25 秒。');
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(values) } }] }) };
    });
  const input = ['Delay: 25 ms.', 'Buffer: 4 GB.'];
  const page = await engine.translate(input, 'zh-CN');
  assert.deepEqual([...page.translations], ['延迟 25 毫秒。', '缓冲区 4 GB。']);
  const cue = await engine.translate(input, 'zh-CN', {}, { kind: 'subtitle' });
  assert.deepEqual([...cue.translations], ['', '缓冲区 4 GB。']);
  assert.deepEqual(batches, [input, [input[0]], input]);
});
