"use client"

import { useState, type FormEvent } from "react"
import { useTranslations } from "next-intl"
import { Pencil, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { FormMessage, fieldMessageProps, formMessageId } from "@/components/ui/form-message"
import { Input } from "@/components/ui/input"
import { LoadingStatus, ShellLoader } from "@/components/ui/shell-loader"
import type { ApiClosure } from "@/lib/api/types"
import { formatTime } from "@/lib/format-time"
import { undoToast } from "@/lib/toast-undo"
import { cn } from "@/lib/utils"
import { ClosureGlyph, ClosureIcon } from "./closure-marker"
import { RailHeader } from "./rail-header"
import { TIMELINE_ROW, TimelineNode } from "./route-stop-list"

/** Where «Sperrung hinzufügen» stands: nothing going on, waiting for the click on the map, or
 *  the point is set and its text is being typed. The page owns it – the map draws the draft point. */
export type ClosureDraft =
  | { kind: "idle" }
  | { kind: "placing" }
  | { kind: "naming"; latitude: number; longitude: number }

/** The longest text the server takes (`ClosureText`, backend/app/schemas/closures.py). */
const MAX_TEXT = 120

/** The mark at a row's left, where the timeline rows of the other two editors have their node. */
const NODE = "absolute top-1 left-1 flex size-7 items-center justify-center"

/**
 * The /map rail's Sperrungen editor (block 31 B, owner pick 05.12.2026) – the third mode beside
 * the Auftrags- and the Reko-Editor, on the same grid: RailHeader, a count line, one timeline row
 * per Sperrung (mark, text, «gesetzt hh:mm»), and the dashed «Sperrung hinzufügen» row last. The
 * selected row (picked here or on its map mark) shows «Text ändern» and «Entfernen». The page
 * owns the selection and the draft; a click on the map while placing names the new point.
 * Without `canEdit` (an Ereignis the standby desk leads) it lists the rows only.
 */
export function ClosuresPanel({
  closures,
  status,
  onReload,
  selectedId,
  onSelect,
  draft,
  onDraftChange,
  canEdit,
  onCreate,
  onRename,
  onRemove,
  onExit,
}: {
  closures: readonly ApiClosure[]
  /** Without an answer the panel says so: «Noch keine Sperrung» would call a closed road open. */
  status: "loading" | "failed" | "loaded"
  onReload: () => void
  selectedId: string | null
  onSelect: (closureId: string) => void
  draft: ClosureDraft
  onDraftChange: (draft: ClosureDraft) => void
  canEdit: boolean
  onCreate: (point: { latitude: number; longitude: number }, text: string) => Promise<void>
  onRename: (closureId: string, text: string) => Promise<void>
  onRemove: (closureId: string) => Promise<void>
  onExit: () => void
}) {
  const t = useTranslations("map.closures")
  const tCommon = useTranslations("common")
  const [editingId, setEditingId] = useState<string | null>(null)
  // A rename belongs to the picked row: another pick (here or on the map) closes it.
  const [editingFor, setEditingFor] = useState(selectedId)
  if (editingFor !== selectedId) {
    setEditingFor(selectedId)
    setEditingId(null)
  }
  const placing = draft.kind === "placing"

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
    // Esc anywhere in the panel leaves the placing step – the focus need not stay on the add row
    // while the map waits for the click (the text field's form handles its own Esc).
    <div
      className="flex h-full flex-col"
      onKeyDown={(event) => {
        if (event.key === "Escape" && placing) onDraftChange({ kind: "idle" })
      }}
    >
      <RailHeader icon={ClosureIcon} title={t("heading")} exitLabel={t("exitLabel")} onExit={onExit} />

      <div className="mb-2 flex items-center gap-2">
        <span className="text-sm font-semibold">{t("onMap")}</span>
        {status === "loaded" && <span className="text-xs text-muted-foreground">{t("count", { count: closures.length })}</span>}
      </div>

      <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1">
        {status === "loading" && <LoadingStatus className="mb-2 text-sm">{tCommon("loading")}</LoadingStatus>}
        {status === "failed" && <EmptyState compact title={t("loadFailed")} action={{ label: t("retry"), onClick: onReload }} />}
        {status === "loaded" && closures.length === 0 && <p className="mb-2 text-sm text-muted-foreground">{t("empty")}</p>}
        <ol>
          {closures.map((closure) => {
            const selected = closure.id === selectedId
            if (canEdit && editingId === closure.id) {
              return (
                <li key={closure.id} className="pb-1.5">
                  <ClosureTextForm
                    id={`closure-${closure.id}`}
                    initial={closure.text}
                    onCancel={() => setEditingId(null)}
                    onSubmit={async (text) => {
                      try {
                        await onRename(closure.id, text)
                        // Only this rename: a slow save must not close a later one.
                        setEditingId((current) => (current === closure.id ? null : current))
                      } catch (error) {
                        toast.error(t("saveFailed"), { description: error instanceof Error ? error.message : undefined })
                      }
                    }}
                  />
                </li>
              )
            }
            return (
              <li key={closure.id} className="pb-1.5">
                <div className={cn("rounded-md transition-colors", selected ? "bg-sel-wash" : "hover:bg-muted/40")}>
                  {/* A button, so a keyboard reaches «Text ändern» / «Entfernen» too. */}
                  <button
                    type="button"
                    onClick={() => onSelect(closure.id)}
                    aria-current={selected ? "true" : undefined}
                    className={cn(TIMELINE_ROW, "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none")}
                  >
                    <span className={NODE}>
                      <ClosureGlyph size={28} />
                    </span>
                    <span className="min-w-0 flex-1 pt-1 leading-tight">
                      <span className="line-clamp-2 block text-sm font-medium" title={closure.text}>
                        {closure.text}
                      </span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {t.rich("setAt", {
                          time: formatTime(closure.created_at),
                          mono: (chunks) => <span className="font-mono tabular-nums">{chunks}</span>,
                        })}
                      </span>
                    </span>
                  </button>
                  {selected && canEdit && (
                    <div className="flex flex-wrap gap-1.5 pr-1 pb-2 pl-10">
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
              </li>
            )
          })}

          {/* The dashed row of «Stopp hinzufügen»: press it, click the map, type the text – the
              text field takes the row's place while the new point waits for it. */}
          {canEdit && (
            <li>
              {draft.kind === "naming" ? (
                <ClosureTextForm
                  id="closure-new"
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
              ) : (
                <button
                  type="button"
                  aria-pressed={placing}
                  onClick={() => {
                    setEditingId(null)
                    onDraftChange(placing ? { kind: "idle" } : { kind: "placing" })
                  }}
                  className={cn(
                    TIMELINE_ROW,
                    "transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    placing ? "bg-sel-wash ring-1 ring-sel-edge" : "hover:bg-muted/40",
                  )}
                >
                  <TimelineNode className="border-dashed border-muted-foreground/70 bg-transparent text-muted-foreground shadow-none">
                    <Plus className="size-3.5" />
                  </TimelineNode>
                  <span className="min-w-0 flex-1 pt-1 leading-tight">
                    <span className="block text-sm font-medium">{t("addRow")}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{placing ? t("placeHint") : t("addHint")}</span>
                  </span>
                </button>
              )}
            </li>
          )}
        </ol>
      </div>
    </div>
  )
}

/** The text field of a new or re-worded Sperrung, in the row's own grid (mark left, field and
 *  buttons in the text column): Enter saves, Esc (anywhere in the form) cancels. An empty text is said under the field,
 *  never a silently grey button. */
function ClosureTextForm({
  id,
  initial = "",
  onSubmit,
  onCancel,
}: {
  id: string
  initial?: string
  onSubmit: (text: string) => Promise<void>
  onCancel: () => void
}) {
  const t = useTranslations("map.closures")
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
    <form
      onSubmit={(event) => void submit(event)}
      // Esc from the field or either button. Not while saving: the answer of the save would land
      // on a draft it did not submit.
      onKeyDown={(event) => {
        if (event.key === "Escape" && !saving) {
          event.stopPropagation()
          onCancel()
        }
      }}
      className="relative space-y-1.5 rounded-md bg-sel-wash py-1 pr-1 pb-2 pl-10">
      <span className={cn(NODE, "top-1.5")}>
        <ClosureGlyph size={28} draft={!initial} />
      </span>
      <Input
        id={id}
        autoFocus
        value={text}
        maxLength={MAX_TEXT}
        placeholder={t("placeholder")}
        aria-label={t("placeholder")}
        autoComplete="off"
        onChange={(event) => {
          setText(event.target.value)
          setMissing(false)
        }}
        className="h-8 text-[13px]"
        {...fieldMessageProps(id, missing ? "error" : null)}
      />
      {missing && (
        <FormMessage id={formMessageId(id)} tone="error">
          {t("textMissing")}
        </FormMessage>
      )}
      <div className="flex flex-wrap gap-1.5">
        <Button type="submit" size="xs" disabled={saving}>
          {saving && <ShellLoader className="size-3" />}
          {t("save")}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onCancel} disabled={saving}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  )
}
