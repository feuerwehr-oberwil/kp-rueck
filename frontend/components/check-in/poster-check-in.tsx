'use client'

/**
 * The page behind the fixed check-in poster (`/check-in?poster=…`). Its link never ends, so it
 * shows no roster: a person types their own name, and this phone remembers it for the next time.
 * Nothing open, a name the list cannot settle and two open Ereignisse each get their own sentence
 * (`backend/app/services/checkin_poster.py`).
 */

import { useState } from 'react'
import { CalendarOff, CircleCheck } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useQuery } from '@tanstack/react-query'

import { LinkInvalidCard, LinkPageHeader, LinkUnreachableCard } from '@/components/link-page/link-page'
import { Button } from '@/components/ui/button'
import { FormMessage, fieldMessageProps, formMessageId } from '@/components/ui/form-message'
import { Input } from '@/components/ui/input'
import { LoadingStatus, ShellLoader } from '@/components/ui/shell-loader'
import { apiClient, type ApiCheckInPosterDone, type ApiCheckInPosterState } from '@/lib/api-client'
import { ApiError, isRefused } from '@/lib/api/types'
import { queryKeys } from '@/lib/query/keys'
import { readJson, writeJson } from '@/lib/utils/safe-storage'

const NAME_KEY = 'kp-check-in-name'
const NAME_ID = 'poster-name'
/** While nothing is open: a phone that waits at the poster goes on by itself. */
const WAIT_MS = 20_000

const isString = (value: unknown): value is string => typeof value === 'string'
const rememberedName = () => readJson(NAME_KEY, isString, '')

export function PosterCheckIn({ token }: { token: string }) {
  const t = useTranslations('intake.poster')
  const [done, setDone] = useState<ApiCheckInPosterDone | null>(null)
  const state = useQuery({
    queryKey: queryKeys.checkInPosterState(token),
    queryFn: () => apiClient.getCheckInPosterState(token),
    refetchInterval: ({ state: { data, error } }) => (isRefused(error) || data?.open ? false : WAIT_MS),
    retry: false,
  })

  return (
    <div className="min-h-dvh bg-background pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)]">
      <LinkPageHeader title={t('title')} />
      <main className="mx-auto max-w-md px-4 pt-6">
        {done ? (
          <Done done={done} onNext={() => setDone(null)} />
        ) : isRefused(state.error) ? (
          <LinkInvalidCard description={t('replaced')} />
        ) : state.data?.open ? (
          <NameForm token={token} choices={state.data.choices} onDone={setDone} onStale={() => void state.refetch()} />
        ) : state.data ? (
          <div role="status" className="rounded-lg border border-border bg-card p-6 text-center">
            <CalendarOff className="mx-auto mb-3 size-10 text-muted-foreground" aria-hidden />
            <h2 className="text-lg font-semibold">{t('noneOpen')}</h2>
            <p className="mt-2 text-sm text-muted-foreground">{t('noneOpenHint')}</p>
          </div>
        ) : state.isError ? (
          <LinkUnreachableCard onRetry={() => void state.refetch()} />
        ) : (
          <div className="flex justify-center py-8"><LoadingStatus>{t('loading')}</LoadingStatus></div>
        )}
      </main>
    </div>
  )
}

function NameForm({ token, choices, onDone, onStale }: {
  token: string
  choices: ApiCheckInPosterState['choices']
  onDone: (done: ApiCheckInPosterDone) => void
  /** The open Ereignisse are others than this page knows. */
  onStale: () => void
}) {
  const t = useTranslations('intake.poster')
  const [name, setName] = useState(rememberedName)
  const [eventId, setEventId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const chosen = choices.find((choice) => choice.id === eventId)
  const mustChoose = choices.length > 0 && !chosen

  const checkIn = async () => {
    if (!name.trim() || mustChoose || sending) return
    setSending(true)
    setError(null)
    try {
      const done = await apiClient.checkInByPoster(token, { name: name.trim(), event_id: chosen?.id ?? null })
      writeJson(NAME_KEY, done.name)
      onDone(done)
    } catch (failure) {
      if (failure instanceof ApiError && [401, 409, 422, 429].includes(failure.status)) {
        setError(failure.status === 422 ? t('askKp') : failure.message)
        if (failure.code !== 'checkin_poster_ask_kp') onStale()
      } else {
        setError(t('failed'))
      }
      setSending(false)
    }
  }

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault()
        void checkIn()
      }}
    >
      {choices.length > 0 && (
        <fieldset>
          <legend className="mb-2 font-semibold">{t('choose')}</legend>
          <div className="space-y-2">
            {choices.map((choice) => (
              <label
                key={choice.id}
                className="flex min-h-14 items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 has-checked:sel-choice"
              >
                <input
                  type="radio"
                  name="event"
                  className="size-5 shrink-0 accent-current"
                  checked={choice.id === eventId}
                  onChange={() => setEventId(choice.id)}
                />
                <span className="min-w-0 break-words">{choice.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="space-y-2">
        <label htmlFor={NAME_ID} className="block font-semibold">{t('name')}</label>
        <Input
          id={NAME_ID}
          value={name}
          maxLength={100}
          autoComplete="name"
          autoCapitalize="words"
          className="h-12 text-lg"
          onChange={(event) => {
            setName(event.target.value)
            setError(null)
          }}
          {...fieldMessageProps(NAME_ID, error ? 'error' : null)}
        />
        <FormMessage id={formMessageId(NAME_ID)}>{error}</FormMessage>
        <p className="text-sm text-muted-foreground">{t('nameHint')}</p>
      </div>
      <Button type="submit" size="lg" className="h-14 w-full text-lg" disabled={!name.trim() || mustChoose || sending}>
        {sending && <ShellLoader className="size-5" />}
        {t('checkIn')}
      </Button>
    </form>
  )
}

function Done({ done, onNext }: { done: ApiCheckInPosterDone; onNext: () => void }) {
  const t = useTranslations('intake.poster')
  return (
    <div className="space-y-4">
      <div role="status" className="rounded-lg border border-border bg-card p-6 text-center">
        <CircleCheck className="mx-auto mb-3 size-12 text-success" aria-hidden />
        <h2 className="break-words text-xl font-semibold">{done.name}</h2>
        <p className="mt-1">{done.already ? t('already') : t('done')}</p>
        <p className="mt-3 break-words text-sm text-muted-foreground">{done.event_name}</p>
      </div>
      <Button variant="outline" size="lg" className="w-full" onClick={onNext}>{t('next')}</Button>
    </div>
  )
}
