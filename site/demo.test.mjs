#!/usr/bin/env node
/**
 * Where each built wake page leads: `node --test site/demo.test.mjs` (CI runs it beside
 * `build.mjs --check`). No browser and no install: the page's own script runs in a `node:vm`
 * context with the few parts of a page it touches, against a demo that answers «ready» at once.
 *
 * The rule is `login` in demo.template.html: a page names its own language when the app has it
 * in full. When the app gets a language, `product.inLanguage` in content/config.json changes
 * and so does the table below – on purpose.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const config = JSON.parse(read('content/config.json'))
const app = config.product.demoApp

// The page's language → the address it forwards to, and that its «direct» link names.
const LEADS_TO = {
  de: `${app}login`,
  fr: `${app}login?lang=fr`,
  it: `${app}login`,
  rm: `${app}login`,
  en: `${app}login`,
}

// Runs the wake script of one built page, as a browser does when the demo is awake: the page
// is still hidden, the first probe answers «ready», the script forwards. The page has the
// elements its markup has: an id the markup lost answers null, and the script fails here as
// it would in a browser. The «direct» link is the link in the failure box; it starts with the
// address the markup gives it.
const visit = async (html) => {
  // The last inline script is the wake script. Case-insensitive and lenient on the closing tag,
  // so the match does not depend on how the build spells the tag.
  const last = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script[^>]*>/gi)].at(-1)
  const script = last[1]
  const markup = html.slice(0, last.index)
  const idOf = (tag) => /\bid="([^"]+)"/.exec(tag)?.[1]
  const hrefOf = (tag) => /\bhref="([^"]*)"/.exec(tag)?.[1] ?? ''
  const tags = new Map([...markup.matchAll(/<\w+\b[^>]*\bid="[^"]+"[^>]*>/g)].map(([tag]) => [idOf(tag), tag]))
  const directTag = /class="wake-fail"[\s\S]*?(<a\b[^>]*>)/.exec(markup)[1]
  const elements = new Map()
  const element = (id) => {
    if (!tags.has(id)) return null
    if (!elements.has(id)) {
      elements.set(id, {
        hidden: /\shidden\b/.test(tags.get(id)),
        textContent: '',
        className: '',
        href: hrefOf(tags.get(id)),
        style: {},
        getAttribute: () => '',
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        focus() {},
        querySelectorAll: () => [],
      })
    }
    return elements.get(id)
  }
  const forward = await new Promise((resolve) => {
    vm.runInNewContext(script, {
      document: { getElementById: element },
      location: { replace: resolve },
      performance: { now: () => 0 },
      fetch: async () => ({ ok: true, json: async () => ({ ready: true }) }),
      // No timer has to fire on this path: the ticker and the grace period only paint.
      setTimeout: () => 0,
      clearTimeout() {},
      setInterval: () => 0,
      clearInterval() {},
    })
  })
  // What the link in the failure box names once the script has run.
  return { forward, direct: element(idOf(directTag))?.href ?? hrefOf(directTag) }
}

test('every language of the site has a wake page in the table', () => {
  assert.deepEqual(Object.keys(LEADS_TO).sort(), config.locales.map((locale) => locale.code).sort())
})

for (const locale of config.locales) {
  test(`${locale.dir}demo/ opens ${LEADS_TO[locale.code]}`, { timeout: 5000 }, async () => {
    const leads = await visit(read(`${locale.dir}demo/index.html`))
    assert.deepEqual(leads, { forward: LEADS_TO[locale.code], direct: LEADS_TO[locale.code] })
  })
}
