# @wordplay/api-client

Typed fetch client for the Wordplay API, built from `@wordplay/schemas`.

```ts
import { createApiClient, isApiError, newIdempotencyKey } from '@wordplay/api-client';

const api = createApiClient({ baseUrl: config.apiBaseUrl }); // from app config, never hardcoded

const today = await api.getTodayChallenge({ query: { gameId: 'classic5' } });

// One key per user intent; pass the same key if you retry the action yourself.
const key = newIdempotencyKey();
const session = await api.createSession({
  body: { gameId: 'classic5', mode: 'daily' },
  idempotencyKey: key,
});

try {
  await api.submitGuess({
    params: { id: session.id },
    body: { guess: 'crane', clientGuessId: crypto.randomUUID() },
  });
} catch (err) {
  if (isApiError(err, 'NOT_IN_WORD_LIST')) showToast('Not in word list');
  else throw err;
}
```

What the client does for you:

- **Cookies**: every request uses `credentials: 'include'`.
- **CSRF**: keeps the token from sign-in or `GET /v1/auth/session` in memory. Sends `X-CSRF-Token` on authenticated writes, and fetches the token once if it is missing. Forgets it on logout and on any 401.
- **Idempotency**: sends `Idempotency-Key` on creating POSTs (a fresh UUID unless you pass one), and keeps the same key on its automatic retry.
- **Retries**: after a network failure, retries once — only for retry-safe calls (GETs, keyed POSTs, guesses with `clientGuessId`). Never retries when the caller aborts.
- **Validation**: checks inputs before sending (`RequestValidationError`) and every 2xx body against its schema (`ResponseValidationError`). Unknown extra fields are dropped, so older cached Mini App builds keep working.
- **Errors**: server failures become `ApiError` with `code` (the shared `ErrorCode` union), `status`, `details`, `requestId` and `retryAfterSeconds`. Gateway pages without an envelope map by status. Transport failures become `NetworkError` (`timedOut`, `aborted`).

The endpoint table (`ENDPOINTS`) is checked against the backend's OpenAPI document by `backend/test/api-client-contract.test.ts`. A route added on one side without the other fails CI.

Socket.IO client wrapper: arrives with the socket events in M4.
