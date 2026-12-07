import { createApiClient, type ApiClient } from '@wordplay/api-client';

let client: ApiClient | undefined;
let onUnauthenticated: (() => void) | undefined;

/**
 * The app's API client (cookies + CSRF, MiniPay PRD §2). Created on first use so pages that
 * never call the API (the landing) don't ship zod schemas in their initial bundle.
 */
export function api(): ApiClient {
  client ??= createApiClient({
    baseUrl: process.env.NEXT_PUBLIC_API_ORIGIN ?? '',
    onUnauthenticated: () => {
      onUnauthenticated?.();
    },
  });
  return client;
}

/** The auth runtime registers silent re-auth for expired sessions (PRD §10). */
export function setUnauthenticatedHandler(handler: () => void): void {
  onUnauthenticated = handler;
}
