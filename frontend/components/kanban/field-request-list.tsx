'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ClipboardList } from 'lucide-react'

import { DetailGroupHeading } from '@/components/kanban/detail-field'
import { FieldRequestItem, type FieldRequestAssign } from '@/components/kanban/field-requests'
import { RetryNotice } from '@/components/ui/retry-notice'
import { LoadingStatus } from '@/components/ui/shell-loader'
import { apiClient, type ApiFieldRequest } from '@/lib/api-client'
import type { Operation } from '@/lib/contexts/operations-context'
import { isOpenRequest } from '@/lib/field-requests'
import { useFieldRequestActions } from '@/lib/hooks/use-field-requests'

/**
 * The detail's list: every request of this Schadenplatz in any state, oldest
 * first, with who handled what and when. Loads the full list (the card carries
 * only the open ones) and reloads whenever the open set on the board changes.
 */
export function FieldRequestList({
  operation,
  canEdit,
  onAssign,
}: {
  operation: Operation
  canEdit: boolean
  onAssign?: FieldRequestAssign
}) {
  const t = useTranslations('feld.requests')
  const tCommon = useTranslations('common')
  const [rows, setRows] = useState<ApiFieldRequest[] | null>(null)
  const [failed, setFailed] = useState(false)

  // A signature of the open set: a new request, a state change from another
  // board or the sidebar, a corrected Abholung time all change it, and the list follows.
  const openKey = useMemo(
    () =>
      (operation.fieldRequests ?? [])
        .map(request => `${request.id}:${request.status}:${request.seen_at ?? ''}:${request.created_at}`)
        .join('|'),
    [operation.fieldRequests],
  )

  const load = useCallback(async () => {
    try {
      const next = await apiClient.getFieldRequests(operation.id)
      setRows(next)
      setFailed(false)
    } catch (error) {
      console.error('Failed to load field requests:', error)
      setFailed(true)
    }
  }, [operation.id])

  useEffect(() => {
    void load()
  }, [load, openKey])

  const { setStatus, markSeen, canMarkSeen, busyId } = useFieldRequestActions(load)
  const list = rows ?? operation.fieldRequests ?? []

  return (
    <div className="space-y-2">
      <DetailGroupHeading
        icon={<ClipboardList className="h-3.5 w-3.5 shrink-0" />}
        action={
          list.some(isOpenRequest) ? (
            <span className="text-xs tabular-nums text-muted-foreground">{list.filter(isOpenRequest).length}</span>
          ) : null
        }
      >
        {t('detailTitle')}
      </DetailGroupHeading>

      {rows === null && !failed && list.length === 0 && (
        <LoadingStatus className="text-xs">{tCommon('loading')}</LoadingStatus>
      )}
      {failed && (
        <RetryNotice title={t('loadFailed')} onRetry={load} />
      )}
      {rows !== null && list.length === 0 && (
        <p className="text-xs italic text-muted-foreground">{t('detailEmpty')}</p>
      )}

      {list.length > 0 && (
        <ul className="space-y-1.5">
          {list.map(request => (
            <FieldRequestItem
              key={request.id}
              request={request}
              canEdit={canEdit}
              onAssign={onAssign}
              busy={busyId === request.id}
              onSetStatus={(r, status) => void setStatus(r, status)}
              onMarkSeen={canMarkSeen ? r => void markSeen(r) : undefined}
            />
          ))}
        </ul>
      )}
    </div>
  )
}
