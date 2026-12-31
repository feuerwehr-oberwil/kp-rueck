'use client';

/**
 * Which steps this station's setup checklist runs, and who each shared link is
 * for.
 *
 * The rows themselves stay in code (several of them tick themselves off live
 * state — drivers, printer, check-in count — which no hand-written row could
 * do). What a station owns is narrower and more useful: switching off a step it
 * never performs, and writing its own «für wen · wie viele Ausdrucke» note,
 * because that number is a property of the Magazin, not of the software.
 */

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { LoadingStatus } from '@/components/ui/shell-loader';
import { SettingCard, SettingRow } from '@/components/settings/setting-row';
import { SettingSaveLine, useSettingSaver } from '@/components/settings/station-settings-form';
import { apiClient } from '@/lib/api-client';
import {
  CHECKLIST_HIDDEN_TASKS_KEY,
  CHECKLIST_NOTES_KEY,
  listChecklistTasks,
  parseHiddenTasks,
  parseTaskNotes,
} from '@/lib/checklist-tasks';
import { cn } from '@/lib/utils';

export function ChecklistSettings({ readOnly = false }: { readOnly?: boolean }) {
  const t = useTranslations('settings.page.checklist');
  const tSettings = useTranslations('settings.common');
  const tLoading = useTranslations('common.loadingWhat');
  const tasks = listChecklistTasks();

  const [status, setStatus] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, string>>({});
  const { isSaving, savedAt, save } = useSettingSaver(t('saveFailed'));
  // All notes share one setting; the save line goes under the note that was written.
  const [lastNoteTaskId, setLastNoteTaskId] = useState<string | null>(null);

  const load = useCallback(() => {
    setStatus('loading');
    apiClient
      .getAllSettings()
      .then((settings) => {
        setHidden(parseHiddenTasks(settings));
        setNotes(parseTaskNotes(settings));
        setStatus('loaded');
      })
      .catch(() => setStatus('failed'));
  }, []);
  useEffect(load, [load]);

  const toggleTask = async (id: string, show: boolean) => {
    const next = new Set(hidden);
    if (show) next.delete(id);
    else next.add(id);
    setHidden(next);
    if (!(await save(CHECKLIST_HIDDEN_TASKS_KEY, JSON.stringify([...next])))) {
      setHidden(hidden); // put the switch back where the station left it
    }
  };

  /** Persist a note on blur. An empty field removes the line entirely. */
  const commitNote = async (id: string, value: string, defaultNote?: string) => {
    const trimmed = value.trim();
    const next = { ...notes };
    // Typing the built-in text back in should return the row to "default",
    // rather than pinning a copy that stops following future wording changes.
    if (trimmed === (defaultNote ?? '').trim()) delete next[id];
    else next[id] = trimmed;
    if (JSON.stringify(next) === JSON.stringify(notes)) return;
    setNotes(next);
    setLastNoteTaskId(id);
    if (!(await save(CHECKLIST_NOTES_KEY, JSON.stringify(next)))) setNotes(notes);
  };

  // No rows before the station's lists are here: a switch saves the whole list, so one made
  // from an empty default would overwrite the station's.
  if (status === 'failed') {
    return (
      <Card className="p-5">
        <EmptyState title={t('loadFailed')} action={{ label: tSettings('retry'), onClick: load }} />
      </Card>
    );
  }
  if (status === 'loading') {
    return (
      <Card className="p-5">
        <LoadingStatus size="surface" className="flex w-full py-8 text-sm">{tLoading('checklist')}</LoadingStatus>
      </Card>
    );
  }

  const visibleCount = tasks.filter((task) => !hidden.has(task.id)).length;

  return (
    <SettingCard title={t('title')} subtitle={t('description')}>
      {/* Zeilen wie überall sonst auf der Seite, ohne Kasten und ohne Haarlinien: die
          Karte ist der Rahmen, der Zeilenumbruch trennt. Die Notiz hängt als `footer`
          unter ihrer Zeile — sie braucht die volle Breite, nicht die Bedienspalte. */}
      {tasks.map((task) => {
        const isShown = !hidden.has(task.id);
        const noteValue = notes[task.id] ?? task.defaultNote ?? '';
        return (
          <SettingRow
            key={task.id}
            label={task.title}
            className={cn(!isShown && 'opacity-60')}
            footer={
              isShown && (
                <>
                  <Input
                    defaultValue={noteValue}
                    key={noteValue}
                    placeholder={t('notePlaceholder')}
                    className="mt-2 h-8 text-xs"
                    disabled={readOnly || isSaving(CHECKLIST_NOTES_KEY)}
                    onBlur={(e) => void commitNote(task.id, e.target.value, task.defaultNote)}
                  />
                  {lastNoteTaskId === task.id && (
                    <SettingSaveLine saving={isSaving(CHECKLIST_NOTES_KEY)} savedAt={savedAt[CHECKLIST_NOTES_KEY]} />
                  )}
                </>
              )
            }
          >
            <Switch
              checked={isShown}
              disabled={readOnly || isSaving(CHECKLIST_HIDDEN_TASKS_KEY)}
              onCheckedChange={(on) => void toggleTask(task.id, on)}
              aria-label={t('showRow', { title: task.title })}
            />
          </SettingRow>
        );
      })}

      <p className="pt-3 text-xs text-muted-foreground">{t('summary', { count: visibleCount })}</p>
    </SettingCard>
  );
}
