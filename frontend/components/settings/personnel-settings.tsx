'use client';

import { SearchEmptyState } from "@/components/ui/empty-state"
import { useState, useCallback, useMemo, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fieldMessageProps } from '@/components/ui/form-message';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Form, FormField } from '@/components/ui/form';
import { DetailField } from '@/components/kanban/detail-field';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { PlusCircle, Pencil, Trash2, RefreshCw, ChevronDown, ChevronRight, MoreHorizontal, X } from 'lucide-react';
import { SearchInput } from '@/components/ui/search-input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { apiClient, ApiError, ApiPersonnel, ApiDiveraSyncPreview, ApiDiveraSyncPreviewItem } from '@/lib/api-client';
import { CategorySortOrder } from './category-sort-order';
import { DemoLock } from './demo-lock';
import { SettingUnavailableNote } from './setting-unavailable';
import { CheckInPosterCard } from '@/components/settings/check-in-poster-card';
import { SettingCard } from './setting-row';
import { SettingSaveLine, useSettingSaver } from './station-settings-form';
import { useExpectsUnconfigured, useIntegrationCapability } from '@/lib/hooks/use-integrations';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { UnsavedChangesDialog } from '@/components/ui/unsaved-changes-dialog';
import { InventoryLoading, SortableHead } from './inventory-table';
import { useInventoryDialog, useInventoryList } from './use-archivable-inventory';
import {
  personnelFormDefaults,
  personnelFormSchema,
  personnelFormValuesFor,
  personnelUpdateFor,
  type PersonnelFormValues,
} from '@/lib/schemas/personnel';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  RANK_ABBREVIATIONS_KEY,
  abbreviateRank,
  compareByName,
  compareByRankThenName,
  setGlobalRankAbbreviations,
} from '@/lib/roster-order';
import { ShellLoader, LoadingStatus } from '@/components/ui/shell-loader';
import { useIsMobile } from '@/components/ui/use-mobile';
import { usePolling } from '@/lib/hooks/use-polling';

type SortColumn = 'name' | 'role' | 'status';

/**
 * The admin table's order, ascending.
 *
 * It used to lowercase both values and compare them with `<` / `>`, which is
 * UTF-16 code-unit order: «Öhler» sorted after «Zwahlen» and «äsch» after
 * every z-name. This is the one screen where the whole roster is maintained,
 * so it was also the screen where a name was hardest to find. Names go
 * through the app's canonical comparator now; the Grad column sorts by the
 * station's own `role_sort_order` first, which is what the rank editor below
 * this table actually sets.
 */
function comparePersonnel(a: ApiPersonnel, b: ApiPersonnel, column: SortColumn): number {
  switch (column) {
    case 'name':
      return compareByName(a, b);
    case 'role':
      return compareByRankThenName(
        { name: a.name, role: a.role, roleSortOrder: a.role_sort_order },
        { name: b.name, role: b.role, roleSortOrder: b.role_sort_order },
      );
    case 'status':
      // Collation of data, not formatting: de-CH on purpose (see roster-order).
      return a.status.localeCompare(b.status, 'de-CH') || compareByName(a, b);
    default:
      return 0;
  }
}

/**
 * Einstellungen › Personal: the roster, its sort order and the Divera sync.
 * `isAdmin` unlocks the sync's «nicht mehr in Divera entfernen» option – deleting
 * personnel through the sync is admin-only on the backend (`remove_stale`).
 */
/** The Grad short forms as their settings row holds them: without the empty ones, '' for none. */
function abbreviationsToJson(abbreviations: Record<string, string>): string {
  const clean = Object.entries(abbreviations)
    .map(([role, abbreviation]) => [role, abbreviation.trim()])
    .filter(([, abbreviation]) => abbreviation);
  return clean.length > 0 ? JSON.stringify(Object.fromEntries(clean)) : '';
}

export function PersonnelSettings({ demoMode = false, isAdmin = false }: { demoMode?: boolean; isAdmin?: boolean }) {
  const t = useTranslations('settings');
  // On a phone: a read-only list, see the phone branch above the main return.
  const isPhone = useIsMobile();
  const [newTag, setNewTag] = useState('');
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [personnelToDelete, setPersonnelToDelete] = useState<ApiPersonnel | null>(null);

  // Divera sync state. Ohne hinterlegten Personal-Anbieter gibt es nichts abzugleichen:
  // Der Knopf öffnete bisher einen Dialog, der sofort mit einem Fehler antwortete. Die
  // Antwort kommt aus der Fähigkeiten-Registratur (`GET /api/integrations`); `null` heisst
  // «noch nicht beantwortet» und sperrt nichts.
  const personnelProvider = useIntegrationCapability('personnel');
  const syncUnavailable = personnelProvider !== null && !personnelProvider.configured;
  const expectsSyncNote = useExpectsUnconfigured('personnel');
  const [isSyncDialogOpen, setIsSyncDialogOpen] = useState(false);
  const [syncPreview, setSyncPreview] = useState<ApiDiveraSyncPreview | null>(null);
  const [isSyncLoading, setIsSyncLoading] = useState(false);
  const [isSyncExecuting, setIsSyncExecuting] = useState(false);
  const [removeStale, setRemoveStale] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const form = useForm<PersonnelFormValues>({
    resolver: zodResolver(personnelFormSchema),
    defaultValues: personnelFormDefaults,
  });

  const tags = form.watch('tags');
  const roleValue = form.watch('role');

  const dialog = useInventoryDialog<ApiPersonnel, PersonnelFormValues>(
    form,
    personnelFormDefaults,
    () => setNewTag(''),
  );
  const { guard } = dialog;

  const {
    rows: personnel,
    loaded: rosterLoaded,
    failed: rosterFailed,
    setRows: setPersonnel,
    sorted: sortedPersonnel,
    sort,
    reload: loadPersonnel,
  } = useInventoryList<ApiPersonnel, SortColumn>({
    list: () => apiClient.getAllPersonnel(),
    compare: comparePersonnel,
    initialSort: 'name',
    logLabel: 'personnel',
  });

  // Extract unique roles for the role selector
  const existingRoles = useMemo(() => {
    const roles = new Set<string>();
    personnel.forEach((p) => {
      if (p.role) roles.add(p.role);
    });
    return Array.from(roles).sort();
  }, [personnel]);

  // Extract unique tags across all personnel for quick-toggle
  const existingTags = useMemo(() => {
    const tagSet = new Set<string>();
    personnel.forEach((p) => {
      p.tags?.forEach((t) => tagSet.add(t));
    });
    return Array.from(tagSet).sort();
  }, [personnel]);

  const handleOpenCreate = () => {
    dialog.open(null, personnelFormDefaults);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const editing = dialog.editing;
      if (editing) {
        // Only what was changed here – see `personnelUpdateFor`.
        const update = personnelUpdateFor(personnelFormValuesFor(editing), values);
        if (Object.keys(update).length > 0) {
          const updated = await apiClient.updatePersonnel(editing.id, update);
          setPersonnel((prev) =>
            prev.map((p) => (p.id === editing.id ? updated : p))
          );
        }
      } else {
        const created = await apiClient.createPersonnel(values);
        setPersonnel((prev) => [...prev, created]);
      }
      dialog.close();
    } catch (error) {
      // «„Meier Alex“ gibt es schon. Kennung angeben …» belongs under the field
      // that fixes it, in the server's own words.
      if (ApiError.isConflictError(error)) {
        form.setError('kennung', { type: 'server', message: error.message }, { shouldFocus: true });
        return;
      }
      console.error('Failed to save personnel:', error);
      toast.error(t('common.saveError'), {
        description: t('common.checkInputRetry'),
      });
    }
  });

  const handleEdit = (person: ApiPersonnel) => {
    dialog.open(person, personnelFormValuesFor(person));
  };

  const handleDeleteClick = (person: ApiPersonnel) => {
    setPersonnelToDelete(person);
    setDeleteDialogOpen(true);
  };

  const handleDeleteConfirm = async () => {
    if (!personnelToDelete) return;
    try {
      await apiClient.deletePersonnel(personnelToDelete.id);
      setPersonnel((prev) => prev.filter((p) => p.id !== personnelToDelete.id));
    } catch (error) {
      console.error('Failed to delete personnel:', error);
      toast.error(t('personnel.deleteError'), {
        description: t('personnel.deleteErrorDescription'),
      });
    } finally {
      setPersonnelToDelete(null);
    }
  };

  const toggleTag = (tag: string) => {
    const current = form.getValues('tags');
    const next = current.includes(tag)
      ? current.filter((t) => t !== tag)
      : [...current, tag];
    form.setValue('tags', next, { shouldDirty: true, shouldValidate: true });
  };

  const addCustomTag = () => {
    const trimmed = newTag.trim();
    const current = form.getValues('tags');
    if (trimmed && !current.includes(trimmed)) {
      form.setValue('tags', [...current, trimmed], {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
    setNewTag('');
  };

  // The list's own filter bar: ~140 rows whose only affordance used to be a
  // column sort. Free text goes over name, Grad and tags; the Rolle chip
  // narrows to one Grad. The count next to them says what the filter did.
  const [listQuery, setListQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string | null>(null);
  const roleOptions = useMemo(() => {
    const roles = new Set<string>();
    for (const person of personnel) if (person.role) roles.add(person.role);
    // Rank labels are roster data: de-CH whatever the UI language (see roster-order).
    return [...roles].sort((a, b) => a.localeCompare(b, 'de-CH'));
  }, [personnel]);
  const visibleRows = useMemo(() => {
    const q = listQuery.trim().toLowerCase();
    return sortedPersonnel.filter((person) => {
      if (roleFilter && person.role !== roleFilter) return false;
      if (!q) return true;
      return (
        person.name.toLowerCase().includes(q) ||
        (person.role ?? '').toLowerCase().includes(q) ||
        (person.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [sortedPersonnel, listQuery, roleFilter]);

  // Extract unique roles with their sort orders and counts
  const roleCategories = useMemo(() => {
    const roleMap = new Map<string, { sort_order: number; count: number }>();

    personnel.forEach((person) => {
      const role = person.role || '';
      let current = roleMap.get(role);
      if (!current) {
        current = {
        sort_order: person.role_sort_order,
        count: 0,
      };
        roleMap.set(role, current);
      }
      current.count++;
    });

    return Array.from(roleMap.entries())
      .map(([name, data]) => ({
        name,
        sort_order: data.sort_order,
        count: data.count,
      }))
      // de-CH, not the UI locale: a rank label is roster data, and the editor
      // must not reorder itself when somebody switches the interface language.
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'de-CH'));
  }, [personnel]);

  /**
   * The station's Grad shortforms — a JSON object in ONE settings row, edited
   * field by field here. The placeholder shows what the built-in table would
   * render, so an empty input is a visible «default», not a mystery.
   */
  const [roleAbbreviations, setRoleAbbreviations] = useState<Record<string, string>>({});
  /** The stored value as this form writes it; null until the settings are here. Without it the
   *  empty fields would be saved over the station's short forms. */
  const [storedAbbreviations, setStoredAbbreviations] = useState<string | null>(null);
  const abbreviationSaver = useSettingSaver(t('personnel.abbreviationsSaveError'));
  /** One save after the other: the last edit is the one that stays on the server. */
  const lastAbbreviationSave = useRef<Promise<boolean>>(Promise.resolve(true));
  const [abbreviationsFailed, setAbbreviationsFailed] = useState<false | 'retry' | 'refused'>(false);
  const abbreviationsLoaded = useRef(false);
  const loadAbbreviations = useCallback(async () => {
    let allSettings: Record<string, string>;
    try {
      allSettings = await apiClient.getAllSettings();
    } catch (error) {
      if (abbreviationsLoaded.current) return;
      setAbbreviationsFailed(error instanceof ApiError && error.status === 403 ? 'refused' : 'retry');
      return;
    }
    // Two requests can overlap: the later answer must not replace what somebody is typing.
    if (abbreviationsLoaded.current) return;
    abbreviationsLoaded.current = true;
    let stored: Record<string, string> = {};
    try {
      const parsed: unknown = JSON.parse(allSettings[RANK_ABBREVIATIONS_KEY] || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        stored = parsed as Record<string, string>;
      }
    } catch {
      // A malformed value renders as empty inputs; saving an edit heals it.
    }
    setRoleAbbreviations(stored);
    setStoredAbbreviations(abbreviationsToJson(stored));
    setAbbreviationsFailed(false);
  }, []);
  // Asks again until the settings are here or the server refuses them.
  usePolling(loadAbbreviations, {
    intervalMs: 10_000,
    enabled: storedAbbreviations === null && abbreviationsFailed !== 'refused',
  });

  /** The built-in default an empty field falls back to — shown as placeholder.
   *  Computed WITHOUT the station overrides, or editing a row would show the
   *  half-typed value back as its own default. */
  const builtinAbbreviation = (role: string) => {
    const saved = roleAbbreviations[role];
    if (!saved) return abbreviateRank(role);
    // abbreviateRank consults the global override first; strip it for the hint.
    return role.length > 8 ? `${role.slice(0, 6)}.` : role;
  };

  const saveRoleAbbreviations = async () => {
    const json = abbreviationsToJson(roleAbbreviations);
    if (storedAbbreviations === null || json === storedAbbreviations) return;
    // Counts as stored from here on: taking a change back while its save runs is a change again.
    setStoredAbbreviations(json);
    const saved = lastAbbreviationSave.current.then(() => abbreviationSaver.save(RANK_ABBREVIATIONS_KEY, json));
    lastAbbreviationSave.current = saved;
    if (!(await saved)) {
      // What the server holds is not known now: the next field left writes, whatever it says.
      setStoredAbbreviations('');
      return;
    }
    // The board reads the module mirror — update it now, not on next load.
    setGlobalRankAbbreviations(json);
  };

  const handleSaveRoleSortOrder = async (categories: Array<{ name: string; sort_order: number }>) => {
    await apiClient.updatePersonnelCategorySortOrder({
      categories: categories.map((cat) => ({
        category: cat.name,
        sort_order: cat.sort_order,
      })),
    });
    await loadPersonnel();
  };

  // Divera sync handlers
  const handleOpenSyncDialog = async () => {
    setIsSyncDialogOpen(true);
    setIsSyncLoading(true);
    setSyncPreview(null);
    setSyncError(null);
    setRemoveStale(false);

    try {
      const preview = await apiClient.getDiveraSyncPreview();
      setSyncPreview(preview);
    } catch (error) {
      console.error('Failed to fetch sync preview:', error);
      setSyncError(error instanceof Error ? error.message : t('personnel.syncPreviewError'));
    } finally {
      setIsSyncLoading(false);
    }
  };

  const handleExecuteSync = async () => {
    setIsSyncExecuting(true);
    try {
      const result = await apiClient.executeDiveraSync({ remove_stale: removeStale });
      const parts = [];
      if (result.created > 0) parts.push(t('personnel.syncCreated', { count: result.created }));
      if (result.renamed > 0) parts.push(t('personnel.syncRenamed', { count: result.renamed }));
      if (result.deleted > 0) parts.push(t('personnel.syncDeleted', { count: result.deleted }));
      if (result.unchanged > 0) parts.push(t('personnel.syncUnchanged', { count: result.unchanged }));
      if (result.kept_assigned) parts.push(t('personnel.syncKeptAssigned', { count: result.kept_assigned }));
      toast.success(t('personnel.syncComplete', { parts: parts.join(', ') }));
      setIsSyncDialogOpen(false);
      await loadPersonnel();
    } catch (error) {
      console.error('Failed to execute sync:', error);
      toast.error(t('personnel.syncError'), { description: t('personnel.syncErrorDescription') });
    } finally {
      setIsSyncExecuting(false);
    }
  };

  const isSaving = form.formState.isSubmitting;
  const trimmedName = (form.watch('name') ?? '').trim();
  const trimmedRole = (roleValue ?? '').trim();
  const submitDisabled = isSaving || !trimmedName || !trimmedRole;

  // The phone (owner, 14.11.2026: Settings are read-only there): the desk's toolbar – a
  // half-width search, «Person erstellen» and the sync stacked at the right, a five-column
  // table – squeezed into 393px. Instead the search over the whole width and a plain list,
  // name on line 1, Grad · tags · «nicht verfügbar» on line 2. No tabs, no actions: the
  // roster is edited on the desk. The page draws the read-only line above it.
  if (isPhone && !rosterLoaded) return <InventoryLoading failed={rosterFailed} onRetry={() => loadPersonnel()} />;
  if (isPhone) {
    return (
      <div className="space-y-3">
        <SearchInput
          placeholder={t('personnel.listSearchPlaceholder')}
          title={t('personnel.listSearchScope')}
          value={listQuery}
          onValueChange={setListQuery}
        />
        <p className="text-xs tabular-nums text-muted-foreground">
          {t('common.listCount', { shown: visibleRows.length, total: personnel.length })}
        </p>
        {visibleRows.length === 0 && personnel.length > 0 && listQuery.trim() ? (
          <SearchEmptyState query={listQuery} onClear={() => setListQuery('')} />
        ) : visibleRows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {personnel.length === 0 ? t('personnel.empty') : t('personnel.emptyFiltered')}
          </p>
        ) : (
          <ul className="divide-y divide-border/60 rounded-lg border border-border bg-card">
            {visibleRows.map((person) => (
              <li key={person.id} className="px-3 py-2.5">
                <p className="break-words text-sm font-medium">{person.name}</p>
                <p className="mt-0.5 break-words font-mono text-xs text-muted-foreground">
                  {[
                    person.role || '–',
                    ...(person.tags ?? []),
                    person.status !== 'available' && t('common.unavailable'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Tabs defaultValue="list" className="w-full">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="list">{t('personnel.tabList')}</TabsTrigger>
          <TabsTrigger value="sort">{t('common.sortCategoriesTab')}</TabsTrigger>
        </TabsList>

        {/* Beide Reiter tragen jetzt eine Karte: die Sortierung brachte ihre schon
            mit (`CategorySortOrder`), die Liste stand als einzige Fläche der
            Einstellungsseite direkt auf dem Seitenhintergrund. Die zwei Knöpfe
            ziehen in den Kartenkopf, wo die übrigen Karten ihre Aktion tragen. */}
        <TabsContent value="list" className="mt-4 space-y-6">
          {isAdmin && !demoMode && <CheckInPosterCard />}
          <SettingCard
            action={
              <DemoLock active={demoMode}>
                {/* wraps: both buttons side by side are wider than a 360px card */}
                <div className="flex flex-wrap justify-end gap-2">
                  {!demoMode && (
                    <Button
                      variant="outline"
                      onClick={() => void handleOpenSyncDialog()}
                      title={syncUnavailable ? t('personnel.syncUnavailable') : undefined}
                      disabled={syncUnavailable}
                    >
                      <RefreshCw className="size-4" />
                      {t('personnel.syncButton')}
                    </Button>
                  )}
                  <Button onClick={handleOpenCreate}>
                    <PlusCircle className="size-4" />
                    {t('personnel.addButton')}
                  </Button>
                </div>
              </DemoLock>
            }
          >
          <DemoLock active={demoMode} className="space-y-4">
          {!demoMode && (syncUnavailable || expectsSyncNote) && (
            <SettingUnavailableNote className={syncUnavailable ? undefined : 'invisible'}>{t('personnel.syncUnavailable')}</SettingUnavailableNote>
          )}
          {!rosterLoaded ? <InventoryLoading failed={rosterFailed} onRetry={() => loadPersonnel()} /> : (
          <>

          {/* Filter bar: search, one Rolle chip, and the honest count. */}
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              size="sm"
              containerClassName="w-64"
              placeholder={t('personnel.listSearchPlaceholder')}
              title={t('personnel.listSearchScope')}
              value={listQuery}
              onValueChange={setListQuery}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant={roleFilter ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-8 text-xs"
                >
                  {roleFilter ? `${t('common.rank')}: ${roleFilter}` : t('common.rank')}
                  {roleFilter ? <X className="size-3" /> : <ChevronDown className="size-3 opacity-60" />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onClick={() => setRoleFilter(null)} className="cursor-pointer">
                  {t('personnel.roleFilterAll')}
                </DropdownMenuItem>
                {roleOptions.map((role) => (
                  <DropdownMenuItem key={role} onClick={() => setRoleFilter(role)} className="cursor-pointer">
                    {role}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <span className="ml-auto text-xs tabular-nums text-muted-foreground">
              {t('common.listCount', { shown: visibleRows.length, total: personnel.length })}
            </span>
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <SortableHead sort={sort} column="name">
                  {t('common.name')}
                </SortableHead>
                <SortableHead sort={sort} column="role">
                  {t('common.rank')}
                </SortableHead>
                <TableHead>{t('personnel.tags')}</TableHead>
                <SortableHead sort={sort} column="status">
                  {t('personnel.availability')}
                </SortableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                    {personnel.length > 0 && listQuery.trim() ? (
                      <SearchEmptyState query={listQuery} onClear={() => setListQuery('')} />
                    ) : personnel.length === 0 ? t('personnel.empty') : t('personnel.emptyFiltered')}
                  </TableCell>
                </TableRow>
              )}
              {visibleRows.map((person) => (
                <TableRow key={person.id}>
                  <TableCell className="font-medium">{person.name}</TableCell>
                  <TableCell>{person.role || '-'}</TableCell>
                  <TableCell>
                    {person.tags && person.tags.length > 0 && (
                      <div className="flex gap-1 flex-wrap">
                        {person.tags.map((tag) => (
                          <Badge key={tag} variant="outline" className="text-xs font-normal px-1.5 py-0">
                            {tag}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    {/* Empty when everything is fine — ~140 identical green
                        «Verfügbar» chips said nothing. The word marks the
                        exception; its dot is the faint grey «nicht verfügbar»
                        of every availability mark, not amber (VISUAL-03). */}
                    {person.status !== 'available' && (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground/40" />
                        {t('common.unavailable')}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {/* One quiet ⋯ per row; the destructive item lives only in
                        the menu, so the table shows no standing red at rest. */}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm" aria-label={t('common.actions')} title={t('common.actions')}>
                          <MoreHorizontal className="size-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => handleEdit(person)} className="cursor-pointer">
                          <Pencil className="mr-2 size-3.5" />
                          {t('common.edit')}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleDeleteClick(person)}
                          className="cursor-pointer text-destructive focus:text-destructive"
                        >
                          <Trash2 className="mr-2 size-3.5" />
                          {t('common.delete')}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </>
          )}
          </DemoLock>
          </SettingCard>
        </TabsContent>

        <TabsContent value="sort" className="mt-4 space-y-6">
          <CategorySortOrder
            title={t('personnel.sortTitle')}
            description={t('personnel.sortDescription')}
            categories={roleCategories}
            onSave={handleSaveRoleSortOrder}
            readOnly={demoMode}
          />

          {/* The Grad shortforms the board sidebar shows («Wachtmeister» →
              «Wm»). Station data, not i18n: a brigade that writes «Wm.» or
              «Zfü» should not need a translation round. Empty = the built-in
              default, which the placeholder shows. */}
          <SettingCard
            title={t('personnel.abbreviationsTitle')}
            subtitle={t('personnel.abbreviationsHint')}
          >
            <DemoLock active={demoMode}>
              <div className="space-y-1 pt-2">
                {roleCategories.filter((category) => category.name).map((category) => (
                  <div key={category.name} className="flex items-center gap-4 py-1">
                    <span className="w-48 shrink-0 text-sm">{category.name}</span>
                    <Input
                      value={roleAbbreviations[category.name] ?? ''}
                      placeholder={builtinAbbreviation(category.name)}
                      className="h-8 w-28 text-sm"
                      maxLength={12}
                      disabled={storedAbbreviations === null}
                      onChange={(e) =>
                        setRoleAbbreviations((prev) => ({ ...prev, [category.name]: e.target.value }))
                      }
                      onBlur={() => void saveRoleAbbreviations()}
                    />
                  </div>
                ))}
                {abbreviationsFailed && (
                  <p role="alert" className="text-sm text-destructive">{t('common.loadError')}</p>
                )}
                {/* One setting holds all of them: one line under the list. */}
                <SettingSaveLine
                  saving={abbreviationSaver.isSaving(RANK_ABBREVIATIONS_KEY)}
                  savedAt={abbreviationSaver.savedAt[RANK_ABBREVIATIONS_KEY]}
                />
              </div>
            </DemoLock>
          </SettingCard>
        </TabsContent>
      </Tabs>

      {/* Edit / Create Personnel Dialog */}
      <Dialog open={dialog.isOpen} onOpenChange={guard.handleOpenChange}>
        <DialogContent size="md" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>
              {dialog.editing ? t('personnel.dialogEditTitle', { name: dialog.editing.name }) : t('personnel.dialogCreateTitle')}
            </DialogTitle>
          </DialogHeader>
          {/* `DetailField` rows, boxed controls — the grammar of the new-Einsatz modal.
              `fieldState` off the Controller render props carries the validation message,
              so the row needs neither FormItem nor FormMessage. */}
          <Form {...form}>
            <form onSubmit={(e) => void onSubmit(e)} className="space-y-1 py-2" noValidate>
              <FormField
                control={form.control}
                name="name"
                render={({ field, fieldState }) => (
                  <DetailField
                    label={t('common.name')}
                    htmlFor="personnel-name"
                    required
                    error={fieldState.error?.message}
                  >
                    <Input
                      {...field}
                      id="personnel-name"
                      {...fieldMessageProps('personnel-name', fieldState.error ? 'error' : null)}
                      placeholder={t('personnel.namePlaceholder')}
                      autoFocus
                    />
                  </DetailField>
                )}
              />

              {/* Tells two people of the same name apart. A name clash is the
                  server's 409, said here under the field — never a toast. */}
              <FormField
                control={form.control}
                name="kennung"
                render={({ field, fieldState }) => (
                  <DetailField
                    label={t('personnel.kennungLabel')}
                    htmlFor="personnel-kennung"
                    error={fieldState.error?.message}
                    footer={
                      fieldState.error ? undefined : (
                        <p className="text-xs text-muted-foreground">{t('personnel.kennungHelp')}</p>
                      )
                    }
                  >
                    <Input
                      {...field}
                      id="personnel-kennung"
                      {...fieldMessageProps('personnel-kennung', fieldState.error ? 'error' : null)}
                      placeholder={t('personnel.kennungPlaceholder')}
                      maxLength={20}
                      autoComplete="off"
                    />
                  </DetailField>
                )}
              />

              <FormField
                control={form.control}
                name="role"
                render={({ field, fieldState }) => {
                  const showCustomInput =
                    existingRoles.length === 0 ||
                    !existingRoles.includes(field.value) ||
                    field.value === '';
                  return (
                    <DetailField
                      label={t('personnel.roleLabel')}
                      htmlFor="personnel-role"
                      required
                      error={fieldState.error?.message}
                    >
                      {existingRoles.length > 0 ? (
                        <>
                          <Select
                            value={
                              existingRoles.includes(field.value)
                                ? field.value
                                : '__custom__'
                            }
                            onValueChange={(value) => {
                              if (value === '__custom__') {
                                form.setValue('role', '', {
                                  shouldDirty: true,
                                  shouldValidate: true,
                                });
                              } else {
                                form.setValue('role', value, {
                                  shouldDirty: true,
                                  shouldValidate: true,
                                });
                              }
                            }}
                          >
                            <SelectTrigger id="personnel-role" className="w-full">
                              <SelectValue placeholder={t('personnel.rolePlaceholder')} />
                            </SelectTrigger>
                            <SelectContent>
                              {existingRoles.map((role) => (
                                <SelectItem key={role} value={role}>
                                  {role}
                                </SelectItem>
                              ))}
                              <SelectItem value="__custom__">{t('personnel.roleCustomOption')}</SelectItem>
                            </SelectContent>
                          </Select>
                          {showCustomInput && (
                            <Input
                              value={field.value}
                              onChange={(e) =>
                                form.setValue('role', e.target.value, {
                                  shouldDirty: true,
                                  shouldValidate: true,
                                })
                              }
                              onBlur={field.onBlur}
                              placeholder={t('personnel.roleCustomPlaceholder')}
                              className="mt-1.5"
                            />
                          )}
                        </>
                      ) : (
                        <Input
                          {...field}
                          id="personnel-role"
                          {...fieldMessageProps('personnel-role', fieldState.error ? 'error' : null)}
                          placeholder={t('personnel.roleExamplePlaceholder')}
                        />
                      )}
                    </DetailField>
                  );
                }}
              />

              <FormField
                control={form.control}
                name="status"
                render={({ field, fieldState }) => (
                  <DetailField
                    label={t('personnel.availability')}
                    htmlFor="personnel-status"
                    error={fieldState.error?.message}
                  >
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id="personnel-status" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="available">{t('common.available')}</SelectItem>
                        <SelectItem value="unavailable">{t('common.unavailable')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </DetailField>
                )}
              />

              {/* Chips stack, so the label sits at the top of the row rather than centred
                  against three lines of them. */}
              <DetailField label={t('personnel.tags')} htmlFor="personnel-new-tag" alignStart>
                <div className="space-y-1.5">
                  {/* Currently assigned tags */}
                  {tags.length > 0 && (
                    <div className="flex gap-1.5 flex-wrap">
                      {tags.map((tag) => (
                        <Badge
                          key={tag}
                          variant="default"
                          className="text-xs px-2 py-0.5 cursor-pointer gap-1"
                          onClick={() => toggleTag(tag)}
                        >
                          {tag}
                          <X className="h-3 w-3" />
                        </Badge>
                      ))}
                    </div>
                  )}
                  {/* Quick-toggle existing tags not yet assigned */}
                  {existingTags.filter((t) => !tags.includes(t)).length > 0 && (
                    <div className="flex gap-1.5 flex-wrap">
                      {existingTags
                        .filter((t) => !tags.includes(t))
                        .map((tag) => (
                          <Badge
                            key={tag}
                            variant="outline"
                            className="text-xs px-2 py-0.5 cursor-pointer text-muted-foreground"
                            onClick={() => toggleTag(tag)}
                          >
                            + {tag}
                          </Badge>
                        ))}
                    </div>
                  )}
                  {/* Add custom tag */}
                  <div className="flex gap-1.5">
                    <Input
                      id="personnel-new-tag"
                      value={newTag}
                      onChange={(e) => setNewTag(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addCustomTag();
                        }
                      }}
                      placeholder={t('personnel.newTagPlaceholder')}
                      className="h-8 text-sm"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={addCustomTag}
                      disabled={!newTag.trim()}
                      className="h-8 px-3"
                    >
                      {t('personnel.addTag')}
                    </Button>
                  </div>
                </div>
              </DetailField>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={guard.requestClose}
                  disabled={isSaving}
                >
                  {t('common.cancel')}
                </Button>
                <Button type="submit" disabled={submitDisabled}>
                  {isSaving && <ShellLoader className="size-4" />}
                  {dialog.editing ? t('common.save') : t('common.create')}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <DeleteConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        title={t('personnel.deleteTitle')}
        description={t('personnel.deleteDescription', { name: personnelToDelete?.name ?? '' })}
        onConfirm={handleDeleteConfirm}
      />

      <UnsavedChangesDialog {...guard.dialogProps} />

      {/* Divera Sync Dialog */}
      <Dialog open={isSyncDialogOpen} onOpenChange={setIsSyncDialogOpen}>
        <DialogContent size="md" className="modal-h-tall flex flex-col overflow-hidden" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t('personnel.syncDialogTitle')}</DialogTitle>
          </DialogHeader>

          {isSyncLoading && (
            <div className="flex items-center justify-center py-12">
              <LoadingStatus size="surface" className="text-sm">{t('personnel.syncLoading')}</LoadingStatus>
            </div>
          )}

          {syncError && (
            <div className="rounded-md bg-destructive/10 p-4 text-destructive text-sm">
              {syncError}
            </div>
          )}

          {syncPreview && !isSyncLoading && (
            <div className="flex flex-col gap-3 min-h-0">
              <div className="overflow-y-auto min-h-0 flex-1 pr-2">
                <div className="space-y-2">
                  <SyncSection
                    title={t('personnel.syncSectionNew')}
                    items={syncPreview.new}
                    badgeVariant="default"
                    defaultOpen={syncPreview.new.length > 0}
                  />
                  <SyncSection
                    title={t('personnel.syncSectionRenamed')}
                    items={syncPreview.renamed}
                    badgeVariant="default"
                    defaultOpen
                  />
                  <SyncSection
                    title={t('personnel.syncSectionUnchanged')}
                    items={syncPreview.unchanged}
                    badgeVariant="outline"
                    defaultOpen={false}
                  />
                  <SyncSection
                    title={t('personnel.syncSectionNotInDivera')}
                    items={syncPreview.not_in_divera}
                    badgeVariant="destructive"
                    defaultOpen={syncPreview.not_in_divera.length > 0}
                  />
                </div>
              </div>

              <div className="flex-shrink-0 space-y-3 border-t pt-3">
                {isAdmin && syncPreview.not_in_divera.length > 0 && (
                  // The whole row is the label: the tap target on a phone (globals.css, 44px).
                  <label htmlFor="remove-stale" className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm">
                    <Checkbox
                      id="remove-stale"
                      checked={removeStale}
                      onCheckedChange={(checked) => setRemoveStale(checked === true)}
                    />
                    {t('personnel.removeStaleLabel', { count: syncPreview.not_in_divera.length })}
                  </label>
                )}

                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setIsSyncDialogOpen(false)} disabled={isSyncExecuting}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    onClick={() => void handleExecuteSync()}
                    disabled={
                      isSyncExecuting ||
                      (syncPreview.new.length === 0 && syncPreview.renamed.length === 0 && !removeStale)
                    }
                  >
                    {isSyncExecuting && <ShellLoader className="size-4" />}
                    {t('personnel.syncExecuteButton')}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** One group of the sync preview. A row is the name in Divera; a person whose name changes shows
 *  the name of today before it («alt → neu»): the sync gives the person the name of Divera. */
function SyncSection({
  title,
  items,
  badgeVariant,
  defaultOpen,
}: {
  title: string;
  items: ApiDiveraSyncPreviewItem[];
  badgeVariant: 'default' | 'secondary' | 'outline' | 'destructive';
  defaultOpen: boolean;
}) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  if (items.length === 0) return null;

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <CollapsibleTrigger className="flex items-center gap-2 w-full p-2 rounded-md hover:bg-muted/50 text-sm font-medium">
        {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        {title}
        <Badge variant={badgeVariant} className="ml-auto">{items.length}</Badge>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="pl-6 py-1 space-y-0.5">
          {items.map((item, idx) => (
            <div key={`${item.member.divera_id}-${idx}`} className="text-sm py-0.5">
              {item.existing_name && <span className="text-muted-foreground">{item.existing_name} → </span>}
              {item.member.name}
            </div>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
