"use client"

import { useState, type FormEvent } from "react"
import { useTranslations } from "next-intl"
import { Pencil, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { ClosureGlyph } from "@/components/map/closure-marker"
import { Button } from "@/components/ui/button"
import { FormMessage, fieldMessageProps, formMessageId } from "@/components/ui/form-message"
import { ShellLoader } from "@/components/ui/shell-loader"
import { Input } from "@/components/ui/input"
import { Reveal } from "@/components/ui/reveal"
import type { ApiClosure } from "@/lib/api/types"
import { formatTime } from "@/lib/format-time"
import { undoToast } from "@/lib/toast-undo"
import { RAIL_TOOL } from "./view-menu"

/** Where «+ Sperrung» stands: nothing going on, waiting for the click on the map, or the point
 *  is set and its text is being typed. The page owns it – the map draws the draft point. */
export type ClosureDraft =
  | { kind: "idle" }
  | { kind: "placing" }
  | { kind: "naming"; latitude: number; longitude: number }

/** The longest text the server takes (`ClosureText`, backend/app/schemas/closures.py). */
const MAX_TEXT = 120

/**
 * The «Sperrungen · n» group on top of the Lagekarte's Einsätze list (block 31 C, owner pick
 * 04.12.2026). «+ Sperrung», then a click on the map, then a short text: one row per mark. The
 * selected row shows «Text ändern» and «Entfernen» on a second line, like a pickup row. The
 * heading folds the group and hides the marks on the map, as the status headings do.
 * A viewer, or an editor on a standby-led Ereignis, reads the rows only.
 */
export function ClosureGroup({
  closures,
  shown,
  onToggleShown,
  selectedId,
  onSelect,
  draft,
  onDraftChange,
  canEdit,
  onCreate,
  onRename,
  onRemove,
}: {
  closures: readonly ApiClosure[]
  shown: boolean
  onToggleShown: () => void
  selectedId: string | null
  onSelect: (closureId: string) => void
  draft: ClosureDraft
  onDraftChange: (draft: ClosureDraft) => void
  canEdit: boolean
  onCreate: (point: { latitude: number; longitude: number }, text: string) => Promise<void>
  onRename: (closureId: string, text: string) => Promise<void>
  onRemove: (closureId: string) => Promise<void>
}) {
  const t = useTranslations("map.closures")
  const [editingId, setEditingId] = useState<string | null>(null)

  if (closures.length === 0 && !canEdit) return null

  const remove = async (closure: ApiClosure) => {
    try {
      await onRemove(closure.id)
    } catch (error) {
      toast.error(t("removeFailed"), { description: error instanceof Error ? error.message : undefined })
      return
    }
    // The way back is a new Sperrung at the same place with the same text.
    undoToast(t("removed", { text: closure.text }), {
      onUndo: () =>
        onCreate({ latitude: closure.latitude, longitude: closure.longitude }, closure.text).catch((error: unknown) =>
          toast.error(t("saveFailed"), { description: error instanceof Error ? error.message : undefined }),
        ),
    })
  }

  return (
    <div>
      <div className="flex items-center gap-2">
        <button
          onClick={onToggleShown}
          aria-expanded={shown}
          className="relative hit-area flex min-w-0 flex-1 items-center gap-1 px-2 py-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
        >
          <svg viewBox="0 0 8 8" aria-hidden="true" className={`mx-0.5 size-2 shrink-0 fill-current transition-transform ${shown ? "rotate-90" : ""}`}>
            <path d="M2 0.5 L6.5 4 L2 7.5 Z" />
          </svg>
          {t("heading")} · {closures.length}
        </button>
        {canEdit && draft.kind === "idle" && (
          <button
            className={`${RAIL_TOOL} border-border bg-muted/50 text-muted-foreground hover:bg-muted`}
            onClick={() => {
              setEditingId(null)
              onDraftChange({ kind: "placing" })
              if (!shown) onToggleShown()
            }}
          >
            <Plus className="h-3 w-3" />
            {t("add")}
          </button>
        )}
      </div>

      <Reveal open={shown && (closures.length > 0 || draft.kind !== "idle")}>
        <div className="space-y-0.5">
          {draft.kind === "placing" && (
            <div className="flex min-h-8 items-center gap-2 rounded-md bg-sel-wash px-2 py-1" role="status">
              <ClosureGlyph size={16} draft />
              <span className="min-w-0 flex-1 text-xs text-sel-foreground">{t("placeHint")}</span>
              {/* Focused on arrival, so Esc leaves the placing step without a window listener
                  (the naming step's field handles its own Esc). */}
              <Button
                variant="ghost"
                size="xs"
                autoFocus
                onClick={() => onDraftChange({ kind: "idle" })}
                onKeyDown={(event) => {
                  if (event.key === "Escape") onDraftChange({ kind: "idle" })
                }}
              >
                {t("cancel")}
              </Button>
            </div>
          )}
          {draft.kind === "naming" && (
            <ClosureTextForm
              id="closure-new"
              placeholder={t("placeholder")}
              submitLabel={t("save")}
              cancelLabel={t("cancel")}
              missingLabel={t("textMissing")}
              onCancel={() => onDraftChange({ kind: "idle" })}
              onSubmit={async (text) => {
                try {
                  await onCreate({ latitude: draft.latitude, longitude: draft.longitude }, text)
                  onDraftChange({ kind: "idle" })
                } catch (error) {
                  toast.error(t("saveFailed"), { description: error instanceof Error ? error.message : undefined })
                }
              }}
            />
          )}
          {closures.map((closure) => {
            const selected = closure.id === selectedId
            if (editingId === closure.id) {
              return (
                <ClosureTextForm
                  key={closure.id}
                  id={`closure-${closure.id}`}
                  initial={closure.text}
                  placeholder={t("placeholder")}
                  submitLabel={t("save")}
                  cancelLabel={t("cancel")}
                  missingLabel={t("textMissing")}
                  onCancel={() => setEditingId(null)}
                  onSubmit={async (text) => {
                    try {
                      await onRename(closure.id, text)
                      setEditingId(null)
                    } catch (error) {
                      toast.error(t("saveFailed"), { description: error instanceof Error ? error.message : undefined })
                    }
                  }}
                />
              )
            }
            return (
              <div key={closure.id}>
                {/* A button, so a keyboard reaches «Text ändern» / «Entfernen» too. */}
                <button
                  type="button"
                  onClick={() => onSelect(closure.id)}
                  className={`flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left transition-colors ${selected ? "bg-sel-wash" : "hover:bg-muted/50"}`}
                  aria-current={selected ? "true" : undefined}
                >
                  <ClosureGlyph size={16} />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium" title={closure.text}>
                    {closure.text}
                  </span>
                  <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{formatTime(closure.created_at)}</span>
                </button>
                {selected && canEdit && (
                  <div className="mb-1 ml-6 mt-0.5 flex flex-wrap gap-1.5">
                    <Button variant="outline" size="xs" onClick={() => setEditingId(closure.id)}>
                      <Pencil className="size-3" />
                      {t("rename")}
                    </Button>
                    <Button variant="destructive" size="xs" onClick={() => void remove(closure)}>
                      <Trash2 className="size-3" />
                      {t("remove")}
                    </Button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </Reveal>
    </div>
  )
}

/** The one-line text field of a new or re-worded Sperrung: Enter saves, Esc cancels. An empty
 *  text is said under the field, never a silently grey button. */
function ClosureTextForm({
  id,
  initial = "",
  placeholder,
  submitLabel,
  cancelLabel,
  missingLabel,
  onSubmit,
  onCancel,
}: {
  id: string
  initial?: string
  placeholder: string
  submitLabel: string
  cancelLabel: string
  missingLabel: string
  onSubmit: (text: string) => Promise<void>
  onCancel: () => void
}) {
  const [text, setText] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [missing, setMissing] = useState(false)
  const trimmed = text.trim()
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    if (!trimmed) {
      setMissing(true)
      return
    }
    setSaving(true)
    try {
      await onSubmit(trimmed)
    } finally {
      setSaving(false)
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-1.5 rounded-md bg-sel-wash p-2">
      <div className="flex items-center gap-2">
        <ClosureGlyph size={16} draft={!initial} />
        <Input
          id={id}
          autoFocus
          value={text}
          maxLength={MAX_TEXT}
          placeholder={placeholder}
          aria-label={placeholder}
          autoComplete="off"
          onChange={(event) => {
            setText(event.target.value)
            setMissing(false)
          }}
          onKeyDown={(event) => {
            // Not while saving: the answer of the save would land on a draft it did not submit.
            if (event.key === "Escape" && !saving) {
              event.stopPropagation()
              onCancel()
            }
          }}
          className="h-8 min-w-0 flex-1 text-[13px]"
          {...fieldMessageProps(id, missing ? "error" : null)}
        />
      </div>
      {missing && (
        <FormMessage id={formMessageId(id)} tone="error" className="ml-6">
          {missingLabel}
        </FormMessage>
      )}
      <div className="ml-6 flex gap-1.5">
        <Button type="submit" size="xs" disabled={saving}>
          {saving && <ShellLoader className="size-3" />}
          {submitLabel}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onCancel} disabled={saving}>
          {cancelLabel}
        </Button>
      </div>
    </form>
  )
}
