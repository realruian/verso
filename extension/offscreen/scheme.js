const scheme = matchMedia('(prefers-color-scheme: dark)');
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === 'VERSO_READ_SCHEME') reply(scheme.matches);
});
scheme.addEventListener('change', () => {
  chrome.runtime.sendMessage({ type: 'VERSO_SCHEME_CHANGED' }).catch(() => {});
});
