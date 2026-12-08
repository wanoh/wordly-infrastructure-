'use client';

import { ApiError } from '@wordplay/api-client';
import { Button } from '@wordplay/ui';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { authActions } from '../auth/loader';
import { authStore, useAuthState } from '../auth/store';
import { appendEvent, parseLog, QA_LOG_KEY, qaReport, type QaEvent } from './qa-log';

function readLog(): QaEvent[] {
  try {
    return parseLog(localStorage.getItem(QA_LOG_KEY));
  } catch {
    return [];
  }
}

/** Appends to the stored log; storage failures are themselves a QA finding, so ignored. */
function record(event: string): QaEvent[] {
  const next = appendEvent(readLog(), {
    at: new Date().toISOString(),
    event,
    auth: authStore.get().status,
  });
  try {
    localStorage.setItem(QA_LOG_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable.
  }
  return next;
}

function navigationType(): string {
  const [nav] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  return nav?.type ?? 'unknown';
}

const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/**
 * `/dev/qa` (M3-8): what the device and the app see, for MiniPay webviews without devtools.
 * Records page loads, backgrounding, network and auth changes so kill + reopen and
 * background/restore results can be read afterwards. Not built in production.
 */
export function QaScreen() {
  const auth = useAuthState();
  const [log, setLog] = useState<QaEvent[]>([]);
  const [session, setSession] = useState('not checked');
  const [online, setOnline] = useState(true);
  const [copied, setCopied] = useState(false);
  const [env, setEnv] = useState({ isMiniPay: false, ua: '', csrf: false, sameOrigin: false });

  const checkSession = useCallback(async () => {
    setSession('checking…');
    try {
      const s = await api().getAuthSession();
      setSession(`${s.channel}, expires ${s.expiresAt}`);
    } catch (err) {
      setSession(err instanceof ApiError ? `${String(err.status)} ${err.code}` : 'unreachable');
    }
  }, []);

  useEffect(() => {
    const eth = (window as { ethereum?: { isMiniPay?: boolean } }).ethereum;
    setEnv({
      sameOrigin: (process.env.NEXT_PUBLIC_API_ORIGIN ?? '') === window.location.origin,
      isMiniPay: eth?.isMiniPay === true,
      ua: navigator.userAgent,
      csrf: document.cookie.split('; ').some((c) => c.startsWith('wp_csrf=')),
    });
    setOnline(navigator.onLine);
    setLog(record(`page ${navigationType()}`));
    const onVisibility = () => {
      setLog(record(`visibility ${document.visibilityState}`));
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) setLog(record('restored from back-forward cache'));
    };
    const onOnline = () => {
      setOnline(true);
      setLog(record('online'));
    };
    const onOffline = () => {
      setOnline(false);
      setLog(record('offline'));
    };
    let last = authStore.get().status;
    const unsubscribe = authStore.subscribe(() => {
      const next = authStore.get().status;
      if (next !== last) {
        last = next;
        setLog(record(`auth → ${next}`));
      }
    });
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Once signed in, ask the server whether the session cookie works.
  const authenticated = auth.status === 'authenticated';
  useEffect(() => {
    if (authenticated) {
      void checkSession();
      setEnv((e) => ({
        ...e,
        csrf: document.cookie.split('; ').some((c) => c.startsWith('wp_csrf=')),
      }));
    }
  }, [authenticated, checkSession]);

  const apiOrigin = process.env.NEXT_PUBLIC_API_ORIGIN ?? '';
  const facts = {
    deployEnv: process.env.NEXT_PUBLIC_DEPLOY_ENV ?? 'local',
    expectedChainId: process.env.NEXT_PUBLIC_CHAIN_ID ?? '',
    apiSameOrigin: env.sameOrigin,
    isMiniPay: env.isMiniPay,
    userAgent: env.ua,
    auth: auth.status,
    chainId: 'chainId' in auth ? auth.chainId : null,
    newPlayer: auth.status === 'authenticated' ? auth.isNewPlayer : null,
    csrfCookie: env.csrf,
    session,
  };

  const rows: [string, string][] = [
    ['Build', `${facts.deployEnv}, chain ${facts.expectedChainId}`],
    ['API', `${apiOrigin}${facts.apiSameOrigin ? ' (same origin)' : ''}`],
    ['MiniPay', facts.isMiniPay ? 'yes' : 'no'],
    ['Online', online ? 'yes' : 'no'],
    ['Auth', auth.status],
    ['Wallet', 'address' in auth ? `${short(auth.address)} on ${String(auth.chainId)}` : '–'],
    ['Player', auth.status === 'authenticated' ? (auth.isNewPlayer ? 'new' : 'returning') : '–'],
    ['CSRF cookie', env.csrf ? 'readable' : 'not visible'],
    ['Server session', session],
  ];

  return (
    <div className="flex flex-col gap-4 pb-6" data-testid="qa">
      <h1 className="text-2xl font-bold">Device QA</h1>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-card bg-surface p-4 text-sm shadow-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="font-medium">{k}</dt>
            <dd className="break-all" data-testid={`qa-${k.toLowerCase().replace(/\s+/gu, '-')}`}>
              {v}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs break-all text-ink-muted">{env.ua}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            void checkSession();
          }}
        >
          Check session
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            authActions.retry();
          }}
        >
          Retry sign-in
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            window.location.reload();
          }}
        >
          Reload
        </Button>
      </div>
      <section aria-labelledby="qa-log" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h2 id="qa-log" className="text-lg font-bold">
            Events ({log.length})
          </h2>
          <div className="flex gap-2">
            <Button
              data-testid="qa-copy"
              onClick={() => {
                const text = qaReport(facts, log, new Date());
                void navigator.clipboard
                  .writeText(text)
                  .then(() => {
                    setCopied(true);
                  })
                  .catch(() => {
                    setCopied(false);
                  });
              }}
            >
              {copied ? 'Copied' : 'Copy report'}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                localStorage.removeItem(QA_LOG_KEY);
                setLog([]);
              }}
            >
              Clear
            </Button>
          </div>
        </div>
        <ol className="flex flex-col gap-1 font-mono text-xs" data-testid="qa-events">
          {[...log].reverse().map((e, i) => (
            <li key={`${e.at}-${String(i)}`}>
              {e.at.slice(11, 19)} {e.event} <span className="text-ink-muted">[{e.auth}]</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
