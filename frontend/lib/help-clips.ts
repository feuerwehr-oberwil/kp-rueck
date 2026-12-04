/**
 * Links from the app to the clip site («Lernen»): short videos of KP Rück, one per task.
 *
 * The clip player is a separate site; the app only LINKS to it (owner, 28.11.2026). Where it
 * lives is deployment configuration: the frontend's runtime `CLIPS_URL`, read by the root
 * layout and handed to the browser through `<RuntimeBackendOrigin>`. Unset means the central
 * site, `off` switches every link off – the help page and the user menu then look exactly as
 * they did before the links existed.
 *
 * `HELP_CLIPS` maps help headings to clips. It lives here and not in the help files, so the
 * help text can change without touching the map – `help-clips.test.ts` fails when a heading
 * it names is gone.
 */

/** The central clip site. A station overrides it with `CLIPS_URL`, or switches it off. */
export const DEFAULT_CLIPS_URL = 'https://lernen.kp-front.ch'

/**
 * The clip site URL for a raw `CLIPS_URL` value: unset or blank → the central site, `off` →
 * null (no links at all), an http(s) URL → that URL without a trailing slash. Anything else is
 * a typo and reads as unset, like KP Front's `identity.clipsUrl`.
 */
export function resolveClipsUrl(raw: string | null | undefined): string | null {
  const value = raw?.trim() ?? ''
  if (value.toLowerCase() === 'off') return null
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href.replace(/\/+$/, '')
  } catch {
    // not a URL (a typo, a bad port) – reads as unset
  }
  return DEFAULT_CLIPS_URL
}

// Module-level and only written on the client, like the runtime values in lib/env.ts: during
// SSR this module is shared by every request, and nothing that reads it renders on the server
// (the help text loads in an effect, the user menu renders when opened).
let runtimeClipsUrl: string | null = null

/** Publish the server's resolved clip site URL to the browser (root layout, during render). */
export function setRuntimeClipsUrl(url: string | null): void {
  if (typeof window === 'undefined') return
  runtimeClipsUrl = url
}

/** The clip site URL of this deployment, or null when the links are switched off. */
export function getClipsUrl(): string | null {
  return runtimeClipsUrl
}

/** The player opens on KP Rück's catalogue – on one clip when `clip` is given. Built on the
 *  parsed URL, so a station URL with its own path or query keeps it. */
export function clipSiteHref(base: string, clip?: string): string {
  const url = new URL(base)
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  url.searchParams.set('app', 'rueck')
  if (clip) url.searchParams.set('clip', clip)
  return url.href
}

/**
 * The anchor id of a help heading – the TOC, the `h2`/`h3` renderers and `HELP_CLIPS` all
 * derive it from the heading text with this one rule.
 */
export function helpHeadingId(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[`]/g, '')
      // Accented letters are KEPT, not stripped: the help text is translated per file, and a
      // French heading whose id is «rglages» matches no anchor anyone would write by hand.
      .replace(/[^a-z0-9äöüßàâçéèêëîïôùûÿœ\s-]/g, '')
      .replace(/\s+/g, '-')
      .trim()
  )
}

/** One clip of the catalogue (`<clip site>/rueck/catalogue.json`): its id, title and length. */
interface HelpClip {
  clip: string
  title: string
  seconds: number
}

/**
 * Help heading → clip. `de` is the heading's id in `index.md`, `fr` in `index.fr.md` (the other
 * languages read the German file). Only headings with a clear clip; the clips without one stay
 * on the clip site. Clip titles are German, like the clips.
 */
export const HELP_CLIPS: readonly ({ de: string; fr: string } & HelpClip)[] = [
  { de: 'board-g-b', fr: 'tableau-board-g-b', clip: 'das-board-ueberblick', title: 'Der Überblick', seconds: 73 },
  { de: 'kartenansicht-g-m', fr: 'vue-carte-g-m', clip: 'die-lagekarte-oeffnen', title: 'Die Lagekarte öffnen', seconds: 80 },
  { de: 'seitenpanel-kanban', fr: 'panneau-latéral-kanban', clip: 'das-board-auswahl', title: 'Auswählen und Details', seconds: 84 },
  { de: 'ereignisse-g-e', fr: 'événements-g-e', clip: 'aufstarten-ereignis', title: 'Das Ereignis', seconds: 74 },
  { de: 'einsatzkarten', fr: 'cartes-dintervention', clip: 'das-board-karte', title: 'Eine Einsatzkarte lesen', seconds: 81 },
  { de: 'karten-icon', fr: 'icône-de-carte', clip: 'die-lagekarte-vomboard', title: 'Vom Board auf die Karte', seconds: 47 },
  { de: 'prioritäten', fr: 'priorités', clip: 'neuer-einsatz-prioritaet', title: 'Die Priorität ändern', seconds: 58 },
  { de: 'nachbarhilfe', fr: 'entraide', clip: 'reko-und-status-merkmale', title: 'Am Warten, Nachbarhilfe, Zu Fuss', seconds: 132 },
  { de: 'rechtsklick-menü-kontextmenü', fr: 'menu-contextuel-clic-droit', clip: 'zuweisen-dialog', title: 'Zuweisen über das Menü', seconds: 68 },
  { de: 'neuer-einsatz-kommt-rein', fr: 'une-nouvelle-intervention-arrive', clip: 'neuer-einsatz-oeffnen', title: 'Den Dialog öffnen', seconds: 76 },
  { de: 'reko-durchführen', fr: 'faire-une-reconnaissance', clip: 'reko-und-status-reko', title: 'Reko zuweisen', seconds: 83 },
  { de: 'personal-check-in', fr: 'arrivée-du-personnel', clip: 'aufstarten-appell', title: 'Appell und Dienstzeiten', seconds: 72 },
  { de: 'anforderungen-vom-feld', fr: 'demandes-du-terrain', clip: 'meldungen-vom-feld-anfordern', title: 'Material anfordern', seconds: 90 },
  { de: 'einsatz-workflow', fr: 'déroulement-dune-intervention', clip: 'das-board-spalten', title: 'Die Spalten', seconds: 98 },
  { de: 'aufträge-mehrere-stopps', fr: 'missions-plusieurs-étapes', clip: 'auftrage-ueberblick', title: 'Wozu Aufträge', seconds: 72 },
  { de: 'auftrag-erstellen-stopps-hinzufügen', fr: 'créer-une-mission-et-ajouter-des-étapes', clip: 'auftrage-anlegen', title: 'Einen Auftrag anlegen', seconds: 142 },
  { de: 'standard-aufträge', fr: 'ordres-standard', clip: 'auftrage-vorlagen', title: 'Standard-Aufträge', seconds: 62 },
  { de: 'ressourcen-des-auftrags', fr: 'ressources-propres-à-la-mission', clip: 'auftrage-trupp', title: 'Der Trupp des Auftrags', seconds: 91 },
  { de: 'auftrag-planen-optimieren', fr: 'planifier-et-optimiser-la-mission', clip: 'auftrage-editor', title: 'Der Auftrags-Editor', seconds: 102 },
  { de: 'funkdurchsage-für-einen-auftrag', fr: 'message-radio-pour-une-mission', clip: 'auftrage-durchsage', title: 'Die Funkdurchsage', seconds: 60 },
  { de: 'ressourcen-zuweisen', fr: 'attribuer-des-ressources', clip: 'zuweisen-ziehen', title: 'Mannschaft auf die Karte ziehen', seconds: 57 },
  { de: 'spezialrollen-klick-oder-rechtsklick-auf-person', fr: 'rôles-spéciaux-clic-ou-clic-droit-sur-une-personne', clip: 'zuweisen-rollen', title: 'Einsatzleiter und Spezialrollen', seconds: 80 },
  { de: 'tastaturkürzel', fr: 'raccourcis-clavier', clip: 'das-board-befehle', title: 'Befehle und Kürzel', seconds: 74 },
  { de: 'zuweisen-durch-tippen', fr: 'attribuer-en-tapant', clip: 'zuweisen-tippen', title: 'Zuweisen durch Tippen', seconds: 54 },
  { de: 'wenn-das-system-ausfällt', fr: 'quand-le-système-tombe', clip: 'drucken-und-ausfall-ausfall', title: 'Wenn das System ausfällt', seconds: 87 },
]

const BY_HEADING = new Map<string, HelpClip>(HELP_CLIPS.flatMap((e) => [[e.de, e] as const, [e.fr, e] as const]))

/** The clip for a help heading id (German or French file), or undefined. */
export function clipForHeading(id: string): HelpClip | undefined {
  return BY_HEADING.get(id)
}

/** A clip length as the player shows it: `72` → `1:12`. */
export function formatClipLength(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
