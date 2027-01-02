"use client"

import { useEffect } from "react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"

import { AppellView } from "@/components/attendance/appell-view"
import { ConnectionNotice } from "@/components/connection-notice"
import { PhoneEventHead } from "@/components/mobile/phone-event-pill"
import { MobileBottomNavigation } from "@/components/mobile-bottom-navigation"
import { PageNavigation } from "@/components/page-navigation"
import { ProtectedRoute } from "@/components/protected-route"
import { LoadingStatus } from "@/components/ui/shell-loader"
import { SURFACE_ICONS } from "@/components/ui/surface-icons"
import { useAuth } from "@/lib/contexts/auth-context"
import { useEvent } from "@/lib/contexts/event-context"

/**
 * The Appell (`/appell`): the roll-call of the selected Ereignis as a page of its own, on the
 * desk and on the phone. Every «Appell» button of the board opens it. Editors only – a viewer
 * never ticks anybody (`lib/role-home.ts`).
 */
export default function AppellPage() {
  const t = useTranslations("kanban.attendance")
  const { selectedEvent, isEventLoaded } = useEvent()
  const { isAuthenticated, user } = useAuth()
  const router = useRouter()

  // No Ereignis selected: pick one on /events first. An ended session goes to the login instead.
  useEffect(() => {
    if (isAuthenticated && isEventLoaded && !selectedEvent) router.push("/events")
  }, [isAuthenticated, isEventLoaded, selectedEvent, router])

  return (
    <ProtectedRoute>
      {/* Inside the guard: a visitor without a session goes to the login, not to this wait. */}
      {!selectedEvent || !user ? (
        <div className="flex h-full items-center justify-center bg-background text-foreground">
          <LoadingStatus size="surface" className="text-sm">{t("loading")}</LoadingStatus>
        </div>
      ) : (
      <div className="flex h-full flex-col bg-background text-foreground">
        <PhoneEventHead className="bg-header" />
        <header data-page-head="md" className="flex items-center justify-between gap-2 border-b border-border/50 bg-header px-4 sm:px-6 md:demo:pl-16 py-1 min-h-12 md:py-2 md:min-h-14">
          <h1 className="flex min-w-0 items-center gap-2 truncate text-xl font-bold tracking-tight sm:text-2xl">
            <SURFACE_ICONS.appell className="size-5 shrink-0 max-md:hidden" aria-hidden />
            {t("pageTitle")}
          </h1>
          <ConnectionNotice className="max-md:hidden" />
          <PageNavigation currentPage="appell" hasSelectedEvent />
        </header>
        {/* One roll-call per Ereignis and per signed-in user: a list, a question, an open sheet
            or a step to take back of the last one never stands under the next one's name. */}
        <AppellView
          key={`${user.id}:${selectedEvent.id}`}
          eventId={selectedEvent.id}
          eventStart={selectedEvent.created_at.toISOString()}
          eventEnd={selectedEvent.archived_at?.toISOString() ?? null}
        />
        <MobileBottomNavigation currentPage="appell" />
      </div>
      )}
    </ProtectedRoute>
  )
}
