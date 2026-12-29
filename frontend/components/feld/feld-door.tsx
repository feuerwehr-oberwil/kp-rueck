'use client'

/**
 * The door of `/feld` (plan 26): the Feld-Code screen and the device token it earns.
 *
 * `useFeldDoor` holds the token this device uses, the digits typed, why the door
 * said no, the proof of place and the lockout countdown, and talks to the unlock
 * and logout endpoints. The page keeps who and where (person, Schadenplätze,
 * view mode) and renders what the door yields: `codeScreen` while it is at the
 * door, `notMeDialog` on the assignments view, `askNotMe` behind «Nicht ich».
 *
 *   const { deviceToken, admit, refuse, forget, askNotMe, codeScreen, notMeDialog } =
 *     useFeldDoor({ linkToken, atDoor: viewMode === 'code', onUnlocked, onForget })
 */

import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { skipToken, useQuery } from '@tanstack/react-query'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import {
  apiClient,
  FeldUnlockError,
  type FeldUnlockFailure,
  type ApiFeldContextResponse,
  type ApiFeldUnlockResponse,
} from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ShellLoader } from '@/components/ui/shell-loader'
import { FieldAccessEnded } from '@/components/link-page/field-access-ended'
import { LinkInvalidCard } from '@/components/link-page/link-page'
import { clearCookie, readCookie, writeCookie } from '@/lib/cookie'
import { decodeFeldCredential } from '@/lib/feld-assignment'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'
import { TrainingBadge } from '@/components/training-mode-chrome'

/** Where every `/feld` cookie lives: path-scoped to `/feld`, seven days — the
 *  page's person and Schadenplatz memory and the device token below. (The name
 *  cookie in `feld-identity-bar` is the one on `/`.) */
export const FELD_COOKIE_SCOPE = { path: '/feld', days: 7 }

/** The device's own token, earned by entering the Feld-Code and naming yourself
 *  (plan 26, decisions 13 and 18). From here on this is the credential the page
 *  uses — the token in the URL is spent and never sent again. Storing it is what
 *  stops the crew re-typing the code every time the tab is dropped. */
const TOKEN_COOKIE = 'feld-device-token'

/** The token a device stored when it last went through the door, if any. */
export function readDeviceToken(): string | null {
  return readCookie(TOKEN_COOKIE)
}

/** A lockout countdown as «4:12» — minutes and seconds, because "noch 252
 *  Sekunden" is a number nobody converts while standing in the rain. */
function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds))
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`
}

/** The most digits a Feld-Code has (six since 12.2026; an older Ereignis's code has four). */
const MAX_CODE_DIGITS = 6

/** Whether `code` can be sent: six digits, or four – an older Ereignis's code, or the first
 *  four of a new one (the server answers a code of another length with its length, no try). */
function sendable(code: string): boolean {
  return code.length === MAX_CODE_DIGITS || code.length === 4
}

/** The door's boxes by digit index, grouped as the code is read out: two groups of three for
 *  six digits («482 913»), one group for an older code's four. */
function codeGroups(length: number): number[][] {
  const indexes = Array.from({ length }, (_, index) => index)
  return length === 6 ? [indexes.slice(0, 3), indexes.slice(3)] : [indexes]
}

export function useFeldDoor({
  linkToken,
  atDoor,
  onUnlocked,
  onForget,
}: {
  /** The token from the URL: the poster's, the slip's, or a person-bound link. */
  linkToken: string | null
  /** Whether the page shows the door now — the proof of place and the
   *  auto-submit only run there. */
  atDoor: boolean
  /** The code was right; the unlock brings the picker. Keep it stable. */
  onUnlocked: (unlock: ApiFeldUnlockResponse) => void
  /** `forget` was called: drop what the page holds about person and place. Keep it stable. */
  onForget: () => void
}) {
  const t = useTranslations('feld')
  /**
   * The token this device actually uses.
   *
   * Starts as null and becomes, in turn, the unlocked token (the code was
   * right) and then the bound one (a person was named). The link token from the
   * URL is never used again after the exchange — that is the whole point of
   * decision 13: holding the link stops being enough.
   */
  const [deviceToken, setDeviceToken] = useState<string | null>(null)
  const [codeInput, setCodeInput] = useState('')
  /**
   * WHY the code screen said no — four causes, four different things to do.
   *
   * It used to be a boolean, so «Falscher Code» was also the answer to a
   * lockout somebody else's typing had earned, to a poster that expired three
   * weeks ago, and to a cellar with no reception. Three of those are not fixed
   * by typing more carefully, and the screen said nothing else.
   */
  const [codeError, setCodeError] = useState<FeldUnlockFailure | null>(null)
  /** The door's proof of place (station + Ereignis), asked with the LINK token once the door
   *  is on screen: above the digits, so the person in the rain knows they reached the right
   *  brigade before typing anything. It also says how many digits to ask for. Null while
   *  loading or when the ask failed — the door renders without the proof rather than blocking
   *  on it. Keyed by the link: another link is another Ereignis. */
  const contextQuery = useQuery({
    queryKey: queryKeys.feldContext.of(useReader(), linkToken),
    queryFn: linkToken ? () => apiClient.getFeldContext(linkToken) : skipToken,
    enabled: atDoor,
    staleTime: Infinity,
  })
  const doorContext = contextQuery.data ?? null
  const contextFailure = contextQuery.error instanceof FeldUnlockError ? contextQuery.error.failure : null
  /** The length `/unlock` answered for a code of another length (409 `code_length`): newer than
   *  the proof of place – «Neu» while the phone waited – and there when the proof never came. */
  const [heard, setHeard] = useState<{ link: string; length: number } | null>(null)
  /** How many digits the code has, when the server said so for this link. */
  const knownLength = (heard?.link === linkToken ? heard.length : null) ?? doorContext?.code_length
  /** How many digits the door asks for: six, or four on an Ereignis whose code is from before
   *  the six-digit codes (12.2026). Six until the server says otherwise. */
  const codeLength = knownLength ?? MAX_CODE_DIGITS
  /** Whether the (invisible) code input owns the focus — drives the active
   *  cell's ring in the box rendering. */
  const [codeFocused, setCodeFocused] = useState(false)
  const codeInputRef = useRef<HTMLInputElement>(null)
  /** Seconds left on a lockout, counted down locally so «4:12» actually moves. */
  const [lockRemaining, setLockRemaining] = useState(0)
  const [unlocking, setUnlocking] = useState(false)
  // "Nicht ich" is not just a name change any more: it throws away the device's
  // bound token, so the next person types the code. Worth asking first — on a
  // wet phone it sits one thumb-width from the rest of the header.
  const [confirmNotMe, setConfirmNotMe] = useState(false)

  /** Let this device in with `token`; `remember` stores it for the next visit. */
  const admit = useCallback((token: string, options?: { remember?: boolean }) => {
    setDeviceToken(token)
    if (options?.remember) writeCookie(TOKEN_COOKIE, token, FELD_COOKIE_SCOPE)
  }, [])

  /** Keep the door shut and say why (an expired link, a refused session unlock). */
  const refuse = useCallback((failure: FeldUnlockFailure | null) => {
    setCodeError(failure)
  }, [])

  /**
   * Back to the door: forget the device token, the person and the place.
   *
   * Two callers, and they are the same event from opposite ends — the crew
   * handing the phone on ("nicht ich"), and the KP logging every device out
   * from the board. A poster can start a new code exchange; a bound link or
   * one-use picker credential cannot, so those require a fresh QR/link.
   */
  const forget = useCallback(() => {
    setDeviceToken(null)
    setCodeInput('')
    setCodeError(linkToken && decodeFeldCredential(linkToken) ? { kind: 'expired' } : null)
    clearCookie(TOKEN_COOKIE, FELD_COOKIE_SCOPE)
    onForget()
  }, [linkToken, onForget])

  /**
   * Step 2 of the door: trade the link token plus the Feld-Code for an
   * unlocked one, and get the picker back in the same response.
   *
   * Every failure is named (`FeldUnlockFailure`), because the four of them ask
   * for four different moves. Only the wrong-code case clears the field: after
   * a lockout or a dropped connection the digits are probably right, and making
   * somebody type them again in the rain to find that out is a punishment for
   * the network's mistake.
   */
  const submitCode = useCallback(async () => {
    if (!linkToken || !sendable(codeInput) || unlocking) return
    const sent = codeInput
    // Empties the boxes only if they still hold what was sent: digits typed while the answer
    // was on its way are a correction, not the refused code.
    const clearSent = () => setCodeInput(current => (current === sent ? '' : current))
    setUnlocking(true)
    setCodeError(null)
    try {
      const data = await apiClient.unlockFeld(linkToken, sent)
      setDeviceToken(data.token)
      onUnlocked(data)
      setCodeInput('')
    } catch (err) {
      console.error('Feld unlock failed:', err)
      const failure: FeldUnlockFailure =
        err instanceof FeldUnlockError ? err.failure : { kind: 'wrong', attemptsLeft: null }
      // Four digits for a code of six: «Neu» while this phone waited at the door. No try was
      // spent; the boxes become six and keep the digits (typing went on meanwhile). Six for a
      // code of four is not the poster's code: the boxes empty for its four.
      if (failure.kind === 'length') {
        setHeard({ link: linkToken, length: failure.codeLength })
        if (failure.codeLength < sent.length) clearSent()
        return
      }
      // A wrong code whose boxes were corrected meanwhile: the verdict is the old digits', not
      // the new ones – no red, and the correction goes by itself once this answer is in.
      if (failure.kind === 'wrong' && codeInputRef.current?.value !== sent) return
      setCodeError(failure)
      if (failure.kind === 'locked') setLockRemaining(failure.retryAfterSeconds)
      // The whole Ereignis is shut: the KP may hand out a new code any moment, so the boxes
      // empty and stay open for it.
      if (failure.kind === 'locked' && failure.wholeEvent) clearSent()
      if (failure.kind === 'wrong') clearSent()
    } finally {
      setUnlocking(false)
    }
  }, [linkToken, codeInput, unlocking, onUnlocked])

  // The last digit submits by itself — no button that can look dead. Only in
  // the clean state: after a lockout or a dropped connection the digits stay
  // put and the retry is a deliberate tap (see the offline block below). Four
  // digits go too while the length is not known to be six (the server says it).
  useEffect(() => {
    const complete =
      codeInput.length === MAX_CODE_DIGITS || (codeInput.length === 4 && knownLength !== MAX_CODE_DIGITS)
    if (atDoor && complete && !unlocking && !codeError) {
      void submitCode()
    }
  }, [atDoor, codeInput, knownLength, unlocking, codeError, submitCode])

  // The lockout counts itself down and lets go on its own: a screen that says
  // «Wieder frei in 0:00» and stays dead is the same dead end one line later.
  useEffect(() => {
    if (codeError?.kind !== 'locked') return
    if (lockRemaining <= 0) {
      setCodeError(null)
      return
    }
    const timer = setTimeout(() => setLockRemaining(seconds => seconds - 1), 1000)
    return () => clearTimeout(timer)
  }, [codeError, lockRemaining])

  /** Revoke on the server first; a lost connection must not leave a silently live credential. */
  const handleNotMe = async () => {
    if (!deviceToken) return
    try {
      await apiClient.logoutFeld(deviceToken)
      forget()
    } catch {
      toast.error(t('access.failed'))
    }
  }

  return {
    deviceToken,
    admit,
    refuse,
    forget,
    /** «Nicht ich» — opens `notMeDialog`. */
    askNotMe: () => setConfirmNotMe(true),
    codeScreen: (
      <FeldCodeScreen
        codeError={contextFailure ?? codeError}
        onRetry={() => {
          setCodeInput('')
          setCodeError(null)
          void contextQuery.refetch()
        }}
        setCodeError={setCodeError}
        codeInput={codeInput}
        // More digits than the door asks for are a new code being checked: show them all.
        codeLength={codeInput.length > codeLength ? MAX_CODE_DIGITS : codeLength}
        setCodeInput={setCodeInput}
        codeInputRef={codeInputRef}
        codeFocused={codeFocused}
        setCodeFocused={setCodeFocused}
        doorContext={doorContext}
        proofPending={contextQuery.isLoading}
        lockRemaining={lockRemaining}
        unlocking={unlocking}
        submitCode={() => void submitCode()}
      />
    ),
    notMeDialog: (
      <ConfirmDialog
        open={confirmNotMe}
        onOpenChange={setConfirmNotMe}
        title={t('assignments.notMeTitle')}
        description={t('assignments.notMeDescription')}
        confirmText={t('assignments.notMeConfirm')}
        onConfirm={handleNotMe}
      />
    ),
  }
}

/**
 * The code screen, drawn from `useFeldDoor`'s state — the page renders it as
 * `codeScreen` and never builds one itself.
 *
 * One box per digit over one input – six as two groups of three, like the code reads on the
 * slip («482 913»), or four – and one line saying where the code is, above them. On a
 * phone it all sits in the upper part of the screen so the number pad never covers it.
 * What appears when it goes wrong is the whole point of this block — each of the four
 * failures says what happened and what to do about it.
 */
function FeldCodeScreen({
  codeError,
  setCodeError,
  codeInput,
  codeLength,
  setCodeInput,
  codeInputRef,
  codeFocused,
  setCodeFocused,
  doorContext,
  proofPending,
  lockRemaining,
  unlocking,
  submitCode,
  onRetry,
}: {
  codeError: FeldUnlockFailure | null
  /** Ask the door again after its access had ended. */
  onRetry: () => void
  setCodeError: Dispatch<SetStateAction<FeldUnlockFailure | null>>
  codeInput: string
  /** How many boxes to draw. */
  codeLength: number
  setCodeInput: Dispatch<SetStateAction<string>>
  codeInputRef: RefObject<HTMLInputElement | null>
  codeFocused: boolean
  setCodeFocused: Dispatch<SetStateAction<boolean>>
  doorContext: ApiFeldContextResponse | null
  /** The proof of place is still on its way: its first line keeps its room. */
  proofPending: boolean
  lockRemaining: number
  unlocking: boolean
  submitCode: () => void
}) {
  const t = useTranslations('feld')
  // An expired link is its own screen: no field, no button. The digits
  // cannot fix a token that ran out, so asking for them again is the one
  // thing this page must stop doing.
  if (codeError?.kind === 'expired') {
    return (
      <div className="min-h-dvh bg-background flex flex-col justify-center p-4">
        <div className="mx-auto w-full max-w-md"><LinkInvalidCard /></div>
      </div>
    )
  }
  if (codeError?.kind === 'ended') {
    return (
      <div className="min-h-dvh bg-background flex flex-col justify-center p-4">
        <div className="mx-auto w-full max-w-md"><FieldAccessEnded reason={codeError.reason} onRetry={onRetry} /></div>
      </div>
    )
  }
  // An address that is not the poster's link: scan again.
  if (codeError?.kind === 'reopen') {
    return (
      <div className="min-h-dvh bg-background flex flex-col justify-center p-6">
        <div className="mx-auto w-full max-w-xs">
          <h1 className="mb-6 text-center text-2xl font-semibold">{t('code.reopenTitle')}</h1>
          <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning-foreground">
            <p className="font-medium">{t('code.reopenHeading')}</p>
            <p className="mt-0.5">{t('code.reopenBody')}</p>
          </div>
        </div>
      </div>
    )
  }

  const locked = codeError?.kind === 'locked'
  // This phone's lockout closes the boxes; the Ereignis-wide one leaves them open for a new code.
  const boxesClosed = locked && !codeError.wholeEvent
  const six = codeLength === 6
  const countdown = formatCountdown(lockRemaining)
  // On a phone the content sits in the upper part, not centred: the number pad and Safari's
  // form bar take the lower half, and centred boxes ended under them with the hint hidden
  // (owner, iPhone, 24.11.2026). Centred again from `md`, where no keyboard covers half.
  return (
    <div
      data-testid="feld-code-screen"
      className="min-h-dvh bg-background flex flex-col justify-start px-6 pb-6 pt-[max(3rem,calc(env(safe-area-inset-top,0px)+1.5rem))] md:justify-center md:pt-6"
    >
      <div className="mx-auto w-full max-w-xs">
        {/* The proof of place: station and Ereignis, fetched with the link
            token before any digit. Whoever scanned a poster must see they
            reached the right brigade — the heading falls back to the bare
            prompt only while the proof has not arrived. */}
        <div className="mb-6">
          {(proofPending || doorContext?.station_name) && (
            <p className="text-[13px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
              {doorContext?.station_name ?? '\u00a0'}
            </p>
          )}
          <h1 id="feld-code-title" className="mt-1 text-3xl font-semibold">
            {doorContext?.event_name ?? t('code.title')}
          </h1>
          {doorContext?.training_flag && (
            <TrainingBadge label={t('code.training')} className="mt-2" />
          )}
          {/* Always visible, not withheld until a failure: the reasoning that a
              scanner "just saw the poster" does not survive a gloved hand and a
              borrowed phone. Above the boxes, so the keyboard never hides it while
              the boxes show. */}
          <p className="mt-3 text-sm text-muted-foreground">{t('code.whereHint')}</p>
        </div>

        {/* The cells over ONE invisible input: the input keeps the number
            pad, paste and the accessible name; the cells are the rendering.
            Labelled BY the heading — one accessible name, not two. */}
        <div className="relative" onClick={() => codeInputRef.current?.focus()}>
          <input
            id="feld-code"
            ref={codeInputRef}
            aria-labelledby="feld-code-title"
            // A phone must open the number pad for this, and a browser must
            // not offer to remember it like a password.
            inputMode="numeric"
            autoComplete="off"
            pattern="[0-9]*"
            value={codeInput}
            autoFocus
            disabled={boxesClosed}
            onFocus={() => setCodeFocused(true)}
            onBlur={() => setCodeFocused(false)}
            onChange={event => {
              // No maxLength: it would cut a pasted «482 913» before the space is gone. Up to six
              // also at a four-digit door: the KP may have made a new code (`submitCode`).
              setCodeInput(event.target.value.replace(/\D/g, '').slice(0, MAX_CODE_DIGITS))
              // Typing clears a verdict about the digits, not one about the
              // network or this phone's lockout — those are still true. The
              // Ereignis-wide lockout goes too: new digits may be the KP's new code.
              setCodeError(current =>
                current?.kind === 'wrong' || (current?.kind === 'locked' && current.wholeEvent) ? null : current,
              )
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') submitCode()
            }}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
          <div aria-hidden className="pointer-events-none flex justify-between gap-5">
            {codeGroups(codeLength).map(group => (
              <div key={group[0]} className={`flex flex-1 ${six ? 'gap-2' : 'gap-3'}`}>
                {group.map(index => (
                  <div
                    key={index}
                    data-testid="feld-code-box"
                    className={`flex flex-1 items-center justify-center rounded-xl border-2 bg-muted font-semibold tabular-nums transition-colors ${
                      six ? 'h-16 text-3xl' : 'h-20 text-4xl'
                    } ${
                      codeError?.kind === 'wrong'
                        ? 'border-destructive'
                        : codeFocused && Math.min(codeInput.length, codeLength - 1) === index && !boxesClosed
                          ? 'border-ring ring-2 ring-ring/25'
                          : 'border-border'
                    } ${boxesClosed ? 'opacity-60' : ''}`}
                  >
                    {unlocking && index === codeLength - 1 && codeInput.length === codeLength ? (
                      <ShellLoader className="size-6 text-muted-foreground" />
                    ) : (
                      codeInput[index] ?? ''
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>

        {/* Wrong: the only failure the typing can fix — so it is also the only
            one that says where the code is written. Since the slip carries it
            (see `links-qr-sheet`), that sentence is now true. */}
        {codeError?.kind === 'wrong' && (
          <div className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">
            <p className="font-medium text-destructive">{t('code.wrong')}</p>
            {codeError.attemptsLeft !== null && (
              <p className="mt-0.5">{t('code.attemptsLeft', { count: codeError.attemptsLeft })}</p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">{t('code.whereHint')}</p>
          </div>
        )}

        {/* Locked: the one message where the crew's own typing may not be to
            blame at all — the station NATs every phone behind one address. */}
        {locked && (
          <div className="mt-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning-foreground">
            {codeError.wholeEvent ? (
              <>
                <p className="font-medium">{t('code.lockedEventTitle', { time: countdown })}</p>
                <p className="mt-0.5">{t('code.lockedEventBody')}</p>
              </>
            ) : (
              <>
                <p className="font-medium">{t('code.lockedTitle', { time: countdown })}</p>
                <p className="mt-0.5">{t('code.lockedBody')}</p>
              </>
            )}
          </div>
        )}

        {/* Offline: nothing was checked, so nothing is known about the code. */}
        {codeError?.kind === 'offline' && (
          <div className="mt-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-foreground">
            <p className="font-medium">{t('code.offlineTitle')}</p>
            <p className="mt-0.5">{t('code.offlineBody')}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t('code.offlineHint')}</p>
          </div>
        )}

        {/* No standing submit button: the last digit submits by itself, so
            the happy path never shows a control that could look dead. The one
            deliberate tap left is the offline retry — the digits are kept and
            probably right, so retrying must not mean retyping. */}
        {codeError?.kind === 'offline' && (
          <Button
            size="lg"
            className="mt-6 w-full"
            disabled={!sendable(codeInput) || unlocking}
            onClick={submitCode}
          >
            {t('code.retry')}
          </Button>
        )}
      </div>
    </div>
  )
}
