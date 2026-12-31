"use client"

import { useEffect, useState } from "react"
import { useEffectEvent } from "@/lib/hooks/use-effect-event"
import { useTranslations } from "next-intl"
import { MessageCircle, AlertTriangle, Users, Megaphone, Check } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { DetailField } from "@/components/kanban/detail-field"
import { Checkbox } from "@/components/ui/checkbox"
import { apiClient, ApiError } from "@/lib/api-client"
import { isAlarmUnanswered } from "@/lib/api/resources/divera"
import type { ApiDiveraGroup } from "@/lib/api/types"
import { useDeploymentBlock } from "@/lib/hooks/use-deployment"
import { cn } from "@/lib/utils"
import { useEvent } from "@/lib/contexts/event-context"
import { toast } from "sonner"
import { UnsavedChangesDialog } from "@/components/ui/unsaved-changes-dialog"
import { useUnsavedChangesWarning } from "@/lib/hooks/use-unsaved-changes-warning"
import { ShellLoader, LoadingStatus } from "@/components/ui/shell-loader"
import { FormMessage, fieldMessageProps, focusFirstBlockingField, formMessageId } from "@/components/ui/form-message"

interface DiveraMessageDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Prefilled body — the same template the WhatsApp button copies. */
  defaultText: string
  /** Prefilled subject; Divera caps this at 50 characters. */
  defaultTitle?: string
}

/**
 * Confirmation sheet for a Divera *Mitteilung* — the quiet sibling of an alarm.
 *
 * Nothing is sent until this dialog is confirmed, and the recipients start as
 * "no groups selected" rather than "everybody": the whole point of the sheet is
 * that a message meant for Pikett cannot become a push to the entire Feuerwehr
 * by way of a default. «Alle» stays available, one deliberate radio click away,
 * with a warning next to it.
 */
export function DiveraMessageDialog({
  open,
  onOpenChange,
  defaultText,
  defaultTitle,
}: DiveraMessageDialogProps) {
  const t = useTranslations("divera.messageDialog")
  const tBlocked = useTranslations("common.deploymentBlocked")
  const { selectedEvent } = useEvent()
  const alerting = useDeploymentBlock("alerting")
  const blockedReason = alerting.blocked ? tBlocked("alerting", { label: alerting.label ?? "" }) : null

  const [groups, setGroups] = useState<ApiDiveraGroup[]>([])
  const [groupsError, setGroupsError] = useState(false)
  const [isLoadingGroups, setIsLoadingGroups] = useState(false)
  const [selectedGroups, setSelectedGroups] = useState<Set<number>>(new Set())
  const [target, setTarget] = useState<"groups" | "all">("groups")
  const [title, setTitle] = useState("")
  const [text, setText] = useState("")
  const [isSending, setIsSending] = useState(false)
  const [unanswered, setUnanswered] = useState(false)
  // Set by a send that found something missing: from then on the missing field says so.
  const [tried, setTried] = useState(false)
  // What the open prefilled – an edit beyond it is worth a question before it is thrown away.
  const [prefilled, setPrefilled] = useState({ title: "", text: "" })
  const guard = useUnsavedChangesWarning({
    isDirty: open && !isSending && (title !== prefilled.title || text !== prefilled.text),
    isOpen: open,
    onClose: () => onOpenChange(false),
  })

  // Re-prefill on every open, so an edited template (or a changed event) is
  // picked up instead of a stale first render being sent. The event is read as it is at
  // that moment; switching it while the dialog is open does not re-prefill.
  const isTrainingNow = useEffectEvent(() => selectedEvent?.training_flag ?? false)
  useEffect(() => {
    if (!open) return
    const isTraining = isTrainingNow()
    const initial = {
      title: (isTraining ? `ÜBUNG: ${defaultTitle || "KP Rück"}` : defaultTitle || "KP Rück").slice(0, 50),
      text: isTraining ? `🔶 ÜBUNG – dies ist eine Übung.\n\n${defaultText}` : defaultText,
    }
    setTitle(initial.title)
    setText(initial.text)
    setPrefilled(initial)
    setTarget("groups")
    setSelectedGroups(new Set())
    setTried(false)
    setUnanswered(false)

    let cancelled = false
    setIsLoadingGroups(true)
    setGroupsError(false)
    apiClient
      .getDiveraGroups()
      .then((list) => {
        if (!cancelled) setGroups(list)
      })
      .catch(() => {
        if (!cancelled) setGroupsError(true)
      })
      .finally(() => {
        if (!cancelled) setIsLoadingGroups(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, defaultText, defaultTitle])

  const toggleGroup = (id: number) => {
    setSelectedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const recipientsChosen = target === "all" || selectedGroups.size > 0
  const recipientsError = tried && !recipientsChosen ? t("noRecipientsError") : undefined
  const textError = tried && !text.trim() ? t("textRequired") : undefined

  const handleSend = async () => {
    // What is missing is said under its field and the cursor goes there – the
    // button stays live instead of greying out without a word.
    if (!recipientsChosen || !text.trim()) {
      setTried(true)
      focusFirstBlockingField([!recipientsChosen && "divera-message-recipients", !text.trim() && "divera-message-text"])
      return
    }
    setIsSending(true)
    setUnanswered(false)
    try {
      const result = await apiClient.sendDiveraMessage({
        text,
        title,
        target,
        group_ids: target === "groups" ? [...selectedGroups] : [],
        event_id: selectedEvent?.id,
      })
      if (result.simulated) {
        toast.success(t("simulatedTitle"), { description: t("simulatedDescription") })
      } else if (result.target === "all") {
        toast.success(t("sentToAll"))
      } else {
        toast.success(t("sentToGroups", { groups: result.group_names.join(", ") }))
      }
      onOpenChange(false)
    } catch (error) {
      if (isAlarmUnanswered(error)) setUnanswered(true)
      // 401: the session's own notice says it.
      else if (error instanceof ApiError && error.status !== 401) toast.error(t("sendError"), { description: error.message })
    } finally {
      setIsSending(false)
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={guard.handleOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageCircle className="h-5 w-5 text-muted-foreground" />
              {t("title")}
            </DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          {/* `DetailField` rows, boxed controls — the grammar of the new-Einsatz modal. */}
          <div className="space-y-1 py-2">
            {blockedReason && (
              <p
                role="note"
                className="mb-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm leading-relaxed"
              >
                {blockedReason}
              </p>
            )}

            {/* Recipients — groups first, «alle» as the deliberate exception. No rules
                between the two choices: the tinted selection and the indent under
                «Gruppen» already say which is which. */}
            <DetailField label={t("recipients")} alignStart>
              <div className="rounded-lg border border-border">
                <button
                  id="divera-message-recipients"
                  type="button"
                  {...fieldMessageProps("divera-message-recipients", recipientsError ? "error" : null)}
                  onClick={() => setTarget("groups")}
                  className={cn(
                    "flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors",
                    target === "groups" ? "sel-choice" : "hover:bg-muted",
                  )}
                >
                  <Users className="size-4 shrink-0" />
                  <span className="flex-1">{t("targetGroups")}</span>
                  {target === "groups" && <Check className="size-4 shrink-0" />}
                </button>

                {target === "groups" && (
                  <div className="max-h-48 overflow-y-auto">
                    {isLoadingGroups ? (
                      <LoadingStatus className="px-3 py-2 text-sm">{t("loadingGroups")}</LoadingStatus>
                    ) : groupsError ? (
                      <p className="px-3 py-2 text-sm text-muted-foreground">{t("groupsError")}</p>
                    ) : groups.length === 0 ? (
                      <p className="px-3 py-2 text-sm text-muted-foreground">{t("noGroups")}</p>
                    ) : (
                      groups.map((group) => (
                        <label
                          key={group.divera_id}
                          className="flex cursor-pointer items-center gap-2.5 py-1.5 pl-8 pr-3 text-sm"
                        >
                          <Checkbox
                            checked={selectedGroups.has(group.divera_id)}
                            onCheckedChange={() => toggleGroup(group.divera_id)}
                          />
                          <span className="flex-1 truncate">{group.name}</span>
                        </label>
                      ))
                    )}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setTarget("all")}
                  className={cn(
                    "flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors",
                    target === "all" ? "sel-choice" : "hover:bg-muted",
                  )}
                >
                  <Megaphone className="size-4 shrink-0" />
                  <span className="flex-1">{t("targetAll")}</span>
                  {target === "all" && <Check className="size-4 shrink-0" />}
                </button>
                {target === "all" && (
                  <p className="flex items-start gap-2 px-3 py-2 text-xs text-warning-foreground">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    {t("allWarning")}
                  </p>
                )}
              </div>
              {/* By hand, not DetailField's `error`: that needs `htmlFor`, and a label
                  pointing at the «Gruppen» button would press it. */}
              <FormMessage id={formMessageId("divera-message-recipients")} className="mt-1">
                {recipientsError}
              </FormMessage>
            </DetailField>

            <DetailField label={t("titleLabel")} htmlFor="divera-message-title">
              <Input
                id="divera-message-title"
                value={title}
                maxLength={50}
                onChange={(e) => setTitle(e.target.value)}
              />
            </DetailField>

            <DetailField label={t("textLabel")} htmlFor="divera-message-text" alignStart error={textError}>
              <Textarea
                id="divera-message-text"
                {...fieldMessageProps("divera-message-text", textError ? "error" : null)}
                value={text}
                rows={7}
                className="text-xs"
                onChange={(e) => setText(e.target.value)}
              />
            </DetailField>

            <FormMessage tone="advice">{unanswered ? t("noAnswer") : null}</FormMessage>

            <DialogFooter className="pt-3">
              <Button variant="outline" onClick={guard.requestClose} disabled={isSending}>
                {t("cancel")}
              </Button>
              <Button
                onClick={() => void handleSend()}
                title={blockedReason ?? undefined}
                disabled={Boolean(blockedReason) || isSending}
              >
                {isSending ? <ShellLoader className="size-4" /> : <MessageCircle className="size-4" />}
                {target === "all" ? t("sendAll") : t("send", { count: selectedGroups.size })}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
      <UnsavedChangesDialog {...guard.dialogProps} />
    </>
  )
}
