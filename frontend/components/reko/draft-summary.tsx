import { useTranslations } from 'next-intl'
import { draftFields, type DraftChanges } from './field-draft'

/** The answers of a draft, one line each: «Anzahl Personen: 6». */
export function DraftSummary({ changes }: { changes: DraftChanges }) {
  const t = useTranslations('reko.form')
  const report = useTranslations('reko.reportSection')
  const labels: Record<string, string> = {
    summary_text: t('summaryShort'), additional_notes: t('notes'), is_relevant: t('relevantQuestion'),
    power_supply: t('powerSupply'), other_notes: t('otherDangers'), personnel_count: t('personnelCount'),
    estimated_duration_hours: t('duration'), vehicles_needed: report('vehiclesLabel'), equipment_needed: report('equipmentLabel'),
  }
  return draftFields(changes).map(([key, value]) => {
    const label = labels[key] ?? report(`dangerBadges.${key}`)
    let content = value == null || value === '' ? '–' : String(value)
    if (typeof value === 'boolean') content = t(value ? 'yes' : 'no')
    if (Array.isArray(value)) content = value.join(', ') || '–'
    if (key === 'power_supply' && t.has(`powerLabels.${value}`)) content = t(`powerLabels.${value}`)
    return <span key={key} className="block break-words text-sm">{label}{label.endsWith('?') ? '' : ':'} {content}</span>
  })
}
