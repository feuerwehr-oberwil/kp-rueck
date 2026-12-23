/**
 * The calendar day on this device as `2027-01-01`: the day in a file name, next to a local clock.
 *
 * Not `toISOString().slice(0, 10)`. That is the UTC day, and in the first hour after midnight
 * (the first two in summer) it is still yesterday: an export made at 00:30 carried the day
 * before in its name. eslint.config.mjs forbids that expression.
 *
 *   downloadBlob(blob, `audit-${slug}-${localDay()}.xlsx`)
 */
export function localDay(at: Date = new Date()): string {
  const twoDigits = (value: number) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())}`
}
