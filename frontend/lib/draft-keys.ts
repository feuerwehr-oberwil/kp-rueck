// Where a phone keeps what the KP has not got yet, in localStorage. A module of its own: the card
// of an ended access counts these without loading the forms.

/** An unsent rapport, per Einsatz: `<key><incident>`. */
export const RAPPORT_DRAFT_KEY = 'feld-rapport-'
/** The words somebody else's version kept out, until the crew closes their note. */
export const RAPPORT_LEFT_OUT_KEY = 'feld-rapport-left-out-'
/** An unsent Reko report, one per revision: `<key><report>@<owner>/<revision>`. */
export const REKO_DRAFT_KEY = 'reko-report-draft-'
/** The same from an older version, per Einsatz (`components/reko/old-notes.ts`). */
export const OLD_REKO_DRAFT_KEY = 'reko-form-'
