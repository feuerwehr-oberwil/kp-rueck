"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { apiClient } from "@/lib/api-client"
import type { Material, Operation, OperationStatus } from "@/lib/contexts/operations-context"
import type { ApiMaterialReturnResponse } from "@/lib/api-client"
import type { IncidentGroup } from "@/lib/types/groups"
import { findAuftragForStop } from "@/lib/kanban-utils"
import { translateOutsideReact } from "@/lib/i18n-messages"
import { toast } from "sonner"

interface UseCompletionMaterialOptions {
  /** The completion gate's card (`gate.operationId`), and the card itself once the store has it. */
  materialDecisionOperationId: string | null
  materialDecisionOperation: Operation | null
  /** The completion waits for «Abschliessen» (`holdStatusMove`): resolving makes the move. */
  held: boolean
  /** Closing this stop closes its Auftrag (`routeClosesWith`, the server's rule): only then is the
   *  route's Geräte asked about. The stop's own are asked about on every stop. */
  closesRoute: boolean
  groups: IncidentGroup[]
  materials: Material[]
  changeStatusToTop: (operationId: string, status: OperationStatus, extraUpdates?: Partial<Operation>) => Promise<boolean>
  removeMaterial: (operationId: string, materialId: string) => unknown
  unassignGroupResource: (groupId: string, assignmentId: string) => unknown
  /** Close the completion gate: called as «Abschliessen» starts, before the completion write. */
  onResolved: () => void
}

type Answers = Record<string, "magazin" | "vorort">

/** What the Rapport says per material id. */
function rapportAnswers(data: ApiMaterialReturnResponse): Answers {
  const answers: Answers = {}
  // `returned` also carries the units nobody answered — those are still
  // open questions and must stay unmarked, or the gate would claim the
  // crew said "Magazin" about a unit it never looked at.
  for (const unit of data.returned) {
    if (unit.answered && unit.material_id) answers[unit.material_id] = "magazin"
  }
  // `left_on_site` needs no `answered` check: saying where a unit stays
  // IS the answer. `used: null` next to `left_on_site: true` is the crew
  // answering one question and not the other, not an untouched row.
  for (const unit of data.left_on_site) {
    if (unit.material_id) answers[unit.material_id] = "vorort"
  }
  return answers
}

type RapportDecision = { material_id: string; left_on_site: boolean }

/** «Erneut senden», perhaps much later: an answer somebody gave since (`seen` is what the gate
 *  showed) stays. Resolves with the decisions left out for that. */
async function recordAgain(operationId: string, decisions: RapportDecision[], seen: Answers): Promise<RapportDecision[]> {
  const now = rapportAnswers(await apiClient.getRapportMaterialReturn(operationId, { includeDraft: true }))
  const changed = decisions.filter(({ material_id, left_on_site }) => {
    const answer = now[material_id]
    // No answer: the completion released the unit, or nobody was asked. Nothing to protect.
    return answer !== undefined && answer !== seen[material_id] && answer !== (left_on_site ? "vorort" : "magazin")
  })
  const open = decisions.filter((decision) => !changed.includes(decision))
  if (open.length > 0) await apiClient.applyRapportMaterialDecisions(operationId, open)
  return changed
}

/**
 * The completion gate's material question: «Vor Ort oder ins Magazin?» per unit, prefilled from
 * the Schadenplatz-Rapport. Used by `useIncidentStatusWorkflow`, which spreads the result into
 * its controller.
 */
export function useCompletionMaterial({
  materialDecisionOperationId,
  materialDecisionOperation,
  held,
  closesRoute,
  groups,
  materials,
  changeStatusToTop,
  removeMaterial,
  unassignGroupResource,
  onResolved,
}: UseCompletionMaterialOptions) {
  const [materialDecisions, setMaterialDecisions] = useState<Answers>({})
  // What the Schadenplatz-Rapport already answered, per material id, plus who
  // answered it. The crew ticked "vor Ort verblieben" unit by unit at the
  // scene; asking the same question again at completion is asking somebody who
  // was not there to overrule somebody who was.
  const [materialAnswers, setMaterialAnswers] = useState<Answers>({})
  const [materialRapportBy, setMaterialRapportBy] = useState<string | null>(null)
  // Was that rapport filed, or is it still a draft the crew never submitted?
  // The gate reads both (§18.23) and must say which it is reading.
  const [materialRapportIsDraft, setMaterialRapportIsDraft] = useState(false)
  // The rapport answers are on their way: «Abschliessen» waits («Rapport wird geladen …»).
  const [materialAnswersLoading, setMaterialAnswersLoading] = useState(false)

  // Prefill the gate from a submitted rapport instead of asking from scratch.
  // The fetch lives here rather than in `promptMaterialDecision` so the trigger
  // stays synchronous — the gate must open the instant the card moves, and the
  // crew's answers land in it a moment later rather than delaying it.
  useEffect(() => {
    setMaterialDecisions({})
    setMaterialAnswers({})
    setMaterialRapportBy(null)
    setMaterialRapportIsDraft(false)
    setMaterialAnswersLoading(false)
    if (!materialDecisionOperationId) return

    let cancelled = false
    setMaterialAnswersLoading(true)
    void (async () => {
      try {
        // `includeDraft` (§18.23): a crew that filled the checklist and never
        // pressed *Rapport abschliessen* on a phone in the rain has answered
        // the question anyway, and asking the operator from scratch is exactly
        // the complaint. Nothing is auto-applied — the operator still confirms,
        // which is what makes reading a draft safe here. The release list in
        // the incident detail does NOT pass it: its click releases assignments.
        const data = await apiClient.getRapportMaterialReturn(materialDecisionOperationId, { includeDraft: true })
        if (cancelled) return
        const answers = rapportAnswers(data)
        setMaterialAnswers(answers)
        const hasAnswers = Object.keys(answers).length > 0
        setMaterialRapportBy(hasAnswers ? data.rapport_by : null)
        setMaterialRapportIsDraft(hasAnswers && data.rapport_is_draft)
      } catch (error) {
        // A gate that fails open is right here: no prefill, ask everything, the
        // way it worked before the rapport existed.
        console.error("Failed to load rapport material answers:", error)
      } finally {
        if (!cancelled) setMaterialAnswersLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [materialDecisionOperationId])

  const materialDecisionItems = useMemo(() => {
    if (!materialDecisionOperation) return []
    // A stop's route Geräte are its Auftrag's (`auftragResources`, resolved through the routes'
    // stopIds – a just-added stop has not been told about its group yet).
    // Before the route closes its units are not asked about — see `asksAboutMaterial`.
    // Leaving them out here is what makes that true rather than merely written
    // down: `resolveMaterialDecision` iterates this list, so the route's Geräte
    // stay on the route. The stop's own units are asked about on every stop.
    const route = closesRoute ? materialDecisionOperation.auftragResources : null
    // One row per physical unit: after «Wir übernehmen» a unit can be on the stop AND on the
    // route (`mirror_to_auftrag` copies, it does not move), and one answer covers both rows –
    // `assignmentId` is the route's row, `onStop` the stop's.
    const rows = new Map<string, { id: string; assignmentId: string | null; onStop: boolean }>()
    for (const material of route?.materials ?? []) {
      rows.set(material.resourceId, { id: material.resourceId, assignmentId: material.assignmentId, onStop: false })
    }
    for (const id of materialDecisionOperation.materials) {
      rows.set(id, { id, assignmentId: rows.get(id)?.assignmentId ?? null, onStop: true })
    }

    return [...rows.values()].map((row) => {
      // A consumable has no "vor Ort" state at all — it was used or it was not,
      // and either way it does not come back (decision 26). So it is never an
      // open question, and it must not be one of the answers the operator is
      // asked to give.
      const consumable = Boolean(materials.find((material) => material.id === row.id)?.consumable)
      const answer = consumable ? "magazin" : materialAnswers[row.id]
      return {
        ...row,
        consumable,
        answer: answer ?? null,
        source: consumable ? ("consumable" as const) : answer ? ("rapport" as const) : null,
      }
    })
  }, [closesRoute, materialAnswers, materialDecisionOperation, materials])

  /** How many units the operator genuinely still has to decide. */
  const materialDecisionOpenCount = materialDecisionItems.filter((item) => item.source === null).length

  /** The operator's own click wins; the rapport answers what they left alone. Null = nobody
   *  answered: never «Magazin» by default (hunt 2026-11-24) – a pump still running at a
   *  Schadenplatz must not be booked as returned because nobody asked. */
  const materialChoice = useCallback(
    (item: { id: string; answer: "magazin" | "vorort" | null }): "magazin" | "vorort" | null =>
      materialDecisions[item.id] ?? item.answer ?? null,
    [materialDecisions],
  )
  /** Units with no answer yet – «Abschliessen» waits for them (and for the rapport read). */
  const materialUnanswered = materialDecisionItems.filter((item) => materialChoice(item) === null).length

  /**
   * «Abschliessen»: closes the gate, makes a held completion, and – only once the server took
   * it – books the material answers. Resolves with what was booked, or null when the completion
   * was refused: then nothing is written, the card is back where it was and the store's status
   * toast says so (hunt follow-up 25.11.).
   */
  const resolveMaterialDecision = useCallback(async () => {
    if (!materialDecisionOperation) return { returned: [] as string[], kept: [] as string[] }
    // Read before the gate closes and before the completion write empties the card.
    const operationId = materialDecisionOperation.id
    const auftrag = findAuftragForStop(groups, materialDecisionOperation)
    const answered = materialDecisionItems.map((item) => ({ item, choice: materialChoice(item) }))
    onResolved()

    // A held completion happens now, and first: the server frees crew and vehicles in
    // that write. A refused one leaves everything as it was.
    if (held && !(await changeStatusToTop(operationId, "complete"))) return null

    // Write the confirmed answers back into the rapport: «Vor Ort» persists as
    // `left_on_site` (so the Restliste / Abholliste show the unit), «Magazin»
    // clears a crew's earlier tick. Fire-and-forget on purpose — an incident
    // that never had a rapport has nothing to record (the server answers
    // `applied: false`), and the board release below is independent of it.
    // A failed write names the units: without it the Restliste misses one left on site.
    // Consumables are excluded the same way the dialog excludes them: a used
    // consumable is gone and can never be "vor Ort".
    const rapportDecisions = answered
      .filter(({ item, choice }) => !item.consumable && choice !== null)
      .map(({ item, choice }) => ({ material_id: item.id, left_on_site: choice === "vorort" }))
    if (rapportDecisions.length > 0) {
      const names = (decisions: RapportDecision[]) =>
        decisions.map(({ material_id }) => materials.find((m) => m.id === material_id)?.name ?? material_id).join(", ")
      const notRecorded = (decisions: RapportDecision[]) => (error: unknown) => {
        console.error("Failed to write material decisions back to the rapport:", error)
        toast.error(translateOutsideReact("kanban.materialDecision.notRecorded"), {
          description: names(decisions),
          duration: Infinity,
          action: {
            label: translateOutsideReact("kanban.materialDecision.recordAgain"),
            onClick: () =>
              void recordAgain(operationId, decisions, materialAnswers)
                .then((changed) => {
                  if (changed.length === 0) return
                  toast.warning(translateOutsideReact("kanban.materialDecision.changedSince"), { description: names(changed) })
                })
                .catch(notRecorded(decisions)),
          },
        })
      }
      void apiClient.applyRapportMaterialDecisions(operationId, rapportDecisions).catch(notRecorded(rapportDecisions))
    }

    // «Magazin» releases every row the answer covers: the route's – from the route
    // `materialDecisionItems` listed it from, so it is resolved the same way – and the stop's.
    const returnedItems = answered.filter(({ choice }) => choice === "magazin").map(({ item }) => item)
    for (const item of returnedItems) {
      if (item.assignmentId && auftrag) void unassignGroupResource(auftrag.id, item.assignmentId)
      if (item.onStop) void removeMaterial(operationId, item.id)
    }
    const kept = answered.filter(({ choice }) => choice === "vorort").map(({ item }) => item.id)
    return { returned: returnedItems.map((item) => item.id), kept }
  }, [changeStatusToTop, groups, held, materialAnswers, materialChoice, materialDecisionItems, materialDecisionOperation, materials, onResolved, removeMaterial, unassignGroupResource])

  return {
    /** Units nobody answered yet, and whether the rapport read is still out: both make
     *  «Abschliessen» wait. */
    materialUnanswered,
    materialAnswersLoading,
    // Confirming the completion gate goes through `resolveMaterialDecision`,
    // which closes the gate itself (`onResolved`) before the completion write.
    // Dismissing is a cancel.
    materialDecisionItems,
    materialDecisions,
    /** Who filed the rapport the prefilled answers come from; null when none did. */
    materialRapportBy,
    /** …and whether that rapport is still a draft, which the dialog must say. */
    materialRapportIsDraft,
    /** Units the operator genuinely still has to decide (0 = a pure confirmation). */
    materialDecisionOpenCount,
    materialChoice,
    setMaterialDecision: (materialId: string, decision: "magazin" | "vorort") => {
      setMaterialDecisions((current) => ({ ...current, [materialId]: decision }))
    },
    resolveMaterialDecision,
  }
}
