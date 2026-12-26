const scheme = matchMedia('(prefers-color-scheme: dark)');
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return;
  if (message?.type === 'VERSO_READ_SCHEME') reply(scheme.matches);
});
scheme.addEventListener('change', () => {
  chrome.runtime.sendMessage({ type: 'VERSO_SCHEME_CHANGED' }).catch(() => console.warn('Verso 配色通知失败'));
});
