'use client'

/**
 * What the board knows about this Schadenplatz, read on a phone (§18.22).
 *
 * Until the second field test `/feld` showed an address, an EL and two state
 * chips. A crew standing in front of a house therefore had no way to find out
 * what was dispatched with them or what the Reko found — the two questions they
 * actually radio in. Everything here already existed on the board; the field
 * surface simply never carried it.
 *
 * **Read-only, and it stays that way.** `/feld` writes no assignment
 * (decisions 17/18) and this section writes nothing at all. It is the briefing
 * the paper slip used to be.
 *
 * Two renderings of one set of facts:
 *
 * * `FeldBriefing` — the detail section: Meldung, Melder, Mannschaft, Fahrzeuge,
 *   Material, Reko.
 * * `FeldBriefingLine` — the list row's condensed form: the Meldung on one
 *   clamped line, the vehicle names, and the Reko's Gefahren badges. Those three
 *   are what decides which of six rows you open; everything else would only make
 *   the list longer, and the list is scrolled with a wet thumb.
 *
 * Gefahren are the one thing that appears on BOTH: a hazard is never something
 * you have to tap through to.
 */

import { useTranslations } from 'next-intl'
import { Binoculars, MessageSquareText, Package, Phone, AlertTriangle, Truck, Users, Waypoints } from 'lucide-react'

import { LeaderGlyph } from '@/components/kanban/leader-badge'
import { DriverStayGlyph } from '@/components/ui/driver-stay-glyph'
import { MelderLink } from '@/components/ui/melder-link'
import { FeldSection } from '@/components/feld/feld-section'
import type { ApiFeldAssignment, ApiFeldMaterialLine, ApiFeldVehicleLine } from '@/lib/api-client'
import { formatTime } from '@/lib/format-time'
import { auftragColor } from '@/lib/kanban-utils'

/** The `DangersAssessment` keys the board renders badges for. */
const DANGER_KEYS = ['fire', 'fire_danger', 'explosion', 'collapse', 'chemical', 'electrical'] as const


/**
 * The Gefahren badges, in the board's own wording, and under them the danger the Reko wrote
 * in its own words (`other`): a sentence, so never a badge.
 *
 * Deliberately reusing `reko.reportSection.dangerBadges` rather than a second
 * `feld.*` copy: two wordings for "Einsturz" is how the phone and the board stop
 * describing the same hazard.
 */
export function FeldDangerBadges({
  dangers,
  other,
  className,
}: {
  dangers: string[]
  other?: string | null
  className?: string
}) {
  const tDanger = useTranslations('reko.reportSection.dangerBadges')
  const known = dangers.filter((d): d is (typeof DANGER_KEYS)[number] =>
    (DANGER_KEYS as readonly string[]).includes(d),
  )
  if (known.length === 0 && !other) return null

  return (
    <div className={`flex flex-wrap gap-1.5 ${className ?? ''}`}>
      {known.map(danger => (
        <span
          key={danger}
          className="inline-flex items-center gap-1 rounded-full bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive"
        >
          <AlertTriangle className="h-3 w-3" />
          {tDanger(danger)}
        </span>
      ))}
      {other && (
        <p className="flex w-full items-start gap-1.5 text-sm text-destructive">
          <AlertTriangle className="mt-1 h-3 w-3 shrink-0" />
          <span className="min-w-0 whitespace-pre-line break-words">{other}</span>
        </p>
      )}
    </div>
  )
}

/** «2 × Motorsäge» — the count spelled out in front, never a trailing «×2». */
function materialLabel(line: ApiFeldMaterialLine): string {
  return line.count > 1 ? `${line.count} × ${line.name}` : line.name
}

/** Vehicle names alone — for the list row, which has one clamped line and no
 *  room for who is driving. */
function vehicleNames(lines: ApiFeldVehicleLine[]): string {
  return lines.map(line => line.name).join(', ')
}

/**
 * "Reko von Muster Hans, 21:14" — degrading to the parts that exist.
 *
 * Three keys rather than one with empty placeholders: a label that reads
 * "Reko von Muster Hans, " because a timestamp was missing is exactly the kind
 * of half-sentence a crew reports as a bug.
 */
function rekoLabel(t: (key: string, values?: Record<string, string>) => string, name: string | null, time: string) {
  if (name && time) return t('rekoBy', { name, time })
  if (name) return t('rekoByName', { name })
  return t('reko')
}

/**
 * One labelled row of the detail section: icon · label · content, the same for every row —
 * Meldung included, which used to be the one row without an icon and stood out of the column.
 * The label is the shared `type-label` caps role: every header in caps, so «Mannschaft» reads
 * as the name of a place and not as one more line of content (hill climb r19).
 */
function BriefingRow({
  icon: Icon,
  label,
  children,
}: {
  icon: typeof Users
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-start gap-2">
      <Icon className="mt-px h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="type-label text-muted-foreground">{label}</p>
        <div className="text-sm">{children}</div>
      </div>
    </div>
  )
}

/**
 * A list inside a row (Mannschaft, Material): one entry per ~28px line, no bullets – the
 * board's card and detail list people bare, and a bullet before every name was a second
 * mark competing with «EL». `lead` is an entry's leading mark («EL» before the leader): when
 * any entry has one, every entry gets the 28px slot, so all names start at one edge. A long
 * entry wraps under its own text, never under the slot.
 */
function BriefingList({ items }: { items: { key: string; content: React.ReactNode; lead?: React.ReactNode }[] }) {
  const slotted = items.some(item => item.lead !== undefined)
  return (
    <ul>
      {items.map(item => (
        <li key={item.key} className="flex items-start py-1 first:pt-0.5">
          {slotted && <span className="flex h-5 w-7 shrink-0 items-center">{item.lead}</span>}
          <span className="min-w-0 break-words">{item.content}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * `folded` is what `/feld` passes: the briefing takes the same card shape as the
 * rapport blocks around it, but it does NOT fold. What the board knows about the
 * Schadenplatz is what the crew opened the page to read, and a block that can be
 * closed can be closed by accident with a wet thumb. The board-side rendering
 * (and the tests) keep the plain section.
 */
export function FeldBriefing({
  assignment,
  folded,
  bare,
}: {
  assignment: ApiFeldAssignment
  folded?: boolean
  /** Render only the rows — no card, no heading. Used by the detail header. */
  bare?: boolean
}) {
  const t = useTranslations('feld.briefing')
  const tLeader = useTranslations('kanban.leader')
  const { description, contact, contact_phone: phone, crew, vehicles, materials, reko } = assignment

  const hasResources = crew.length > 0 || vehicles.length > 0 || materials.length > 0
  const hasReko = Boolean(reko && (reko.summary || reko.notes || reko.dangers.length > 0 || reko.other_dangers))
  if (!description && !contact && !phone && !hasResources && !hasReko) return null

  // Closed, this is all the crew sees of the briefing — so it is the Meldung
  // (the sentence that says what happened), falling back to what was sent.
  const summary =
    description?.replace(/\s+/g, ' ').trim() ||
    [vehicleNames(vehicles), crew.length ? `${crew.length}` : ''].filter(Boolean).join(' · ') ||
    t('summaryFallback')

  const body = (
    <>

      {description && (
        <BriefingRow icon={MessageSquareText} label={t('meldung')}>
          {/* `whitespace-pre-line`: a dispatch text arrives with its own line
              breaks and losing them turns three facts into one sentence. */}
          <p className="whitespace-pre-line">{description}</p>
        </BriefingRow>
      )}

      {(contact || phone) && (
        <BriefingRow icon={Phone} label={t('melder')}>
          {/* A tel: link, because the whole point of carrying the Melder here is
              that somebody rings them from the pavement – `MelderLink`, shared
              with the phone Einsatz sheet. */}
          {phone ? (
            <MelderLink contact={contact} phone={phone} />
          ) : (
            contact
          )}
        </BriefingRow>
      )}

      {/* One person per line, as a list: «Aebi Lionel, Aebischer Yannick, Bühlmann
          Carina, …» broke names across lines at 360px and made counting heads a
          reading exercise. The same list as the material below. The leader carries
          the board's neutral «EL» chip before the name (a screen reader hears the
          role); matched by name, the only key the crew list has. */}
      {crew.length > 0 && (
        <BriefingRow icon={Users} label={t('crew')}>
          <BriefingList
            items={crew.map((name) => ({
              key: name,
              content: name,
              lead:
                assignment.leader_name && name === assignment.leader_name ? (
                  <>
                    <LeaderGlyph />
                    <span className="sr-only">{tLeader('is')}: </span>
                  </>
                ) : undefined,
            }))}
          />
        </BriefingRow>
      )}

      {/* One line per vehicle, and three facts on it, because those are the
          three a crew standing at an address actually asks about a vehicle:
          WHO is sitting in it (it is the person you need when it has to move),
          whether it BELONGS to the Auftrag (an Auftrag's vehicles are shared
          across every stop, so it comes to the next one — a Schadenplatz's do
          not), and whether it STAYS here or drives back once you are dropped
          off. «TLF 1» on its own answered none of them.
          One line: «Trawa · Schneider Peter [kehrt zurück]» – the muted name after a
          vehicle is its driver, no «Fahrer:» label (owner, 21.12.2026, pick 2A: a chip
          alone on a line of its own read as broken). The chips wrap under the names
          only when the line is full. `items-baseline` on the row, and inside each chip
          the glyph is centred and out of the baseline, so the chip's words stand on
          the same baseline as «Trawa» (the chip's baseline is its text's). */}
      {vehicles.length > 0 && (
        <BriefingRow icon={Truck} label={t('vehicles')}>
          <div className="space-y-2">
            {vehicles.map(vehicle => (
              <div key={vehicle.name} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <p className="min-w-0 break-words">
                  {vehicle.name}
                  {vehicle.driver && <span className="text-muted-foreground"> · {vehicle.driver}</span>}
                </p>
                {vehicle.via_auftrag && (
                  // A fact, so the ink chip; the route glyph wears the Auftrag's own colour (COL-04).
                  <span className="type-caption inline-flex shrink-0 items-baseline gap-1 rounded-sm bg-foreground/10 px-1.5 py-0.5 text-foreground [&>svg]:self-center">
                    <Waypoints
                      className="h-3 w-3 shrink-0"
                      style={assignment.group_id ? { color: auftragColor(assignment.group_id, assignment.group_color) } : undefined}
                    />
                    {t('vehicleViaAuftrag')}
                  </span>
                )}
                {/* The board's own driver-stay chip: neutral ink, the words in
                    full, pin / return arrow – a fact, not a «schau hin». Amber
                    on this page is for «kein Rapport». Nothing at all when the
                    answer is null: an Auftrag has no driver-stay toggle, so
                    «kehrt zurück» there would be the board answering for a
                    decision nobody made. */}
                <DriverStayGlyph stays={vehicle.stays ?? undefined} size="caption" className="items-baseline [&>svg]:self-center" />
              </div>
            ))}
          </div>
        </BriefingRow>
      )}

      {/* One line per material entry, with WHERE it lives (§P2 add-on): the
          squad reads this to pack the vehicle, and «Motorsäge ×2, Tauchpumpe»
          in one run-on line answered neither how many lines to fetch nor from
          which shelf. The depot rides muted after the name — same shape the
          vehicle lines above give their driver. */}
      {materials.length > 0 && (
        <BriefingRow icon={Package} label={t('material')}>
          <BriefingList
            items={materials.map(line => ({
              key: `${line.name}·${line.location ?? ''}`,
              content: (
                <>
                  <span>{materialLabel(line)}</span>
                  {line.location && <span className="text-muted-foreground"> · {line.location}</span>}
                </>
              ),
            }))}
          />
        </BriefingRow>
      )}

      {hasReko && reko && (
        <BriefingRow icon={Binoculars} label={rekoLabel(t, reko.submitted_by_name, formatTime(reko.submitted_at))}>
          <div className="space-y-1.5">
            <FeldDangerBadges dangers={reko.dangers} other={reko.other_dangers} />
            {reko.summary && <p className="whitespace-pre-line">{reko.summary}</p>}
            {reko.notes && <p className="whitespace-pre-line text-muted-foreground">{reko.notes}</p>}
          </div>
        </BriefingRow>
      )}
    </>
  )

  // `bare` drops the wrapper AND the heading: the briefing then sits inside the
  // detail's header card, under the address it belongs to. "Lage und
  // Ressourcen" was a title over the only content on screen — a label for a
  // section nobody had to be told apart from anything else.
  if (bare) return <div className="space-y-3">{body}</div>

  if (folded) {
    return (
      <FeldSection title={t('title')} summary={summary} state="filled" alwaysOpen>
        {body}
      </FeldSection>
    )
  }

  return (
    <section className="rounded-xl bg-secondary/30 p-4 space-y-3">
      <h2 className="type-label text-muted-foreground">{t('title')}</h2>
      {body}
    </section>
  )
}

/**
 * The list row's condensed briefing: Meldung (clamped), vehicles, Gefahren.
 *
 * Three lines at most. The list is what a crew scrolls to find the right
 * Schadenplatz, so it answers "which one is this" and stops — the crew, the
 * material and the Reko text are one tap away in the detail.
 */
export function FeldBriefingLine({ assignment }: { assignment: ApiFeldAssignment }) {
  // No labels here on purpose: the truck glyph says "Fahrzeuge" and the Meldung
  // needs no heading. A list row that explains itself is a row twice as tall.
  const { description, vehicles, reko } = assignment
  const dangers = reko?.dangers ?? []

  if (!description && vehicles.length === 0 && dangers.length === 0 && !reko?.other_dangers) return null

  return (
    <div className="mb-2 space-y-1">
      {description && <p className="line-clamp-2 text-sm text-muted-foreground">{description}</p>}
      {vehicles.length > 0 && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Truck className="h-3 w-3 shrink-0" />
          <span className="truncate">{vehicleNames(vehicles)}</span>
        </p>
      )}
      <FeldDangerBadges dangers={dangers} other={reko?.other_dangers} />
    </div>
  )
}
