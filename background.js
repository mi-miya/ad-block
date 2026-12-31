// 設定（chrome.storage.local）を正とし、通信ルールと非表示用 CSS に反映する。
const DEFAULTS = { enabled: true, disabledSites: [] };
const ALLOW_SITES_RULE_ID = 1;
const ALLOW_SITES_PRIORITY = 1000; // rules/network.json のどのルールよりも強くする

const getSettings = () => chrome.storage.local.get(DEFAULTS);

let cosmeticPromise;
function loadCosmetic() {
  cosmeticPromise ??= fetch(chrome.runtime.getURL('rules/cosmetic.json'))
    .then((res) => res.json())
    .catch((error) => {
      cosmeticPromise = undefined;
      throw error;
    });
  return cosmeticPromise;
}

const isIp = (host) => /^[\d.]+$/.test(host) || host.startsWith('[');
const toMatchPattern = (host) => (isIp(host) ? `*://${host}/*` : `*://*.${host}/*`);
const isUnder = (host, site) => host === site || (!isIp(host) && host.endsWith(`.${site}`));

async function apply() {
  const { enabled, disabledSites } = await getSettings();
  const { genericOff, hideOff } = await loadCosmetic();

  await chrome.declarativeNetRequest.updateEnabledRulesets(
    enabled ? { enableRulesetIds: ['ads'] } : { disableRulesetIds: ['ads'] },
  );
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [ALLOW_SITES_RULE_ID],
    addRules: disabledSites.length
      ? [{
          id: ALLOW_SITES_RULE_ID,
          priority: ALLOW_SITES_PRIORITY,
          action: { type: 'allowAllRequests' },
          condition: { requestDomains: disabledSites, resourceTypes: ['main_frame'] },
        }]
      : [],
  });
  await chrome.declarativeNetRequest.setExtensionActionOptions({ displayActionCountAsBadgeText: enabled });

  await chrome.scripting.unregisterContentScripts();
  if (!enabled) return;
  const matches = ['http://*/*', 'https://*/*'];
  const siteOff = disabledSites.map(toMatchPattern);
  const listOff = [...genericOff, ...hideOff].map(toMatchPattern);
  await chrome.scripting.registerContentScripts([
    {
      id: 'generic',
      matches,
      excludeMatches: [...new Set([...siteOff, ...listOff])],
      css: ['rules/generic.css'],
      runAt: 'document_start',
    },
    {
      id: 'specific',
      matches,
      ...(siteOff.length && { excludeMatches: siteOff }),
      js: ['content.js'],
      runAt: 'document_start',
    },
  ]);
}

// 反映が重なると登録がぶつかるので、1つずつ順に行う
let queue = Promise.resolve();
function applyInOrder() {
  const run = queue.then(apply);
  queue = run.catch((error) => console.error('設定の反映に失敗しました', error));
  return run;
}

// www.example.co.jp → 自身と親ドメイン、および「example.*」の形
function lookupKeys(host) {
  const labels = host.split('.');
  const keys = labels.map((_, i) => labels.slice(i).join('.'));
  for (let i = 0; i < labels.length; i++)
    for (const tail of [1, 2])
      if (labels.length - tail > i) keys.push(`${labels.slice(i, -tail).join('.')}.*`);
  return keys;
}

async function cssFor(host) {
  const { enabled, disabledSites } = await getSettings();
  if (!enabled || disabledSites.some((site) => isUnder(host, site))) return '';
  const data = await loadCosmetic();
  const keys = lookupKeys(host);
  if (keys.some((key) => data.hideOff.includes(key))) return '';

  const collect = (map) => keys.flatMap((key) => (Object.hasOwn(map, key) ? map[key] : []));
  const selectors = new Set(collect(data.hide));
  if (!keys.some((key) => data.genericOff.includes(key)))
    for (const [selector, notOn] of data.conditional)
      if (!notOn.some((site) => keys.includes(site))) selectors.add(selector);
  for (const selector of collect(data.except)) selectors.delete(selector);

  // 1つの書き方が無効でも他に影響しないよう、セレクターごとに分ける
  return [...[...selectors].map((s) => `${s}{display:none!important}`), ...collect(data.css)].join('\n');
}

// ---- フィルターの更新 ----
// tools/build.mjs が rules/ を作り直したら、拡張機能ごと読み込み直して反映する
const CHECK_ALARM = 'check-filters';

async function readBuiltAt() {
  const res = await fetch(chrome.runtime.getURL('rules/info.json'), { cache: 'no-store' });
  return (await res.json()).builtAt;
}

async function reloadIfUpdated() {
  const { loadedBuiltAt } = await chrome.storage.local.get('loadedBuiltAt');
  const builtAt = await readBuiltAt();
  if (builtAt === loadedBuiltAt) return;
  // 先に記録し、読み込み直しがくり返されないようにする
  await chrome.storage.local.set({ loadedBuiltAt: builtAt });
  chrome.runtime.reload();
}

async function start() {
  await chrome.storage.local.set({ loadedBuiltAt: await readBuiltAt() });
  await chrome.alarms.create(CHECK_ALARM, { delayInMinutes: 1, periodInMinutes: 60 });
  await applyInOrder();
}

chrome.runtime.onInstalled.addListener(() => void start());
chrome.runtime.onStartup.addListener(() => void applyInOrder());
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CHECK_ALARM) reloadIfUpdated().catch((error) => console.error('フィルターの確認に失敗しました', error));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'page' && sender.tab && sender.url) {
    const target = sender.documentId
      ? { tabId: sender.tab.id, documentIds: [sender.documentId] }
      : { tabId: sender.tab.id, frameIds: [sender.frameId] };
    cssFor(new URL(sender.url).hostname)
      .then((css) => css && chrome.scripting.insertCSS({ target, css, origin: 'USER' }))
      .catch((error) => {
        // 読み込み中に別のページへ移ったときは、入れる先が無くなるだけなので無視する
        if (!/No (tab|frame|document)|was removed/i.test(error.message)) console.error(error);
      });
    return false;
  }
  if (message.type === 'apply' && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    applyInOrder().then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({ ok: false, error: error.message }),
    );
    return true;
  }
  return false;
});
