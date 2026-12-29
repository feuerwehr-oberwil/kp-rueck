'use client';

import { useState } from 'react';
import { Hourglass } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { ShellLoader } from '@/components/ui/shell-loader';
import { useBootGateAlone } from '@/lib/boot-cover';
import { useAuth } from '@/lib/contexts/auth-context';

/**
 * Signed in with Microsoft, but no administrator allowed the account yet (role `pending`): the
 * server answers such a login nothing but who it is. Shown by `ProtectedRoute` instead of every
 * page. Says whom to ask and where that person allows it, and that a phone in the field gets in
 * with the Feld-Code all the same.
 */
export function AccountPending() {
  const t = useTranslations('login.pending');
  useBootGateAlone('account-pending');
  const { user, recheckSession, logout } = useAuth();
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    await recheckSession();
    setChecking(false);
  };
  return (
    <main className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm rounded-lg border border-border bg-card p-6 text-center">
        <Hourglass className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden />
        <h1 className="text-lg font-semibold">{t('title')}</h1>
        <p className="mt-2 break-words text-sm text-muted-foreground">
          {t('signedInAs', { name: user?.display_name || user?.username || '' })}
        </p>
        <p className="mt-4 text-sm">{t('whatToDo')}</p>
        <p className="mt-2 text-sm text-muted-foreground">{t('field')}</p>
        <Button size="lg" className="mt-6 w-full" disabled={checking} onClick={() => void check()}>
          {checking && <ShellLoader className="size-4" />}
          {t('checkAgain')}
        </Button>
        <Button size="lg" variant="outline" className="mt-2 w-full" onClick={() => void logout()}>
          {t('logout')}
        </Button>
      </div>
    </main>
  );
}
