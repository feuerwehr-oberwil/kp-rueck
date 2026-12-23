import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { THEME_COLOR, applyThemeColor } from '@/lib/theme-color'

const FRONTEND = resolve(__dirname, '..')

const oklab = ([L, C, h]: number[]) => [L, C * Math.cos((h * Math.PI) / 180), C * Math.sin((h * Math.PI) / 180)]

/** oklab → sRGB hex, the conversion the constants were taken from. */
function oklabToHex([L, a, b]: number[]): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  const enc = (x: number) => {
    const v = x > 0.0031308 ? 1.055 * x ** (1 / 2.4) - 0.055 : 12.92 * x
    return Math.round(255 * Math.min(1, Math.max(0, v))).toString(16).padStart(2, '0')
  }
  return `#${lin.map(enc).join('')}`
}

/** The first `--name` of a CSS block that starts with `selector {`, in oklab. */
function colorOf(css: string, selector: string, name: string): number[] {
  const block = css.slice(css.indexOf(`${selector} {`))
  const m = block.match(new RegExp(`--${name}:\\s*oklch\\(([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)\\)`))
  if (!m) throw new Error(`no --${name} under ${selector}`)
  return oklab(m.slice(1).map(Number))
}
const backgroundOf = (css: string, selector: string) => oklabToHex(colorOf(css, selector, 'background'))

describe('theme-color', () => {
  afterEach(() => {
    document.head.innerHTML = ''
  })

  it('is the page background of each scheme (no drift from globals.css)', () => {
    const css = readFileSync(resolve(FRONTEND, 'app/globals.css'), 'utf8')
    expect(THEME_COLOR.light).toBe(backgroundOf(css, ':root'))
    expect(THEME_COLOR.dark).toBe(backgroundOf(css, '.dark'))
  })

  it('is the amber of the page head under it while the connection is lost', () => {
    const css = readFileSync(resolve(FRONTEND, 'app/globals.css'), 'utf8')
    const shares = [...css.matchAll(/data-page-head\] \{\s*background-color: color-mix\(in oklab, var\(--warning(?:-deep)?\) (\d+)%/g)].map((m) => Number(m[1]) / 100)
    const amber = (selector: string, share: number, name = 'warning') => {
      const page = colorOf(css, selector, 'background')
      return oklabToHex(colorOf(css, selector, name).map((x, i) => x * share + page[i] * (1 - share)))
    }
    expect(THEME_COLOR.lightLost).toBe(amber(':root', shares[0]))
    expect(THEME_COLOR.darkLost).toBe(amber('.dark', shares[1], 'warning-deep'))
  })

  it('is ONE meta, set before first paint, with Front\'s installed-app tags and no status-bar-style', () => {
    const layout = readFileSync(resolve(FRONTEND, 'app/layout.tsx'), 'utf8')
    expect(layout.match(/<meta name="theme-color"/g)).toHaveLength(1)
    expect(layout).not.toContain('themeColor:')
    expect(layout).not.toMatch(/appleWebApp:/)
    expect(layout).not.toMatch(/statusBarStyle:/)
    expect(layout).toContain("'apple-mobile-web-app-capable': 'yes'")
    expect(layout).toContain('<ThemeColorSync />')
  })

  it('boot script picks the stored scheme, the phone\'s under «System», before React runs', () => {
    const layout = readFileSync(resolve(FRONTEND, 'app/layout.tsx'), 'utf8')
    const src = layout.match(/const THEME_COLOR_BOOT = `([^`]+)`/)![1]
      .replace("${THEME_COLOR.dark}", THEME_COLOR.dark)
      .replace("${THEME_COLOR.light}", THEME_COLOR.light)
    const run = (stored: string | null, phoneDark: boolean) => {
      document.head.innerHTML = '<meta name="theme-color" content="#000000">'
      if (stored) localStorage.setItem('theme', stored)
      else localStorage.removeItem('theme')
      const matchMedia = () => ({ matches: phoneDark }) as MediaQueryList
      new Function('localStorage', 'matchMedia', 'document', src)(localStorage, matchMedia, document)
      return document.querySelector('meta[name="theme-color"]')!.getAttribute('content')
    }
    expect(run('dark', false)).toBe(THEME_COLOR.dark)
    expect(run('light', true)).toBe(THEME_COLOR.light)
    expect(run('system', true)).toBe(THEME_COLOR.dark)
    expect(run(null, false)).toBe(THEME_COLOR.light)
    localStorage.removeItem('theme')
  })

  it('rewrites every theme-color meta to the scheme the app shows', () => {
    document.head.innerHTML = `
      <meta name="theme-color" media="(prefers-color-scheme: light)" content="${THEME_COLOR.light}">
      <meta name="theme-color" media="(prefers-color-scheme: dark)" content="${THEME_COLOR.dark}">`
    applyThemeColor('dark')
    const values = [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.getAttribute('content'))
    expect(values).toEqual([THEME_COLOR.dark, THEME_COLOR.dark])
  })
})
