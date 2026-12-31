// このサイト向けの非表示 CSS を、バックグラウンドに入れてもらう
chrome.runtime.sendMessage({ type: 'page' }).catch(() => {});
