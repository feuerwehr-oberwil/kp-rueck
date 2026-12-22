// The language catalogues. German (de.json) is the source of truth; every other
// catalogue is a DEEP-PARTIAL overlay that is merged over German, so a missing
// key anywhere falls back to the German string – a half-translated locale is
// always complete. To translate a language: fill messages/<locale>.json with
// the (partial) structure of de.json. A locale reaches the language picker only
// once its overlay covers every German key (see AVAILABLE_LOCALES) – the merge
// keeps a partial overlay working, it does not make it shippable.
//
// Server only, and the build holds that: a client module that imports this file
// (or one that does) fails `next build`. The catalogues are about 530 kB, and one
// import from client code puts all of them into the chunk every page loads. The
// browser gets the ONE catalogue of its language with the page (app/layout.tsx);
// client code reads it through lib/i18n-messages.ts.
import 'server-only'
import de from '@/messages/de.json'
import fr from '@/messages/fr.json'
import it from '@/messages/it.json'
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type Messages, type SupportedLocale } from './i18n-messages'

// Overlays are deep partials of the German catalogue, hence `object`.
const catalogs: Record<SupportedLocale, object> = { de, fr, it }

// Every leaf of a catalogue as a dotted path (`kanban.columns.incoming`, and
// `reko.form.summaries.low[0]` for the three arrays). Coverage is compared
// key-for-key, so a leaf that German spells as an object and an overlay spells
// as a string counts as missing rather than silently half-covering.
function leafPaths(node: unknown, prefix = '', out: string[] = []): string[] {
  if (Array.isArray(node)) {
    node.forEach((item, i) => leafPaths(item, `${prefix}[${i}]`, out))
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      leafPaths(value, prefix ? `${prefix}.${key}` : key, out)
    }
  } else {
    out.push(prefix)
  }
  return out
}

const GERMAN_LEAVES = leafPaths(de)

// Locales the language picker offers: German plus every overlay that covers
// EVERY German leaf. The overlay merge below still fills gaps from German, but
// that is a safety net, not a release criterion – it is what keeps the app
// whole between the commit that adds a German key and the commit that
// translates it. As a picker rule it would put a 3 %-translated «Français» in
// front of an operator and render the other 97 % in German, which is a broken
// promise dressed as a feature. So: complete, or not offered.
function coversGerman(overlay: object): boolean {
  const translated = new Set(leafPaths(overlay))
  return GERMAN_LEAVES.every((path) => translated.has(path))
}

// The root layout hands this list to the client (`availableLocales()` in
// lib/i18n-messages.ts), which is how the pickers know it without a catalogue.
export const AVAILABLE_LOCALES: SupportedLocale[] = SUPPORTED_LOCALES.filter(
  (locale) => locale === DEFAULT_LOCALE || coversGerman(catalogs[locale])
)

// German is the source of truth: keys missing in another catalog fall back to de.
export function loadMessages(locale: SupportedLocale): Messages {
  if (locale === DEFAULT_LOCALE) return de
  return deepMerge(de, catalogs[locale]) as Messages
}

function deepMerge(base: unknown, override: unknown): unknown {
  if (
    typeof base !== 'object' || base === null || Array.isArray(base) ||
    typeof override !== 'object' || override === null || Array.isArray(override)
  ) {
    return override ?? base
  }
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [key, value] of Object.entries(override as Record<string, unknown>)) {
    result[key] = key in result ? deepMerge(result[key], value) : value
  }
  return result
}
