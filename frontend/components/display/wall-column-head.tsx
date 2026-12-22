"use client"

/**
 * The line inside an open WALL column's head – both wall boards
 * (`app/display/board/page.tsx`, `token-board.tsx`) draw it inside their fold
 * button: chevron, the column's name, its count, and at the right end the
 * overdue chip (`WallColumnAgeChip`, nothing while no card has reached 60′).
 *
 * The count chip stands 8px after the name – it is the name's figure – and the
 * overdue chip at the head's far end, pushed apart by whatever room is left
 * (name, «⏱ 2 ≥ 60'» and «2» 4–6px apart read as one cluster «2 ≥ 60' 2»). 6px
 * is the least between them – at 1920 «REKO ABGESCHLOSSEN 2 ⏱ 2 ≥ 60'» has only
 * a few px to spare on one line (the age chip is 6px tighter than the count
 * chip for that).
 *
 * The name never gives room to a figure: it wraps instead of truncating
 * (`WALL_TEXT_WRAP`), and only when it is wider than the whole head.
 * - Without an overdue chip, name and count are inline text: a wrapped name
 *   keeps its count right after its last word.
 * - With one, count and chip are one unit of figures. It follows the name on
 *   its line while both fit; in a narrower column it takes the next line whole,
 *   count at the start and chip at the end. Beside the name the chip would take
 *   a third of a 1440 column, and «REKO ABGESCHLOSSEN» would break inside the
 *   word.
 *
 * Usage: `<WallColumnHead name={tk(`columns.${id}`)} operations={columnOps} />`
 */

import { ChevronDown } from "lucide-react"
import type { Operation } from "@/lib/contexts/operations-context"
import { WALL_COLUMN_COUNT_CLASS, WALL_COLUMN_HEADER_CLASS, WALL_TEXT_WRAP } from "@/lib/kanban-utils"
import { cn } from "@/lib/utils"
import { WallColumnAgeChip, agedOperations } from "@/components/display/wall-column-age-chip"

export function WallColumnHead({ name, operations }: { name: string; operations: readonly Operation[] }) {
  const title = <h2 className={cn("inline", WALL_COLUMN_HEADER_CLASS)}>{name}</h2>
  return (
    <div className="flex items-center gap-1.5">
      <ChevronDown className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
      {agedOperations(operations).length > 0 ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-2">
          <div className={cn("min-w-0", WALL_TEXT_WRAP)}>{title}</div>
          <div className="flex flex-auto shrink-0 items-center justify-between gap-x-1.5">
            {/* Its own line box, so `align-middle` puts the count where it stands after an inline name. */}
            <div>
              <span className={cn(WALL_COLUMN_COUNT_CLASS, "align-middle")}>{operations.length}</span>
            </div>
            <WallColumnAgeChip operations={operations} />
          </div>
        </div>
      ) : (
        <div className={cn("min-w-0 flex-1", WALL_TEXT_WRAP)}>
          {title}
          <span className={cn(WALL_COLUMN_COUNT_CLASS, "ml-2 align-middle")}>{operations.length}</span>
        </div>
      )}
    </div>
  )
}
