// `node scripts/check-first-screen.mjs` after `pnpm build` (CI, «Frontend Build»): what a page
// loads before its first screen may not grow unnoticed. Starts the built server, reads each page and
// compares the gzipped scripts and stylesheets its HTML names with `first-screen-baseline.json`.
// Fails above `budgetPercent`; no backend needed.
//
// `--update` writes today's sizes – for a growth the change buys on purpose, in a commit of its own
// with the reason. A page that shrank passes; lowering the baseline then keeps the gain.
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'

const next = new URL('../.next/', import.meta.url)
const baselineFile = new URL('first-screen-baseline.json', import.meta.url)
// Every page of the build but Next's own (`/_not-found`), so a new one is red until it has a baseline.
const routes = JSON.parse(readFileSync(new URL('app-path-routes-manifest.json', next), 'utf8'))
const pages = Object.keys(routes).filter((file) => file.endsWith('/page')).map((file) => routes[file]).filter((page) => !page.startsWith('/_')).sort()

// Named in every page, fetched only by a browser without modules.
const polyfills = JSON.parse(readFileSync(new URL('build-manifest.json', next), 'utf8')).polyfillFiles

const gzipped = new Map()
const sizeOf = (file) => {
  if (!gzipped.has(file)) gzipped.set(file, gzipSync(readFileSync(new URL(file, next))).length)
  return gzipped.get(file)
}

const freePort = () =>
  new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

/** The page's own HTML – a redirect would measure another page. Asked again while the server starts. */
async function read(url, tries = 60) {
  const response = await globalThis.fetch(url, { redirect: 'manual' }).catch(() => null)
  if (response?.ok) return response.text()
  if (tries === 0 || response) throw new Error(`check-first-screen: ${url} answers ${response?.status ?? 'nothing'}`)
  await wait(250)
  return read(url, tries - 1)
}

async function measure() {
  const port = await freePort()
  const server = spawn(process.execPath, ['server.js'], {
    cwd: new URL('standalone/', next),
    env: { ...process.env, PORT: String(port), HOSTNAME: '127.0.0.1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  try {
    const sizes = {}
    for (const page of pages) {
      const html = await read(`http://127.0.0.1:${port}${page}`)
      const files = [...html.matchAll(/ (?:src|href)="\/_next\/(static\/[^"?]+\.(?:js|css))["?]/g)].map((match) => decodeURIComponent(match[1])).filter((file) => !polyfills.includes(file))
      if (!['.js', '.css'].every((kind) => files.some((file) => file.endsWith(kind)))) {
        throw new Error(`check-first-screen: ${page} names no script or no stylesheet – the HTML looks different now, adapt this check`)
      }
      sizes[page] = [...new Set(files)].reduce((total, file) => total + sizeOf(file), 0)
    }
    return sizes
  } finally {
    server.kill()
  }
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`
const sizes = await measure()

if (process.argv.includes('--update')) {
  const { budgetPercent } = JSON.parse(readFileSync(baselineFile, 'utf8'))
  writeFileSync(baselineFile, `${JSON.stringify({ budgetPercent, gzipBytes: sizes }, null, 2)}\n`)
  for (const [name, bytes] of Object.entries(sizes)) console.log(name.padEnd(16), kb(bytes))
} else {
  const { budgetPercent, gzipBytes } = JSON.parse(readFileSync(baselineFile, 'utf8'))
  const grown = Object.entries(sizes).filter(([name, bytes]) => {
    const percent = (bytes / gzipBytes[name] - 1) * 100
    console.log(name.padEnd(16), kb(bytes).padStart(9), `${percent >= 0 ? '+' : ''}${percent.toFixed(1)} %`)
    return !(percent <= budgetPercent) // a page without a baseline is NaN, and fails too
  })
  for (const [name, bytes] of grown) {
    console.error(`✗ ${name}: ${kb(bytes)}, baseline ${gzipBytes[name] ? kb(gzipBytes[name]) : 'missing'}, budget +${budgetPercent} %. Which import came in? Load it late (docs/FRONTEND.md, «First paint»), or run this with --update and say why.`)
  }
  if (grown.length > 0) process.exit(1)
  console.log(`✓ no first screen grew more than ${budgetPercent} %`)
}
