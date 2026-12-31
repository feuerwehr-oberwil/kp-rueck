import { expect, it, vi } from 'vitest'

import { ExportsApi } from './resources/exports'

it('gives every export a time limit', async () => {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', fetchMock)
  const api = new ExportsApi()
  const file = new File(['x'], 'x.xlsx')
  await Promise.all([
    api.downloadImportTemplate(), api.previewExcelImport(file), api.executeExcelImport(file), api.exportAllData(),
    api.exportEventAudit('e'), api.exportEventReport('e'), api.exportEventEinsaetze('e'), api.exportEventLageblatt('e'),
  ])
  expect(fetchMock).toHaveBeenCalledTimes(8)
  for (const [, init] of fetchMock.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal)
  vi.unstubAllGlobals()
})
