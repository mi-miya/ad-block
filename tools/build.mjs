// フィルターリストを取得し、Chrome の declarativeNetRequest ルールと非表示用 CSS に変換する。
// 使い方: node tools/build.mjs [取得済みリストのフォルダ]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LISTS = [
  { file: 'easylist.txt', url: 'https://easylist.to/easylist/easylist.txt' },
  { file: 'japanese.txt', url: 'https://filters.adtidy.org/extension/chromium/filters/7.txt' },
];
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'rules');
const MAX_RULES = 30000; // Chrome が拡張機能ごとに保証する静的ルールの数
const MAX_REGEX = 1000;

const PRIORITY = { block: 1, allow: 2, important: 3, allowPage: 4 };
const TYPES = {
  script: 'script', image: 'image', stylesheet: 'stylesheet', css: 'stylesheet',
  subdocument: 'sub_frame', frame: 'sub_frame', xmlhttprequest: 'xmlhttprequest', xhr: 'xmlhttprequest',
  media: 'media', font: 'font', object: 'object', ping: 'ping', websocket: 'websocket', other: 'other',
};

const skipped = {};
const skip = (reason) => { skipped[reason] = (skipped[reason] ?? 0) + 1; };

function toHost(text) {
  if (!/^[^\s/:*?#[\]]+$/.test(text)) return null;
  try { return new URL(`http://${text}`).hostname; } catch { return null; }
}

// ---- 通信のルール ----
const grouped = new Map(); // 条件が同じ「ドメイン丸ごと」のルールを1つにまとめる
const rules = [];
let regexCount = 0;
const genericOff = new Set(); // 共通の非表示を使わないサイト
const hideOff = new Set(); // 非表示を一切使わないサイト

function splitOptions(line) {
  const m = line.match(/^(.*?)\$(~?[a-z0-9_-]+(?:=[^,]*)?(?:,~?[a-z0-9_-]+(?:=[^,]*)?)*)$/i);
  return m ? [m[1], m[2].split(',')] : [line, []];
}

function parseNetwork(line) {
  const allow = line.startsWith('@@');
  const [pattern, options] = splitOptions(allow ? line.slice(2) : line);
  const condition = {};
  const include = new Set();
  const exclude = new Set();
  let important = false;
  let page = false;
  let popup = false;
  const hideFlags = [];

  for (const option of options) {
    const eq = option.indexOf('=');
    const negated = option.startsWith('~');
    const name = option.slice(negated ? 1 : 0, eq < 0 ? undefined : eq).toLowerCase();
    const value = eq < 0 ? '' : option.slice(eq + 1);
    if (TYPES[name]) (negated ? exclude : include).add(TYPES[name]);
    else if (['third-party', '3p'].includes(name)) condition.domainType = negated ? 'firstParty' : 'thirdParty';
    else if (['first-party', '1p'].includes(name)) condition.domainType = negated ? 'thirdParty' : 'firstParty';
    else if (name === 'domain' || name === 'from') {
      const yes = [];
      const no = [];
      let dropped = false;
      for (const part of value.split('|')) {
        const not = part.startsWith('~');
        const host = toHost(not ? part.slice(1) : part);
        if (host) (not ? no : yes).push(host);
        else if (not && !allow) return skip('ドメイン指定が非対応');
        else dropped = true;
      }
      if (dropped && !yes.length) return skip('ドメイン指定が非対応');
      if (yes.length) condition.initiatorDomains = yes;
      if (no.length) condition.excludedInitiatorDomains = no;
    } else if (name === 'denyallow') {
      const hosts = value.split('|').map(toHost);
      if (hosts.includes(null)) return skip('denyallow が非対応');
      condition.excludedRequestDomains = hosts;
    } else if (name === 'match-case') condition.isUrlFilterCaseSensitive = true;
    else if (name === 'important') important = true;
    else if (name === 'popup') popup = true;
    else if (name === 'document' || name === 'doc') page = !negated;
    else if (name === 'all') { /* ページ自体を開くことは止めない */ }
    else if (allow && ['generichide', 'ghide', 'elemhide', 'ehide'].includes(name)) hideFlags.push(name);
    else return skip(`オプション ${name}`);
  }

  if (hideFlags.length || (allow && page)) {
    const own = pattern.match(/^\|\|([^\^/*|]+)/);
    const hosts = condition.initiatorDomains ?? (own && toHost(own[1]) ? [toHost(own[1])] : []);
    const generic = hideFlags.length && hideFlags.every((f) => ['generichide', 'ghide'].includes(f)) && !page;
    // パス付きの例外は広く取りすぎないよう、共通の非表示だけを止める
    const wholeSite = condition.initiatorDomains || /^\|\|[^/]+$/.test(pattern);
    for (const host of hosts) (generic || !wholeSite ? genericOff : hideOff).add(host);
    if (!page) return;
  }

  if (popup && !include.size && !page) return skip('ポップアップ専用');
  if (page && !allow && !include.size) return skip('ページ全体のブロック');

  let host = null;
  if (/^\/.+\/$/.test(pattern)) {
    const regex = pattern.slice(1, -1);
    if (/\(\?[=!<]|\\[1-9]/.test(regex) || /[^\x20-\x7e]/.test(regex)) return skip('正規表現が非対応');
    // Chrome のメモリ上限を超えて読み込めない書き方（長いくり返し・先頭からの .*）
    if (/\{([3-9]\d|\d{3,}),/.test(regex) || regex.startsWith('^https?:\\/\\/.*')) return skip('正規表現が重すぎる');
    if (++regexCount > MAX_REGEX) return skip('正規表現の上限');
    condition.regexFilter = regex;
  } else {
    const whole = pattern.match(/^\|\|([^\^/*|:?]+)\^$/);
    host = whole && whole[1].includes('.') && !whole[1].endsWith('.') ? toHost(whole[1]) : null;
    if (!host) {
      const filter = pattern.replace(/^\*+(?=[^|])/, '').replace(/\*+$/, '');
      if (/[^\x21-\x7e]/.test(filter) || filter.startsWith('||*')) return skip('パターンが非対応');
      if (filter) condition.urlFilter = filter;
      else if (!condition.initiatorDomains) return skip('対象が広すぎる');
    }
  }

  let action = allow ? 'allow' : 'block';
  let priority = allow ? PRIORITY.allow : important ? PRIORITY.important : PRIORITY.block;
  if (allow && page) {
    action = 'allowAllRequests';
    priority = PRIORITY.allowPage;
    condition.resourceTypes = ['main_frame', 'sub_frame'];
  } else if (include.size) {
    condition.resourceTypes = [...include].sort();
  } else if (exclude.size) {
    // 除外を書くと main_frame が対象に入ってしまうので、必ず外す
    condition.excludedResourceTypes = [...exclude, 'main_frame'].sort();
  }

  if (host) {
    const key = JSON.stringify([action, priority, condition]);
    if (!grouped.has(key)) grouped.set(key, { action, priority, condition, hosts: new Set() });
    grouped.get(key).hosts.add(host);
  } else rules.push({ priority, action: { type: action }, condition });
}

// ---- 非表示のルール ----
const generic = new Map(); // selector -> 使わないドメイン
const genericRemoved = new Set();
const hide = Object.create(null); // ドメイン -> selector の一覧
const except = Object.create(null);
const css = Object.create(null);
const push = (map, key, value) => {
  map[key] ??= [];
  if (!map[key].includes(value)) map[key].push(value);
};

function parseCosmetic(line, m) {
  const [, domainText, marker] = m;
  let body = line.slice(m[0].length).trim();
  if (domainText.startsWith('[')) return skip('非表示: 条件付き');
  if (!['##', '#@#', '#?#', '#@?#', '#$#'].includes(marker)) return skip('非表示: スクリプトなど');
  const domains = domainText ? domainText.split(',').map((d) => d.trim().toLowerCase()) : [];
  const hosts = [];
  const not = [];
  for (const d of domains) {
    const raw = d.replace(/^~/, '');
    const name = raw.endsWith('.*') ? raw : toHost(raw);
    if (!name) {
      skip('非表示: ドメイン指定が非対応');
      if (d.startsWith('~')) return;
      continue;
    }
    (d.startsWith('~') ? not : hosts).push(name);
  }
  if (domains.length && !hosts.length && !not.length) return;

  if (marker === '#$#') {
    if (!hosts.length || !/^[^{}]+\{[^{}]+\}$/.test(body) || /url\(|@|remove\s*:|\\|:contains|:matches/i.test(body))
      return skip('非表示: スクリプトなど');
    for (const h of hosts) push(css, h, body);
    return;
  }
  body = body.replaceAll(':-abp-has(', ':has(');
  if (/[{}]|\/\*|:-abp-|:(contains|has-text|matches-|upward|xpath|nth-ancestor|remove|if|if-not|properties|min-text-length|others|watch-attr|style)\b|^\+js|^\^|\[-ext-/.test(body))
    return skip('非表示: 拡張構文');

  if (marker.includes('@')) {
    if (!hosts.length) {
      genericRemoved.add(body);
      return;
    }
    for (const h of hosts) push(except, h, body);
  } else if (hosts.length) {
    for (const h of hosts) push(hide, h, body);
    for (const h of not) push(except, h, body);
  } else {
    if (!generic.has(body)) generic.set(body, new Set());
    for (const h of not) generic.get(body).add(h);
  }
}

// ---- 実行 ----
const localDir = process.argv[2];
const sources = [];
for (const { file, url } of LISTS) {
  let text;
  if (localDir) text = await readFile(path.join(localDir, file), 'utf8');
  else {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    text = await res.text();
  }
  const lines = text.split(/\r?\n/);
  if (lines.length < 1000) throw new Error(`${file} の中身が短すぎます。取得に失敗した可能性があります`);
  sources.push({ url, version: text.match(/^! Version: (.+)$/m)?.[1]?.trim() ?? '不明' });
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('!') || /^\[Adblock/i.test(line)) continue;
    const m = line.match(/^([^#]*?)(#@?\$?%?\??#)(?=\S)/);
    if (m && !/^(\|\||@@|\/)/.test(line)) parseCosmetic(line, m);
    else if (/^[^/|@]*\$@?\$/.test(line)) skip('HTML の書き換え');
    else parseNetwork(line);
  }
}

for (const { action, priority, condition, hosts } of grouped.values())
  rules.push({ priority, action: { type: action }, condition: { ...condition, requestDomains: [...hosts].sort() } });
const output = rules.map((rule, i) => ({ id: i + 1, ...rule }));
if (output.length > MAX_RULES) throw new Error(`ルールが ${output.length} 件あり、上限 ${MAX_RULES} を超えています`);

// サイトごとの例外がある共通セレクターは、固定の CSS から外して実行時に判断する
const exceptedSomewhere = new Set(Object.values(except).flat());
const always = [];
const conditional = [];
for (const [selector, not] of generic) {
  if (genericRemoved.has(selector)) continue;
  if (not.size || exceptedSomewhere.has(selector)) conditional.push([selector, [...not]]);
  else always.push(selector);
}

await mkdir(OUT, { recursive: true });
await writeFile(path.join(OUT, 'network.json'), JSON.stringify(output));
await writeFile(path.join(OUT, 'generic.css'), always.map((s) => `${s}{display:none!important}`).join('\n') + '\n');
await writeFile(path.join(OUT, 'cosmetic.json'), JSON.stringify({
  hide, except, css, conditional, genericOff: [...genericOff], hideOff: [...hideOff],
}));
await writeFile(path.join(OUT, 'info.json'), JSON.stringify({ builtAt: new Date().toISOString(), sources }, null, 2));

console.log({
  通信ルール: output.length,
  まとめたドメイン: [...grouped.values()].reduce((n, g) => n + g.hosts.size, 0),
  正規表現: regexCount,
  共通の非表示: always.length,
  条件付きの非表示: conditional.length,
  サイト別の非表示: Object.values(hide).flat().length,
});
console.log('変換しなかったもの:', skipped);
