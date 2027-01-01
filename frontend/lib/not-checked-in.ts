import type { Person, PersonStatus } from "@/lib/contexts/personnel-context"

/**
 * The people of an Ereignis who are not checked in, in the pickers (owner pick, storm
 * 01.01.2027): the operator knows somebody is there and picks them; the pick checks them in.
 * `useOperations().notCheckedIn` is the list, `Person.notCheckedIn` the mark on each of them.
 */

/** What a picker lists: the people checked in, then the ones who are not. */
export function withNotCheckedIn(personnel: readonly Person[], notCheckedIn: readonly Person[]): Person[] {
  const here = new Set(personnel.map((person) => person.id))
  return [...personnel, ...notCheckedIn.filter((person) => !here.has(person.id))]
}

/** A picked person as the roster holds them until the next board load: checked in, just now. */
export function checkedInNow(person: Person, status: PersonStatus = person.status): Person {
  return { ...person, notCheckedIn: undefined, status, checkedInAt: new Date().toISOString() }
}

/** Two names that mean one roster entry: case and spacing do not count (the server's `name_key`). */
export function sameName(a: string, b: string): boolean {
  const key = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase()
  return key(a) === key(b)
}
