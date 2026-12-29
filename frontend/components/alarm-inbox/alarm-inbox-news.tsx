'use client'

import { useEffect } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { useAuth } from '@/lib/contexts/auth-context'
import { toastLifetime } from '@/lib/toast-lifetime'
import { wsClient } from '@/lib/websocket-client'
import { useAlarmInboxOpen } from './alarm-inbox-store'

/**
 * While the Alarmeingang is open a new alarm is also said and sounded. Mounted by the root layout,
 * not by the sheet: that one is a lazy chunk, and an alarm that comes in while it still loads
 * would be neither.
 */
export function AlarmInboxNews() {
  const t = useTranslations('divera.pool')
  const { isAuthenticated, isViewer } = useAuth()
  const listens = useAlarmInboxOpen() && isAuthenticated && !isViewer

  useEffect(() => {
    if (!listens) return
    return wsClient.on('divera_emergency_received', (data) => {
      const { emergency } = data
      // Neutral, not a success: an incoming alarm is news, not something that went well.
      toast(
        emergency.is_training
          ? t('newAlarmTraining')
          : emergency.source && emergency.source !== 'divera'
            ? t('newAlarmGeneric')
            : t('newEmergency'),
        {
          description: data.auto_attached ? t('autoAttached', { title: emergency.title }) : emergency.title,
          ...toastLifetime(10000),
        },
      )
      playAlertSound()
    })
  }, [listens, t])

  return null
}

/** A short 800 Hz beep for a new alarm. */
function playAlertSound() {
  const AudioContextCtor =
    window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextCtor) return
  const audioContext = new AudioContextCtor()
  const oscillator = audioContext.createOscillator()
  const gainNode = audioContext.createGain()
  oscillator.connect(gainNode)
  gainNode.connect(audioContext.destination)
  oscillator.frequency.value = 800
  oscillator.type = 'sine'
  gainNode.gain.setValueAtTime(0.3, audioContext.currentTime)
  gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.5)
  oscillator.start(audioContext.currentTime)
  oscillator.stop(audioContext.currentTime + 0.5)
}
