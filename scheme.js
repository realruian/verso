const scheme = matchMedia('(prefers-color-scheme: dark)');
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === 'OT_READ_SCHEME') reply(scheme.matches);
});
scheme.addEventListener('change', () => {
  chrome.runtime.sendMessage({ type: 'OT_SCHEME_CHANGED' }).catch(() => {});
});
