"use client"

import { NoteComposer } from "@/components/lazy-surfaces"
import { useAuth } from "@/lib/contexts/auth-context"
import { useNoteRequest } from "@/lib/note-compose"

/** Mounts the one Notiz list in the root layout: it outlives the card or the detail it was
 *  opened from, and every page that shows an Einsatz opens the same one. */
export function NoteHost() {
  const request = useNoteRequest()
  // Keyed by the user too: the next one at this desk starts with an empty list.
  const { user } = useAuth()
  return <NoteComposer key={request ? `${user?.id}:${request.anchor}:${request.incidentId}` : ""} request={request} />
}
