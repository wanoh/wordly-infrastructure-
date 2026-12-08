/**
 * Device QA event log (`/dev/qa`, not in production builds). Kept in localStorage so it
 * survives reloads, backgrounding and kill + reopen: that is what M3-8 needs to see.
 * Holds event names and auth statuses only: never addresses, handles, tokens or answers,
 * because the report is pasted into QA.md in a public repo.
 */
export const QA_LOG_KEY = 'wordplay.qa.log';
export const QA_LOG_MAX = 80;

export interface QaEvent {
  /** ISO time. */
  at: string;
  event: string;
  /** Auth status when the event happened. */
  auth: string;
}

const isEvent = (v: unknown): v is QaEvent =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as QaEvent).at === 'string' &&
  typeof (v as QaEvent).event === 'string' &&
  typeof (v as QaEvent).auth === 'string';

/** A missing or damaged log is an empty one. */
export function parseLog(raw: string | null): QaEvent[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isEvent).slice(-QA_LOG_MAX) : [];
  } catch {
    return [];
  }
}

export function appendEvent(log: readonly QaEvent[], event: QaEvent): QaEvent[] {
  return [...log, event].slice(-QA_LOG_MAX);
}

export interface QaFacts {
  deployEnv: string;
  expectedChainId: string;
  apiSameOrigin: boolean;
  isMiniPay: boolean;
  userAgent: string;
  auth: string;
  chainId: number | null;
  newPlayer: boolean | null;
  csrfCookie: boolean;
  session: string;
}

/** Plain text to paste into QA.md. */
export function qaReport(facts: QaFacts, log: readonly QaEvent[], now: Date): string {
  const lines = [
    `Wordplay QA report ${now.toISOString()}`,
    `build: ${facts.deployEnv}, chain ${facts.expectedChainId}, API same origin: ${facts.apiSameOrigin ? 'yes' : 'no'}`,
    `device: ${facts.userAgent}`,
    `MiniPay: ${facts.isMiniPay ? 'yes' : 'no'}`,
    `auth: ${facts.auth}${facts.chainId === null ? '' : ` (chain ${String(facts.chainId)})`}${facts.newPlayer === null ? '' : facts.newPlayer ? ', new player' : ', returning player'}`,
    `csrf cookie readable: ${facts.csrfCookie ? 'yes' : 'no'}`,
    `server session: ${facts.session}`,
    'events:',
    ...log.map((e) => `  ${e.at} ${e.event} [${e.auth}]`),
  ];
  return lines.join('\n');
}
