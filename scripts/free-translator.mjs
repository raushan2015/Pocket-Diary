/**
 * free-translator.mjs — 100% free, keyless translation cascade for Pocket Diary.
 *
 * Adapted from ims-dev/frontend/scripts/free-translator.js (ESM, zero deps).
 * Routes anonymously (no account, no API key) across:
 *   1. Google Translate public GTX endpoint (unofficial, undocumented)
 *   2. Bing Translator anonymous web session (unofficial, undocumented)
 *   3. MyMemory public REST endpoint (per-item fallback; optional MYMEMORY_EMAIL
 *      raises the free daily quota)
 *
 * IMPORTANT — Unofficial endpoints & human review:
 *   - The Google GTX and Bing web endpoints used here are unofficial and
 *     unsupported. They may rate-limit, return captchas/HTML, change schema,
 *     or stop working without notice, and may be subject to provider ToS.
 *     Use this script only as a developer convenience tool — never in runtime
 *     production paths or as a required CI gate.
 *   - Machine-translated UI copy (especially Japanese, where politeness level,
 *     domain nouns, and concise button labels matter) MUST be reviewed and
 *     edited by a human before release.
 *
 * Protects both `{placeholder}` / `{{placeholder}}` tokens AND inline HTML tags
 * (for data-i18n-html strings like `<span class="hero-highlight">…</span>`) via
 * `__PH0__` / `__TAG0__` masks before sending, and restores them afterward —
 * including when a translator localises numerals (Arabic/Devanagari/etc.).
 * Any result whose placeholders or HTML tags differ from the source is rejected.
 */

const PLACEHOLDER_RE = /\{\{[A-Za-z][A-Za-z0-9_]*\}\}|\{[A-Za-z][A-Za-z0-9_]*\}/g;
const HTML_TAG_RE = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*)?\/?>/g;
const DIGIT_CLASS = '0-9\\u0966-\\u096F\\u0660-\\u0669\\u06F0-\\u06F9\\u1040-\\u1049\\u0DE6-\\u0DEF\\uFF10-\\uFF19';
const PH_RESTORE_RE = new RegExp(`__\\s*PH\\s*([${DIGIT_CLASS}]+)\\s*__`, 'gi');
const TAG_RESTORE_RE = new RegExp(`__\\s*TAG\\s*([${DIGIT_CLASS}]+)\\s*__`, 'gi');
const NL_RESTORE_RE = /\s*__NL__\s*/gi;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let gtxCooldownUntil = 0;
let bingSession = null;

function toAsciiDigits(str) {
  return String(str)
    .replace(/[\u0966-\u096F]/g, (c) => String(c.charCodeAt(0) - 0x0966))
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[\u1040-\u1049]/g, (c) => String(c.charCodeAt(0) - 0x1040))
    .replace(/[\u0DE6-\u0DEF]/g, (c) => String(c.charCodeAt(0) - 0x0de6))
    .replace(/[\uFF10-\uFF19]/g, (c) => String(c.charCodeAt(0) - 0xff10));
}

export function placeholdersOf(text) {
  return String(text || '').match(PLACEHOLDER_RE)?.slice().sort().join('|') || '';
}

export function htmlTagsOf(text) {
  return String(text || '').match(HTML_TAG_RE)?.slice().sort().join('|') || '';
}

export function placeholdersBroken(source, translated) {
  const expectedPh = placeholdersOf(source);
  if (expectedPh !== '' && placeholdersOf(translated) !== expectedPh) return true;
  const expectedTags = htmlTagsOf(source);
  if (expectedTags !== '' && htmlTagsOf(translated) !== expectedTags) return true;
  return false;
}

export function maskString(text) {
  const placeholders = [];
  const tags = [];
  const masked = String(text)
    .replace(/\r?\n/g, ' __NL__ ')
    .replace(HTML_TAG_RE, (match) => {
      const idx = tags.length;
      tags.push(match);
      return ` __TAG${idx}__ `;
    })
    .replace(PLACEHOLDER_RE, (match) => {
      const idx = placeholders.length;
      placeholders.push(match);
      return `__PH${idx}__`;
    });
  return { masked, placeholders, tags };
}

export function unmaskString(text, placeholders, tags = []) {
  return String(text)
    .replace(PH_RESTORE_RE, (_, idx) => {
      const pos = Number(toAsciiDigits(idx));
      return Number.isInteger(pos) && pos >= 0 && pos < placeholders.length ? placeholders[pos] : '';
    })
    .replace(TAG_RESTORE_RE, (_, idx) => {
      const pos = Number(toAsciiDigits(idx));
      return Number.isInteger(pos) && pos >= 0 && pos < tags.length ? tags[pos] : '';
    })
    .replace(NL_RESTORE_RE, '\n')
    .trim();
}

const mapLangGtx = (lang) => (lang === 'zh' ? 'zh-CN' : lang);
const mapLangBing = (lang) => (lang === 'zh' ? 'zh-Hans' : lang);

async function callGtx(text, targetLang) {
  if (Date.now() < gtxCooldownUntil) {
    const err = new Error('GTX in rate-limit cooldown');
    err.status = 429;
    throw err;
  }
  const body = new URLSearchParams({
    client: 'gtx', sl: 'en', tl: mapLangGtx(targetLang), dt: 't', q: text,
  });
  const res = await fetch('https://translate.googleapis.com/translate_a/single', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 429) {
    gtxCooldownUntil = Date.now() + 5 * 60 * 1000;
    const err = new Error('GTX HTTP 429');
    err.status = 429;
    throw err;
  }
  if (!res.ok) throw new Error(`GTX HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('Unexpected GTX response format');
  }
  return data[0].map((chunk) => (Array.isArray(chunk) ? chunk[0] || '' : '')).join('');
}

async function getBingSession(forceRefresh = false) {
  if (!forceRefresh && bingSession && Date.now() < bingSession.expiresAt) return bingSession;
  const res = await fetch('https://www.bing.com/translator', {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Bing session HTTP ${res.status}`);
  const cookies = (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
  const html = await res.text();
  const ig = html.match(/IG:"([^"]+)"/)?.[1];
  const params = html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)",(\d+)\]/);
  if (!ig || !params) throw new Error('Failed to obtain anonymous Bing Translator session');
  bingSession = {
    ig, key: params[1], token: params[2], cookies, iidSeq: 1,
    expiresAt: Date.now() + 5 * 60 * 1000,
  };
  return bingSession;
}

async function callBing(text, targetLang) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = await getBingSession(attempt > 0);
    const body = new URLSearchParams({
      fromLang: 'en', to: mapLangBing(targetLang), text,
      token: session.token, key: session.key,
    });
    const res = await fetch(
      `https://www.bing.com/ttranslatev3?isVertical=1&&IG=${session.ig}&IID=translator.5024.${session.iidSeq++}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT,
          Cookie: session.cookies,
          Referer: 'https://www.bing.com/translator',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (res.status === 401 || res.status === 403) { bingSession = null; continue; }
    if (!res.ok) throw new Error(`Bing HTTP ${res.status}`);
    const data = await res.json();
    const translated = data?.[0]?.translations?.[0]?.text;
    if (typeof translated === 'string') return translated;
    if (data?.statusCode && attempt === 0) { bingSession = null; continue; }
    throw new Error(`Unexpected Bing response: ${JSON.stringify(data).slice(0, 140)}`);
  }
  throw new Error('Bing authentication failed after refresh');
}

async function callMyMemory(text, targetLang) {
  const email = (process.env.MYMEMORY_EMAIL || '').trim();
  const emailParam = email ? `&de=${encodeURIComponent(email)}` : '';
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|${encodeURIComponent(mapLangGtx(targetLang))}${emailParam}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`MyMemory HTTP ${res.status}`);
  const data = await res.json();
  const translated = data?.responseData?.translatedText;
  if (!translated || Number(data?.responseStatus) >= 400) {
    throw new Error(`MyMemory error: ${data?.responseDetails || data?.responseStatus || 'unknown'}`);
  }
  return String(translated);
}

export async function translateOneWithFreeApi(source, targetLang) {
  const { masked, placeholders, tags } = maskString(source);
  const providers = Date.now() < gtxCooldownUntil
    ? [callBing, callMyMemory]
    : [callGtx, callBing, callMyMemory];
  let lastErr;
  for (const provider of providers) {
    try {
      const raw = await provider(masked, targetLang);
      const restored = unmaskString(raw, placeholders, tags);
      if (!placeholdersBroken(source, restored) && restored) return restored;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  return '';
}

async function tryBatchProvider(provider, batch, maskedItems, targetLang) {
  const joined = maskedItems.map((m) => m.masked).join('\n');
  const raw = await provider(joined, targetLang);
  const lines = raw.split(/\r?\n/);
  if (lines.length !== batch.length) return null;
  const results = lines.map((line, idx) => {
    const restored = unmaskString(line, maskedItems[idx].placeholders, maskedItems[idx].tags);
    return placeholdersBroken(batch[idx], restored) ? '' : restored;
  });
  for (let i = 0; i < results.length; i++) {
    if (!results[i]) {
      results[i] = await translateOneWithFreeApi(batch[i], targetLang).catch(() => '');
      await sleep(120);
    }
  }
  return results;
}

async function translateChunk(batch, targetLang) {
  if (batch.length === 0) return [];
  if (batch.length === 1) return [await translateOneWithFreeApi(batch[0], targetLang).catch(() => '')];

  const maskedItems = batch.map(maskString);
  const joinedLen = maskedItems.reduce((sum, m) => sum + m.masked.length + 1, 0);

  if (Date.now() >= gtxCooldownUntil && joinedLen <= 2800) {
    const gtxOut = await tryBatchProvider(callGtx, batch, maskedItems, targetLang).catch(() => null);
    if (gtxOut) return gtxOut;
  }
  if (joinedLen <= 850) {
    const bingOut = await tryBatchProvider(callBing, batch, maskedItems, targetLang).catch(() => null);
    if (bingOut) return bingOut;
  } else {
    const out = [];
    let sub = [];
    let subLen = 0;
    for (let i = 0; i < batch.length; i++) {
      const itemLen = maskedItems[i].masked.length + 1;
      if (sub.length > 0 && subLen + itemLen > 800) {
        out.push(...(await translateChunk(sub, targetLang)));
        await sleep(300);
        sub = [];
        subLen = 0;
      }
      sub.push(batch[i]);
      subLen += itemLen;
    }
    if (sub.length > 0) out.push(...(await translateChunk(sub, targetLang)));
    return out;
  }

  const out = new Array(batch.length).fill('');
  const CONCURRENCY = 3;
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < batch.length) {
      const i = nextIdx++;
      out[i] = await translateOneWithFreeApi(batch[i], targetLang).catch(() => '');
      await sleep(150);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batch.length) }, worker));
  return out;
}

/** Translate a batch of English strings; '' entries mean "could not translate". */
export async function translateBatchWithFreeApi(batch, targetLang) {
  return translateChunk(batch, targetLang);
}
