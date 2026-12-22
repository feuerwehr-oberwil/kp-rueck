// @vitest-environment node
import { RuleTester } from "eslint";
import { describe, it } from "vitest";
import kp from "./eslint-kp.mjs";

// One valid and one invalid case per line of each rule's contract (scripts/eslint-kp.mjs).
RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({
  languageOptions: { sourceType: "module", parserOptions: { ecmaFeatures: { jsx: true } } },
});

tester.run("no-raw-effect", kp.rules["no-raw-effect"], {
  valid: [
    "useMemo(() => 1, [])",
    "useEffectOnce()",
    "other.useEffect()",
    "import { useEffect as e } from './mine'\ne()",
    "import { useState } from 'react'\nuseState.useEffect()",
  ],
  invalid: [
    { code: "useEffect(() => {}, [])", errors: 1 },
    { code: "React.useLayoutEffect(() => {})", errors: 1 },
    { code: "import { useEffect as onMount } from 'react'\nonMount(() => {})", errors: 1 },
    { code: "import * as R from 'react'\nR.useEffect(() => {})", errors: 1 },
    { code: "import Re from 'react'\nRe.useEffect(() => {})", errors: 1 },
    { code: "import { default as Rx } from 'react'\nRx.useEffect(() => {})", errors: 1 },
  ],
});

tester.run("no-raw-timer", kp.rules["no-raw-timer"], {
  valid: ["clearTimeout(t)", "sched.setTimeout(f, 1)"],
  invalid: [
    { code: "setTimeout(f, 1)", errors: 1 },
    { code: "window.requestAnimationFrame(f)", errors: 1 },
    { code: "globalThis.setInterval(f, 5)", errors: 1 },
    { code: "self.requestIdleCallback(f)", errors: 1 },
  ],
});

tester.run("no-effect-read", kp.rules["no-effect-read"], {
  valid: [
    "useQuery({ queryKey: k, queryFn: () => apiClient.getThing(id) })",
    "useEffect(() => { void apiClient.updateThing(id) }, [id])",
    "const onClick = () => apiClient.getThing(id)",
    "useEffect(() => { other.getThing(id) }, [])",
  ],
  invalid: [
    { code: "useEffect(() => { apiClient.getThing(id).then(set) }, [id])", errors: 1 },
    { code: "const load = useCallback(async () => set(await apiClient.listThings()), [])", errors: 1 },
    { code: "React.useEffect(() => { const load = async () => { await apiClient.fetchThing() }; load() }, [])", errors: 1 },
    { code: "usePolling(async () => { await apiClient.getThing(id) }, { intervalMs: 5 })", errors: 1 },
  ],
});

tester.run("no-empty-before-loaded", kp.rules["no-empty-before-loaded"], {
  valid: [
    "const { data = [], isPending } = useQuery(q)",
    "const { data: rows = [], ...rest } = useQuery(q)",
    "const { data } = useQuery(q); const rows = data ?? []; if (!data) load()",
    "const { data } = useQuery(q); show(data)",
    "const q = useQuery(o); const rows = q.data ?? []; const busy = q.isPending",
    "const q = useQuery(o); const rows = q.data ?? []; const known = q.data !== undefined",
    "const q = useQuery(o); const rows = q.data ?? []; hand(q)",
    "const q = useQuery(o); const n = q.data ?? 0",
    "const { data = [] } = useThing(q)",
    "const { data = [] } = useSuspenseQuery(q)",
  ],
  invalid: [
    { code: "const { data = [] } = useQuery(q)", errors: 1 },
    { code: "const { data: rows = [], refetch } = useQuery(q)", errors: 1 },
    { code: "const { data = [] } = useQuery(q); if (!data) load()", errors: 1 },
    { code: "const { data } = useQuery(q); const rows = data ?? []", errors: 1 },
    { code: "const q = useQuery(o); const rows = q.data ?? []", errors: 1 },
    { code: "const q = useStatsQuery(o); const rows = q.data || []; q.refetch()", errors: 1 },
  ],
});

tester.run("no-literal-copy", kp.rules["no-literal-copy"], {
  valid: [
    "<b>{t('title')}</b>",
    "<b>› 12 {n}</b>",
    '<b data-x="abc" className="row" />',
    "<b title={t('close')} aria-label={`${n}`} />",
    "<b>{busy ? t('saving') : t('save')}</b>",
    "<Row variant=\"primary\" sub={t('open')} />",
    "<code>{'{location}'}</code>",
    "<code className=\"font-mono\">STATION_INDEX_SOURCE</code>",
    "<Kbd>Esc</Kbd>",
    "<kbd>{mac ? '⌘ ↵' : 'Ctrl ↵'}</kbd>",
    "<h1>KP Rück</h1>",
    '<img alt="KP Rück" />',
  ],
  invalid: [
    { code: "<p><code>{'{location}'}</code> einsetzen</p>", errors: 1 },
    { code: '<code title="Kopieren">{name}</code>', errors: 1 },
    { code: "<code><b>Platzhalter</b></code>", errors: 1 },
    { code: "<p>KP Rück konnte nicht geladen werden</p>", errors: 1 },
    { code: "<b>Schliessen</b>", errors: 1 },
    { code: "<b>{'Zurück'}</b>", errors: 1 },
    { code: '<b title="Löschen" />', errors: 1 },
    { code: "<b aria-label={'Menü'} />", errors: 1 },
    { code: '<input placeholder="Suchen" />', errors: 1 },
    { code: '<img alt="Karte" />', errors: 1 },
    { code: "<b>{busy ? 'Speichern…' : t('save')}</b>", errors: 1 },
    { code: "<b>{open && 'Offen'}</b>", errors: 1 },
    { code: "<b>{busy ? 'Speichern…' : 'Speichern'}</b>", errors: 2 },
    { code: "<b title={`Menü ${n} Eintrag`} />", errors: 1 },
    { code: "<b>{`${busy ? 'Offen' : 'Zu'}`}</b>", errors: 2 },
    { code: "<b>{(busy && 'Speichern…') || t('save')}</b>", errors: 1 },
    { code: "<b>{name ?? 'Unbekannt'}</b>", errors: 1 },
    { code: "<>{'Fragment'}</>", errors: 1 },
    { code: '<Row sub="Offen" hint="Tipp" />', errors: 2 },
  ],
});

tester.run("disable-reason", kp.rules["disable-reason"], {
  valid: [
    "// eslint-disable-next-line no-console -- the boot log is the point\nconsole.log(1)",
    "/* eslint-disable no-console -- a CLI */",
    "// eslint-enable no-console",
    "// eslint-disabled is not a directive",
  ],
  invalid: [
    { code: "// eslint-disable-next-line no-console\nconsole.log(1)", errors: 1 },
    { code: "f() // eslint-disable-line no-console", errors: 1 },
    { code: "/* eslint-disable no-console */", errors: 1 },
    { code: "/* eslint-disable no-console --- */", errors: 1 },
    { code: "// eslint-disable-next-line\nconsole.log(1)", errors: 1 },
  ],
});
