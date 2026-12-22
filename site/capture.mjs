#!/usr/bin/env node
/**
 * Capture the screenshots for the landing page and the README.
 *
 *   node site/capture.mjs                          # against the public demo
 *   node site/capture.mjs --base http://localhost:3000
 *   node site/capture.mjs --only board,feld        # only these names (both devices)
 *   node site/capture.mjs --device phone           # only one device
 *   node site/capture.mjs --scale 2 --docs-only    # the README PNGs in 2x
 *   node site/capture.mjs --variants               # only the smaller copies, from shots/
 *   node site/capture.mjs --loops                  # only the loops
 *   node site/capture.mjs --stills                 # only the stills, no loops
 *
 * Drives a real instance with Playwright as the demo editor and hides the demo chrome. Each
 * shot exists in both themes for the devices it lists (meldung and feld are phone-only):
 *
 *   desktop – 1500×937, the board as the KP sees it → shots/desktop/<name>.webp
 *   phone   – 390×844 at 3x, scaled to 780 wide    → shots/phone/<name>.webp
 *
 * Night twins go to shots/dark/<device>/. Every picture also gets smaller copies at
 * shots/[dark/]<device>/<width>/<name>.webp (`widths` below), and the board writes the link
 * preview (shots/board.jpg). `--variants` captures nothing: it rebuilds the smaller copies from
 * the pictures already in shots/. The image names are the contract with `hero.img` and
 * `chapters.items[].img` in site/content/de.json – rename one here, rename it there.
 *
 * Loops: every site capture also records a few seconds of the app at work for the stills listed
 * in `loopScenes`, on the same device frame, named after the still they move →
 * loops/<device>/<name>.mp4 and loops/dark/<device>/<name>.mp4. The page names them in `LOOPS`
 * (index.template.html). Needs ffmpeg: on PATH, or FFMPEG=/path/to/ffmpeg. `--loops` records
 * only the loops, `--stills` only the stills; `--docs-only` and `--variants` record none.
 *
 * Against a non-public instance: set KP_RUECK_USER / KP_RUECK_PASS.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// Playwright lives in the frontend workspace; the repo root has no node_modules.
const { chromium } = await import('@playwright/test')
  .catch(() => import('../frontend/node_modules/@playwright/test/index.mjs'))

const HERE = dirname(fileURLToPath(import.meta.url))
const SHOTS = join(HERE, 'shots')
// The README images come out of the same page states – a shot with `docs:` writes both in one
// pass, so they cannot drift apart.
const DOCS_IMAGES = join(HERE, '..', 'docs', 'images')

const DEFAULT_BASE = 'https://demo.kp-rueck.ch'
// KP Rück sets no `viewport-fit=cover`: on a phone the app starts below the status bar and ends
// above the home indicator. The picture adds those gaps back (`pad`, in points – KP Front keeps
// the same 19/14 of its safe area), filled with the page's own colours, so the screen's rounded
// corner never cuts into the app's first line. (Playwright's `devices['iPhone 14']` is the Safari
// viewport, 390×664 – too short for an installed app.)
//
// `widths` are the smaller copies the page's `srcset` offers next to the full `width`. They
// follow the pictures' CSS widths times 1–3x pixel density (index.template.html, the `sizes`
// beside each `srcset`): the desk picture shows at 230–883 px, the phone at 130–310 px. Each
// width gives a near-whole-pixel height (1500 × 937 and 780 × 1754 scaled, ±0.06 px): the page
// lays a loaded picture out by its own ratio, so a rounded height would move what is below it.
// The template lists the same numbers – change both, then `--variants`. site/images.test.mjs
// fails on a listed file that is missing.
const DEVICES = {
  desktop: { viewport: { width: 1500, height: 937 }, mobile: false, width: 1500, widths: [501, 642, 762, 890, 999, 1271] },
  phone: { viewport: { width: 390, height: 844 }, mobile: true, scale: 3, width: 780, widths: [241, 354, 426, 547, 623], pad: { top: 19, bottom: 14 } },
}
// The encoding happens inside the Chromium Playwright ships anyway – no second dependency.
const WEBP_QUALITY = 0.8
// The one JPEG: link previews (og:image). WhatsApp, Facebook and friends show no WebP.
const OG_QUALITY = 0.82

const argv = process.argv.slice(2)
/** The value after `--name`; undefined when the flag is absent. A flag without a value throws. */
const arg = (name) => {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return undefined
  const value = argv[i + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`)
  return value
}
const base = (arg('base') || DEFAULT_BASE).replace(/\/$/, '')
const only = arg('only')?.split(',').map((s) => s.trim()).filter(Boolean)
// The README PNGs are viewed enlarged on GitHub and want 2x: the normal run first, then
// `--scale 2 --docs-only`.
const docsOnly = argv.includes('--docs-only')
const siteOnly = argv.includes('--site-only')
const variantsOnly = argv.includes('--variants')
const loopsOnly = argv.includes('--loops')
const stillsOnly = argv.includes('--stills')
if (loopsOnly && (stillsOnly || docsOnly || variantsOnly)) throw new Error('--loops cannot be combined with --stills, --docs-only or --variants')
const requestedTheme = arg('theme')
if (requestedTheme && !['light', 'dark'].includes(requestedTheme)) throw new Error('--theme must be light or dark')
const themes = requestedTheme ? [requestedTheme] : docsOnly ? ['light'] : ['light', 'dark']
if (docsOnly && (siteOnly || requestedTheme === 'dark')) throw new Error('--docs-only requires light theme and cannot be combined with --site-only')
// Desktop capture resolution: 1 for the page, 2 for the README images (see above).
const scale = Number(arg('scale') || 1)
if (arg('device') && !['desktop', 'phone'].includes(arg('device'))) throw new Error('--device must be desktop or phone')

/** Demo and runtime chrome that has no business in a marketing picture: the ribbon, the toasts
 *  and their «Alle schliessen» pill (`data-toast-layer`, frontend/lib/toast-layer.ts). */
const HIDE_CSS = `
  [data-demo-ribbon],
  [data-sonner-toaster],
  [data-toast-layer] { display: none !important; }
`

/** Fetches a tokenised share link through the signed-in session's API – the same endpoints the
 *  «Links & QR» sheet calls. */
const mintLink = async (page, path, method = 'POST') =>
  page.evaluate(
    async ([p, m]) => {
      const eventId = localStorage.getItem('kp-rueck-selected-event')
      const res = await fetch(`/backend-api${p}?event_id=${encodeURIComponent(eventId ?? '')}`, {
        method: m,
        credentials: 'include',
      })
      if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`)
      return res.json()
    },
    [path, method],
  )

/** The Feld door: open the link, type the four-digit code (the fourth digit submits), then pick
 *  the person. The demo sandbox gives Schneider Peter the running Einsatz with Trawa and pumps –
 *  the fullest Schadenplatz. */
const enterFeldAs = async (page, name) => {
  const { link } = await mintLink(page, '/api/feld/generate-link')
  const { code } = await mintLink(page, '/api/feld/access', 'GET')
  await page.goto(base + link, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(2500)
  await page.keyboard.type(String(code), { delay: 120 })
  await page.waitForTimeout(3000)
  await page.getByPlaceholder(/^Name suchen( …|\.\.\.)$/).fill(name)
  await page.locator('button').filter({ hasText: new RegExp(name) }).first().click()
  await page.waitForTimeout(2500)
}

/** The public intake form (phone calls, walk-ins), opened through its share link. */
const openIntake = async (page) => {
  const { link } = await mintLink(page, '/api/intake/generate-link')
  await page.goto(base + link, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3500)
}

/** The sample report on the intake form. `delay` types it key by key (the loop), 0 fills it. */
const INTAKE = [
  [/Adresse (suchen|eingeben)/i, 'Mühlemattstrasse 15, Oberwil'],
  [/Brennt im Keller/i, 'Wasser läuft über die Lichtschächte in den Heizungsraum'],
  [/Name der meldenden Person/i, 'Marina Kaufmann'],
  [/079/, '079 123 45 67'],
]
const fillIntake = async (page, delay = 0) => {
  for (const [i, [placeholder, text]] of INTAKE.entries()) {
    const field = page.getByPlaceholder(placeholder)
    if (delay) {
      await field.click()
      await field.pressSequentially(text, { delay })
      await page.waitForTimeout(250)
    } else {
      await field.fill(text)
    }
    // Enter takes the free-text address; a blur with the geocoder list open does not.
    if (i === 0) await field.press('Enter')
  }
}

/** The map starts on the whole region: zoom two notches onto the cluster, then park the pointer
 *  where it opens no hover card. */
const zoomMap = async (page, { x, y }) => {
  await page.mouse.move(x, y)
  for (let i = 0; i < 2; i++) {
    await page.mouse.wheel(0, -400)
    await page.waitForTimeout(700)
  }
  await page.mouse.move(1, 1)
  await page.waitForTimeout(2500)
}

/** The training page loads its Übungslage after the first paint: wait for the controls. They
 *  show only while an Übung is the selected Ereignis – the demo opens one per visit. Elsewhere
 *  (a fresh browser context selects nothing) the shot is skipped: the prep returns `false`. */
const waitForRegie = (page) =>
  page.getByText('Feld-Autopilot').first().waitFor({ timeout: 30000 }).then(() => true, () => false)

/** One shot = a route, the devices it is taken on, optionally a `prep` per device (a prep that
 *  returns `false` skips the shot with a warning).
 *  `hero` marks the picture the page shows first (desktop): it also gets the small version and
 *  the link-preview JPEG. */
const shots = [
  { name: 'board', path: '/', settle: 2500, devices: ['desktop', 'phone'], docs: 'dashboard', hero: true },
  {
    name: 'karte',
    path: '/map',
    settle: 4000,
    devices: ['desktop', 'phone'],
    docs: 'map-view',
    // The desk opens with the legend laid over the map: fold it, then zoom. The phone's map is a
    // band above the list and frames the cluster well as it opens.
    prep: {
      desktop: async (page) => {
        await page.getByRole('button', { name: 'Legende ausblenden' }).click().catch(() => {})
        await zoomMap(page, { x: 560, y: 505 })
      },
    },
  },
  {
    name: 'verlauf',
    path: '/',
    settle: 2500,
    devices: ['desktop', 'phone'],
    prep: {
      desktop: async (page) => {
        await page.getByRole('button', { name: /^Verlauf$/ }).first().click()
        await page.waitForTimeout(2000)
      },
      phone: async (page) => {
        await page.getByRole('button', { name: 'Mehr Optionen' }).click()
        await page.waitForTimeout(1200)
        await page.getByRole('button', { name: /^Verlauf$/ }).first().click()
        await page.waitForTimeout(2000)
      },
    },
  },
  {
    // The Übungs-Steuerung of the demo's own Übungslage: Feld-Autopilot, Übungstempo, the next
    // step and «Störung einspielen». The phone shows the same page.
    name: 'regie',
    path: '/training',
    settle: 2500,
    devices: ['desktop', 'phone'],
    prep: { desktop: waitForRegie, phone: waitForRegie },
  },
  {
    name: 'meldung',
    path: '/',
    settle: 1500,
    devices: ['phone'],
    // The public intake form (phone calls, walk-ins) through its share link, with a sample report
    // typed in but not sent – an empty form with a red mandatory field reads as an error.
    prep: {
      phone: async (page) => {
        await openIntake(page)
        await fillIntake(page)
        // No focus ring on the last field, and back to the top of the form.
        await page.evaluate(() => {
          document.activeElement?.blur()
          window.scrollTo(0, 0)
        })
        await page.waitForTimeout(600)
      },
    },
  },
  {
    name: 'feld',
    path: '/',
    settle: 1500,
    devices: ['phone'],
    // Inside the Schadenplatz, not the list: Meldung, Mannschaft, and what the Trupp can report.
    prep: {
      phone: async (page) => {
        await enterFeldAs(page, 'Schneider Peter')
        await page.locator('button').filter({ hasText: /strasse|gasse|weg|platz/i }).first().click()
        await page.waitForTimeout(3000)
      },
    },
  },
]

/** Signs in as the demo editor, or with KP_RUECK_USER / KP_RUECK_PASS; true on the demo. */
const login = async (page) => {
  const demoEditor = page.getByRole('button', { name: /Anmelden als Bearbeiter/i })
  const isDemo = await demoEditor.waitFor({ state: 'visible', timeout: 20000 }).then(() => true, () => false)
  if (isDemo) {
    await demoEditor.click()
    return true
  }
  const user = process.env.KP_RUECK_USER
  const pass = process.env.KP_RUECK_PASS
  if (!user || !pass) throw new Error('No demo login found – set KP_RUECK_USER / KP_RUECK_PASS')
  await page.fill('#username', user)
  await page.fill('#password', pass)
  await page.click('button[type=submit]')
  return false
}

/** True when `base` offers the demo sign-in: only there do the loops run (see captureLoops). */
const isDemoInstance = async (browser) => {
  const page = await browser.newPage()
  try {
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 })
    return await page.getByRole('button', { name: /Anmelden als Bearbeiter/i })
      .waitFor({ state: 'visible', timeout: 20000 }).then(() => true, () => false)
  } finally {
    await page.close()
  }
}

/** Opens the instance and signs in; on the demo every sign-in opens its own Demo-Lage.
 *  Returns true on the demo. */
const signIn = async (page) => {
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 })
  const isDemo = await login(page)
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 45000 })
  return isDemo
}

/** A browser context on device `d` in the app palette `theme`, the welcome dialog already seen
 *  (its key is DEMO_WELCOME_KEY in frontend/components/demo-banner.tsx), both set before React
 *  starts. `extra` adds or overrides context options. */
const newAppContext = async (browser, d, theme, extra = {}) => {
  const ctx = await browser.newContext({
    viewport: d.viewport,
    isMobile: d.mobile,
    hasTouch: d.mobile,
    locale: 'de-CH',
    timezoneId: 'Europe/Zurich',
    colorScheme: theme,
    ...extra,
  })
  await ctx.addInitScript((theme) => {
    try {
      localStorage.setItem('kp-rueck.demo-welcome.v2', '1')
      localStorage.setItem('theme', theme)
    } catch { /* private mode */ }
  }, theme)
  return ctx
}

/** Scales a capture to `width` and encodes it. `pad` adds gaps above and below (in points of a
 *  `points`-wide screen): the top one in `top` colour, the bottom one in the colour of the
 *  capture's last row. `page` is a blank tab – the app has nothing to do with it. The source is
 *  a lossless PNG, except for `--variants`, which scales the stored WebP (`from`). */
const encode = async (page, png, { width, type, quality, pad, points, from = 'image/png' }) => {
  const b64 = await page.evaluate(async ([src, width, type, quality, pad, points]) => {
    const img = new Image()
    img.src = src
    await img.decode()
    const k = width / img.naturalWidth
    const unit = pad ? width / points : 0
    const top = Math.round((pad?.top ?? 0) * unit)
    const bottom = Math.round((pad?.bottom ?? 0) * unit)
    const h = Math.round(img.naturalHeight * k)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = top + h + bottom
    const ctx = canvas.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, top, width, h)
    if (pad) {
      ctx.fillStyle = pad.color
      ctx.fillRect(0, 0, width, top)
      const [r, g, b] = ctx.getImageData(4, top + h - 1, 1, 1).data
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`
      ctx.fillRect(0, top + h, width, bottom)
    }
    return canvas.toDataURL(type, quality).split(',')[1]
  }, [`data:${from};base64,${png.toString('base64')}`, width, type, quality, pad ?? null, points ?? null])
  return Buffer.from(b64, 'base64')
}

/** The shots one device pass captures under the current flags. */
const planFor = (device) =>
  shots.filter((s) => s.devices.includes(device) && (!only || only.includes(s.name)))
    .filter((s) => !docsOnly || (device === 'desktop' && s.docs))

/** One device pass in one theme. Returns how many shots it took (skipped ones do not count). */
const capture = async (browser, device, theme) => {
  const d = DEVICES[device]
  const mine = planFor(device)
  if (!mine.length) return 0
  const dir = theme === 'dark' ? join(SHOTS, 'dark') : SHOTS
  mkdirSync(join(dir, device), { recursive: true })
  const ctx = await newAppContext(browser, d, theme, { deviceScaleFactor: d.scale ?? scale, reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  const encoder = await ctx.newPage()
  page.on('pageerror', (e) => console.warn('  ! page error:', String(e).slice(0, 120)))

  console.log(`→ ${base} (${device}, ${theme})`)
  await signIn(page)

  let taken = 0
  for (const shot of mine) {
    await page.goto(base + shot.path, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
    await page.waitForTimeout(shot.settle)
    if ((await shot.prep?.[device]?.(page)) === false) {
      console.warn(`  ! ${shot.name}: skipped – its page is not there on this instance`)
      continue
    }
    // Only now: a prep may navigate away, and the style tag would go with the old page.
    await page.addStyleTag({ content: HIDE_CSS })
    await page.waitForTimeout(250)
    // Always from the lossless PNG: scaling and the one lossy step happen together.
    const png = await page.screenshot({ type: 'png' })
    taken++
    // The status-bar gap takes the page's background, not whatever band the app draws first.
    const pad = d.pad && { ...d.pad, color: await page.evaluate(() => getComputedStyle(document.body).backgroundColor) }
    if (!docsOnly) {
      const write = async (file, opts, from = png) => {
        writeFileSync(join(dir, file), await encode(encoder, from, opts))
        console.log(`  ✓ ${file}`)
      }
      await write(join(device, `${shot.name}.webp`), { width: d.width, type: 'image/webp', quality: WEBP_QUALITY, pad, points: d.viewport.width })
      // The copies scale the padded full picture (still lossless), so they keep its ratio exactly.
      const full = d.pad ? await encode(encoder, png, { width: d.width, type: 'image/png', pad, points: d.viewport.width }) : png
      for (const width of d.widths) {
        mkdirSync(join(dir, device, String(width)), { recursive: true })
        await write(join(device, String(width), `${shot.name}.webp`), { width, type: 'image/webp', quality: WEBP_QUALITY }, full)
      }
      if (shot.hero && device === 'desktop' && theme === 'light') await write(`${shot.name}.jpg`, { width: d.width, type: 'image/jpeg', quality: OG_QUALITY })
    }
    if (shot.docs && device === 'desktop' && theme === 'light' && !siteOnly) {
      writeFileSync(join(DOCS_IMAGES, `${shot.docs}.png`), png)
      console.log(`  ✓ docs/images/${shot.docs}.png`)
    }
  }
  await ctx.close()
  return taken
}

// `--variants`: the smaller copies again, from the full pictures already in shots/ – after the
// `widths` changed, without capturing anything. Scaling a stored WebP re-encodes it once more;
// a capture writes its copies from the lossless PNG instead.
const writeVariants = async (browser) => {
  const ctx = await browser.newContext()
  const encoder = await ctx.newPage()
  for (const theme of themes) {
    for (const [device, d] of Object.entries(DEVICES)) {
      const dir = join(SHOTS, ...(theme === 'dark' ? ['dark'] : []), device)
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.webp') && (!only || only.includes(f.replace(/\.webp$/, ''))))) {
        const full = readFileSync(join(dir, file))
        for (const width of d.widths) {
          mkdirSync(join(dir, String(width)), { recursive: true })
          writeFileSync(join(dir, String(width), file), await encode(encoder, full, { width, type: 'image/webp', quality: WEBP_QUALITY, from: 'image/webp' }))
        }
        console.log(`  ✓ ${theme === 'dark' ? 'dark/' : ''}${device}/${file} → ${d.widths.join(', ')}`)
      }
    }
  }
  await ctx.close()
}


// ─── Loops ────────────────────────────────────────────────────────────────────
//
// A loop is the still of the same name, in motion: `prep` sets the scene off camera, `act` is
// what gets recorded – a few seconds, starting and ending at rest. Frames come from Chromium's
// screencast (only on repaint, each with its timestamp) and ffmpeg turns them into a constant
// 30 fps H.264 MP4 – the one format every phone plays muted inline. The screencast ignores
// deviceScaleFactor (frames come in CSS pixels), so the phone loop is scaled up to the still's
// width: same frame, a little softer. It covers the app only: the page lays it over the still
// below the status-bar gap and above the home-indicator gap (`.dev-ph .loop` in the template).
//
// Every sign-in on the demo opens its own Demo-Lage, so a take never sees another one's edits
// and needs no reset or undo. A screencast shows no mouse pointer: `POINTER` draws one (desk) or
// a touch ring (phone) into the page.
const LOOPS_DIR = join(HERE, 'loops')
const FFMPEG = process.env.FFMPEG || 'ffmpeg'
const LOOP_CRF = '30'

/** Draws the pointer the screencast leaves out: an arrow that follows the mouse – also through a
 *  native drag, which sends no mousemove – or, with touch, a ring where a finger lands. */
const POINTER = (touch) => {
  const el = document.createElement('div')
  el.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;display:none;'
  if (touch) {
    el.style.cssText += 'width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgba(120,120,120,.35);border:2px solid rgba(255,255,255,.8);transition:opacity .45s,transform .45s;'
  } else {
    el.innerHTML = '<svg width="22" height="26" viewBox="0 0 22 26"><path d="M1.5 1.5v20.2l5.1-4.9 3.4 7.6 3.6-1.6-3.3-7.4h7.1z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>'
  }
  const at = (e) => { el.style.display = 'block'; el.style.left = e.clientX + 'px'; el.style.top = e.clientY + 'px' }
  const mount = () => document.documentElement.appendChild(el)
  if (document.documentElement) mount(); else addEventListener('DOMContentLoaded', mount)
  if (touch) {
    addEventListener('pointerdown', (e) => {
      at(e)
      el.style.transition = 'none'; el.style.opacity = '1'; el.style.transform = 'scale(.6)'
      requestAnimationFrame(() => requestAnimationFrame(() => {
        el.style.transition = 'opacity .45s, transform .45s'; el.style.opacity = '0'; el.style.transform = 'scale(1.2)'
      }))
    }, true)
  } else {
    addEventListener('mousemove', at, true)
    addEventListener('dragover', at, true)
  }
}

/** Moves the mouse to (x, y) over about `ms` – slow enough to follow, unlike a bare move. */
const glide = async (page, from, to, ms = 600) => {
  const n = Math.max(2, Math.round(ms / 25))
  for (let i = 1; i <= n; i++) {
    const k = i / n
    const ease = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2
    await page.mouse.move(from.x + (to.x - from.x) * ease, from.y + (to.y - from.y) * ease)
    await page.waitForTimeout(16)
  }
}
const centre = async (locator) => {
  const b = await locator.boundingBox()
  if (!b) throw new Error('loop: an element of the scene is not on screen')
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

/** One loop per still it moves: `device` and `name` match the still (and LOOPS in the template),
 *  `path` and `prep` set the scene, `act` is the take. */
const loopScenes = [
  {
    // The board: a free person dragged onto the first incoming Einsatz – the card lights up as
    // the drop target, the person lands on it and moves from «Frei» to «Gebunden».
    device: 'desktop', name: 'board', path: '/',
    prep: async (page) => {
      await page.waitForTimeout(2500)
      await page.mouse.move(1080, 720)
    },
    act: async (page) => {
      // An empty spot below «Reko abgeschlossen»: the pointer rests there without a hover card.
      const rest = { x: 1080, y: 720 }
      const person = await centre(page.locator('[draggable="true"]').first())
      const card = await centre(page.getByRole('heading', { name: /Mühlemattstrasse 12/ }).first())
      await page.waitForTimeout(700)
      await glide(page, rest, person, 700)
      await page.waitForTimeout(250)
      await page.mouse.down()
      await glide(page, person, { x: card.x, y: card.y + 40 }, 900)
      await page.waitForTimeout(400)
      await page.mouse.up()
      await page.waitForTimeout(900)
      await glide(page, { x: card.x, y: card.y + 40 }, rest, 700)
      await page.waitForTimeout(1600)
    },
  },
  {
    // Feld: the Trupp reports «Angekommen» from its phone – confirmed in the sheet – and the
    // status steps on to «Einsatz beendet».
    device: 'phone', name: 'feld', path: '/',
    prep: async (page) => {
      await enterFeldAs(page, 'Schneider Peter')
      await page.locator('button').filter({ hasText: /strasse|gasse|weg|platz/i }).first().click()
      await page.waitForTimeout(3000)
    },
    act: async (page) => {
      const report = page.getByRole('button', { name: 'Angekommen melden' })
      await page.waitForTimeout(1200)
      await report.last().click()
      await page.waitForTimeout(1100)
      // The sheet's own button: the sheet is the last thing in the page.
      await report.last().click()
      await page.waitForTimeout(2600)
    },
  },
  {
    // Meldung: the intake form typed in, field by field, and not sent.
    device: 'phone', name: 'meldung', path: '/',
    prep: openIntake,
    act: async (page) => {
      await page.waitForTimeout(800)
      await fillIntake(page, 45)
      // Ends where the still stands: no focus ring, back at the top of the form.
      await page.evaluate(() => {
        document.activeElement?.blur()
        window.scrollTo({ top: 0, behavior: 'smooth' })
      })
      await page.waitForTimeout(1800)
    },
  },
]

/** The loop scenes the current flags select. */
const loopPlan = (devices) =>
  loopScenes.filter((s) => devices.includes(s.device) && (!only || only.includes(s.name)))

/** Records `act` from the screencast; returns the JPEG frames with their timestamps (s). */
const record = async (page, cdp, act) => {
  const frames = []
  cdp.on('Page.screencastFrame', (f) => {
    frames.push({ jpeg: Buffer.from(f.data, 'base64'), t: f.metadata.timestamp })
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {})
  })
  const v = page.viewportSize()
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: v.width, maxHeight: v.height })
  // The first frames repeat whatever the compositor last held: settle, then start the clock.
  await page.waitForTimeout(500)
  const start = Date.now() / 1000
  await act(page)
  const end = Date.now() / 1000
  await cdp.send('Page.stopScreencast')
  // The scene as it stood at `start`, then every frame after it.
  const first = frames.findLastIndex((f) => f.t <= start)
  return { frames: frames.slice(Math.max(first, 0)), start, end }
}

/** Frames → MP4, each frame held until the next one, `width` wide. */
const encodeLoop = ({ frames, start, end }, out, width) => {
  const dir = mkdtempSync(join(tmpdir(), 'kp-loop-'))
  try {
    let list = ''
    frames.forEach((f, i) => {
      writeFileSync(join(dir, `${i}.jpg`), f.jpeg)
      const from = Math.max(f.t, start)
      const to = i + 1 < frames.length ? frames[i + 1].t : end
      list += `file '${i}.jpg'\nduration ${Math.max(to - from, 0.001).toFixed(3)}\n`
    })
    list += `file '${frames.length - 1}.jpg'\n` // the concat demuxer drops the last duration without it
    writeFileSync(join(dir, 'list.txt'), list)
    execFileSync(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'),
      '-vf', `fps=30,scale=${width}:-2:flags=lanczos`,
      '-c:v', 'libx264', '-crf', LOOP_CRF, '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', out,
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Every selected loop in one theme. Returns how many it recorded. */
const captureLoops = async (browser, scenes, theme) => {
  let taken = 0
  for (const scene of scenes) {
    const d = DEVICES[scene.device]
    const output = join(LOOPS_DIR, ...(theme === 'dark' ? ['dark'] : []), scene.device)
    mkdirSync(output, { recursive: true })
    console.log(`→ ${base} (loop ${scene.device}/${scene.name}, ${theme})`)
    const ctx = await newAppContext(browser, d, theme, { deviceScaleFactor: 1 })
    await ctx.addInitScript(POINTER, d.mobile)
    try {
      const page = await ctx.newPage()
      page.on('pageerror', (e) => console.warn('  ! page error:', String(e).slice(0, 120)))
      // run() checked for the demo already; this guards the real data if the sign-in changed.
      if (!(await signIn(page))) throw new Error('Loop scene reached a non-demo sign-in – stopped')
      await page.goto(base + scene.path, { waitUntil: 'domcontentloaded', timeout: 60000 })
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
      await scene.prep(page)
      await page.addStyleTag({ content: HIDE_CSS })
      const cdp = await ctx.newCDPSession(page)
      const take = await record(page, cdp, () => scene.act(page))
      const file = join(output, `${scene.name}.mp4`)
      encodeLoop(take, file, d.width)
      taken++
      console.log(`  ✓ loops/${theme === 'dark' ? 'dark/' : ''}${scene.device}/${scene.name}.mp4  (${(take.end - take.start).toFixed(1)} s)`)
    } finally {
      await ctx.close()
    }
  }
  return taken
}

const run = async () => {
  if (variantsOnly) {
    const browser = await chromium.launch()
    try { await writeVariants(browser) } finally { await browser.close() }
    return console.log('Variants written. Rebuild with: node site/build.mjs')
  }
  if (only) {
    const names = shots.map((s) => s.name)
    const unknown = only.filter((n) => !names.includes(n))
    if (unknown.length) throw new Error(`--only: unknown ${unknown.join(', ')} (known: ${names.join(', ')})`)
  }
  const devices = arg('device') ? [arg('device')] : Object.keys(DEVICES)
  const stills = !loopsOnly
  let loops = !stillsOnly && !docsOnly ? loopPlan(devices) : []
  if (loopsOnly && !loops.length) throw new Error(`These flags select no loop (loops: ${loopScenes.map((s) => `${s.device}/${s.name}`).join(', ')})`)
  if (stills && !devices.some((d) => planFor(d).length)) throw new Error('These flags select no shot – nothing to capture')
  const browser = await chromium.launch()
  let taken = 0
  let recorded = 0
  try {
    // A real instance (signed in with KP_RUECK_USER) gets the stills only: a loop scene drags
    // people and reports status, which only a demo sign-in's own Demo-Lage may take.
    if (loops.length && !(await isDemoInstance(browser))) {
      if (loopsOnly) throw new Error(`--loops needs the demo sign-in, and ${base} offers none`)
      console.log(`Loops skipped: ${base} is not a demo`)
      loops = []
    }
    // Before the first page: a missing ffmpeg found after the stills would cost the whole run.
    if (loops.length) {
      try { execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' }) } catch {
        throw new Error(`The loops need ffmpeg: put it on PATH or set FFMPEG=/path/to/ffmpeg (or skip them with --stills)`)
      }
    }
    for (const theme of themes) {
      if (stills) for (const device of devices) taken += await capture(browser, device, theme)
      recorded += await captureLoops(browser, loops, theme)
    }
  } finally {
    await browser.close()
  }
  if (stills && !taken) throw new Error('No screenshot captured – every selected shot was skipped')
  console.log(`${taken} screenshots, ${recorded} loops captured. Rebuild with: node site/build.mjs`)
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
