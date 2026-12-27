#!/usr/bin/env bash
#
# lang-sync.sh — Free-only auto-sync for Pocket Diary UI translations.
#
# Two passes over frontend/js/i18n.js (ported from ims-dev lang-sync.sh,
# free keyless mode only — no API key, no paid cloud service needed):
#
#   1. Keys MISSING from a locale (or broken {param} / HTML tags) -> fill via
#      free translator cascade (Google GTX -> Bing Translator -> MyMemory)
#   2. Keys PRESENT in a locale but still in English              -> re-translate
#
# Caveats:
#   - scripts/free-translator.mjs relies on unofficial Google GTX and Bing web
#     endpoints that can rate-limit or break without notice (dev-only helper).
#   - Always have a human review machine-generated Japanese (and any other
#     locale) in frontend/js/i18n.js before shipping.
#
# Optional env:
#   MYMEMORY_EMAIL   (env or .env) raises the free MyMemory daily quota when set
#
# Usage:
#   ./lang-sync.sh                 # Full 2-pass free sync + i18n test + Vite build
#   ./lang-sync.sh --dry           # Preview missing & untranslated entries (no writes)
#   ./lang-sync.sh --scan-only     # Audit source key coverage only (no network)
#   ./lang-sync.sh --lang ja       # Sync specific locale(s), comma-separated
#   ./lang-sync.sh --recheck       # Re-try entries cached as untranslatable
#   ./lang-sync.sh --no-build      # Skip rebuilding frontend/dist after sync
#
set -euo pipefail
cd "$(dirname "$0")"

DRY="0"
SCAN_ONLY="0"
NO_BUILD="0"
PASS_ARGS=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry)
      DRY="1"
      PASS_ARGS+=("--dry")
      ;;
    --scan-only)
      SCAN_ONLY="1"
      PASS_ARGS+=("--scan-only")
      ;;
    --recheck)
      PASS_ARGS+=("--recheck")
      ;;
    --no-build)
      NO_BUILD="1"
      ;;
    --lang)
      if [ -z "${2:-}" ]; then
        echo "❌  --lang requires a value (e.g. --lang ja)" >&2
        exit 1
      fi
      PASS_ARGS+=("--lang" "$2")
      shift
      ;;
    -h|--help)
      sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "❌  Unknown option: $1 (run ./lang-sync.sh --help)" >&2
      exit 1
      ;;
  esac
  shift
done

if ! command -v node >/dev/null 2>&1; then
  echo "❌  node is required on the host to run lang-sync.sh." >&2
  exit 1
fi

MYMEM_EMAIL="${MYMEMORY_EMAIL:-}"
if [ -z "$MYMEM_EMAIL" ] && [ -f .env ]; then
  MYMEM_EMAIL="$(sed -n 's/^MYMEMORY_EMAIL=//p' .env | head -1 | tr -d "\"'\r")"
fi

echo "🌐  Pocket Diary language sync (free keyless: GTX -> Bing -> MyMemory)"
echo "--------------------------------------------------"

SYNC_INCOMPLETE=""

# Pass 1: Scan HTML/partials/JS + translate missing / placeholder-broken keys
echo "🔎  Pass 1: Scanning source & translating missing keys..."
if ! MYMEMORY_EMAIL="$MYMEM_EMAIL" node scripts/i18n-sync.mjs --pass=missing "${PASS_ARGS[@]}"; then
  SYNC_INCOMPLETE="yes"
fi

# Pass 2: Re-translate present entries that are still English
if [ "$SCAN_ONLY" != "1" ]; then
  echo "🔁  Pass 2: Re-translating entries that are still in English..."
  if ! MYMEMORY_EMAIL="$MYMEM_EMAIL" node scripts/i18n-sync.mjs --pass=retranslate "${PASS_ARGS[@]}"; then
    SYNC_INCOMPLETE="yes"
  fi
fi

# Verify dictionary integrity with the existing unit test suite
if [ "$DRY" != "1" ] && [ "$SCAN_ONLY" != "1" ] && [ -f tests/i18n.test.js ]; then
  echo "🧪  Verifying dictionary integrity (tests/i18n.test.js)..."
  (cd tests && node --test i18n.test.js)
fi

# Rebuild frontend Vite bundle so dist/ picks up updated translations
if [ "$DRY" != "1" ] && [ "$SCAN_ONLY" != "1" ] && [ "$NO_BUILD" != "1" ] && [ -d frontend/node_modules ]; then
  echo "📦  Rebuilding frontend bundle (frontend/dist)..."
  (cd frontend && npm run build)
fi

echo "--------------------------------------------------"
if [ -n "$SYNC_INCOMPLETE" ]; then
  echo "⚠️   Language sync INCOMPLETE — some keys are still untranslated."
  echo "    Free endpoints may throttle bursts; run ./lang-sync.sh again to top up."
  exit 1
fi

if [ "$DRY" = "1" ] || [ "$SCAN_ONLY" = "1" ]; then
  echo "✅  Dry/scan check finished (no files modified)."
else
  echo "✅  Language sync complete — all locales verified."
fi
