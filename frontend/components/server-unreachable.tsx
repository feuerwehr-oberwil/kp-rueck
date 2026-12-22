'use client';

import { useTranslations } from 'next-intl';

/** The caller asks again this often while the screen is up; nobody has to press «Erneut versuchen». */
export const SERVER_RETRY_MS = 5_000;

/** The server did not say who is signed in: shown instead of the page (`ProtectedRoute`) and of the
 *  login form, which cannot work either. */
export function ServerUnreachable() {
  const t = useTranslations('login.protectedRoute');
  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="text-center max-w-md mx-auto p-6">
        <div className="mb-4">
          <svg
            className="mx-auto h-12 w-12 text-destructive"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
        </div>
        <h2 className="text-xl font-bold mb-2">{t('serverUnreachableTitle')}</h2>
        <p className="text-muted-foreground mb-4">
          {t('serverUnreachableDescription')}
        </p>
        <button
          onClick={() => window.location.reload()}
          className="px-4 py-2 bg-action text-action-foreground rounded-md hover:bg-action/90"
        >
          {t('retry')}
        </button>
      </div>
    </div>
  );
}
