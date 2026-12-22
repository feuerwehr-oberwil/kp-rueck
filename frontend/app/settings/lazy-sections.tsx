'use client'

/**
 * The sections of Einstellungen that are a component of their own, each in a lazy chunk: the page
 * opens on ONE section («Allgemein», on a phone «Dieses Gerät» – both in the page itself), and
 * the tables, forms and their form libraries of the others were in front of its first paint.
 *
 * The page calls `prefetchSection` on a nav row's hover and focus, and for every section once its
 * first screen stands: a section then opens at once, and still does after a deploy replaced the
 * chunks.
 */

import { lazySurface } from '@/lib/lazy-surface'

export const AuditLogSection = lazySurface(() => import('@/components/settings/audit-log-section').then((m) => m.AuditLogSection))
export const AuftragTemplateSettings = lazySurface(() => import('@/components/settings/auftrag-template-settings').then((m) => m.AuftragTemplateSettings))
export const ExcelImportSection = lazySurface(() => import('@/components/settings/excel-import-section').then((m) => m.ExcelImportSection))
export const FallbackSettings = lazySurface(() => import('@/components/settings/fallback-settings').then((m) => m.FallbackSettings))
export const IntegrationsSection = lazySurface(() => import('./integrations-section').then((m) => m.IntegrationsSection))
export const MaterialSettings = lazySurface(() => import('@/components/settings/material-settings').then((m) => m.MaterialSettings))
export const PersonnelSettings = lazySurface(() => import('@/components/settings/personnel-settings').then((m) => m.PersonnelSettings))
export const PrinterSettings = lazySurface(() => import('@/components/settings/printer-settings').then((m) => m.PrinterSettings))
export const TelemetrySettings = lazySurface(() => import('@/components/settings/telemetry-settings').then((m) => m.TelemetrySettings))
export const UserSettings = lazySurface(() => import('@/components/settings/user-settings').then((m) => m.UserSettings))
export const VehicleSettings = lazySurface(() => import('@/components/settings/vehicle-settings').then((m) => m.VehicleSettings))

/** The page's section id → the chunk it shows. */
const SECTION_SURFACES = {
  audit: AuditLogSection,
  auftragTemplates: AuftragTemplateSettings,
  fallback: FallbackSettings,
  import: ExcelImportSection,
  integrations: IntegrationsSection,
  materials: MaterialSettings,
  personnel: PersonnelSettings,
  printer: PrinterSettings,
  telemetry: TelemetrySettings,
  users: UserSettings,
  vehicles: VehicleSettings,
} satisfies Record<string, { prefetch: () => Promise<void> }>

/** Resolves once the section can be shown; at once for one that is in the page itself. */
export async function prefetchSection(id: string) {
  if (id in SECTION_SURFACES) await SECTION_SURFACES[id as keyof typeof SECTION_SURFACES].prefetch()
}
