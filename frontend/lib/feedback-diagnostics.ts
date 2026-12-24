// The Diagnose-Datei: the part of a Fehlerbericht that makes it actionable.
//
// Everything else on the Fehlerberichte card is prose — what the operator typed and a
// five-line technical block. That is enough to say «es ist abgestürzt» and not enough to find
// anything, so every such report used to cost a round trip that begins «hast du die genaue
// Fehlermeldung». By then the board has been reloaded and the moment is gone. This module is
// that round trip, answered in advance: it asks the station's own server for the crash traces
// it has been holding (backend/app/telemetry/recent.py) and hands the operator a file to
// attach.
//
// It is a FILE and not more text in the mail body for one reason: a mailto: URL carries the
// body as a percent-encoded query string, and browsers and mail clients truncate it — some
// silently, around 2 kB. A stack trace is exactly the thing that would be cut. A file is also
// what a GitHub issue wants, and what the operator can read before deciding to send.
//
// Nothing here decides what the file CONTAINS: the server built and sanitised it. The rule
// that the app never shows the operator one thing and sends another holds by construction,
// because this downloads what it displays.

import type { Sparse } from '@/lib/api/wire'
import { getApiUrl } from '@/lib/env'
import { localDay } from '@/lib/local-day'

/** What the server hands back (`GET /api/diag/export`); an error entry carries `release` and
 *  `device` only when the client sent them. */
export type DiagnosticsBundle = Sparse<'DiagnosticsExport'>

/** `kp-rueck-diagnose-2026-09-10.json` — dated, so two of them in a Downloads folder are
 *  distinguishable, and prefixed with the app so a maintainer holding both apps' files can
 *  tell them apart before opening either. The day is the one of the server's stamp (UTC) as
 *  this device counts it, and today when the stamp is missing or does not parse. */
function diagnosticsFilename(bundle: Pick<DiagnosticsBundle, 'app' | 'generatedAt'>): string {
  const generated = new Date(bundle.generatedAt)
  const day = localDay(Number.isNaN(generated.getTime()) ? new Date() : generated)
  return `${bundle.app}-diagnose-${day}.json`
}

/** Fetch the bundle. Rejects like any other API call — the caller decides what a failure
 *  means, and on the card it means "offer the routes that need no server". */
export async function fetchDiagnostics(): Promise<DiagnosticsBundle> {
  const res = await fetch(`${getApiUrl()}/api/diag/export`, { credentials: 'include' })
  if (!res.ok) throw new Error(String(res.status))
  const bundle: unknown = await res.json()
  return bundle as DiagnosticsBundle
}

/** Save the bundle to the device. Returns the filename so the UI can name it in the note that
 *  tells the operator what to attach — «hänge die Diagnose-Datei an» is only useful if it
 *  matches what actually landed in Downloads.
 *
 *  The object URL is revoked on the next tick rather than immediately: some browsers navigate
 *  to it asynchronously and a synchronous revoke races the download away. */
export function saveDiagnostics(bundle: DiagnosticsBundle): string {
  const name = diagnosticsFilename(bundle)
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
  return name
}
