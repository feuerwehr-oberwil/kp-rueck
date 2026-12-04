/**
 * HH:MM editing for the timestamps of the settable Funkmeldungen («Reko vor Ort» on the Reko
 * tab, «Abholung nötig» on the Feld tab – both `FieldReportsRow`). The operator corrects a
 * time that already exists, and the edit has to land on the right *day*.
 */

/** A Date as the value of an `<input type="time">`, or '' when there is none. */
export function toTimeInput(value: Date | null | undefined): string {
  if (!value || Number.isNaN(value.getTime())) return ''
  return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`
}

/**
 * The instant an HH:MM edit means: that clock on the day nearest to the old timestamp (to
 * `now` when there is none). `null` for anything that is not a clock.
 *
 * - 23:14 corrected at 00:20 stays yesterday: the day comes from the report, not from today.
 * - 23:58 → 00:03 is five minutes later, on the next day – not almost a day earlier.
 * - So an edit never moves a report by more than 12 hours; of two equally near days, the
 *   report's own day wins.
 */
export function applyTimeEdit(existing: Date | null | undefined, time: string, now: Date = new Date()): Date | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  const anchor = existing && !Number.isNaN(existing.getTime()) ? existing : now
  const distance = (candidate: Date) => Math.abs(candidate.getTime() - anchor.getTime())
  // The anchor's own day first: `reduce` keeps the earlier candidate on a tie.
  return [0, -1, 1]
    .map((dayOffset) => {
      const candidate = new Date(anchor)
      // A setDate step, not ±24 h: across a DST change the day is 23 or 25 hours long.
      candidate.setDate(candidate.getDate() + dayOffset)
      candidate.setHours(hours, minutes, 0, 0)
      return candidate
    })
    .reduce((nearest, candidate) => (distance(candidate) < distance(nearest) ? candidate : nearest))
}
