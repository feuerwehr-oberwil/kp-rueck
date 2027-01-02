# Frontend conventions

Rules for code under `frontend/`. [`../AGENTS.md`](../AGENTS.md) points here before a frontend
change. Read the section you touch. The visual rules and their reasons are
[`DESIGN.md`](DESIGN.md).

## Next.js and React

- **Client Components in practice**: **all 23 pages under `app/` are `'use client'`**. This is
  the reality, not an aspiration to fix. The root layout mounts 9 providers (auth, operations,
  event, theme, i18n, …). The board is a live, interactive surface, so there is no meaningful
  server-rendered page here. Do not "restore" server components on a page as a cleanup: it fails
  on the first context hook. Server components are still fine for genuinely static leaf
  components that touch no context.
- **The app runs on the React that Next vendors, not on `package.json`'s.** Next renders the
  App Router with its own React (a 19.3 canary in Next 16.5). So a React API that Vitest and tsc
  accept can still be missing in the browser. Import `useEffectEvent` from
  `lib/hooks/use-effect-event.ts` (lint stops the import from 'react'). Use it for
  «the latest X without re-running». exhaustive-deps has 0 warnings, and the lint ratchet caps its disables. A
  disable that must stay says why on its line (`-- reason`).
- **Two TypeScript versions, on purpose.** `typescript-native` is TypeScript 7 and gives the `tsc`
  command (type check about 10x faster). `typescript` is Microsoft's side package of version 6
  (`tsc6`): `next build` runs that command, and ESLint, openapi-typescript and our tests import
  its API. typescript-eslint takes no 7 yet (it declares <6.1). When all of them do, go back to one entry.
- **API Integration**: Centralized API client in `lib/api-client.ts`. Collection routes need
  their trailing slash, or a write is lost to a 307: [`BACKEND.md`](BACKEND.md#api-endpoints).
  - Wire types are aliases of the spec: `Out<'XResponse'>` / `In<'XCreate'>` from
    `lib/api/wire.ts` over the generated `lib/api/schema.d.ts` (`just openapi`). Every JSON
    route has a model, so a hand type is never the answer: narrow a `str` vocabulary beside the
    reason. A stored document served without its unset keys (the roster-snapshot status, the
    diagnostics bundle) is `Sparse<'X'>`: its optional fields may be absent.
  - `request<T>` is for a route that answers JSON, `requestVoid` for a bodyless one (204). No
    answer after the retries rejects with `NetworkError`, a read as well as a write – never
    `undefined`. So every call is awaited, returned, caught or handed to React Query. The
    typed lint (`no-floating-promises`, `no-misused-promises`, errors) catches the common
    drops (a bare call, an async callback where a void one goes). `void p` only where the
    callee catches and says its own failure (`onClick={() => void save()}`); a promise kept
    in a variable or ref still needs its own catch.
  - Socket events: `wsClient.on(name, listener)` takes the names in `WsEvents`
    (`lib/websocket-client.ts`, the backend's `WsEvent`). In-tab window events:
    `emitAppEvent` / `onAppEvent` (`lib/app-events.ts`). Board drags: `lib/board-drag.ts`.
- **State Management**: React Context for global state (`lib/contexts/`, the board in `operations-context.tsx`)

## Server reads

A read from the server (other than the board snapshot) is a TanStack Query `useQuery`
(`lib/query/`, provider in the root layout). Move a hand-rolled read (state + loading + failed +
reset + poll + socket refetch) over when you touch its file; `kp/no-effect-read` counts the rest.

- **Key** from `lib/query/keys.ts`, scoped to what it reads and to the signed-in user:
  `queryKeys.x.of(useReader(), incidentId)` (`lib/query/reader.ts`). The key is the stale
  guard: a late answer for the previous Einsatz lands in its own entry, and an account switch
  without a sign-out re-renders every read onto the new user's key in the same render, so no
  frame shows the previous user's answer. A literal array does not type check as a key
  (`Register` in `keys.ts`). No id yet → `queryFn: skipToken`.
- **Socket**: add a line to `ROUTES` in `lib/query/socket-bridge.ts` (event → kinds, optionally
  only the ids the payload names). It also refetches those reads once when the socket comes back.
- **Poll**: spread `usePollOptions(ms, { pauseWhenHidden, skipWhileWsConnected })` – the same
  rules as `usePolling`; walls pass `pauseWhenHidden: false`. Both stop in a released tab
  (`lib/tab-release.ts`: a public-demo tab that was hidden for 10 minutes, or hidden when the
  demo was reset, asks nothing more, so the demo can sleep). A timer of your own that asks the
  server reads `isTabReleased()`.
- **Offline**: no retries and no `navigator.onLine` gate (`lib/query/client.ts`) – the transport
  retries and reports the outage (`NetworkError`). A failed refetch keeps the last `data`;
  `isError` is «the last try failed».
- **Tests**: `renderWithIntl` brings a fresh cache; a bare `renderHook` takes
  `{ wrapper: queryWrapper() }` (`test-utils/query-wrapper.tsx`).
- The board snapshot (`lib/contexts/operations/`) keeps its own sync; it is not a query. A push
  reloads the parts it touches (`lib/board-parts.ts`), and lists that must agree are one part. A
  write that changes a list of the board without a push shows on another desk only after a full
  load: broadcast it.
- **UI Components**: shadcn/ui components in `components/ui/`

## First paint

What a page needs for its first screen is imported statically. Everything that only opens later –
a dialog, a sheet, the ⌘K palette, a Settings section, MapLibre – is a chunk of its own.

- **`components/lazy-surfaces.ts` is the list.** Import a surface from there, never from its own
  module: one static import from a page or the shell puts the code back in front of the first
  paint. A new one is one `lazySurface(…)` entry (`lib/lazy-surface.tsx`); Settings sections are in
  `app/settings/lazy-sections.tsx`.
- **`closed` decides when a mounted surface is fetched.** Closed, it waits for `afterFirstScreen`
  (`lib/first-screen.ts`): the launch cover is gone, and the operator moves, taps or types, or
  2 s pass. Open, it is fetched at once. Fetched right after hydration instead, the chunks take the
  line and the processor from the board's own data, and the cover stays up longer than before.
- **Opened before its code is there**, a surface shows the wait, and after a failed try the reload
  (`components/pending-surface.tsx`). Give one that opens over the page its `close`: the loading
  window then holds the keyboard, so nothing typed reaches the board's shortcuts, and Esc closes it.
  A chunk with several dialogs lists them, each with its «Abbrechen» (`severalDialogs`): one that
  is missing there opens with no sign of it until the chunk is in.
- **Hover and focus ask earlier**: spread `prefetchOn(Surface.prefetch)` on the control that opens
  it.
- **Hover is not enough on its own.** A board window stays open for days, and a deploy removes the
  chunks it was built with. So every surface is also fetched without anyone asking.
- **What listens for live events is never lazy** (the bell's rail, the toasts, the pickup prompt,
  `AlarmInboxNews`): an event that arrives before the chunk is lost. Keep the listener in the shell
  and make only the view lazy, as `useCommandPaletteOpen` and `useIncidentDialogs` do.
- **Not `next/dynamic`**: a chunk that fails to load throws there into the page's error boundary.
- **A late chunk brings no CSS of its own.** Next hands its stylesheet to React, and React holds every
  update of the page until the file is in: on the board, the click that picked a card took effect
  late and the next key was lost (22.12.2026). Import such a stylesheet in `app/layout.tsx` too;
  `scripts/check-late-css.mjs` checks it after the build.
- **What a page loads first has a budget**: `scripts/check-first-screen.mjs` runs after the build
  and compares each page's gzipped scripts and stylesheets with
  `scripts/first-screen-baseline.json` (+5 %). Red means an import came in: make it late. If the
  growth is wanted, run it with `--update`, in a commit of its own with the reason.
- **A style rule does not search the whole page** (`body:has(X) y`): each element that came or went
  made the browser work out the style of all ~2,000 elements of the board again, 7.5 ms instead of
  0.2 (22.12.2026). Put a `<RootFlag>` (`components/ui/root-flag.tsx`) inside X and write
  `html[data-…] y`. The one such rule left, for the closing footer sheet, does not do this: measured.

## Phone layout
- **The phone frame (owner picks 1A + 2A, 24.11.2026)**: the pages about the open Ereignis
  (board, Lagekarte, «Alle Ereignisse», Übungs-Steuerung) start with the Ereignis pill
  «<Ereignis> ⌄» (`components/mobile/phone-event-pill.tsx`). Einstellungen and Hilfe show their
  own title only: nothing on them belongs to the open Ereignis. The pill IS the menu: the open
  Ereignis, the switch, «Alle Ereignisse», Einstellungen, Hilfe, the account and «Abmelden» –
  Einstellungen and Hilfe live there only. The board puts `PhoneEventPill` in its own head; the
  other Ereignis pages put `PhoneEventHead` above their header. The bottom nav has five tiles:
  Einsätze · Lagekarte (pages) · Personal · Meldungen (sheets over the page) · Mehr (the tools
  for the open Ereignis, off without one). Meldungen is the phone's
  bell: its count is the bell's open entries plus the new Alarmeingang alarms, and its sheet
  lists both, read-only for the board. A new nav page names its tab in `TAB_OF_PAGE`, and gets
  the head if it is about the open Ereignis.
- **The phone Lagekarte is the map, full screen (owner pick 3A, 24.11.2026)**: from under the
  pill to the bottom nav, edge to edge – no second Einsätze list (that is the Einsätze tab).
  MapView's `floating` prop carries it: the search field floats on top, with
  the hits under it (Einsätze, then addresses); the count chip («18 Einsätze · 1 Abholung», a tap goes to the next
  Abholung) under it on the left. The map's own controls are ONE floating family – 44px, one
  corner (`rounded-md`), the card surface: zoom, fit-all, «Messen» and «Ebenen» on the right under the search row,
  Legende above the ⓘ bottom-right. «Ebenen» also holds the status groups there (the desk's
  are the rail's headings). A marker tap selects and opens the peek
  (`components/mobile/map-incident-peek.tsx`, MapView's `floating.foot`): number, address,
  status, age, EL, vehicles, the Abholung as a label; «Alle Details» opens the phone detail
  sheet. A second tap on the marker, ✕ or a tap on empty map closes it. Every flight keeps the
  pin above the peek (`chromeFitPadding`'s `foot`). The desktop /map is not touched by any of it.
- **A viewer on a phone gets the same shell, read-only (owner pick 4A, 24.11.2026)**. Below
  `md` a signed-in viewer opens the board, the Lagekarte and «Alle Ereignisse»; every other
  page sends it to the phone board. Anywhere wider it gets the wall board (`/display/board`), and
  before an Ereignis is on it the page that names the account (`components/display/view-only-notice.tsx`).
  The rule lives in `lib/role-home.ts` (`ProtectedRoute`, the login's landing). The viewer's
  head says «Nur Ansicht» (`ViewOnlyTag`). Its pill has no Einstellungen, its Meldungen no
  Alarmeingang and no dismiss, its «Mehr» only Verlauf and Kennzahlen. A phone control that
  writes is hidden from a viewer: `isViewer` is the role, `isEditor` is also off for an editor
  on a standby-led Ereignis. Add it to `tests/e2e/07-viewer-role/phone-shell.spec.ts`,
  which also fails on any write request or 401/403 in a phone viewer's session. The QR viewer
  link (`/display?token=…`, no login) is a separate, token-scoped surface: on a phone it opens
  its board, not the four-mode picker. The page tabs sit in a bottom bar with their words, the
  Ereignis name keeps one line, and the search has a row of its own below `lg`.
- **«Feld» in the phone Einsatz sheet** (`components/mobile/phone-field-block.tsx`): the Rapport's
  state and the field's own words, read-only. It takes them from `useFieldThread`, the desk
  thread's list. A pointer to the desk's Feld tab lands on it, unfolded (`phoneSheetBlock`).
- **Phone geometry (one source)**: `--kb-inset`, `--vv-top`, `--vv-height`, `--nav-reserve`,
  `--sheet-top` and `html[data-kb]` are measured and published on `<html>` (contract + the iOS
  model in `lib/viewport-insets.ts`). Never hard-code the bottom nav or the keyboard:
  - A phone list under the nav ends with `pb-nav-reserve`.
  - A sheet's foot ends with `pb-sheet-safe`. A modal sheet covers the nav, so it has no nav
    reserve inside it.
  - A bar fixed at the bottom stands on `var(--kb-inset)`. On a link page (/feld Schadenplatz,
    /reko) that bar is `LinkPageFooter`: it publishes its height as `--nav-reserve` (the page
    root ends with `pb-nav-reserve`) and steps aside while a keyboard is up, unless it holds the
    focus.
  - A phone form goes in a bottom `SheetContent` (`SheetBody` scrolls, footer stays). While a
    keyboard is up, the sheet FILLS the visible band exactly (`top: var(--vv-top)`,
    `height: var(--vv-height)`), with the footer on the keys. iOS never shrinks the layout
    viewport, so while the keyboard is up, never bottom-anchor the sheet and never reserve room
    above the keyboard.
  - The sheet opens without focusing a field (no keyboard until a tap). It gets grip +
    swipe-to-dismiss for free. The swipe closes through `onOpenChange`, so a form with unsaved
    input guards that (`useUnsavedChangesWarning`). A row or a button starts the pull too (a tap
    stays a tap); a field, a slider or a map never does (`lib/sheet-swipe.ts`).
  - One head for every phone sheet: a `gap-0 p-0` `SheetContent`, a `SheetHeader` with no
    className (24px in, no hairline, the title at its own size), then a `SheetBody` (`px-6`) that
    scrolls. The head never scrolls away; the ✕ is the 36px muted plate (globals.css). A footer
    sheet keeps its `px-6 py-4` frame with a `p-0` header – the same lines.
    A head that must shrink while typing keeps the frame and pulls its body up instead
    (`[:root[data-kb]_&]:-mt-2` on the `SheetBody`, «Neuer Einsatz»): a className on the
    `SheetHeader` drops the frame.
  - A window that is a sheet on the phone and a dialog on the desk is a `ResponsiveDialog`
    (`components/ui/responsive-dialog.tsx`). It owns the switch and this frame; its classNames
    style the desk only. Never build both branches by hand (`responsive-dialog.test.tsx`).
  - Fields that are not the operator's own data (Meldung, Einsatzort, Melder, Telefon) carry
    `autoComplete="off"`, or iOS offers «AutoFill Contact».
- **Phone forms: labels ABOVE their field**, never beside it. `DetailField`, `DetailToggle`,
  `SettingRow` and `LocationInput` stack by themselves below 768px (`useStackedFields` in
  `components/ui/use-stacked-fields.ts`; switches stay label-left / switch-right). Build forms
  from them. Never hand-roll a `w-[120px]` label gutter or a label|control flex row. Desktop
  keeps the side-by-side rows.
- **Phone list screens have ONE action, in a footer** in flow directly above the bottom nav – not
  a button above the list, not floating over cards. In an Übung the board's footer is a split button
  «Neuer Einsatz | ▴»; the ▴ triggers Normal, Kritisch or Telefon at once and links to the
  Übungs-Steuerung (owner pick 5B). The list root pads by `--nav-reserve`. The
  scroller reserves only what the keyboard covers beyond nav + the footer's measured `--list-foot`.
- **Phone filters = the search field + ONE square funnel** – no chip rows on the phone. The
  funnel is a `DropdownMenu` of checkable rows with counts, with «Alle zeigen» first while
  something is ticked. On = `variant="selected"`, with the ticks named in its `aria-label` and in
  a «Gefiltert: …» line. Its width never changes.
- **A page level deeper (a step, a detail over a list) is one history entry**
  (`useHistoryLevel` in `lib/hooks/use-history-level.ts`), so the phone's back gesture steps up
  one level instead of leaving the page. Its in-page «Zurück» calls what the hook returns.
  Today: /alarm's review step, the /feld Schadenplatz, the phone's Einsatz and the bottom bar's
  sheets. A tap that closes a level AND goes to another page navigates in `afterLevelClosed`.

## Overflow
- **Nothing overflows sideways – check with `pnpm overflow-scan`** (`frontend/scripts/overflow-scan.mjs`,
  local stacks only: `BASE_URL=http://localhost:3000 SCAN_ADMIN=user:pass pnpm overflow-scan`; narrow
  it with `SCAN_ONLY=help,feld SCAN_WIDTHS=360,393`, iPhone engine with `SCAN_BROWSER=webkit`). It
  visits every route, the Feld flow, the public links and the openable dialogs at
  360/393/768/1280/1920 in light + dark. It writes `overflow-scan/findings.md` with these
  findings: page or list that scrolls sideways, an sr-only/absolute box escaping its scroller,
  text out of its box, text or a placeholder clipped without ellipsis, a control laid over text,
  ellipses nobody can read past.
  - Run it before a UI PR. When you add a route or dialog, add a visit.
  - Fix at the cause: let text wrap (`break-words`, `min-w-0` on the flex child), stack or wrap
    on the phone, use `truncate` only with the full text in `title`. Never use a blanket
    `overflow-x: hidden`.
  - Known traps: a `flex-1` `TabsTrigger` gets an equal share, not its label's width; a scroller
    needs `relative` or its rows' sr-only labels stretch the page; a dialog/sheet header keeps
    2.5rem clear for the ✕ (globals.css); `ScrollArea` lays its content out at the viewport width
    (`[&>div]:!block`); at exactly 768px the board is desktop but the ≤768 44px touch rule applies.
  - **44px on a phone, upright or sideways**: the `phone:` variant (`globals.css`: ≤768px, or a
    coarse pointer on a window ≤500px high). The base rule sizes every control that sets no height
    itself; a size class beats it, so a small control adds `phone:min-h-11` (`Button` does it for
    all its sizes). A desk, a touch laptop included, stays dense.
  - `[data-overflow-ok]` exempts a deliberate case. Say why beside it.


## i18n

- **i18n**: German is canonical (`messages/de.json`). `fr`/`it` are deep-partial overlays merged
  over German (`lib/i18n-catalogues.ts`); missing keys fall back to the German string.
  - **The catalogues stay on the server.** `lib/i18n-catalogues.ts` is `server-only`: a client
    module that imports it fails `next build`, because one such import puts every language into
    the chunk all pages load. The browser gets the ONE catalogue of its language with the page:
    the root layout gives it to next-intl's provider, and `<MessagesOutsideReact>` hands the same
    object to the code outside React (`lib/i18n-messages.ts`: `translateOutsideReact`,
    `pageMessages()`, `availableLocales()`).
  - **Nothing translates while a module loads** – the messages come with the first render. Call
    `translateOutsideReact` inside the function that needs the text; a zod message is a function
    (`{ error: () => translateOutsideReact(…) }`). Lint holds it. A text that goes into
    server-rendered HTML takes `useTranslations`.
  - The language pickers offer a locale only when its overlay covers **every** German leaf
    (`coversGerman` → `AVAILABLE_LOCALES`, in the browser `availableLocales()`) – not "has some
    translations". One missing key hides the language entirely. So **`de.json` and `fr.json` must
    stay leaf-for-leaf equal**. A German key added without the French one silently drops French
    out of the picker.
  - Today: **`de` + `fr` ship, `it` is still `{}`**. Locale is per-device via the `NEXT_LOCALE`
    cookie.
  - The in-app help is a separate per-language Markdown file
    (`frontend/public/content/help/index.md`, `index.fr.md`), not part of the catalogues.
  - Backend output (API error details, PDFs, exports, thermal print) is German-only for now. The
    exceptions are notifications (`type` + `params`, see «Notification text») and coded errors:
    the `/feld` errors and the refusals an operator sees on the board. They carry a stable `code`
    that the client says per locale (`errors.codes.*`, `backend/app/utils/error_codes.py`). Raise
    `DomainError` (CRUD) or `CodedHTTPException` (a route) and keep the German `detail`.
  - Message text that the frontend builds for the CREW – WhatsApp (`lib/whatsapp-formatter.ts`),
    Divera (`lib/divera-formatter.ts`, the Divera send/message dialogs) – is German by design,
    whatever the device's language: it lands in the crew's group.
  - Everything the operator reads on screen goes through the catalogue, incident types and
    priorities included (`getIncidentTypeLabel`, `incidents.priority.*` – there is no German
    label map in code).
  - **Renaming a key means renaming every call site**: next-intl renders a missing key as its
    path instead of throwing. `lib/i18n-keys-used.test.ts` resolves every literal `t('…')` to its
    `useTranslations` namespace and fails on keys absent from `de.json`. Dynamic `${…}` keys need
    an entry in the label-coverage tests instead.

## Words and wall text

- **Words**: **Mannschaft** = the crew of an Einsatz/Auftrag; **Personal** = the roster
  (sidebar, settings, check-in). The verb is **zuweisen** (never zuteilen). Releasing a resource
  is «freigeben». A confirm button names the consequence («Ohne Mannschaft disponieren»,
  «Angekommen melden»), never «Ja, …» (KP Front WORD.7).
- **Einsatz, Meldung, Meldungen**: an **Einsatz** is a card, and it is what Kennzahlen count
  («3 Einsätze»). The tile that counts every Einsatz of the Ereignis says **Total** («Total 21»,
  beside «Offen», «In Arbeit», «Erledigt»; French «Total» too): the wall's column head
  «Einsätze 19» counts the ones not yet done, so one word must not name two numbers. A **Meldung** is an Einsatz's text (the field «Meldung»);
  **Meldungen vom Feld** are the crew's messages. **Meldungen** is also the one name of the
  bell: phone tile and sheet, desk rail, tooltip, command list. An entry in it is a «Meldung».
  The bell is never «Benachrichtigungen» (that word stays with the settings section). French, in
  the same order: **intervention**, **annonce**, **annonces du terrain**, **Annonces**.
  `lib/words.test.ts` holds the bell's name, the Kennzahlen word and «Total» in both catalogues.
- **Wall text (`/display/*`) wraps, it does not truncate** – nobody at a wall can hover a
  tooltip. Addresses, column heads and labels use `WALL_TEXT_WRAP` (`lib/kanban-utils.ts`:
  hyphenate, `break-words` only as last resort, never `break-all`). If a fact still must fit one
  line, move it to its own line instead of ending it in «…».
- **Resource conflicts**: UI warns when assigning already-assigned personnel/vehicles/materials

## Comments

- **A comment says what the code does and why.** History goes in the commit message: what the
  code used to do, «no longer», «previously», which hill-climb round changed it. `git log -L`
  finds it there, and it cannot go out of date.
- **Trim history as you go, not as a sweep.** When you edit a file for another reason, rewrite
  the history comments in the code you touch so they say the current behaviour.

## Patterns

- **Loading states – one signal, always with words.** A full-screen start (auth probe, Microsoft
  callback) is `components/boot-screen.tsx`: snail + «KP RÜCK» + the station's name + the phase,
  no percentage, and «Neu starten» after 9 s. The station's name shows once this device has
  loaded a board (`lib/station-name.ts`; the login card shows it too). In the app it is the shell
  trail (`components/ui/shell-loader.tsx`): `LoadingStatus` for a stand-alone wait (words
  required, `role="status"`; `surface` = 48px stacked for an empty dialog/panel, `inline` = 20px
  beside the text), `ShellLoader` in the icon slot of a busy button beside its label (a spinner
  is a lint error). «Not known yet» is not «none»: a query's data that falls back to `[]` without a
  look at `isPending` is a lint error (`kp/no-empty-before-loaded`), because it draws «Keine …»
  first and jumps later. Do not add an artificial minimum wait. Under reduced motion
  the trail and the snail stand still, and overlays fade without zoom/slide (`globals.css`, via
  tw-animate's variables). Never use a blanket `transform: none`: it breaks positioning and
  drag-and-drop.
- **The snail is shared with KP Front and edited there.** `frontend/public/firefighter-snail-loader.svg`
  is a byte-identical copy of kp-front's `public/firefighter-snail-loader.svg`, and
  `SHELL_TRAIL_PATH` is its `fs-shell-trail` path. Never edit either here. Set the wrapper’s
  `--accent` to KP Front’s default red for the active theme. The SVG is in `shared/MANIFEST.json`;
  `shell-loader.test.tsx` holds `SHELL_TRAIL_PATH` to it.
- **Toasts – one message surface**: one lane, `components/ui/sonner.tsx`. Sonner runs
  `unstyled`. Its injected CSS is unlayered and beats every Tailwind utility, so tone classes on a
  call site do nothing. Every type gets the same neutral card, with tone only in the glyph.
  `toast.error` is the only tinted card: use it for failures and nothing else. Pass `duration`
  only when you mean it. The lifetime comes from the text length (`lib/toast-lifetime.ts`:
  Front's curve plus two Rück additions – a failure gets the 6 s button floor too, and the
  «Anzeigedauer» setting scales everything). A bare `toast()` bypasses that: use `unmutedToast`
  (also shown on the quiet phone, `/feld` and `/display` surfaces). Every «Rückgängig» is
  `undoToast` (`lib/toast-undo.ts`: unmuted, one shot, and the target of ⌘Z / Ctrl+Z).
  Phone placement reads `--nav-reserve` / `--sheet-top` / `--kb-inset` on `<html>`.
- **Failed reads say so**: «nichts da» only after an answer. The transport (`lib/api/http.ts`)
  says a server fault once for all requests, so a caller adds no toast of its own unless it names
  what was not saved. A share link is «ungültig» only when the server refused it (`isRefused`,
  `LinkInvalidCard`); every other failure is `LinkUnreachableCard`.
- **The wall map is one scaled layer** (`wallScale` on `MapView`, `lib/hooks/use-wall-scale.ts`):
  write every size for the map's own px, and it grows with the wall. Compare a DOM box with
  `map.project()` only through `boxInside` (`lib/map-view.ts`).
- **Focus goes back by itself**: `DialogContent`, `SheetContent` and `AlertDialogContent` carry
  `ReturnFocus`. It also goes past a menu or a sheet that handed over. Write
  `onCloseAutoFocus` only when the focus belongs somewhere else.
- **Several long-wait warnings are ONE toast** («8 Einsätze warten lange», `planToastBurst` in
  `lib/notification-policy.ts`); its button opens the list, which still names each of them.
- **Notification text**: toasts and the bell show a notification as line 1 = what is asked,
  line 2 = where · who, source as glyph (`lib/notification-format.ts`). The backend sends
  `type` + `params` (the facts, one shape per type) and a German `message`. One function in
  `backend/app/services/notification_params.py` builds every row and returns both. The client
  renders `params` through `notifications.messages.*` in the device's language. To add or change
  a notification, add or update its builder there (+ its pinned test), and its case + copy (de AND
  fr) + test in `notification-format.ts`. A row without params, an unknown type/variant or a missing fact
  falls back to the German `message` on one line, so nothing is lost. Never parse `message`.
- **«Synchronisiert» means the server confirmed it** (`lib/field-save.ts`, `components/kanban/field-save-status.tsx`)
  – KP Front's word for the same fact; Front's «gespeichert» means «on this device». The detail's
  free-text fields say it with a mark inside the field (`FieldSaveMarked`: trail / ✓ / !, the words are its
  title), so a save never moves the rows below; only a failure opens a block under the field. The
  self-saving settings write «Wird synchronisiert …» / «Synchronisiert – hh:mm» into the padding under theirs.
  - `updateOperation` (the one funnel) feeds the store. A field is «saved» only when the PATCH
    that carries its NEWEST text has answered.
  - PATCHes run one at a time per incident (`KeyedSerialQueue`, no line-skipping – not even on
    `pagehide`), so the server sees edits in order.
  - Each text goes out with `text_base` (the text this window last saw the server confirm).
    Somebody else's newer text is a 409 `text_conflict`. It shows in amber under the field,
    with «Meinen Text behalten» / «Diese Fassung übernehmen». The board takes the server's text
    from the 409 at once, so «übernehmen» shows it even when the reload fails. The reload waits
    behind the card's queued writes, or it paints another field's old text back.
  - A failed text stays as a draft in the field. Render the control's `value` from
    `useFieldSave(...).value`, never straight from `operation`, or a reload replaces the draft.
    The draft is sent again only via «Erneut synchronisieren». There is no automatic resend (the
    HTTP client never retries a mutation) and no offline queue.
  - Closing or reloading the window asks first while a text failed, is in a PATCH that has not
    answered (a 409 would have nobody to show it to) or waits behind one
    (`fieldTextsAtRiskOnUnload`). It also asks when the debounced texts together, each with its
    base, exceed 60 kB of JSON: the browser refuses larger keepalive bodies. Any other debounced
    text is flushed on `pagehide` and does not ask.
  - Drafts are scoped to user + Ereignis. A user switch drops them, and a queued write of the
    previous user is not sent – nor a queued text across a sign-out and back in.
  - A form that is not a field of a card (`/alarm`, `/feld`, «Neuer Einsatz») keeps what is typed for
    this tab with `lib/utils/tab-draft.ts`, one key per person and Ereignis (`/alarm`: per link).
  - A new free-text incident field goes into `SAVED_TEXT_FIELDS` and the backend's
    `IncidentTextField`.
  - «Notizen» of an Einsatz are not such a field: they are entries, written through `NoteComposer`
    (`components/notes/`, `lib/notes.ts`) as lines of the Verlauf. Append-only, so no conflict. One
    list for every page (`NoteHost` in the root layout, opened through `lib/note-compose.ts`); it
    owns its text until the server has it, and page shortcuts are off while it is open.
- **Connection notice** (`components/connection-notice.tsx`): it stands IN the page head, never as a
  band above the page, which pushed everything down. Every page has one head with a
  `<ConnectionNotice />`. The head's TOP row carries `data-page-head`; a search, a filter, a title
  or a picker in a row under it does not (owner, 22.12.2026). `data-page-head="md"` marks a header
  that is the top row from 768 px up only: on a phone it stands under `PhoneEventHead`. While the
  notice shows, the top row and the phone's system bar turn amber
  (`data-connection-lost`, globals.css; `lib/theme-color.ts`). A connected WebSocket vouches for the board only after a load got through
  AFTER the socket came up (`BoardSyncStatus.liveSince`). «connected»/«connecting» alone never
  hide the warning. In a bar with a clock (board, Lagekarte, wall) it takes the clock's place
  (`ClockSlot`), so the bar keeps every width; without a connection a narrow one says
  «Offline · Stand 09:55» (`ConnectionState.short`). Who says the outage on screen claims it
  (`useOutageVoice`): then no toast repeats it. A failed read (5xx) still gets its toast, one per
  message – except while nothing was loaded at all (`reads: true`), where the head or
  `BoardLoadErrorPanel` / `EventsNotLoaded` says it with the retry. The pages without a page head (/feld, /reko,
  /alarm, /check-in, login) have no claim: there the toast is the only voice (`lib/api/http.ts`).
- **Form messages** (`components/ui/form-message.tsx`): say what is wrong with a field UNDER it.
  Red `error` blocks saving: `role="alert"`, the control gets `fieldMessageProps(id, 'error')`
  = `aria-invalid` + `aria-describedby`, and a submit focuses the first blocking field via
  `focusFirstBlockingField`. Amber `advice` is a polite status and never blocks. Use no toast for
  a field problem. Never grey out a submit button without a word. `DetailField` takes `error` /
  `advice` and renders it with the id `formMessageId(htmlFor)`.
- **Questions = `ConfirmDialog`** (`components/ui/confirm-dialog.tsx`): Abbrechen + the main
  answer in the footer row. A third «… stattdessen» answer (`extraAction`) is a full-width line
  of its own ABOVE that row (`AlternativeAnswer`), never a ghost button beside Abbrechen. If a
  gate's Abbrechen is an undo, the gate passes `onCancel` (the caller closes it) instead of
  `onOpenChange`, so a confirm can never count as a cancel.
- **Two changes, no safe yes = `ChoiceDialog`** (`components/ui/choice-dialog.tsx`, owner pick 3A,
  23.11.2026): the Doppelbelegung and the vehicle that drives an Auftrag. Two choice cards, each
  with a before/after `ChoiceDiagram`, one consequence sentence and a letter key; the footer has
  only Abbrechen, ink and focused, so Enter and Esc change nothing. No key reaches the board
  under it (the board's digits listen on `window`).
- **Subject line**: a question about one Einsatz names it under the title – `subject` on
  `ConfirmDialog` / `PickerDialog` (`SubjectLine`, `incidentSubject(op)`:
  «14 · Hauptstrasse 4»), not in the sentence.
- **Pick a person = `PersonPickTile`** (`components/kanban/assignment-list-section.tsx`) in a
  `PickerDialog` (`components/ui/picker-dialog.tsx`: dialog on a desk, bottom sheet on a
  phone). The tile has a tick box, `PersonName` and the one rank · where · roles line. Chosen =
  sel wash; the current holder shows «aktuell». A tap ticks, «Übernehmen» applies. When nothing
  is ticked, a line above the list says so. Used in: Driver, Reko zuweisen/übertragen, Reko-Modus
  and the assignment dialog's crew.
- **A picker lists the whole roster of the Ereignis**: the people checked in, then the block
  «Nicht eingecheckt» (`useOperations().notCheckedIn`, `lib/not-checked-in.ts`; nobody «nicht
  verfügbar»). Their tile says «wird eingecheckt», and the pick sends `check_in: true` with the
  assignment: the server assigns and checks in in one transaction, a toast says both. The search
  covers both blocks, in every mode of a picker, and everybody who is not checked in stands in
  the last group (a Reko holder too: `notCheckedIn` carries `isReko`). The person bar and every other list keep `personnel`, the people checked
  in. A new picker of people takes both lists. Only a picker says `checkIn` to the shared assign
  actions: a drop or the undo of a release checks nobody in. The board load writes both lists
  with the snapshot it accepts.
- **Empty lists** (`components/ui/empty-state.tsx`): say WHY and offer the one way out:
  - search: `SearchEmptyState` («Keine Treffer für «q»» + «Suche leeren»), under every
    `SearchInput`;
  - filter: name it + «Filter zurücksetzen», which keeps the search and every tick;
  - truly nothing: say what would fill it;
  - everything taken: a line above the spoken-for block, not a replacement.

  Title + one line + at most one action, no big icons. The repeated board columns keep their
  single grey sentence. **A title takes no period** – an `EmptyState` title, a toast's first
  line, any `*Title` key. The line under it is a sentence and takes a period.
- **A failed load, save or send is one box** (`components/ui/retry-notice.tsx`): what did not work, in
  a few words («Fahrer nicht geladen»), and its retry inside the box, never beside or under it. The word is
  «Erneut versuchen»; a send says «Erneut senden», a kept draft «Erneut synchronisieren». A whole
  page that failed keeps its one message and one button in the middle; a toast carries its own action.
- **Photos open in the app, never in a tab** (owner pick 23.11.2026): an incident surface (board
  detail, phone sheet, `/display` modal) is wrapped in `PhotoViewerProvider`
  (`components/photos/photo-viewer.tsx`). A part that shows thumbnails registers them
  (`useRegisterPhotos`) and opens the viewer on a tap (`usePhotoViewer`,
  `lib/hooks/use-photo-viewer.ts`). The viewer runs Reko then Rapport photos, ← → / swipe, Esc /
  pull down. The image loads from the photo endpoint itself, so every view stays logged.
- **A photo stays on the device until the KP has it** (`lib/waiting-photos.ts`, IndexedDB): it is
  stored before its row says «Wartet» and goes on by itself when the form opens again. Each door
  names whose photos they are (`PhotoTransport.scope`: door, Einsatz, person – never a token). Each
  photo has an id of its own; the server answers a repeat with the photo it has
  (`uploaded_photo_prefix`, `backend/app/services/photo_storage.py`).
  «Verwerfen» takes the row away only when the device stored that, and then no other tab sends
  the photo. One that is only missing in the storage is sent from memory. Photos a device cannot store are sent from memory; the form
  then says to keep the page open, also while the phone believes it is online.
- **An unsent Reko note of an older version waits in a box above the `/reko` form**
  (`components/reko/old-notes.ts`): its key does not say who wrote it, so the form neither restores nor
  sends it. «Übernehmen» adds it to the form and overwrites nothing; answers that differ from the form
  and text it has no field for stay in the box. «Verwerfen» asks, then deletes it. Without a tap only a
  copy goes that holds nothing the KP has not got; in doubt the box shows.
  Drafts that name their owner (`…@<person>`, `…@link-<id>`) never show there.
- **The Reko tab is THE report, always editable** (owner pick 23.11.2026): one Reko report per
  Einsatz that the field and the KP edit together; no «Ergänzen» step, no earlier reports. Who
  changed what is in the Chronik (`reko_change`, `lib/reko-change.ts`), not in the tab.
- **Maps never rise above overlays.** Every map goes through `components/map/base-map.tsx` (a lint
  error elsewhere). Its
  wrapper is `isolate`, so markers (z up to 1000) and controls (z 2000) only compete inside the
  map. Map chrome laid over a map from outside (chips, legend, fit-all) sits in a wrapper that is
  `isolate` too. Never give map content a z-index meant for the page.
- **MapLibre's worker is a served file**: `scripts/copy-maplibre-worker.mjs` copies it to
  `public/maplibre/` (gitignored) before `dev`/`build`, and `base-map.tsx` calls `setWorkerUrl`.
  Without it, MapLibre 6 under webpack spawns the page as its worker. The basemap still draws,
  but no GeoJSON layer loads and `load` never fires (no fit, pan, routes, lines, trails).
- **Map mode** (`auto` | `online` | `offline`, a database setting chosen in Settings):
  `lib/hooks/use-map-mode.ts` and `getTileBaseUrl()` in `lib/env.ts`. Auto tries the online map
  first and falls back on a network error: to our backend's copy of the swisstopo map
  (`use-own-map.ts`), else to the offline tiles.
- **Map tools** ([`MAP-LAYERS.md`](MAP-LAYERS.md)): MapView's `tools` prop brings «Ebenen», the
  address search, «Messen» and the notices, each a component of its own. «Ebenen»
  (`components/map/layer-panel.tsx`) is the one menu of the map: the page's own marks, labels and
  «Färben nach» (`useMapViewOptions`) and the layers (`useMapLayers`). The map starts quiet – base map,
  vehicles, Einsätze with labels – and switches nothing on by itself, except the Sperrungen for the
  device that enters one. The wall map keeps defaults of its own (`app/display/map/page.tsx`). KP Front's layers mount before
  `LayerAnchor`, whenever they arrive, so lines and routes stay above them.
- **The map moves only when it must**: a selected pin that is in view stays where it is
  (`usePanToSelected`, `inView`); «n Einsätze ausserhalb» counts the ones that are not.
- **Lagekarte labels on a phone** (`lib/map-labels.ts`, ≤767px or coarse pointer): no permanent
  labels below zoom 16 – a tap shows the selected marker's label/card. From 16 on, only labels
  that collide with no other label or dot show. Desktop keeps every label.
- **The Lagekarte remembers its view** (`lib/map-memory.ts`, hooks in
  `lib/hooks/use-map-memory.ts`), so board → map returns to what the operator left. Per device:
  the switches of the page's own marks (`lib/hooks/use-map-view-options.ts`) and the legend open or closed. Per device
  and Ereignis: zoom and position – the first visit fits all Einsätze, later ones open on the
  remembered view and do not fit again (`useRememberCamera`). Per browser session and Ereignis:
  which rail editor is open (without its Auftrag or Reko person) and the search text. Not
  remembered: the automatic colourings. The layers and the aerial photo are kept per browser tab and Ereignis. The legend opens by itself
  only for a colouring the operator changes live: while the page restores (`viewRestored` false
  – the options, then the session of the painted Ereignis) no colouring opens it. A new thing
  the page restores belongs into that one value. The address of each
  navigation says what the camera does (`useMapSelection`): the header link «Karte» and `G M` go
  to `mapHrefKeepingView()` (`?highlight=<id>&view=keep`) – the Einsatz is selected, the map does
  not move. A plain `/map?highlight=<id>` is «auf Karte» on one Einsatz and brings it into view, also
  after a reload; a pin in view stays where it is – use that for a link that means «show me this one». `/display/map` remembers
  nothing.
- **Search fields**: every «type to narrow this list» is `components/ui/search-input.tsx`. Its
  ✕ is «Suche leeren» and keeps focus. It is ≥44px with 16px text on a phone or coarse pointer,
  whatever `className` says. Focus is the `Input` ring (no own ring). `count` is the optional
  live hit count. Do not hand-build a `relative` + `<Search>` + `<Input>`. Where the chip rows do
  not fit (`useCompactFilters`: ≤639px wide or ≤719px tall), the assignment dialog folds them
  into ONE «Filtern» menu, with the active count on the button and a «Gefiltert: …» line under it.
- **Undo never restores a snapshot blindly.** An undo is a new write that must still be valid
  *now*.
  - The route-optimisation undo sends `expected_ids` with `POST /incident-groups/{id}/stops/reorder`.
    The server compares under the Auftrag row lock → 409 «Auftrag geändert». Every stop
    add/remove/detach takes that lock.
  - The release undo (`lib/hooks/use-release-undo.ts`) re-assigns through the ordinary assign
    functions, after `checkRestore` (`lib/release-undo.ts`) confirms that nobody put the
    resource elsewhere in the meantime.
  - Wrap the operator's *own* releases with `useReleaseUndo`. Internal releases (conflict
    «verschieben», completion) stay raw.
- **Durations go through `lib/duration.ts`** (`formatDuration` / `formatAgo` / `formatDurationLong`) – no
  hand-rolled minute maths. Every surface uses ONE notation, the magnet board's:
  `12'`, `1h 23'`, `1d 10h`, «vor 12'», under a minute «gerade eben». That covers card chips,
  the Ereignis clock, notifications (the backend's `duration_de` too) and every «vor …». The full
  value («1 Tag 10 Stunden») goes into the accessible name/tooltip. A catalogue string never puts
  `'` right before `{` or `}` (ICU quoting) – pass the formatted duration in instead. The
  60/120-minute age colours (`ageLevel`) are a Fachentscheidung: formatting changes must not
  touch them.
- **Route optimisation is a Luftlinie suggestion**: label it «Vorschlag nach Luftlinie ·
  Planungshilfe» and show the start point with provenance (`lib/route-start.ts`: settings vs.
  Ersatzstandort, GPS report time/age, fallback to the first stop). One action
  (`components/map/route-optimize.tsx`) serves all three entry points. Do not copy it.
