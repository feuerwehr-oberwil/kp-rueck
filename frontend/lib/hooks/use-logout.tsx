'use client';

import { useCallback, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/lib/contexts/auth-context';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { subscribeFieldSave, unconfirmedFieldTextCount } from '@/lib/field-save';

/**
 * «Abmelden» — one behaviour for every entry point (user menu, Mehr sheet, /display).
 *
 * It asks once, like /feld's «Nicht ich» and like KP Front: on the shared KP screen a stray
 * click on the last menu item ended the session for everybody using it, and the three places
 * did three different things afterwards (push to /login, wait for the guard, stay put). Now
 * every one asks the same question and lands on /login.
 *
 * A text the server has not confirmed is only in this window and goes with the sign-out: the
 * question says so. It always starts on «Abbrechen», like KP Front: Enter signs nobody out.
 */
export function useLogout() {
  const { logout } = useAuth();
  const router = useRouter();
  const t = useTranslations('nav.account');
  const [open, setOpen] = useState(false);

  const lostTexts = useSyncExternalStore(subscribeFieldSave, unconfirmedFieldTextCount, () => 0);

  const requestLogout = useCallback(() => setOpen(true), []);

  const logoutDialog = (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      title={t('logoutTitle')}
      description={t('logoutDescription')}
      confirmText={t('logout')}
      cancelText={t('cancel')}
      initialFocus="cancel"
      onConfirm={async () => {
        await logout();
        setOpen(false);
        router.push('/login');
      }}
    >
      {lostTexts > 0 && <p className="text-sm font-medium text-destructive">{t('logoutUnsaved', { count: lostTexts })}</p>}
    </ConfirmDialog>
  );

  return { requestLogout, logoutDialog };
}
