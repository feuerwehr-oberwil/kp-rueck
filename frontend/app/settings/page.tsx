'use client';

/**
 * Unified Settings & Administration Page
 * Sidebar navigation with all configuration and resource management
 *
 * Reached only by editors and admins: `ProtectedRoute` sends every `viewer` to
 * `/display/board` before this renders, so the `isEditor` checks below are constant-true
 * today – see `components/protected-route.tsx` for why they are kept.
 *
 * `?section=` is resolved against the sections this role may see (`resolveSection`), so an
 * editor who follows a `?section=users` or `?section=audit` link lands on
 * the default section («Dieses Gerät» on a phone) instead of an admin panel that would only answer 403. That is UX,
 * not the boundary: `GET /api/users` and `GET /api/audit` require
 * `CurrentAdmin`. If you add a section here, gate its endpoint on the backend – not just
 * its sidebar entry.
 */

import { formatTime } from '@/lib/format-time'
import { SearchEmptyState } from "@/components/ui/empty-state"
import { useMemo, useState, useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/contexts/auth-context';
import { useEvent } from '@/lib/contexts/event-context';
import { apiClient } from '@/lib/api-client';
import { ProtectedRoute } from '@/components/protected-route';
import { SearchInput } from '@/components/ui/search-input'
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  WHATSAPP_MESSAGE_1_KEY,
  WHATSAPP_MESSAGE_2_KEY,
  DEFAULT_WHATSAPP_MESSAGE_1,
  DEFAULT_WHATSAPP_MESSAGE_2,
} from '@/lib/checklist-tasks';
import {
  WHATSAPP_INCIDENT_TEMPLATE_KEY,
  DEFAULT_WHATSAPP_INCIDENT_TEMPLATE,
} from '@/lib/message-template';
import {
  FELD_MESSAGE_CHIPS_KEY,
  DEFAULT_FELD_MESSAGE_CHIPS,
  FELD_DRIVER_MESSAGE_CHIPS_KEY,
  DEFAULT_FELD_DRIVER_MESSAGE_CHIPS,
} from '@/lib/pickup';
import { DEFAULT_NOTE_TEXTS, NOTE_TEXTS_KEY } from '@/lib/note-texts';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Settings2,
  Bell,
  RefreshCw,
  Users,
  Truck,
  Package,
  FileSpreadsheet,
  FileText,
  Printer,
  Shield,
  Megaphone,
  Inbox,
  Navigation,
  LifeBuoy,
  MessageSquareWarning,
  MonitorCog,
  Route,
  Plug,
} from 'lucide-react';
import { SURFACE_ICONS } from '@/components/ui/surface-icons';
import { useMessages, useTranslations } from 'next-intl';
import { useIntlLocale } from '@/lib/date-locale';
import { PageNavigation } from '@/components/page-navigation';
import { MobileBottomNavigation } from '@/components/mobile-bottom-navigation';
import { PhoneReadOnly } from './phone-read-only';
import { NotificationSettingsCard } from '@/components/notifications/notification-settings';
import { AlarmWebhookSecretCard } from '@/components/settings/alarm-webhook-secret-card';
import { useLayerList } from '@/lib/hooks/use-map-layers';
import { useAuditLog } from '@/components/settings/use-audit-log';
import { useExcelImport } from '@/components/settings/use-excel-import';
import { COORDINATE_DECIMALS, LATITUDE_RANGE, LONGITUDE_RANGE } from '@/components/settings/setting-validation';
import {
  SettingSaveLine,
  StationSettingsForm,
  useStationSettings,
  type SettingConfig,
} from '@/components/settings/station-settings-form';
import { DiveraAlarmSettingsCard } from '@/components/divera/divera-alarm-settings-card';
import { GpsMapSettingsCard, GpsSettingsCard } from '@/components/settings/gps-settings';
import { AlarmDescriptionFilterSettings } from '@/components/settings/alarm-description-filter-settings';
import { DeviceSettings } from '@/components/settings/device-settings';
import { ChecklistSettings } from '@/components/settings/checklist-settings';
import { DemoLock } from '@/components/settings/demo-lock';
import { SettingBlock, SettingCard, SettingGroup } from '@/components/settings/setting-row';
import { SettingRowNote } from '@/components/settings/setting-unavailable';
import {
  AuditLogSection,
  AuftragTemplateSettings,
  ExcelImportSection,
  FallbackSettings,
  IntegrationsSection,
  MaterialSettings,
  PersonnelSettings,
  prefetchSection,
  PrinterSettings,
  TelemetrySettings,
  UserSettings,
  VehicleSettings,
} from './lazy-sections';
import { useAfterFirstScreen } from '@/lib/first-screen';
import { prefetchOn } from '@/lib/lazy-surface';
import { useTileAvailability } from '@/lib/hooks/use-tile-availability';
import { offlineSources } from '@/lib/hooks/use-map-mode';
import { useOwnMap } from '@/lib/hooks/use-own-map';
import { ConnectionNotice } from '@/components/connection-notice';
import { BrandingSettings } from '@/components/settings/branding-settings';
import { useIsMobile } from '@/components/ui/use-mobile';
import { LoadingStatus } from '@/components/ui/shell-loader';
import { RetryNotice } from '@/components/ui/retry-notice';
import { searchSettings } from '@/lib/settings-search';

/**
 * Der Beleg eines Suchtreffers: der Katalogtext mit hervorgehobener Fundstelle.
 * Gekürzt wird UM die Fundstelle herum – ein Beleg, der vor dem Treffer endet
 * («Benachrichtigung wenn…»), belegt nichts.
 */
function SearchHitEvidence({ text, matchStart, matchEnd }: { text: string; matchStart: number; matchEnd: number }) {
  const WINDOW = 30;
  const from = Math.max(0, matchStart - WINDOW);
  return (
    <span className="block truncate pl-5 text-xs">
      {from > 0 ? '…' : ''}
      {text.slice(from, matchStart)}
      <mark className="rounded-[2px] bg-sel-wash text-inherit">{text.slice(matchStart, matchEnd)}</mark>
      {text.slice(matchEnd)}
    </span>
  );
}

/**
 * Die Gruppen der Seitenleiste, in ihrer Reihenfolge.
 *
 * Sortiert nach **wie oft man sie anfasst**, nicht nach Sachgebiet. Vorher hiess die
 * erste «Konfiguration» und enthielt 11 von 17 Abschnitten – eine Gruppe, die nie falsch
 * sein kann, sagt auch nichts. Die Drucker-Adresse und der Traccar-Zugang werden einmal
 * pro Station gesetzt; Standard-Aufträge und die Checkliste pflegt das Kommando laufend.
 * Genau diesen Unterschied will man vor dem Klicken kennen.
 *
 * `device` steht zuoberst und für sich: alles darin liegt im Browser (Cookie,
 * localStorage, next-themes) und gilt nur auf diesem Bildschirm – und Erscheinungsbild
 * und Sprache sind das, was auch ein Viewer am ehesten sucht. Solange das über die
 * Seite verstreut war, brauchte jede einzelne Zeile eine Marke, um ihre Reichweite
 * anzuzeigen – jetzt trägt die Gliederung sie, und die Marke ist weg.
 */
const GROUPS = ['device', 'setup', 'operations', 'resources', 'records'] as const;

// Sidebar sections configuration (labels come from settings.page.sections.*)
const SECTIONS = [
  // ---- Dieses Gerät: Erscheinungsbild, Sprache, Auto-Download. Alles im Browser.
  { id: 'device', icon: MonitorCog, group: 'device', editorOnly: false, adminOnly: false },

  // ---- Einrichtung: einmal pro Station, meistens beim Aufbau
  { id: 'general', icon: Settings2, group: 'setup', editorOnly: false, adminOnly: false },
  // Read-only view of the capability registry (`GET /api/integrations`). No controls:
  // the keys it reports live in the server configuration, not in a form field here.
  { id: 'integrations', icon: Plug, group: 'setup', editorOnly: false, adminOnly: false },
  { id: 'printer', icon: Printer, group: 'setup', editorOnly: true, adminOnly: false },
  { id: 'gps', icon: Navigation, group: 'setup', editorOnly: true, adminOnly: false },
  { id: 'users', icon: Shield, group: 'setup', editorOnly: false, adminOnly: true },

  // ---- Betrieb: was das Kommando über die Saison pflegt
  // Alarmierung ist an der RICHTUNG geteilt, nicht am Anbieter: was die Station
  // hinausschickt (WhatsApp-Vorlagen, Divera) gegen das, was hereinkommt (der
  // Alarmtext der Zentrale, der Webhook-Schlüssel, die Meldungs-Chips, mit denen
  // ein Trupp zurückmeldet). Zusammen war das ein Abschnitt von ~2500 Pixeln, in
  // dem «Alarmtext bereinigen» unter einer Überschrift «Alarmierung» stand und
  // darum nicht zu finden war. Die id `alerting` bleibt der ausgehenden Hälfte,
  // damit bestehende `?section=alerting`-Links nicht ins Leere zeigen.
  { id: 'alerting', icon: Megaphone, group: 'operations', editorOnly: true, adminOnly: false },
  { id: 'alarmIntake', icon: Inbox, group: 'operations', editorOnly: true, adminOnly: false },
  { id: 'notifications', icon: Bell, group: 'operations', editorOnly: false, adminOnly: false },
  { id: 'checklist', icon: SURFACE_ICONS.checkliste, group: 'operations', editorOnly: true, adminOnly: false },
  { id: 'auftragTemplates', icon: Route, group: 'operations', editorOnly: true, adminOnly: false },
  { id: 'fallback', icon: LifeBuoy, group: 'operations', editorOnly: true, adminOnly: false },

  // ---- Bestand
  { id: 'personnel', icon: Users, group: 'resources', editorOnly: true, adminOnly: false },
  { id: 'vehicles', icon: Truck, group: 'resources', editorOnly: true, adminOnly: false },
  { id: 'materials', icon: Package, group: 'resources', editorOnly: true, adminOnly: false },

  // ---- Protokoll
  { id: 'import', icon: FileSpreadsheet, group: 'records', editorOnly: true, adminOnly: false },
  // The full log carries IPs and user agents – admin-only (matches GET /api/audit).
  { id: 'audit', icon: FileText, group: 'records', editorOnly: true, adminOnly: true },
  // Not adminOnly: «Problem melden» is for whoever hit the problem. The consent switch
  // inside the section is what checks isAdmin — and it is the only gate now. The whole
  // «Daten» group used to be wrapped in `isEditor &&`, so a viewer who hit a problem
  // could not reach the one section written for them.
  // Nicht LifeBuoy: das trägt schon «Ausfallsicherheit». Zwei Einträge derselben Liste
  // mit demselben Symbol heben die Symbolspalte auf – sie ist dann Dekoration.
  { id: 'telemetry', icon: MessageSquareWarning, group: 'records', editorOnly: false, adminOnly: false },

] as const;

type SectionId = typeof SECTIONS[number]['id'];

/** A group whose only visible row carries the group's own name («Dieses Gerät») – the nav
 *  draws no head over it, the row stands alone above the next group. */
const isSelfNamedGroup = (group: typeof GROUPS[number], sections: readonly { id: SectionId }[]) =>
  sections.length === 1 && sections[0].id === group;
type Section = typeof SECTIONS[number];

/** Where a bare `/settings` (or a `?section=` this role may not see) opens. A phone opens on
 *  «Dieses Gerät», the section it may change (phone sweep 24.11.2026): «Allgemein» there is
 *  station config under «Nur Ansicht». */
const DEFAULT_SECTION: SectionId = 'general';
const PHONE_DEFAULT_SECTION: SectionId = 'device';

/** The sections a phone may still change (owner, 14.11.2026); every other one is read-only there. */
const PHONE_EDITABLE_SECTIONS: ReadonlySet<SectionId> = new Set(['device', 'telemetry']);
/** Read-only on a phone too, but drawn by the section itself as a phone view (its search must
 *  stay usable, which the disabled fieldset would not allow). */
const PHONE_OWN_VIEW_SECTIONS: ReadonlySet<SectionId> = new Set(['personnel']);

/** The sections a role may open – the sidebar, the mobile picker, the search and `?section=` all use it. */
function visibleSectionsFor(isEditor: boolean, isAdmin: boolean): Section[] {
  return SECTIONS.filter(s => (!s.editorOnly || isEditor) && (!s.adminOnly || isAdmin));
}

/** `?section=` → a section this role may see; anything else (unknown, or above the role) → the default. */
function resolveSection(param: string | null, visible: readonly Section[], fallback: SectionId): SectionId {
  return visible.find(s => s.id === param)?.id ?? fallback;
}

/**
 * «Allgemein» in three headed groups (`SettingGroup`, heading `settings.page.general.groups.*`),
 * so ten rows are not one undivided card: who the station is and where its Magazin stands,
 * what the map and the incident clock show, and what the printed Einsatztagebuch carries – the
 * Stationslogo row (`BrandingSettings`) closes that last group. Every config names its group,
 * so a new key cannot fall out of the card.
 */
const GENERAL_GROUPS = ['station', 'map', 'rapport'] as const;
type GeneralGroup = (typeof GENERAL_GROUPS)[number];

const UTILITY_LAYERS_KEY = 'map.utility_layers';

// Labels/descriptions/option labels come from settings.page.general.configs.*
// Within a group, the order here is the order on the page.
const SETTING_CONFIGS: (SettingConfig & { group: GeneralGroup })[] = [
  {
    key: 'home_city',
    group: 'station',
    type: 'text',
  },
  {
    key: 'funkrufname',
    group: 'station',
    type: 'text',
  },
  // Predefined Einsatzabschnitte (sweep 04.12.2026, block 34) – a brigade with several
  // Standorte names them once; the Einsatz detail offers them first (lib/abschnitt.ts).
  {
    key: 'abschnitte',
    group: 'station',
    type: 'text',
  },
  // Pre-printed next to the «Kommandant» signature line on the Einsatztagebuch
  // (mirrors KP Front). Empty = the line stays blank.
  {
    key: 'kommandant_name',
    group: 'rapport',
    type: 'text',
  },
  // Station identity. All three have been PATCHable through the generic settings
  // endpoint since 0.4.0 (they are in the backend's DEFAULT_SETTINGS allowlist) –
  // what was missing is only this, the surface docs/SETUP.md already told operators
  // to use. `app/seeds/boot.py` writes "Feuerwehr Musterstadt" at 47.5596 / 7.5886 into a
  // fresh PRODUCTION install, so the failure mode is not a blank field: it is a
  // placeholder nobody is prompted to replace, quietly centring the map and
  // biasing every address search on a town the brigade has never been to.
  // (Dev, demo and staging seed Oberwil instead — their sample incidents are
  // real addresses there, and a matching home city is what makes the board
  // strip it off them.)
  {
    key: 'firestation_name',
    group: 'station',
    type: 'text',
  },
  {
    key: 'firestation_latitude',
    group: 'station',
    type: 'number',
    range: LATITUDE_RANGE,
    decimals: COORDINATE_DECIMALS,
  },
  {
    key: 'firestation_longitude',
    group: 'station',
    type: 'number',
    range: LONGITUDE_RANGE,
    decimals: COORDINATE_DECIMALS,
  },
  {
    key: 'map_mode',
    group: 'map',
    type: 'select',
    options: ['auto', 'online', 'offline'],
  },
  {
    key: 'map_style',
    group: 'map',
    type: 'select',
    options: ['swisstopo', 'osm', 'topo', 'carto-light', 'carto-dark'],
  },
  // Pipes and hydrants from KP Front: an admin's switch, shown only with KP Front configured.
  {
    key: UTILITY_LAYERS_KEY,
    group: 'map',
    type: 'boolean',
  },
  {
    key: 'incident_time_display',
    group: 'map',
    type: 'select',
    options: ['start', 'column', 'total'],
  },
  // The one BAFU river gauge in the Lagekarte's Wetter panel (block 35 B). Empty = none.
  {
    key: 'weather_gauge_station',
    group: 'map',
    type: 'text',
  },
];

/** The sections drawn from the station's key/value settings. */
const STATION_VALUE_SECTIONS: ReadonlySet<string> = new Set(['alerting', 'alarmIntake', 'gps']);

export default function SettingsPage() {
  const t = useTranslations('settings');
  const tLoading = useTranslations('common.loadingWhat');
  const tNotes = useTranslations('notes');
  const intlLocale = useIntlLocale();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { isEditor, isAdmin, isAuthenticated } = useAuth();
  const { events, isLoading: eventsLoading } = useEvent();
  const isMobile = useIsMobile();
  // Filter sections based on role. Memoised because the search below depends on it – a
  // fresh array every render would re-run the catalogue scan on every keystroke anywhere
  // on the page, not only on the search field.
  const visibleSections = useMemo(() => visibleSectionsFor(isEditor, isAdmin), [isEditor, isAdmin]);
  // Active section from URL, resolved against what this role may see (or the default)
  const activeSection = resolveSection(searchParams.get('section'), visibleSections, isMobile ? PHONE_DEFAULT_SECTION : DEFAULT_SECTION);

  // On a phone the personnel list is what the nav's «Personal» tab is about: the page takes its name
  // and lights it.
  const isPhonePersonnel = isMobile && activeSection === 'personnel';

  // Are there real offline map tiles on this server? Answered next to the Karten-Modus
  // select, because that is where «Nur Offline» gets chosen – and choosing it without
  // tiles blanks the map for the whole station, silently.
  const { availability: tiles, recheck: recheckTiles } = useTileAvailability();
  // Only refuse the option when we positively KNOW there is nothing to fall back to.
  // A tile server that merely fails to answer right now must not lock an operator out
  // of a setting – and the option that is already stored stays selectable either way,
  // otherwise the select would show a disabled item as its own value.
  const ownMap = useOwnMap(true); // null = not answered yet
  const offline = offlineSources(ownMap, tiles);
  const offlineTilesUnavailable =
    (tiles.status === 'bootstrap' || tiles.status === 'missing') && ownMap !== null && !offline.own && !offline.tileserver;

  // Import/Export state and handlers — see use-excel-import. The «Ersetzen»
  // confirmation stays on the page (it renders outside the section).
  const excelImport = useExcelImport(activeSection, isEditor);
  const { preview, replaceConfirmOpen, setReplaceConfirmOpen, selectImportMode, handleImport } = excelImport;

  // Demo mode detection
  const [demoMode, setDemoMode] = useState(false);
  useEffect(() => {
    void apiClient.getDemoStatus().then((status) => setDemoMode(status?.demo === true));
  }, []);

  // The audit section: export, log, filters — see use-audit-log. Called here so
  // its fetch effect keeps its place after the demo-status one.
  const auditLog = useAuditLog({ activeSection, isAdmin, events });

  // The station's key/value settings, shared by every section that edits keys.
  // Called after the audit hook so the settings fetch keeps its place among the effects.
  const stationSettings = useStationSettings({ enabled: isAuthenticated, canEdit: isEditor });
  const { settings, setSettings, serverSettings, loading, error, isSaving, savedAt, updateSetting } = stationSettings;

  // Sections whose rows ARE these values: «off», an empty text or a default drawn before they are
  // read is wrong, and switches, notes and self-sizing fields then change the height of the page.
  const valuesPending = STATION_VALUE_SECTIONS.has(activeSection) && loading;

  const { data: layerList } = useLayerList();

  useAfterFirstScreen(() => visibleSections.forEach((section) => void prefetchSection(section.id)));

  // Navigate to section
  const navigateToSection = (sectionId: SectionId) => {
    router.push(`/settings?section=${sectionId}`, { scroll: false });
  };

  /**
   * The line under Karten-Modus that says whether an offline fallback exists at all.
   *
   * It checks rather than believes: `scripts/init-tileserver.sh` creates an empty
   * bootstrap MBTiles on first start, so a tile file that merely exists proves nothing.
   * `unreachable` says exactly that – we could not ask – instead of inventing a verdict.
   */
  const renderTileAvailability = () => {
    if (tiles.status === 'checking') return null;

    const installed = tiles.status === 'installed';
    const zoom =
      tiles.status === 'installed' && tiles.minzoom !== null && tiles.maxzoom !== null
        ? t('page.general.tiles.zoomRange', { min: tiles.minzoom, max: tiles.maxzoom })
        : null;

    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className={
              installed
                ? 'border-success/40 bg-success/10 text-success-foreground'
                : 'border-warning/40 bg-warning/10 text-warning-foreground'
            }
          >
            {t(`page.general.tiles.${tiles.status}`)}
          </Badge>
          {tiles.status === 'installed' && (
            <span className="text-xs text-muted-foreground">
              {[tiles.name, zoom, t('page.general.tiles.checkedAt', {
                time: formatTime(tiles.checkedAt, intlLocale),
              })]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
          {/* `-my-[5px]`: the 32px button lays out as tall as the 22px chip, so the note
              stands 8px under the chip, not under the button's hit area. */}
          <Button variant="ghost" size="xs" className="-my-[5px] text-muted-foreground" onClick={recheckTiles}>
            <RefreshCw className="size-3" />
            {t('page.general.tiles.recheck')}
          </Button>
        </div>
        {!installed && (
          <SettingRowNote>
            {t(
              offline.own
                ? 'page.general.tiles.ownMapHint'
                : tiles.status === 'unreachable'
                  ? 'page.general.tiles.unreachableHint'
                  : 'page.general.tiles.hint',
            )}
          </SettingRowNote>
        )}
      </div>
    );
  };

  // Suche. `null` heisst «nichts eingetippt» und lässt die Gliederung stehen; eine leere
  // Liste heisst «gesucht und nichts gefunden» und sagt das auch.
  const [search, setSearch] = useState('');
  // Tastatur: ↑/↓ bewegen die Auswahl über die Trefferliste, Enter öffnet sie.
  const [searchSelected, setSearchSelected] = useState(0);
  const messages = useMessages() as Record<string, unknown>;
  const searchHits = useMemo(() => {
    if (search.trim().length < 2) return null;
    return searchSettings(
      messages,
      search,
      visibleSections.map(s => ({ id: s.id, label: t(`page.sections.${s.id}`) })),
    );
  }, [messages, search, visibleSections, t]);
  useEffect(() => setSearchSelected(0), [search]);

  /**
   * Ein Treffer führt zur ZEILE, nicht zum Abschnittsanfang: nach dem Wechsel wird der
   * Katalogtext, der gepasst hat, im gerenderten Abschnitt gesucht, ins Bild gescrollt
   * und kurz markiert. Der Index kommt aus dem Katalog (lib/settings-search.ts), und
   * genau derselbe Text steht auf dem Bildschirm – die Verbindung braucht deshalb
   * keine zweite, handgepflegte Schlüsselliste. Interpolierte Texte ({count} …)
   * finden kein DOM-Gegenstück; dann bleibt es beim Abschnittswechsel von früher.
   */
  const jumpToHit = (hit: { section: string; text: string }) => {
    navigateToSection(hit.section as SectionId);
    setSearch('');
    // Erst wenn der Code des Abschnitts da ist, dann zwei Frames Abstand: er muss noch rendern.
    void prefetchSection(hit.section).then(() => window.setTimeout(() => {
      const scope = document.querySelector('main') ?? document.body;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      const wanted = hit.text.trim();
      let node: Node | null;
      let found: HTMLElement | null = null;
      while ((node = walker.nextNode())) {
        if (node.textContent?.trim() === wanted) {
          found = node.parentElement;
          break;
        }
      }
      if (!found) return;
      const row = found.closest('[data-slot="setting-row"]') ?? found;
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      // The shared «this one» ring (globals.css), inside the row: the settings scroller would
      // clip a ring drawn outside it.
      row.classList.add('this-one-ring', 'this-one-ring-inset');
      window.setTimeout(() => row.classList.remove('this-one-ring', 'this-one-ring-inset'), 2600);
    }, 160));
  };

  // Render content based on active section
  const renderContent = () => {
    if (valuesPending) {
      return (
        <SettingCard>
          <LoadingStatus size="surface" className="flex w-full py-8 text-sm">{tLoading('settings')}</LoadingStatus>
        </SettingCard>
      );
    }
    switch (activeSection) {
      case 'general':
        return (
          <div className="space-y-6">
            {/* Nur noch Stationswerte: Erscheinungsbild und Sprache sind nach
                «Dieses Gerät» gezogen. Damit braucht keine Zeile dieser Karte mehr
                eine Reichweiten-Marke – der Abschnitt IST die Reichweite. */}
            <SettingCard>
              {loading && !error ? (
                <LoadingStatus size="surface" className="flex w-full py-8 text-sm">{tLoading('settings')}</LoadingStatus>
              ) : error ? (
                <RetryNotice className="mt-3" title={error} onRetry={() => stationSettings.reload()} />
              ) : (
                <DemoLock active={demoMode}>
                  {GENERAL_GROUPS.map((group) => (
                    <SettingGroup key={group} title={t(`page.general.groups.${group}`)}>
                      <StationSettingsForm
                        configs={SETTING_CONFIGS.filter((config) => config.group === group && (config.key !== UTILITY_LAYERS_KEY || (isAdmin && layerList?.configured)))}
                        store={stationSettings}
                        isEditor={isEditor}
                        extras={{
                          // What «Nur Offline» would actually get you, right at the control
                          // that offers it – see use-tile-availability.ts.
                          map_mode: {
                            advice: renderTileAvailability(),
                            unavailableOptions: offlineTilesUnavailable
                              ? { offline: t('page.general.tiles.optionUnavailable') }
                              : undefined,
                          },
                        }}
                      />
                      {/* Renders its own <SettingRow>, so it needs no spacer of its own. */}
                      {group === 'rapport' && <BrandingSettings readOnly={!isEditor} />}
                    </SettingGroup>
                  ))}
                </DemoLock>
              )}
            </SettingCard>
            {!isEditor && (
              <p className="text-sm text-muted-foreground">
                {t('page.general.editorsOnlyNote')}
              </p>
            )}
          </div>
        );

      case 'notifications': {
        return (
          <div className="space-y-6">
            <DemoLock active={demoMode}>
              <NotificationSettingsCard />
            </DemoLock>
          </div>
        );
      }

      case 'alerting': {
        const whatsappFields = [
          {
            key: WHATSAPP_MESSAGE_1_KEY,
            label: t('page.alerting.message1Label'),
            hint: t('page.alerting.message1Hint'),
            fallback: DEFAULT_WHATSAPP_MESSAGE_1,
          },
          {
            key: WHATSAPP_MESSAGE_2_KEY,
            label: t('page.alerting.message2Label'),
            hint: t('page.alerting.message2Hint'),
            fallback: DEFAULT_WHATSAPP_MESSAGE_2,
          },
        ];
        return (
          <div className="space-y-6">
            <DemoLock active={demoMode}>
            <SettingCard
              title={t('page.alerting.whatsappTitle')}
              subtitle={t('page.alerting.whatsappDescription')}
            >
              {whatsappFields.map((field) => {
                const value = settings[field.key] !== undefined ? settings[field.key] : field.fallback;
                const isCurrentlySaving = isSaving(field.key);
                return (
                  <SettingBlock
                    key={field.key}
                    label={field.label}
                    htmlFor={field.key}
                    hint={field.hint}
                    action={
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-muted-foreground"
                        disabled={!isEditor || isCurrentlySaving || value === field.fallback}
                        onClick={() => void updateSetting(field.key, field.fallback)}
                      >
                        {t('common.reset')}
                      </Button>
                    }
                  >
                    <Textarea
                      id={field.key}
                      value={value}
                      rows={6}
                      className="font-mono text-xs"
                      onChange={(e) => setSettings((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      onBlur={(e) => {
                        if (e.target.value !== (serverSettings[field.key] ?? field.fallback)) {
                          void updateSetting(field.key, e.target.value);
                        }
                      }}
                      disabled={!isEditor || isCurrentlySaving}
                    />
                    <SettingSaveLine saving={isCurrentlySaving} savedAt={savedAt[field.key]} />
                  </SettingBlock>
                );
              })}
            </SettingCard>
            {(() => {
              const key = WHATSAPP_INCIDENT_TEMPLATE_KEY;
              const fallback = DEFAULT_WHATSAPP_INCIDENT_TEMPLATE;
              const value = settings[key] !== undefined ? settings[key] : fallback;
              const isCurrentlySaving = isSaving(key);
              return (
                <SettingCard
                  title={t('page.alerting.incidentTemplateTitle')}
                  subtitle={
                    <>
                      {t('page.alerting.incidentTemplateDescription')}{' '}
                      <code className="font-mono">{'{type}'}</code>,{' '}
                      <code className="font-mono">{'{location}'}</code>,{' '}
                      <code className="font-mono">{'{notes}'}</code>,{' '}
                      <code className="font-mono">{'{contact}'}</code>,{' '}
                      <code className="font-mono">{'{internal_notes}'}</code>,{' '}
                      <code className="font-mono">{'{vehicles}'}</code>,{' '}
                      <code className="font-mono">{'{crew}'}</code>,{' '}
                      <code className="font-mono">{'{materials}'}</code>,{' '}
                      <code className="font-mono">{'{reko}'}</code>,{' '}
                      <code className="font-mono">{'{timestamp}'}</code>.
                    </>
                  }
                >
                  <SettingBlock
                    label={t('page.alerting.templateLabel')}
                    htmlFor={key}
                    action={
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-muted-foreground"
                        disabled={!isEditor || isCurrentlySaving || value === fallback}
                        onClick={() => void updateSetting(key, fallback)}
                      >
                        {t('common.reset')}
                      </Button>
                    }
                  >
                    <Textarea
                      id={key}
                      value={value}
                      rows={14}
                      className="font-mono text-xs"
                      onChange={(e) => setSettings((prev) => ({ ...prev, [key]: e.target.value }))}
                      onBlur={(e) => {
                        if (e.target.value !== (serverSettings[key] ?? fallback)) {
                          void updateSetting(key, e.target.value);
                        }
                      }}
                      disabled={!isEditor || isCurrentlySaving}
                    />
                    <SettingSaveLine saving={isCurrentlySaving} savedAt={savedAt[key]} />
                  </SettingBlock>
                </SettingCard>
              );
            })()}
            <DiveraAlarmSettingsCard
              settings={settings}
              serverSettings={serverSettings}
              setSettings={setSettings}
              updateSetting={updateSetting}
              isEditor={isEditor}
              isSaving={isSaving}
              savedAt={savedAt}
            />
            </DemoLock>
          </div>
        );
      }

      // Die hereinkommende Hälfte: was die Alarmzentrale schickt, womit sie sich
      // ausweist, und was ein Trupp im Feld zurückmeldet.
      case 'alarmIntake': {
        return (
          <div className="space-y-6">
            <DemoLock active={demoMode}>
            {/* What the dispatch system puts into every alarm text – standing lines
                dropped whole, labels stripped off kept lines. Both lists ship empty,
                so an install that configures nothing filters nothing. */}
            <AlarmDescriptionFilterSettings
              settings={settings}
              serverSettings={serverSettings}
              setSettings={setSettings}
              updateSetting={updateSetting}
              isEditor={isEditor}
              isSaving={isSaving}
              savedAt={savedAt}
            />
            {/* The credential the dispatch provider signs POST /api/alarms with –
                admin-only, and next to the inbound filter above because that is the
                same half of the Alarmierung. Reading it is a rate-limited, audited
                call, so the card fetches nothing until asked. */}
            {isAdmin && <AlarmWebhookSecretCard />}
            {/* /feld Meldungs-Chips (plan 25, decision 20). Station config, NOT
                i18n: a brigade rewords them without a translation round – the
                same reasoning that puts the message templates above on this
                page instead of in de.json. One chip per line. */}
            {/* Two sets in one card: what a crew radios in, and what a FAHRER
                does. A driver cannot report «Angekommen» or «Einsatz beendet»
                at all, so the crew's chips are the wrong four for the person
                sitting outside in the vehicle. */}
            <SettingCard
              title={t('page.alarmIntake.feldChipsTitle')}
              subtitle={t('page.alarmIntake.feldChipsDescription')}
            >
              {([
                { key: FELD_MESSAGE_CHIPS_KEY, fallback: DEFAULT_FELD_MESSAGE_CHIPS, label: t('page.alarmIntake.feldChipsLabel') },
                { key: FELD_DRIVER_MESSAGE_CHIPS_KEY, fallback: DEFAULT_FELD_DRIVER_MESSAGE_CHIPS, label: t('page.alarmIntake.feldDriverChipsLabel') },
                { key: NOTE_TEXTS_KEY, fallback: DEFAULT_NOTE_TEXTS, label: tNotes('settingLabel') },
              ] as const).map(({ key, fallback, label }) => {
                const value = settings[key] !== undefined ? settings[key] : fallback;
                const isCurrentlySaving = isSaving(key);
                return (
                  <SettingBlock
                    key={key}
                    label={label}
                    htmlFor={key}
                    action={
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-muted-foreground"
                        disabled={!isEditor || isCurrentlySaving || value === fallback}
                        onClick={() => void updateSetting(key, fallback)}
                      >
                        {t('common.reset')}
                      </Button>
                    }
                  >
                    <Textarea
                      id={key}
                      value={value}
                      rows={5}
                      className="text-xs"
                      onChange={(e) => setSettings((prev) => ({ ...prev, [key]: e.target.value }))}
                      onBlur={(e) => {
                        if (e.target.value !== (serverSettings[key] ?? fallback)) {
                          void updateSetting(key, e.target.value);
                        }
                      }}
                      disabled={!isEditor || isCurrentlySaving}
                    />
                    <SettingSaveLine saving={isCurrentlySaving} savedAt={savedAt[key]} />
                  </SettingBlock>
                );
              })}
            </SettingCard>
            </DemoLock>
          </div>
        );
      }

      case 'checklist': {
        return (
          <div className="space-y-6">
            <DemoLock active={demoMode}>
              <ChecklistSettings readOnly={!isEditor || demoMode} />
            </DemoLock>
          </div>
        );
      }

      case 'auftragTemplates': {
        return (
          <div className="space-y-6">
            <DemoLock active={demoMode}>
              <AuftragTemplateSettings readOnly={!isEditor || demoMode} />
            </DemoLock>
          </div>
        );
      }

      case 'gps': {
        return (
          <div className="space-y-6">
            <DemoLock active={demoMode}>
              <GpsSettingsCard
                settings={settings}
                serverSettings={serverSettings}
                setSettings={setSettings}
                updateSetting={updateSetting}
                isEditor={isEditor}
                isSaving={isSaving}
                savedAt={savedAt}
              />
            </DemoLock>
            <DemoLock active={demoMode}>
              <GpsMapSettingsCard
                settings={settings}
                serverSettings={serverSettings}
                setSettings={setSettings}
                updateSetting={updateSetting}
                isEditor={isEditor}
                isSaving={isSaving}
                savedAt={savedAt}
              />
            </DemoLock>
          </div>
        );
      }

      case 'integrations':
        return <IntegrationsSection />;

      case 'printer':
        return (
          <div className="space-y-6">
            <DemoLock active={demoMode}>
              <PrinterSettings />
            </DemoLock>
          </div>
        );

      case 'fallback':
        return (
          <div className="space-y-6">
            <FallbackSettings demoMode={demoMode} onOpenDeviceSection={() => navigateToSection('device')} />
          </div>
        );

      case 'device':
        return <DeviceSettings />;

      case 'telemetry':
        return <TelemetrySettings isAdmin={isAdmin} />;

      case 'users':
        return (
          <div className="space-y-6">
            <DemoLock active={demoMode}>
              <UserSettings />
            </DemoLock>
          </div>
        );

      case 'personnel':
        // Lock is applied inside so the "Sortierung" tab stays viewable in demo.
        return <PersonnelSettings demoMode={demoMode} isAdmin={isAdmin} />;

      case 'vehicles':
        return (
          <DemoLock active={demoMode}>
            <VehicleSettings />
          </DemoLock>
        );

      case 'materials':
        // Lock is applied inside so the "Sortierung" tab stays viewable in demo.
        return <MaterialSettings demoMode={demoMode} />;

      case 'import':
        return <ExcelImportSection importer={excelImport} demoMode={demoMode} isAdmin={isAdmin} />;

      case 'audit':
        return <AuditLogSection audit={auditLog} events={events} eventsLoading={eventsLoading} />;

      default:
        return null;
    }
  };

  return (
    <ProtectedRoute>
      <div className="flex h-full flex-col bg-background">
        {/* Header – no Ereignis pill on a phone: nothing here belongs to the open Ereignis
            (owner, sign-off 24.11.2026). */}
        <header data-page-head className="flex items-center justify-between gap-4 border-b px-4 md:px-6 demo:pl-16 py-2 min-h-14">
          <h1 className="min-w-0 truncate text-xl md:text-2xl font-bold tracking-tight">{isPhonePersonnel ? t('page.sections.personnel') : t('page.title')}</h1>
          <ConnectionNotice />
          {!isMobile && <PageNavigation currentPage="settings" />}
        </header>

        {/* Main content with sidebar – stack on mobile (selector above content),
            side-by-side sidebar on desktop. */}
        <div className="flex flex-col md:flex-row flex-1 overflow-hidden">
          {/* Sidebar - Desktop */}
          {!isMobile && (
            <aside className="w-60 shrink-0 border-r bg-muted/30 p-4 overflow-y-auto">
              {/* w-60 (was w-56): Sora is wider than Geist, and at 224px the longest
                  labels («Benachrichtigungen», «Ausfallsicherheit») squeezed their
                  icon away or wrapped. */}
              {/* Suche über Abschnittsnamen UND Katalogtexte. Eine Gliederung beantwortet
                  «wo gehört das hin», nicht «wo war noch mal der Port» – siehe
                  lib/settings-search.ts. Die Trefferliste ersetzt die Navigation, solange
                  etwas eingetippt ist; leeren bringt sie zurück. */}
              <SearchInput
                size="sm"
                containerClassName="mb-3"
                placeholder={t('page.searchPlaceholder')}
                value={search}
                onValueChange={setSearch}
                onKeyDown={(e) => {
                  if (!searchHits || searchHits.length === 0) return;
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSearchSelected((i) => Math.min(i + 1, searchHits.length - 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setSearchSelected((i) => Math.max(i - 1, 0));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    const hit = searchHits[searchSelected] ?? searchHits[0];
                    if (hit) jumpToHit(hit);
                  }
                }}
              />

              {searchHits !== null ? (
                <nav aria-label={t('page.searchPlaceholder')}>
                  {searchHits.length === 0 ? (
                    <SearchEmptyState query={search} onClear={() => setSearch('')} />
                  ) : (
                    <>
                      {searchHits.map((hit, index) => {
                        const section = SECTIONS.find(s => s.id === hit.section);
                        if (!section) return null;
                        const Icon = section.icon;
                        const sectionLabel = t(`page.sections.${section.id}`);
                        // Gruppiert nach Abschnitt: der Kopf steht vor dem ersten
                        // Treffer eines Abschnitts, die weiteren rücken darunter ein.
                        const isFirstOfSection = searchHits[index - 1]?.section !== hit.section;
                        const selected = index === searchSelected;
                        return (
                          <button
                            key={`${hit.section}-${index}`}
                            onClick={() => jumpToHit(hit)}
                            onMouseEnter={() => setSearchSelected(index)}
                            className={`relative w-full rounded-lg px-3 py-1.5 text-left text-sm transition-colors ${
                              selected ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:bg-background/50 hover:text-foreground'
                            }`}
                          >
                            {selected && (
                              <span aria-hidden className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-sel-line" />
                            )}
                            {isFirstOfSection && (
                              <span className="flex items-center gap-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
                                <Icon className="h-3.5 w-3.5 shrink-0" />
                                {sectionLabel}
                              </span>
                            )}
                            {/* Der Beleg: welcher Text gepasst hat, mit markierter
                                Fundstelle – gekürzt wird um sie herum, nie davor. */}
                            {hit.text === sectionLabel ? (
                              <span className="block pl-5 text-sm text-foreground">{sectionLabel}</span>
                            ) : (
                              <SearchHitEvidence
                                text={hit.text}
                                matchStart={hit.matchStart}
                                matchEnd={hit.matchEnd}
                              />
                            )}
                          </button>
                        );
                      })}
                      <p className="px-3 pt-1.5 text-right text-[11px] text-muted-foreground">
                        {t('page.searchHitCount', { count: searchHits.length })}
                      </p>
                    </>
                  )}
                </nav>
              ) : (
              /* One loop over GROUPS. This used to be three near-identical blocks,
                 which is how the «Daten» group ended up wrapped in `isEditor &&` and
                 hid Fehlerberichte from the very people it is for. A group renders
                 when it has visible sections and not otherwise. */
              <nav className="space-y-1">
                {GROUPS.map((group, groupIndex) => {
                  const groupSections = visibleSections.filter(s => s.group === group);
                  if (groupSections.length === 0) return null;
                  return (
                    <div key={group} className={groupIndex > 0 ? 'mt-4' : undefined}>
                      {/* A group head names a place, so it takes the caps label role like every
                          other header – title case read like one more item. A group whose one
                          row says the same word («Dieses Gerät») has no head: it only repeated
                          the row under it (hill climb r19). */}
                      {!isSelfNamedGroup(group, groupSections) && (
                        <p className="type-label px-3 py-2 text-muted-foreground">
                          {t(`page.groups.${group}`)}
                        </p>
                      )}
                      {groupSections.map((section) => {
                        const Icon = section.icon;
                        const isActive = activeSection === section.id;
                        const label = t(`page.sections.${section.id}`);
                        // One nav, one «where you are»: the current section is an
                        // ink tint (location = ink, selection = blue — DESIGN.md →
                        // Colour roles), hover a much fainter one. It used to be
                        // `bg-background` for current and `bg-background/50` for
                        // hover, which on the dark sidebar are the same dark pill —
                        // two rows looked current at once. The icon never shrinks
                        // and the label is a left-aligned, truncating span with the
                        // full text as `title`: as a bare text node in a flex
                        // button a long label squeezed the icon to nothing or
                        // wrapped onto two CENTRED lines (button text-align).
                        return (
                          <button
                            key={section.id}
                            {...prefetchOn(() => prefetchSection(section.id))}
                            onClick={() => navigateToSection(section.id)}
                            aria-current={isActive ? 'page' : undefined}
                            title={label}
                            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                              isActive
                                ? 'bg-foreground/[0.09] font-medium text-foreground'
                                : 'text-muted-foreground hover:bg-foreground/[0.03] hover:text-foreground'
                            }`}
                          >
                            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate">{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </nav>
              )}
            </aside>
          )}

          {/* Mobile section selector */}
          {isMobile && (
            <div className="border-b px-4 py-2">
              <Select value={activeSection} onValueChange={(v) => navigateToSection(v as SectionId)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GROUPS.map((group) => {
                    const groupSections = visibleSections.filter(s => s.group === group);
                    if (groupSections.length === 0) return null;
                    return (
                      <div key={group}>
                        {!isSelfNamedGroup(group, groupSections) && (
                          <div className="type-label px-2 py-1.5 text-muted-foreground">
                            {t(`page.groups.${group}`)}
                          </div>
                        )}
                        {groupSections.map((section) => (
                          <SelectItem key={section.id} value={section.id}>
                            {t(`page.sections.${section.id}`)}
                          </SelectItem>
                        ))}
                      </div>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Content area – min-h-0 so it scrolls inside the flex column on
              mobile; `pb-nav-reserve` so the end clears the bottom nav by its measured height. */}
          <main className="flex-1 min-h-0 overflow-y-auto p-4 pb-nav-reserve md:p-6 md:pt-8 md:pb-6">
            {/* Form sections keep a reading width, CENTRED in what the sidebar leaves (a
                896px column hung left with ~760px of empty canvas beside it on a 1920
                board, hill climb r18); the four resource LISTS get the whole screen — a
                five-column table squeezed to 896px while half the page stood empty was
                the opposite of density with order. Off the phone the column opens with
                the section's name, 20/600 (the phone's section picker already says it). */}
            <div className={`${['personnel', 'vehicles', 'materials', 'users'].includes(activeSection) ? 'max-w-none' : 'mx-auto max-w-4xl'} space-y-6`}>
              {!isMobile && (
                <h2 className="text-xl font-semibold tracking-tight">{t(`page.sections.${activeSection}`)}</h2>
              )}
              {/* The phone looks, the desk changes – except «Dieses Gerät» (this phone only) and
                  «Problem melden» (for whoever hit the problem, wherever they are). */}
              <PhoneReadOnly
                active={isMobile && !PHONE_EDITABLE_SECTIONS.has(activeSection)}
                lockControls={!PHONE_OWN_VIEW_SECTIONS.has(activeSection)}
              >
                {renderContent()}
              </PhoneReadOnly>
            </div>
          </main>
        </div>

        {/* Mobile Bottom Navigation */}
        <MobileBottomNavigation currentPage={isPhonePersonnel ? 'personnel' : 'settings'} />

        {/* UI #17 – confirm before replace-mode import wipes existing data.
            The dialog reports both halves of the trade: what arrives, and what
            leaves. Quoting only the arrivals is how «2 Personal» came to be the
            last thing an operator read before losing a roster of eighteen.
            `extraAction` is the safer sibling – the same file, appended. */}
        <ConfirmDialog
          open={replaceConfirmOpen}
          onOpenChange={setReplaceConfirmOpen}
          variant="destructive"
          title={t('page.import.replaceConfirmTitle')}
          description={
            <>
              {t('page.import.replaceConfirmDescription')}
              {preview && (
                <>
                  <span className="block mt-2">
                    {t.rich('page.import.replaceConfirmCounts', {
                      personnel: preview.personnel_total,
                      vehicles: preview.vehicles_total,
                      materials: preview.materials_total,
                      strong: (chunks) => <strong>{chunks}</strong>,
                    })}
                  </span>
                  <span className="block mt-2 text-destructive">
                    {t.rich('page.import.replaceConfirmDeletions', {
                      personnel: preview.deletions.personnel,
                      vehicles: preview.deletions.vehicles,
                      materials: preview.deletions.materials,
                      assignments: preview.deletions.incident_assignments,
                      strong: (chunks) => <strong>{chunks}</strong>,
                    })}
                  </span>
                </>
              )}
              <span className="block mt-2 text-destructive">
                {t('common.irreversible')}
              </span>
            </>
          }
          cancelText={t('common.cancel')}
          confirmText={t('page.import.replaceConfirmAction')}
          extraAction={{
            label: t('page.import.switchToAppend'),
            onSelect: () => {
              setReplaceConfirmOpen(false);
              selectImportMode('append');
            },
          }}
          onConfirm={handleImport}
        />
      </div>
    </ProtectedRoute>
  );
}
