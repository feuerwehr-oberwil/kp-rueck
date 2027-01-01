'use client'

/**
 * «Stations-PCs» (admin only): the devices whose login lasts 90 days, and the way to mark this
 * one. The mark is for one device and one account; the account signs in afterwards
 * (`backend/app/auth/station_devices.py`).
 */

import { useState } from 'react'
import { Monitor } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { SettingCard } from '@/components/settings/setting-row'
import { DetailField } from '@/components/kanban/detail-field'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { focusFirstBlockingField, useRequiredField } from '@/components/ui/form-message'
import { Input } from '@/components/ui/input'
import { RetryNotice } from '@/components/ui/retry-notice'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { LoadingStatus, ShellLoader } from '@/components/ui/shell-loader'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { apiClient, type ApiStationDevice, type ApiUser } from '@/lib/api-client'
import { useAuth } from '@/lib/contexts/auth-context'
import { useIntlLocale } from '@/lib/date-locale'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'

/** `users`: the accounts the section above already shows. */
export function StationDevicesCard({ users }: { users: ApiUser[] }) {
  const t = useTranslations('settings.stationDevices')
  const tLoading = useTranslations('common.loadingWhat')
  const intlLocale = useIntlLocale()
  const key = queryKeys.stationDevices.for(useReader())
  const queryClient = useQueryClient()
  const devices = useQuery({ queryKey: key, queryFn: () => apiClient.getStationDevices() })
  const reload = () => queryClient.invalidateQueries({ queryKey: key })
  const [marking, setMarking] = useState(false)
  const [marked, setMarked] = useState<ApiStationDevice | null>(null)
  const [ending, setEnding] = useState<ApiStationDevice | null>(null)
  const [endFailed, setEndFailed] = useState(false)

  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(intlLocale, { day: '2-digit', month: '2-digit', year: 'numeric' })

  const end = async (device: ApiStationDevice) => {
    setEndFailed(false)
    try {
      await apiClient.endStationDevice(device.id)
      if (marked?.id === device.id) setMarked(null)
    } catch {
      setEndFailed(true)
    }
    await reload()
  }

  return (
    <SettingCard
      title={t('title')}
      subtitle={t('description')}
      action={
        <Button variant="outline" onClick={() => setMarking(true)}>
          <Monitor className="size-4" />
          {t('markThis')}
        </Button>
      }
    >
      {marked && <NextStep device={marked} />}
      {endFailed && <RetryNotice title={t('endFailed')} className="mb-3" />}
      {devices.isError && !devices.data ? (
        <RetryNotice title={t('loadFailed')} onRetry={devices.refetch} />
      ) : !devices.data ? (
        <LoadingStatus size="inline" className="text-sm">{tLoading('stationDevices')}</LoadingStatus>
      ) : devices.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('device')}</TableHead>
              <TableHead>{t('account')}</TableHead>
              <TableHead>{t('signedInUntil')}</TableHead>
              <TableHead>{t('lastUsed')}</TableHead>
              <TableHead className="text-right"><span className="sr-only">{t('end')}</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {devices.data.map((device) => (
              <TableRow key={device.id}>
                <TableCell className="font-medium">
                  <span className="flex flex-wrap items-center gap-2">
                    {device.label}
                    {device.is_this_device && <Badge variant="secondary">{t('thisDevice')}</Badge>}
                  </span>
                  <span className="block text-xs font-normal text-muted-foreground">
                    {t('markedBy', { name: device.marked_by, date: day(device.created_at) })}
                  </span>
                </TableCell>
                <TableCell>{device.user_name}</TableCell>
                <TableCell className="tabular-nums">
                  {device.signed_in_until ? day(device.signed_in_until) : (
                    <span className="text-muted-foreground">{t('notSignedIn')}</span>
                  )}
                </TableCell>
                <TableCell className="tabular-nums">{device.last_used_at ? day(device.last_used_at) : '–'}</TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="destructive"
                    size="sm"
                    aria-label={t('endAria', { device: device.label })}
                    onClick={() => setEnding(device)}
                  >
                    {t('end')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {marking && (
        <MarkDialog
          users={users}
          onClose={() => setMarking(false)}
          onMarked={(device) => {
            setMarking(false)
            setMarked(device)
            void reload()
          }}
        />
      )}
      <ConfirmDialog
        open={!!ending}
        onOpenChange={(open) => !open && setEnding(null)}
        variant="destructive"
        title={t('endTitle', { device: ending?.label ?? '' })}
        description={t('endDescription')}
        cancelText={t('cancel')}
        confirmText={t('end')}
        onConfirm={async () => {
          if (ending) await end(ending)
        }}
      />
    </SettingCard>
  )
}

/** The mark alone signs nobody in: the account it is for has to, once, on this device. */
function NextStep({ device }: { device: ApiStationDevice }) {
  const t = useTranslations('settings.stationDevices')
  const { logout } = useAuth()
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted p-3">
      <p className="min-w-0 flex-1 basis-64 break-words text-sm">{t('nextStep', { name: device.user_name })}</p>
      <Button onClick={() => void logout()}>{t('signOut')}</Button>
    </div>
  )
}

function MarkDialog({ users, onClose, onMarked }: {
  users: ApiUser[]
  onClose: () => void
  onMarked: (device: ApiStationDevice) => void
}) {
  const t = useTranslations('settings.stationDevices')
  const [label, setLabel] = useState('')
  const [userId, setUserId] = useState('')
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const labelField = useRequiredField('station_label', label, t('labelRequired'))
  const accountField = useRequiredField('station_account', userId, t('accountRequired'))
  const accounts = users.filter((user) => user.is_active && user.role !== 'pending')
  // Said at the choice, before anything is sent; the server refuses it too.
  const isAdmin = accounts.find((user) => user.id === userId)?.role === 'admin'
  const accountError = accountField.error ?? (isAdmin ? t('adminRefused') : refused)

  const mark = async () => {
    const named = labelField.check()
    const chosen = accountField.check()
    if (!named || !chosen || isAdmin) {
      focusFirstBlockingField([!named && 'station_label', (!chosen || isAdmin) && 'station_account'])
      return
    }
    setBusy(true)
    try {
      onMarked(await apiClient.markStationDevice({ label: label.trim(), user_id: userId }))
    } catch (error) {
      setRefused(error instanceof Error ? error.message : t('markFailed'))
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('markThis')}</DialogTitle>
          <DialogDescription>{t('markDescription')}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void mark()
          }}
        >
          <div className="space-y-1 py-2">
            <DetailField label={t('label')} htmlFor="station_label" required error={labelField.error}>
              <Input
                {...labelField.controlProps}
                autoComplete="off"
                maxLength={60}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={t('labelPlaceholder')}
              />
            </DetailField>
            <DetailField label={t('account')} htmlFor="station_account" required error={accountError}>
              <Select
                value={userId}
                onValueChange={(value) => {
                  setUserId(value)
                  setRefused(null)
                }}
              >
                <SelectTrigger {...accountField.controlProps} aria-invalid={accountError ? true : undefined} className="w-full">
                  <SelectValue placeholder={t('accountPlaceholder')} />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((user) => (
                    <SelectItem key={user.id} value={user.id}>{user.display_name || user.username}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </DetailField>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" disabled={busy}>
              {busy && <ShellLoader className="size-4" />}
              {t('mark')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
