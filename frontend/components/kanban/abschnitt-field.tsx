"use client"

import { useId, useMemo, useState } from "react"
import { useTranslations } from "next-intl"
import { Input } from "@/components/ui/input"
import { DetailField, DENSE_CONTROL } from "@/components/kanban/detail-field"
import { useOperations, type Operation } from "@/lib/contexts/operations-context"
import { ABSCHNITT_MAX, ABSCHNITTE_SETTING_KEY, abschnittCounts, abschnittSuggestions, parseAbschnitte } from "@/lib/abschnitt"

/**
 * The Einsatz detail's «Abschnitt» row (block 34 A): a short label, typed new or picked from
 * a native suggestion list – the installation's predefined Abschnitte (Einstellungen) first,
 * then the ones the Ereignis already has. It is saved
 * as a whole – on Enter or when the field is left – so another board never filters by a
 * half-typed «No». Esc puts the saved label back. Rendered by `OverviewFields`.
 */
export function AbschnittField({
  operation,
  canEdit,
  onUpdate,
}: {
  operation: Operation
  canEdit: boolean
  onUpdate: (updates: Partial<Operation>) => void
}) {
  const t = useTranslations("kanban.abschnitt")
  const { operations, settings } = useOperations()
  const listId = useId()
  const saved = operation.abschnitt ?? ""
  const predefinedRaw = settings[ABSCHNITTE_SETTING_KEY]
  const known = useMemo(
    () => abschnittSuggestions(parseAbschnitte(predefinedRaw), abschnittCounts(operations).labels.map((l) => l.label)),
    [predefinedRaw, operations],
  )

  // The draft follows the saved label whenever that changes (another board, a reload) –
  // unless the operator is typing: their text stays, and Enter or leaving saves it.
  const [draft, setDraft] = useState({ base: saved, text: saved })
  if (draft.base !== saved) setDraft({ base: saved, text: draft.text === draft.base ? saved : draft.text })

  // Saves the trimmed text; the draft then counts as clean against it.
  const commit = () => {
    const next = draft.text.trim()
    setDraft({ base: next, text: next })
    if (next !== saved) onUpdate({ abschnitt: next || null })
  }

  return (
    <DetailField label={t("label")} htmlFor="edit-abschnitt">
      <Input
        id="edit-abschnitt"
        list={listId}
        placeholder={t("placeholder")}
        value={draft.text}
        maxLength={ABSCHNITT_MAX}
        disabled={!canEdit}
        autoComplete="off"
        onChange={(e) => setDraft({ base: saved, text: e.target.value })}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit()
          if (e.key === "Escape") setDraft({ base: saved, text: saved })
        }}
        className={DENSE_CONTROL}
      />
      <datalist id={listId}>
        {known.map((label) => <option key={label} value={label} />)}
      </datalist>
    </DetailField>
  )
}
