/**
 * WhatsApp Formatter Utility
 *
 * Formats operation/incident data into a WhatsApp-compatible message. The order,
 * emojis and labels live in an editable template (settings); this builder only
 * renders each section's *content* into token values. See message-template.ts.
 */

import type { VehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import { type Operation, type Material } from "@/lib/contexts/operations-context"
import { translateOutsideReact } from "@/lib/i18n-messages"
import { getIncidentTypeLabel } from "@/lib/incident-types"
import { notesText } from "@/lib/notes"
import { type ApiRekoReportResponse } from "@/lib/api-client"
import { sortCrewByLeader } from "@/lib/crew-order"
import { vehicleLabel } from "@/lib/vehicle-label"
import { plainName, type PersonText } from "@/lib/person-label"
import {
  renderMessageTemplate,
  DEFAULT_WHATSAPP_INCIDENT_TEMPLATE,
} from "@/lib/message-template"

interface FormatWhatsAppMessageOptions {
  operation: Operation
  materials: Material[]
  /** `"unreadable"`: a report is filed but did not load. The text then says so, because
   *  a message without its dangers looks like one that has none. */
  rekoReport?: ApiRekoReportResponse | "unreadable" | null
  vehicleDrivers?: VehicleDrivers
  /** Auftrag context to prepend (route name + stop position), when grouped. */
  auftrag?: { name: string; stopPos: number; stopTotal: number } | null
  /** Editable template; falls back to the built-in default when omitted. */
  template?: string
  /** How a person is named (`usePersonNaming().text`, the Kennung for a namesake). */
  personText?: PersonText
}

/** A vehicle as the message names it: the incident's own, or the Auftrag's. */
interface MessageVehicle {
  vehicleId: string
  name: string
  callsign?: string | null
  driverStay?: boolean
}

/** Render the assigned-vehicles section content (without the leading emoji). */
function buildVehicles(
  vehicles: readonly MessageVehicle[],
  zuFuss: boolean,
  vehicleDrivers: VehicleDrivers | undefined,
  personText: PersonText,
): string {
  // A "zu Fuss" incident has no vehicle on purpose — surface that explicitly
  // instead of leaving the section blank, so the crew knows they go on foot.
  if (vehicles.length === 0) return zuFuss ? "🚶 Zu Fuss" : ""
  const vehicleLines = vehicles.map(({ vehicleId, name: vehicleName, callsign, driverStay }) => {
    const driver = vehicleDrivers?.get(vehicleId)
    const parts = [vehicleLabel({ name: vehicleName, callsign })]
    if (driver) parts.push(`Fahrer: ${personText(driver)}`)
    // With a driver map in hand, a vehicle nobody drives says so — the crew
    // reading this must not assume somebody is behind the wheel. Without a map
    // nothing is known and nothing is claimed.
    else if (vehicleDrivers) parts.push("⚠ ohne Fahrer")
    if (driverStay !== undefined) {
      parts.push(driverStay ? "📍 bleibt vor Ort" : "↩ kehrt zurück")
    }
    return parts.length > 1
      ? `${parts[0]} (${parts.slice(1).join(", ")})`
      : parts[0]
  })
  return vehicleLines.join(", ")
}

/** Render the assigned-materials section content (without the leading emoji). */
function buildMaterials(materialIds: readonly string[], materials: Material[]): string {
  if (materialIds.length === 0) return ""
  const materialList = materialIds.map((matId) => {
    const material = materials.find((m) => m.id === matId)
    if (material) {
      const category = material.category ? ` (${material.category})` : ""
      return `${material.name}${category}`
    }
    // Material was deleted after assignment — show a readable placeholder
    // rather than leaking a raw UUID into the WhatsApp message.
    return "Unbekanntes Material"
  })
  return materialList.join(", ")
}

/** Render the whole Reko block (incl. its "🔍 *REKO*" header), or "" when none. */
function buildReko(rekoReport: FormatWhatsAppMessageOptions["rekoReport"]): string {
  if (rekoReport === "unreadable") return "🔍 *REKO*\n⚠️ Reko-Bericht nicht geladen – Gefahren beim KP nachfragen"
  if (!rekoReport || rekoReport.is_draft) return ""
  const lines: string[] = [`🔍 *REKO*`]

  if (rekoReport.dangers_json) {
    const dangers: string[] = []
    if (rekoReport.dangers_json.fire) dangers.push("🔥 Feuer")
    if (rekoReport.dangers_json.fire_danger) dangers.push("🔥 Brandgefahr")
    if (rekoReport.dangers_json.explosion) dangers.push("💥 Explosion")
    if (rekoReport.dangers_json.collapse) dangers.push("⚠️ Einsturz")
    if (rekoReport.dangers_json.chemical) dangers.push("☢️ Gefahrstoffe")
    if (rekoReport.dangers_json.electrical) dangers.push("⚡ Elektrisch")
    if (dangers.length > 0) lines.push(`⚠️ ${dangers.join(", ")}`)
    if (rekoReport.dangers_json.other_notes && rekoReport.dangers_json.other_notes.trim()) {
      lines.push(`_${rekoReport.dangers_json.other_notes}_`)
    }
  }

  if (rekoReport.summary_text && rekoReport.summary_text.trim()) {
    lines.push(rekoReport.summary_text)
  }
  if (rekoReport.additional_notes && rekoReport.additional_notes.trim()) {
    lines.push(`📌 ${rekoReport.additional_notes}`)
  }

  if (rekoReport.effort_json) {
    const effort = rekoReport.effort_json
    const effortParts: string[] = []
    if (effort.vehicles_needed && effort.vehicles_needed.length > 0) {
      effortParts.push(`🚗 ${effort.vehicles_needed.join(", ")}`)
    }
    if (effort.equipment_needed && effort.equipment_needed.length > 0) {
      effortParts.push(`🔧 ${effort.equipment_needed.join(", ")}`)
    }
    if (effortParts.length > 0) lines.push(effortParts.join(" • "))
  }

  return lines.join("\n")
}

/**
 * Format an operation for WhatsApp sharing.
 * Uses WhatsApp markdown syntax and emojis for better readability.
 */
/** Crew as one line, with the Einsatzleiter (by personnel id) marked. */
function formatCrew(
  crew: readonly { personnelId: string; name: string }[],
  leaderId: string | null,
  personText: PersonText,
): string {
  if (crew.length === 0) return ""
  // EL first (decision 23): the message is read on a phone, where a long crew
  // line wraps — «wen rufe ich an» must not be somewhere in the middle of it.
  return sortCrewByLeader(crew, leaderId)
    .map((member) => (leaderId && member.personnelId === leaderId ? `EL ${personText(member)}` : personText(member)))
    .join(", ")
}

export function formatWhatsAppMessage({
  operation,
  materials,
  rekoReport,
  vehicleDrivers,
  auftrag,
  template,
  personText = plainName,
}: FormatWhatsAppMessageOptions): string {
  // de-CH on purpose: this text goes to the crew's WhatsApp group, and the
  // message template around it is German whatever this device's UI language.
  const timestamp = new Date().toLocaleString("de-CH", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })

  // A grouped incident's crew/vehicles/materials live on the Auftrag, so its own
  // arrays are empty — merge the route's resources in before composing, or the
  // message dispatches with no crew/vehicle/material.
  const groupResources = operation.auftragResources
  const crew = [
    ...operation.crew,
    ...(groupResources?.personnel ?? []).map((p) => ({ personnelId: p.resourceId, name: p.name })),
  ]
  const vehicles: MessageVehicle[] = [
    ...operation.vehicles,
    ...(groupResources?.vehicles ?? []).map((v) => ({ vehicleId: v.resourceId, name: v.name, callsign: v.callsign, driverStay: v.driverStay })),
  ]
  const materialIds = [...operation.materials, ...(groupResources?.materials ?? []).map((m) => m.resourceId)]

  // A stop owns no people — the route does — so a grouped incident takes its
  // Einsatzleiter from the Auftrag. «EL» goes out as the same two letters the
  // board shows and the radio says.
  const leaderId = groupResources?.personnel.find((p) => p.isLeader)?.resourceId ?? operation.leaderId ?? null

  const values: Record<string, string> = {
    type: getIncidentTypeLabel(operation.incidentType).toUpperCase(),
    location: operation.location?.trim() || "",
    notes: operation.notes?.trim() || "",
    contact: operation.contact?.trim() || "",
    internal_notes: notesText(operation.noteEntries, translateOutsideReact("notes.takenOver")),
    vehicles: buildVehicles(vehicles, operation.zuFuss, vehicleDrivers, personText),
    crew: formatCrew(crew, leaderId, personText),
    materials: buildMaterials(materialIds, materials),
    reko: buildReko(rekoReport),
    timestamp,
  }

  const body = renderMessageTemplate(template || DEFAULT_WHATSAPP_INCIDENT_TEMPLATE, values)
  // Prepend the Auftrag context so the recipient sees this is one stop of an Auftrag.
  return auftrag
    ? `📋 Auftrag «${auftrag.name}» · Stopp ${auftrag.stopPos}/${auftrag.stopTotal}\n\n${body}`
    : body
}
