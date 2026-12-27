/**
 * i18n-sync.mjs — Free two-pass translation sync for Pocket Diary.
 *
 * Works directly against Pocket Diary's single-file locale registry
 * (`frontend/js/i18n.js`) using ONLY the free keyless translator cascade
 * (`scripts/free-translator.mjs`: GTX -> Bing -> MyMemory).
 *
 * Passes:
 *   1. --pass=missing     Scan frontend HTML/partials/JS for i18n keys (report
 *                         any key missing from `en`), then translate keys
 *                         missing from each target locale (or with broken
 *                         `{param}` placeholders / HTML tags).
 *   2. --pass=retranslate Re-translate keys PRESENT in a target locale that
 *                         still hold untranslated English text (ASCII-only for
 *                         non-Latin scripts; byte-identical echo for Latin).
 *   (Default runs both passes in sequence.)
 *
 * Flags:
 *   --dry          Report what would change without writing any files
 *   --scan-only    Report source coverage & missing counts without translating
 *   --recheck      Ignore the untranslatable cache during pass 2
 *   --lang a,b     Limit sync to comma-separated locale codes (default: all
 *                  non-en locales registered in LANGUAGES)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateBatchWithFreeApi, placeholdersBroken } from './free-translator.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const I18N_PATH = path.join(FRONTEND_DIR, 'js', 'i18n.js');
const CACHE_PATH = path.join(__dirname, 'i18n-untranslatable.json');

const NON_LATIN_SCRIPTS = new Set([
  'ar', 'bn', 'el', 'fa', 'he', 'hi', 'ja', 'km', 'kn', 'ko', 'lo', 'ml',
  'mr', 'my', 'ne', 'pa', 'ru', 'si', 'ta', 'te', 'th', 'uk', 'ur', 'zh',
]);

// Brand, OS, product, and technical names kept verbatim in every locale.
const PROPER_NOUNS = new Set([
  'pocket diary', 'pocket diary ai', 'english',
  'windows', 'macos', 'linux', 'ios', 'android',
  'openai', 'gemini', 'claude', 'deepseek', 'nvidia', 'nvidia nim',
  'mistral', 'mistral ai', 'groq', 'openrouter', 'ollama', 'antigravity cli',
  'google keep', 'google', 'github', 'docker', 'sqlite', 'markdown',
  'openapi', 'swagger', 'mit license', 'json', 'csv', 'ics', 'pdf', 'pwa',
  'google plan', 'techshan', 'utf-8', 'http', 'https', 'localhost',
]);

const isAsciiOnly = (s) => /^[\x20-\x7E]+$/.test(s);
const isAllCaps = (s) => /[A-Z]/.test(s) && s === s.toUpperCase() && /[A-Za-z]{3}/.test(s);
const titleCase = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

function alreadyContainsNonLatinLetters(value) {
  return /[\u0400-\u04FF\u0600-\u06FF\u0900-\u097F\u0D80-\u0DFF\u0E00-\u0E7F\u1000-\u109F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(value);
}

function shouldSkipTranslation(value, targetLang = '') {
  const v = String(value ?? '').trim();
  if (!v) return true;
  if (PROPER_NOUNS.has(v.toLowerCase())) return true;
  if (v.length < 3) return true;
  // Already non-English (e.g. voiceNoMicJa / voiceNeedHttpsJa stored in `en` with Japanese text)
  if (!/[A-Za-z]{3}/.test(v)) return true;
  if (NON_LATIN_SCRIPTS.has(targetLang) && alreadyContainsNonLatinLetters(v)) return true;
  // Pure email / URL / placeholder / entity / short all-caps acronym
  if (/^&[a-z]+;$/i.test(v)) return true;
  if (/^[+\d][\d\s\-()xX]*$/.test(v)) return true;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return true;
  if (/^(?:https?:\/\/|www\.)\S+$/i.test(v)) return true;
  if (/^\$?\{[A-Za-z0-9_]+\}$/.test(v)) return true;
  if (/^[A-Z0-9_\-.]+$/.test(v) && v.length <= 4) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Lexer-safe object literal span finder for `frontend/js/i18n.js`
// ---------------------------------------------------------------------------

function findObjectBlock(source, declarationRegex) {
  const m = declarationRegex.exec(source);
  if (!m) return null;
  const openBrace = source.indexOf('{', m.index);
  if (openBrace === -1) return null;

  let depth = 0;
  let i = openBrace;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i++; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }

    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }

    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const end = i + 1;
        const literal = source.slice(openBrace, end);
        // eslint-disable-next-line no-new-func
        const value = new Function(`return (${literal});`)();
        return { start: openBrace, end, value };
      }
    }
  }
  return null;
}

function escapeSingleQuotedJs(str) {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

function formatKey(key) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : `'${escapeSingleQuotedJs(key)}'`;
}

function serializeJsObject(obj, indent = 0) {
  const pad = ' '.repeat(indent);
  const innerPad = ' '.repeat(indent + 2);
  if (Array.isArray(obj)) {
    if (obj.length === 0) return '[]';
    const items = obj.map((el) => `${innerPad}'${escapeSingleQuotedJs(el)}'`);
    return `[\n${items.join(',\n')},\n${pad}]`;
  }
  if (obj && typeof obj === 'object') {
    const entries = Object.entries(obj);
    if (entries.length === 0) return '{}';
    const lines = entries.map(([k, v]) => {
      if (v && typeof v === 'object') {
        return `${innerPad}${formatKey(k)}: ${serializeJsObject(v, indent + 2)},`;
      }
      return `${innerPad}${formatKey(k)}: '${escapeSingleQuotedJs(v)}',`;
    });
    return `{\n${lines.join('\n')}\n${pad}}`;
  }
  return `'${escapeSingleQuotedJs(obj)}'`;
}

// ---------------------------------------------------------------------------
// Nested dictionary helpers (supports nested objects + arrays of strings)
// ---------------------------------------------------------------------------

/** Flatten an i18n dictionary into ordered leaf entries (`"a.b"` or `"a.b[0]"`). */
function flattenDict(dict, prefix = '', out = new Map()) {
  for (const [k, v] of Object.entries(dict)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (Array.isArray(v)) {
      v.forEach((item, idx) => {
        if (typeof item === 'string') out.set(`${p}[${idx}]`, item);
      });
    } else if (v && typeof v === 'object') {
      flattenDict(v, p, out);
    } else if (typeof v === 'string') {
      out.set(p, v);
    }
  }
  return out;
}

/** Rebuild a locale object preserving the exact key/array shape of `en`. */
function rebuildLocaleLikeEn(enObj, flatValues, prefix = '') {
  const result = {};
  for (const [k, v] of Object.entries(enObj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (Array.isArray(v)) {
      const arr = [];
      let anyPresent = false;
      for (let idx = 0; idx < v.length; idx++) {
        const fk = `${p}[${idx}]`;
        if (flatValues.has(fk)) {
          arr.push(flatValues.get(fk));
          anyPresent = true;
        } else {
          arr.push(v[idx]);
        }
      }
      if (anyPresent) result[k] = arr;
    } else if (v && typeof v === 'object') {
      const sub = rebuildLocaleLikeEn(v, flatValues, p);
      if (Object.keys(sub).length > 0) result[k] = sub;
    } else if (flatValues.has(p)) {
      result[k] = flatValues.get(p);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Source scanner: find every key referenced in frontend HTML, partials, and JS
// ---------------------------------------------------------------------------

function scanFrontendSourceKeys() {
  const referenced = new Set();
  const files = [];

  const indexHtml = path.join(FRONTEND_DIR, 'index.html');
  if (fs.existsSync(indexHtml)) files.push(indexHtml);

  for (const sub of ['partials', 'js']) {
    const dir = path.join(FRONTEND_DIR, sub);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (fs.statSync(full).isFile() && (entry.endsWith('.html') || entry.endsWith('.js'))) {
        if (entry === 'i18n.js') continue;
        files.push(full);
      }
    }
  }

  const htmlAttrRe = /\bdata-i18n(?:-(?:placeholder|title|aria-label|html))?=["']([A-Za-z0-9_.-]+)["']/g;
  const jsCallRe = /\bt(?:Esc)?\(\s*(['"`])([A-Za-z0-9_.-]+)\1\s*(?:,|\))/g;

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    let m;
    if (file.endsWith('.html')) {
      while ((m = htmlAttrRe.exec(content)) !== null) referenced.add(m[1]);
    } else {
      while ((m = jsCallRe.exec(content)) !== null) referenced.add(m[2]);
    }
  }
  return referenced;
}

// ---------------------------------------------------------------------------
// Untranslatable cache (avoids endlessly re-sending un-translatable entries)
// ---------------------------------------------------------------------------

function loadUntranslatable() {
  try {
    return JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function saveUntranslatable(data) {
  try {
    const tmp = `${CACHE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, CACHE_PATH);
  } catch (err) {
    console.warn(`  [cache] could not save untranslatable cache: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Main runner
// ---------------------------------------------------------------------------

async function main() {
  const args = process.argv.slice(2);
  const DRY = args.includes('--dry');
  const SCAN_ONLY = args.includes('--scan-only');
  const RECHECK = args.includes('--recheck');
  const passArg = args.find((a) => a.startsWith('--pass='));
  const PASS = passArg ? passArg.slice('--pass='.length) : 'all';
  const langIdx = args.indexOf('--lang');
  const langFilter = langIdx !== -1 && args[langIdx + 1]
    ? new Set(args[langIdx + 1].split(',').map((s) => s.trim()).filter(Boolean))
    : null;

  let source = fs.readFileSync(I18N_PATH, 'utf8');
  const languagesBlock = findObjectBlock(source, /export\s+const\s+LANGUAGES\s*=\s*\{/);
  if (!languagesBlock) {
    console.error('Could not find `export const LANGUAGES = { ... }` in frontend/js/i18n.js');
    process.exit(1);
  }
  const enBlock = findObjectBlock(source, /\bconst\s+en\s*=\s*\{/);
  if (!enBlock) {
    console.error('Could not find `const en = { ... }` in frontend/js/i18n.js');
    process.exit(1);
  }

  const allLocaleCodes = Object.keys(languagesBlock.value).filter((code) => code !== 'en');
  const targetLangs = langFilter
    ? allLocaleCodes.filter((c) => langFilter.has(c))
    : allLocaleCodes;

  if (targetLangs.length === 0) {
    console.error('No matching target locales found in LANGUAGES.');
    process.exit(1);
  }

  const enFlat = flattenDict(enBlock.value);
  const localeFlat = new Map();
  for (const lang of targetLangs) {
    const block = findObjectBlock(source, new RegExp(`\\bconst\\s+${lang}\\s*=\\s*\\{`));
    if (!block) {
      console.error(`Locale "${lang}" is in LANGUAGES but \`const ${lang} = { ... }\` was not found in i18n.js`);
      process.exit(1);
    }
    localeFlat.set(lang, flattenDict(block.value));
  }

  const modifiedLangs = new Set();
  const untranslatable = loadUntranslatable();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // -------------------------------------------------------------------------
  // Pass 1: Scan frontend source + translate MISSING / placeholder-broken keys
  // -------------------------------------------------------------------------
  if (PASS === 'all' || PASS === 'missing') {
    const referenced = scanFrontendSourceKeys();
    const missingInEn = [...referenced].filter((k) => !enFlat.has(k) && !enFlat.has(`${k}[0]`));
    console.log(`Scanned frontend HTML/partials/JS: ${referenced.size} distinct i18n key references.`);
    if (missingInEn.length > 0) {
      console.warn(`⚠️  ${missingInEn.length} referenced key(s) are missing from the base \`en\` dictionary:`);
      for (const k of missingInEn.slice(0, 20)) console.warn(`   - ${k}`);
    } else {
      console.log(`✓  All ${referenced.size} referenced keys exist in base \`en\` (${enFlat.size} total entries).`);
    }

    for (const lang of targetLangs) {
      const target = localeFlat.get(lang);
      const missingKeys = [];
      for (const [key, enVal] of enFlat) {
        const cur = target.get(key);
        if (!cur || !cur.trim() || placeholdersBroken(enVal, cur)) {
          missingKeys.push(key);
        }
      }

      if (missingKeys.length === 0) {
        console.log(`[${lang}] Pass 1 (missing): 0 missing keys.`);
        continue;
      }
      console.log(`[${lang}] Pass 1 (missing): ${missingKeys.length} key(s) to fill.`);
      if (DRY || SCAN_ONLY) {
        for (const k of missingKeys.slice(0, 15)) console.log(`   - ${k}: ${JSON.stringify(enFlat.get(k))}`);
        continue;
      }

      const copyVerbatim = [];
      const toTranslate = [];
      for (const key of missingKeys) {
        const enVal = enFlat.get(key);
        if (shouldSkipTranslation(enVal, lang)) copyVerbatim.push(key);
        else toTranslate.push(key);
      }

      for (const key of copyVerbatim) {
        target.set(key, enFlat.get(key));
        modifiedLangs.add(lang);
      }
      if (copyVerbatim.length > 0) {
        console.log(`  [${lang}] copied ${copyVerbatim.length} verbatim entry/entries (non-English/proper nouns/masks).`);
      }

      const BATCH_SIZE = 60;
      for (let i = 0; i < toTranslate.length; i += BATCH_SIZE) {
        const batchKeys = toTranslate.slice(i, i + BATCH_SIZE);
        const batchSources = batchKeys.map((k) => {
          const val = enFlat.get(k);
          return isAllCaps(val) ? titleCase(val) : val;
        });
        const out = await translateBatchWithFreeApi(batchSources, lang);
        out.forEach((rawText, idx) => {
          const key = batchKeys[idx];
          const enVal = enFlat.get(key);
          let translated = String(rawText || '').trim();
          if (translated && isAllCaps(enVal)) translated = translated.toUpperCase();
          if (!translated || placeholdersBroken(enVal, translated)) {
            console.warn(`  [${lang}] could not safely translate "${key}" — skipping`);
            return;
          }
          target.set(key, translated);
          modifiedLangs.add(lang);
        });
        console.log(`  [${lang}] translated ${Math.min(i + BATCH_SIZE, toTranslate.length)}/${toTranslate.length} missing key(s) (free)`);
        if (i + BATCH_SIZE < toTranslate.length) await sleep(300);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Pass 2: Re-translate PRESENT entries that are still English
  // -------------------------------------------------------------------------
  if ((PASS === 'all' || PASS === 'retranslate') && !SCAN_ONLY) {
    for (const lang of targetLangs) {
      const target = localeFlat.get(lang);
      const isNonLatin = NON_LATIN_SCRIPTS.has(lang);
      const skipSet = new Set(untranslatable[lang] || []);
      const stale = [];

      for (const [key, val] of target) {
        const enVal = enFlat.get(key);
        if (typeof val !== 'string' || !val.trim() || shouldSkipTranslation(val, lang)) continue;
        if (skipSet.has(key) && !RECHECK) continue;
        const looksUntranslated = isNonLatin
          ? isAsciiOnly(val.trim())
          : typeof enVal === 'string' && val.trim() === enVal.trim();
        if (looksUntranslated) stale.push(key);
      }

      if (stale.length === 0) {
        console.log(`[${lang}] Pass 2 (untranslated): up to date (${skipSet.size} cached untranslatable, skipped).`);
        continue;
      }
      console.log(`[${lang}] Pass 2 (untranslated): ${stale.length} entry/entries still in English (${skipSet.size} cached).`);
      if (DRY) {
        for (const k of stale.slice(0, 15)) console.log(`   - ${k}: ${JSON.stringify(target.get(k))}`);
        continue;
      }

      const BATCH_SIZE = 60;
      const refused = [];
      for (let i = 0; i < stale.length; i += BATCH_SIZE) {
        const batchKeys = stale.slice(i, i + BATCH_SIZE);
        const batchSources = batchKeys.map((k) => {
          const val = target.get(k);
          return isAllCaps(val) ? titleCase(val) : val;
        });
        const out = await translateBatchWithFreeApi(batchSources, lang);
        out.forEach((rawText, idx) => {
          const key = batchKeys[idx];
          const original = String(target.get(key) || '').trim();
          const enVal = enFlat.get(key) ?? original;
          let value = String(rawText || '').trim();
          if (!value || placeholdersBroken(enVal, value)) return;
          if (isAllCaps(original)) value = value.toUpperCase();
          if (value !== original) {
            target.set(key, value);
            modifiedLangs.add(lang);
          } else {
            refused.push(key);
          }
        });
        console.log(`  [${lang}] re-translated ${Math.min(i + BATCH_SIZE, stale.length)}/${stale.length} (free)`);
        if (i + BATCH_SIZE < stale.length) await sleep(300);
      }
      if (refused.length > 0) {
        untranslatable[lang] = [...new Set([...(untranslatable[lang] || []), ...refused])].sort();
        console.log(`  [${lang}] recorded ${refused.length} unchanged entry/entries in untranslatable cache.`);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Write updated locales back into frontend/js/i18n.js atomically
  // -------------------------------------------------------------------------
  if (!DRY && !SCAN_ONLY) {
    if (modifiedLangs.size > 0) {
      let updatedSource = source;
      for (const lang of modifiedLangs) {
        const block = findObjectBlock(updatedSource, new RegExp(`\\bconst\\s+${lang}\\s*=\\s*\\{`));
        if (!block) continue;
        const rebuilt = rebuildLocaleLikeEn(enBlock.value, localeFlat.get(lang));
        const serialized = serializeJsObject(rebuilt, 0);
        updatedSource = updatedSource.slice(0, block.start) + serialized + updatedSource.slice(block.end);
      }
      const tmpPath = `${I18N_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, updatedSource, 'utf8');
      fs.renameSync(tmpPath, I18N_PATH);
      console.log(`Saved updated locale(s) to frontend/js/i18n.js: ${[...modifiedLangs].join(', ')}`);
    } else {
      console.log('No dictionary changes needed.');
    }
    saveUntranslatable(untranslatable);
  }

  // -------------------------------------------------------------------------
  // Truth check: fail non-zero if any locale still has missing keys
  // -------------------------------------------------------------------------
  if (!DRY && !SCAN_ONLY) {
    const stillMissing = [];
    for (const lang of targetLangs) {
      const target = localeFlat.get(lang);
      const count = [...enFlat.keys()].filter((k) => !target.has(k) || !String(target.get(k)).trim()).length;
      if (count > 0) stillMissing.push(`${lang}: ${count}`);
    }
    if (stillMissing.length > 0) {
      console.error(`\nINCOMPLETE — keys still missing: ${stillMissing.join(', ')}`);
      console.error('Re-run ./lang-sync.sh to top up (free endpoints throttle bursts).');
      process.exitCode = 1;
      return;
    }
  }
}

main().catch((err) => {
  console.error('i18n-sync failed:', err);
  process.exit(1);
});
