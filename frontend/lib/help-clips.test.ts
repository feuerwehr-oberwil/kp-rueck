/**
 * The help → clip map names help headings by id. The help text changes in its own PRs, so
 * these tests catch a heading that was renamed or removed under the map.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { DEFAULT_CLIPS_URL, HELP_CLIPS, clipSiteHref, helpHeadingId, resolveClipsUrl } from './help-clips'

/** The ids the help page gives its `##` and `###` headings, from one help file. */
function headingIds(file: string): Set<string> {
  const text = readFileSync(resolve(__dirname, '../public/content/help', file), 'utf8')
  return new Set([...text.matchAll(/^#{2,3}\s+(.+)$/gm)].map((m) => helpHeadingId(m[1])))
}

describe('HELP_CLIPS', () => {
  it.each([
    ['de', 'index.md'],
    ['fr', 'index.fr.md'],
  ] as const)('names only headings that exist in the %s help', (lang, file) => {
    const ids = headingIds(file)
    expect(HELP_CLIPS.map((e) => e[lang]).filter((id) => !ids.has(id))).toEqual([])
  })

  it('maps each heading once', () => {
    const keys = HELP_CLIPS.flatMap((e) => [e.de, e.fr])
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('resolveClipsUrl', () => {
  it('uses the central site when CLIPS_URL is unset or blank', () => {
    expect(resolveClipsUrl(undefined)).toBe(DEFAULT_CLIPS_URL)
    expect(resolveClipsUrl('  ')).toBe(DEFAULT_CLIPS_URL)
  })

  it('switches the links off with `off`', () => {
    expect(resolveClipsUrl('off')).toBeNull()
    expect(resolveClipsUrl(' OFF ')).toBeNull()
  })

  it('takes a station URL as configured', () => {
    expect(resolveClipsUrl(' https://clips.example.ch/kp/ ')).toBe('https://clips.example.ch/kp/')
  })

  it('reads a value that is not an http(s) URL as unset', () => {
    expect(resolveClipsUrl('lernen.example.ch')).toBe(DEFAULT_CLIPS_URL)
    expect(resolveClipsUrl('javascript:alert(1)')).toBe(DEFAULT_CLIPS_URL)
    expect(resolveClipsUrl('https://example.ch:99999')).toBe(DEFAULT_CLIPS_URL)
  })
})

describe('clipSiteHref', () => {
  it('opens the player on KP Rück, on one clip when given', () => {
    expect(clipSiteHref(DEFAULT_CLIPS_URL)).toBe('https://lernen.kp-front.ch/?app=rueck')
    expect(clipSiteHref(DEFAULT_CLIPS_URL, 'auftrage-ueberblick')).toBe(
      'https://lernen.kp-front.ch/?app=rueck&clip=auftrage-ueberblick',
    )
  })

  it('keeps a station URL\'s own path and query', () => {
    expect(clipSiteHref('https://clips.example.ch/kp/player.html?v=2', 'auftrage-ueberblick')).toBe(
      'https://clips.example.ch/kp/player.html?v=2&app=rueck&clip=auftrage-ueberblick',
    )
  })
})
