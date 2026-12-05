#!/usr/bin/env node
/**
 * Every picture a built landing page names exists: `node --test site/images.test.mjs` (CI runs
 * it beside `build.mjs --check`). The srcset lists are written out in index.template.html, the
 * files they name come from capture.mjs (`DEVICES.*.widths`). A width changed on one side only
 * would serve a missing picture to exactly the screens that pick it – this finds that first.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const config = JSON.parse(readFileSync(`${HERE}/content/config.json`, 'utf8'))
const pages = config.locales.map((l) => `${l.dir ?? `${l.code}/`}index.html`)

for (const page of pages) {
  test(`${page} names only picture files that exist`, () => {
    const html = readFileSync(`${HERE}/${page}`, 'utf8')
    const urls = [...html.matchAll(/\s(?:src|srcset)="([^"]+)"/g)]
      .flatMap(([, value]) => value.split(',').map((candidate) => candidate.trim().split(/\s+/)[0]))
      .filter((url) => url.includes('shots/'))
    assert.ok(urls.length > 50, `only ${urls.length} picture URLs – did the srcset lists go?`)
    const missing = urls.filter((url) => !existsSync(`${HERE}/${dirname(page)}/${url}`))
    assert.deepEqual(missing, [])
  })
}
