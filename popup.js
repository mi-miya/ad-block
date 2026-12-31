const DEFAULTS = { enabled: true, disabledSites: [] };
const $ = (id) => document.getElementById(id);
const isUnder = (host, site) => host === site || host.endsWith(`.${site}`);

let tab;
let host = null;

async function render() {
  const { enabled, disabledSites } = await chrome.storage.local.get(DEFAULTS);
  const siteOn = host !== null && !disabledSites.some((site) => isUnder(host, site));
  $('all').checked = enabled;
  $('all').disabled = false;
  $('site').checked = enabled && siteOn;
  $('site').disabled = !enabled || host === null;
  $('siteName').textContent = host ?? 'このページ';
  $('siteState').textContent =
    host === null ? 'このページでは使えません'
    : !enabled ? 'すべてのサイトで停止中'
    : siteOn ? '広告をブロック中' : 'このサイトでは停止中';
}

async function save(changes) {
  $('error').hidden = true;
  $('all').disabled = $('site').disabled = true;
  await chrome.storage.local.set(changes);
  const result = await chrome.runtime.sendMessage({ type: 'apply' });
  if (result.ok) {
    if (host !== null) await chrome.tabs.reload(tab.id);
  } else {
    $('error').textContent = `設定を反映できませんでした: ${result.error}`;
    $('error').hidden = false;
  }
  await render();
}

$('all').addEventListener('change', () => save({ enabled: $('all').checked }));
$('site').addEventListener('change', async () => {
  const { disabledSites } = await chrome.storage.local.get(DEFAULTS);
  const others = disabledSites.filter((site) => !isUnder(host, site));
  await save({ disabledSites: $('site').checked ? others : [...others, host] });
});

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (/^https?:/.test(tab?.url ?? '')) host = new URL(tab.url).hostname.replace(/^www\./, '');
  await render();
  const info = await (await fetch(chrome.runtime.getURL('rules/info.json'))).json();
  const days = (Date.now() - new Date(info.builtAt)) / 86400000;
  $('info').textContent = `フィルター更新日: ${new Date(info.builtAt).toLocaleDateString('ja-JP')}${days > 45 ? '（自動更新が止まっているようです）' : ''}`;
})();
