import { ClipboardCheck, HelpCircle, History, Users, type LucideIcon } from 'lucide-react'

/**
 * The sign of each surface that several places open (board footer, phone navigation, menus, ⌘K,
 * sidebar). Draw these four from here, never from lucide directly: a volunteer finds a button by
 * its sign first, so one surface has one sign. Verlauf wears KP Front's clock.
 */
export const SURFACE_ICONS = {
  verlauf: History,
  appell: Users,
  checkliste: ClipboardCheck,
  hilfe: HelpCircle,
} satisfies Record<string, LucideIcon>
