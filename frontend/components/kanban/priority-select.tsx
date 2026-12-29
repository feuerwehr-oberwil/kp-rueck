"use client"

/**
 * The two Priorität controls: `PriorityRadio` in «Neuer Einsatz» (the three levels
 * in view, one press) and `PrioritySelect` in the detail's Übersicht (one line of
 * a dense panel). Both draw the same mark and word.
 *
 * The word comes with the board's priority shape before it (hill climb r16):
 * chevron up / dash / chevron down, drawn by the Lagekarte's
 * `priorityGlyphPath` – the mark the board card, the map and both walls draw –
 * so the picker reads like every other place a priority shows. The mark wears
 * the MARK colour (`PRIORITY_TEXT_CLASSES`: Hoch red, Mittel amber, Niedrig the
 * light slate grey); the trigger's chrome stays neutral, because red means
 * priority and danger, never the control. The glyph sits inside the item text,
 * so the closed trigger (Radix copies the chosen item's text into `SelectValue`)
 * and the open list draw the same thing.
 *
 * Usage: `<PrioritySelect value={p} onValueChange={setP} id="priority" className="w-full" />`,
 * `<PriorityRadio value={p} onValueChange={setP} label={t("common.priority")} />`
 */

import { useId, type ComponentProps } from "react"
import { useTranslations } from "next-intl"

import { buttonVariants } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { priorityGlyphPath } from "@/lib/map-priority"
import { PRIORITY_TEXT_CLASSES, type Priority } from "@/lib/priority"
import { cn } from "@/lib/utils"

/** Picker order: from the default up. */
const PRIORITIES = ["low", "medium", "high"] as const satisfies readonly Priority[]

const PRIORITY_LABEL_KEYS = {
  low: "common.priorityLow",
  medium: "common.priorityMedium",
  high: "common.priorityHigh",
} as const satisfies Record<Priority, string>

/** The 14px mark: a 10×5 shape at a 1.75px round stroke (viewBox = px). Decorative – the word beside it names the priority. */
function PriorityGlyph({ priority }: { priority: Priority }) {
  return (
    <svg
      viewBox="0 0 14 14"
      data-slot="priority-glyph"
      aria-hidden="true"
      className={cn("size-3.5", PRIORITY_TEXT_CLASSES[priority])}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={priorityGlyphPath(priority, 7, 7, 1.25)} />
    </svg>
  )
}

export function PrioritySelect({
  value,
  onValueChange,
  disabled,
  ...triggerProps
}: {
  value: Priority
  onValueChange: (priority: Priority) => void
  disabled?: boolean
} & Pick<ComponentProps<typeof SelectTrigger>, "id" | "className" | "tabIndex">) {
  const t = useTranslations("kanban")
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => onValueChange(PRIORITIES.find((p) => p === next) ?? value)}
    >
      <SelectTrigger {...triggerProps}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {PRIORITIES.map((priority) => (
          <SelectItem key={priority} value={priority}>
            {/* Own row for the 6px gap: the item's and the trigger's rows space by 8px. */}
            <span className="flex items-center gap-1.5">
              <PriorityGlyph priority={priority} />
              {t(PRIORITY_LABEL_KEYS[priority])}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The buttons' order: the most urgent first. */
const RADIO_ORDER = ["high", "medium", "low"] as const satisfies readonly Priority[]

/**
 * The three levels as buttons in one row. Native radio inputs under the buttons, so the arrow
 * keys, Tab (one stop) and the screen reader's «1 of 3» come from the browser. `label` names the
 * group: a `<label for>` cannot point at a group.
 */
export function PriorityRadio({
  value,
  onValueChange,
  label,
}: {
  value: Priority
  onValueChange: (priority: Priority) => void
  label: string
}) {
  const t = useTranslations("kanban")
  const name = useId()
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-3 gap-2">
      {RADIO_ORDER.map((priority) => (
        <label
          key={priority}
          className={cn(
            buttonVariants({ variant: value === priority ? "selected" : "outline", size: "sm" }),
            "relative min-w-0 gap-1.5 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50 has-disabled:pointer-events-none has-disabled:opacity-50",
          )}
        >
          <input
            type="radio"
            name={name}
            value={priority}
            checked={value === priority}
            onChange={() => onValueChange(priority)}
            className="absolute inset-0 cursor-pointer appearance-none rounded-[inherit] outline-none"
          />
          <PriorityGlyph priority={priority} />
          {t(PRIORITY_LABEL_KEYS[priority])}
        </label>
      ))}
    </div>
  )
}
