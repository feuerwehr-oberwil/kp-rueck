"use client"

import { NoteComposer } from "@/components/lazy-surfaces"
import { useNoteRequest } from "@/lib/note-compose"

/** Mounts the one Notiz list in the root layout: it outlives the card or the detail it was
 *  opened from, and every page that shows an Einsatz opens the same one. */
export function NoteHost() {
  const request = useNoteRequest()
  return <NoteComposer key={request ? `${request.anchor}:${request.incidentId}` : ""} request={request} />
}
