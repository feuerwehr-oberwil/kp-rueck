// `node scripts/check-late-css.mjs` after `pnpm build` (CI, «Frontend Build»): every stylesheet a
// late chunk brings must also be in the root layout. Next hands a late one to React, and React holds
// every update of the page until the file is in – clicks take effect late, keys are lost.
import { readdirSync, readFileSync } from 'node:fs'

const next = new URL('../.next/', import.meta.url)
const chunks = new URL('static/chunks/', next)
const runtime = readdirSync(chunks).find((file) => /^webpack-.*\.js$/.test(file))
const cssOfChunks = runtime && /miniCssF=[^=]*?=>(.*?\.css")/s.exec(readFileSync(new URL(runtime, chunks), 'utf8'))?.[1]
const manifest = readFileSync(new URL('server/app/login/page_client-reference-manifest.js', next), 'utf8')
const layoutCss = /app\/layout":\[(.*?)\]/s.exec(manifest.slice(manifest.indexOf('"entryCSSFiles"')))?.[1]
if (!cssOfChunks || !layoutCss) throw new Error('check-late-css: the build looks different now, so nothing was checked – adapt the script')

const late = [...new Set(cssOfChunks.match(/[0-9a-f]{16}/g) ?? [])].filter((hash) => !layoutCss.includes(hash))
for (const hash of late) {
  const start = readFileSync(new URL(`static/css/${hash}.css`, next), 'utf8').slice(0, 80)
  console.error(`✗ ${hash}.css comes with a late chunk only: import it in app/layout.tsx (docs/FRONTEND.md, «First paint»). It starts with: ${start}`)
}
if (late.length > 0) process.exit(1)
console.log('✓ no late stylesheet')
