'use client';

/**
 * Ausfallsicherheit — everything that keeps a usable board state OUTSIDE the
 * system for the moment it fails: automatic thermal snapshots (server-side),
 * the Lageblatt auto-download on this device, and the manual export. See
 * docs/AUSFALL_SOP.md for the operating procedure built on top of these.
 */

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { ClipboardList, Printer, MonitorDown } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '@/lib/api-client';
import { useEvent } from '@/lib/contexts/event-context';
import { useTranslations } from 'next-intl';
import { DemoLock } from '@/components/settings/demo-lock';
import { SettingCard, SettingRow } from '@/components/settings/setting-row';
import { SettingSaveLine, useSettingSaver } from '@/components/settings/station-settings-form';
import { useLastKnown } from '@/lib/hooks/use-last-known';
import { downloadLageblatt } from '@/lib/lageblatt';
import { isRecord } from '@/lib/utils/safe-storage';

const isRows = (value: unknown): value is { autoPrint: boolean; printerConfigured: boolean } =>
  isRecord(value) && typeof value.autoPrint === 'boolean' && typeof value.printerConfigured === 'boolean';

export function FallbackSettings({
  demoMode = false,
  onOpenDeviceSection,
}: {
  demoMode?: boolean;
  /** Springt zum Abschnitt «Dieses Gerät», wo der Auto-Download jetzt wohnt. */
  onOpenDeviceSection?: () => void;
}) {
  const t = useTranslations('settings');
  const { selectedEvent } = useEvent();
  const [loaded, setLoaded] = useState(false);
  const [autoPrint, setAutoPrint] = useState(false);
  // Ob überhaupt ein Thermodrucker eingerichtet ist – Schalter AN und Adresse gesetzt.
  // Beides kommt aus derselben Einstellungs-Abfrage; ohne beides druckt der Board-
  // Schnappschuss nichts, egal was hier steht.
  const [printerConfigured, setPrinterConfigured] = useState(false);
  const [interval, setIntervalMin] = useState('15');
  const { isSaving, savedAt, save: saveSetting } = useSettingSaver(t('fallback.saveFailed'));
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    apiClient
      .getAllSettings()
      .then((settings) => {
        setAutoPrint(settings['fallback.auto_print_enabled'] === 'true');
        setPrinterConfigured(
          settings['printer.enabled'] === 'true' && (settings['printer.ip'] ?? '').trim() !== '',
        );
        setIntervalMin(settings['fallback.auto_print_interval_min'] || '15');
      })
      .catch(() => toast.error(t('fallback.loadFailed')))
      .finally(() => setLoaded(true));
  }, [t]);

  const handleAutoPrintToggle = async (on: boolean) => {
    setAutoPrint(on);
    if (!(await saveSetting('fallback.auto_print_enabled', on ? 'true' : 'false'))) {
      setAutoPrint(!on);
    }
  };

  const handleIntervalBlur = async (raw: string) => {
    const clamped = String(Math.max(5, Math.min(120, parseInt(raw) || 15)));
    setIntervalMin(clamped);
    await saveSetting('fallback.auto_print_interval_min', clamped);
  };

  const handleManualDownload = async () => {
    if (!selectedEvent) return;
    setDownloading(true);
    try {
      await downloadLageblatt(selectedEvent.id, selectedEvent.name);
    } catch {
      toast.error(t('fallback.downloadFailed'));
    } finally {
      setDownloading(false);
    }
  };

  // Ohne eingerichteten Thermodrucker bewirkt der Schnappschuss-Schalter nichts – darum ist
  // er dann gesperrt und sagt weshalb, statt sich umlegen zu lassen und zu schweigen. Ein
  // bereits gespeichertes «an» bleibt stehen und wirkt wieder, sobald der Drucker steht.
  // The stored values decide whether the first row carries the printer's note and whether the
  // interval has a row. Until they are read, the two keep the room they had on the last visit,
  // unseen – the Lageblatt download below them stays usable and stays put.
  const rows = useLastKnown('kp-fallback-rows', loaded ? { autoPrint, printerConfigured } : undefined, isRows)
    ?? { autoPrint, printerConfigured: true };
  const printerMissing = !rows.printerConfigured ? t('fallback.autoPrintPrinterRequired') : null;

  return (
    <SettingCard subtitle={t('fallback.intro')}>
      {/* Server-side: automatic thermal snapshots (shared setting → locked in demo). */}
      <DemoLock active={demoMode}>
        <SettingRow
          label={t('fallback.autoPrintLabel')}
          htmlFor="fallback-auto-print"
          hint={t('fallback.autoPrintHint')}
          icon={<Printer className="size-3.5 text-muted-foreground" />}
          className={loaded ? undefined : 'invisible'}
          unavailable={printerMissing}
          unavailableBadge={t('common.notConfiguredBadge')}
        >
          <Switch
            id="fallback-auto-print"
            checked={rows.autoPrint}
            title={printerMissing ?? undefined}
            onCheckedChange={(on) => void handleAutoPrintToggle(on)}
            disabled={!loaded || !printerConfigured || isSaving('fallback.auto_print_enabled')}
          />
        </SettingRow>

        {rows.autoPrint && (
          <SettingRow
            label={t('fallback.intervalLabel')}
            htmlFor="fallback-interval"
            hint={t('fallback.intervalHint')}
            className={loaded ? undefined : 'invisible'}
          >
            <div>
              <Input
                id="fallback-interval"
                type="number"
                className="w-24"
                min={5}
                max={120}
                value={loaded ? interval : ''}
                onChange={(e) => setIntervalMin(e.target.value)}
                onBlur={(e) => void handleIntervalBlur(e.target.value)}
                disabled={!loaded || isSaving('fallback.auto_print_interval_min')}
              />
              <SettingSaveLine
                saving={isSaving('fallback.auto_print_interval_min')}
                savedAt={savedAt['fallback.auto_print_interval_min']}
              />
            </div>
          </SettingRow>
        )}
      </DemoLock>

      {/* Device-side: Lageblatt auto-download. Liegt im localStorage – die einzige Zeile
          dieser Karte, die nicht die ganze Station betrifft, und darum die einzige mit
          einer eigenen Marke. */}
      {/* Der automatische Lageblatt-Download liegt in «Dieses Gerät»: er schreibt eine
          Datei in den Download-Ordner DIESES Rechners, nicht in die Anlage. Hier steht
          nur noch, dass es ihn gibt – sonst sucht ihn jeder erst hier. */}
      <SettingRow
        label={t('fallback.autoDownloadLabel')}
        hint={t('fallback.autoDownloadMovedHint')}
        icon={<MonitorDown className="size-3.5 text-muted-foreground" />}
      >
        <Button variant="outline" size="sm" onClick={() => onOpenDeviceSection?.()}>
          {t('fallback.autoDownloadMovedAction')}
        </Button>
      </SettingRow>

      {/* Manual export */}
      <SettingRow
        label={t('fallback.manualLabel')}
        hint={`${t('fallback.manualHint')}${!selectedEvent ? t('fallback.manualNoEvent') : ''}`}
        icon={<ClipboardList className="size-3.5 text-muted-foreground" />}
      >
        <Button variant="outline" size="sm" onClick={() => void handleManualDownload()} disabled={!selectedEvent || downloading}>
          {t('fallback.downloadButton')}
        </Button>
      </SettingRow>
    </SettingCard>
  );
}
