import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import {
  AchievementsResponse,
  MyAchievementsResponse,
  OnchainPublishView,
  SetOnchainConsentRequest,
  AuthSessionResponse,
  BuyCosmeticResponse,
  CreatePurchaseRequest,
  GemProductsResponse,
  PaymentOptionsQuery,
  PaymentOptionsResponse,
  PurchaseOrderView,
  SubmitPurchaseRequest,
  EquipRequest,
  GemBalanceView,
  InventoryView,
  ShopCosmeticsResponse,
  MyEntitlementsView,
  ActiveGameSessionsResponse,
  CreateGameSessionRequest,
  GameSessionView,
  GuessRequest,
  GuessResponse,
  RecentResultsQuery,
  RecentResultsResponse,
  IDEMPOTENCY_HEADER,
  StatsQuery,
  StatsView,
  GamesResponse,
  TodayChallengeQuery,
  TodayChallengeResponse,
  ConsentsView,
  CreateReportRequest,
  CreateReportResponse,
  GrantConsentRequest,
  ProfileOptions,
  ProfileView,
  PublicProfileView,
  RecordableConsentKind,
  UpdateProfileRequest,
  CSRF_HEADER,
  CreateRoomRequest,
  CurrentRoomResponse,
  MatchHistoryQuery,
  MatchHistoryResponse,
  MatchView,
  JoinRoomRequest,
  RoomView,
  MiniPaySessionRequest,
  ProofChallengeRequest,
  ProofChallengeResponse,
  ProofCompleteRequest,
  ProofCompleteResponse,
  ProofStatusResponse,
  ErrorEnvelope,
  HealthLiveResponse,
  HealthReadyResponse,
  SESSION_COOKIE,
  SessionView,
  Uuid,
  MySubscriptionView,
  SubscriptionRefundRequest,
  SubscriptionRefundView,
  SubscriptionCheckoutRequest,
  SubscriptionCheckoutResponse,
  SubscriptionPlansResponse,
} from '@wordplay/schemas';
import { z } from 'zod';

/**
 * OpenAPI 3.1 document generated from the shared Zod schemas (Backend PRD §1).
 * Every new route registers its path here in the same change.
 */
export type OpenApiDocument = ReturnType<OpenApiGeneratorV31['generateDocument']>;

export function buildOpenApiDocument(): OpenApiDocument {
  const registry = new OpenAPIRegistry();
  // `.meta({ id })` makes each schema a named component without patching zod globally.
  const error = ErrorEnvelope.meta({ id: 'ErrorEnvelope' });
  const live = HealthLiveResponse.meta({ id: 'HealthLiveResponse' });
  const ready = HealthReadyResponse.meta({ id: 'HealthReadyResponse' });
  const sessionView = SessionView.meta({ id: 'SessionView' });
  const json = <T>(schema: T) => ({ 'application/json': { schema } });
  const errorResponse = (description: string) => ({ description, content: json(error) });

  const session = registry.registerComponent('securitySchemes', 'session', {
    type: 'apiKey',
    in: 'cookie',
    name: SESSION_COOKIE,
    description: `Opaque session cookie. State-changing requests also need the ${CSRF_HEADER} header and an allowed Origin.`,
  });
  const csrfHeader = {
    name: CSRF_HEADER,
    in: 'header' as const,
    required: true,
    schema: { type: 'string' as const },
    description: 'CSRF token from SessionView.csrfToken (equals the wp_csrf cookie)',
  };

  registry.registerPath({
    method: 'get',
    path: '/health/live',
    tags: ['health'],
    summary: 'Liveness probe',
    responses: { 200: { description: 'Process is up', content: json(live) } },
  });

  registry.registerPath({
    method: 'get',
    path: '/health/ready',
    tags: ['health'],
    summary: 'Readiness probe (database and Redis)',
    responses: {
      200: { description: 'All fatal dependencies reachable', content: json(ready) },
      503: { description: 'A fatal dependency is unreachable', content: json(ready) },
      default: { description: 'Error', content: json(error) },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/auth/session',
    tags: ['auth'],
    summary: 'Current session and its CSRF token',
    security: [{ [session.name]: [] }],
    responses: {
      200: { description: 'Live session', content: json(sessionView) },
      401: errorResponse('UNAUTHENTICATED'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/auth/logout',
    tags: ['auth'],
    summary: 'Revoke the current session and clear its cookies',
    security: [{ [session.name]: [] }],
    parameters: [csrfHeader],
    responses: {
      204: { description: 'Signed out' },
      401: errorResponse('UNAUTHENTICATED'),
      403: errorResponse('FORBIDDEN (CSRF or Origin)'),
    },
  });

  const jsonBody = <T>(schema: T) => ({ body: { required: true, content: json(schema) } });
  const rateLimited = errorResponse('RATE_LIMITED (Retry-After header set)');
  const originNote = 'Requires an allowed Origin header.';

  registry.registerPath({
    method: 'post',
    path: '/v1/auth/minipay/session',
    tags: ['auth'],
    summary: 'Sign in from MiniPay (address claim + wp_device cookie)',
    description: `${originNote} New address → new player and wp_device cookie. Known address → session only with that wallet's device credential, else 409 PROOF_REQUIRED with details.challengeEndpoint. Limits: per IP and per address per minute.`,
    request: jsonBody(MiniPaySessionRequest.meta({ id: 'MiniPaySessionRequest' })),
    responses: {
      200: {
        description: 'Signed in; wp_session + wp_csrf (and wp_device for new players) set',
        content: json(AuthSessionResponse.meta({ id: 'AuthSessionResponse' })),
      },
      400: errorResponse('VALIDATION_FAILED (incl. wrong chain)'),
      403: errorResponse('FORBIDDEN (Origin, or account not active)'),
      409: errorResponse('PROOF_REQUIRED'),
      429: rateLimited,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/auth/minipay/proof/challenge',
    tags: ['auth'],
    summary: 'Get a WalletProof challenge',
    description: `${originNote} Sets a fresh wp_device cookie that binds the challenge to this browser.`,
    request: jsonBody(ProofChallengeRequest.meta({ id: 'ProofChallengeRequest' })),
    responses: {
      200: {
        description: 'Send WalletProof.prove(challenge) to contract',
        content: json(ProofChallengeResponse.meta({ id: 'ProofChallengeResponse' })),
      },
      400: errorResponse('VALIDATION_FAILED'),
      429: rateLimited,
      503: errorResponse('CHAIN_UNAVAILABLE (WalletProof not deployed)'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/auth/minipay/proof/complete',
    tags: ['auth'],
    summary: 'Submit the proof transaction hash',
    description: `${originNote} Only the browser holding the challenge's wp_device cookie.`,
    request: jsonBody(ProofCompleteRequest.meta({ id: 'ProofCompleteRequest' })),
    responses: {
      202: {
        description: 'Verification started; poll the status endpoint',
        content: json(ProofCompleteResponse.meta({ id: 'ProofCompleteResponse' })),
      },
      404: errorResponse('NOT_FOUND'),
      409: errorResponse(
        'CONFLICT (expired, consumed, or a different tx already submitted); TX_ALREADY_USED',
      ),
      429: rateLimited,
      503: errorResponse('CHAIN_UNAVAILABLE'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/auth/minipay/proof/{challengeId}',
    tags: ['auth'],
    summary: 'Poll a wallet proof',
    description:
      "Only the browser holding the challenge's wp_device cookie; others get 404. Each poll " +
      'checks the submitted tx on chain; once `confirmed`, call POST /v1/auth/minipay/session ' +
      'from the same browser to get the session.',
    request: { params: z.object({ challengeId: Uuid }) },
    responses: {
      200: {
        description: 'Proof status',
        content: json(ProofStatusResponse.meta({ id: 'ProofStatusResponse' })),
      },
      404: errorResponse('NOT_FOUND'),
    },
  });

  const profileView = ProfileView.meta({ id: 'ProfileView' });
  const consentsView = ConsentsView.meta({ id: 'ConsentsView' });
  const authed = { security: [{ [session.name]: [] }] };
  const writeParams = { parameters: [csrfHeader] };
  const unauthenticated = errorResponse('UNAUTHENTICATED');
  const csrfOrOrigin = errorResponse('FORBIDDEN (CSRF or Origin)');

  registry.registerPath({
    method: 'get',
    path: '/v1/profile/options',
    tags: ['profile'],
    summary: 'Choices the profile form offers (languages)',
    responses: {
      200: {
        description: 'Profile options',
        content: json(ProfileOptions.meta({ id: 'ProfileOptions' })),
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/profile',
    tags: ['profile'],
    summary: 'Own profile',
    ...authed,
    responses: {
      200: { description: 'Profile', content: json(profileView) },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/v1/profile',
    tags: ['profile'],
    summary: 'Update own profile',
    description:
      'Nickname: NFKC, 3–20 chars, one script, blocklist + look-alikes, unique after folding. Bio: ≤160 chars, no URLs/emails/phones. Field errors carry details {field, reason} (ProfileFieldError).',
    ...authed,
    ...writeParams,
    request: {
      body: {
        required: true,
        content: json(UpdateProfileRequest.meta({ id: 'UpdateProfileRequest' })),
      },
    },
    responses: {
      200: { description: 'Updated profile', content: json(profileView) },
      400: errorResponse('VALIDATION_FAILED'),
      401: unauthenticated,
      403: errorResponse('FORBIDDEN or ITEM_NOT_OWNED'),
      409: errorResponse('CONFLICT (nickname taken)'),
      429: rateLimited,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/players/{handle}',
    tags: ['profile'],
    summary: 'Public profile (respects visibility)',
    request: { params: z.object({ handle: z.string() }) },
    responses: {
      200: {
        description: 'Public view',
        content: json(PublicProfileView.meta({ id: 'PublicProfileView' })),
      },
      404: errorResponse('NOT_FOUND'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/me/consents',
    tags: ['consents'],
    summary: 'Current document versions and active grants',
    ...authed,
    responses: {
      200: { description: 'Consents', content: json(consentsView) },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/me/consents',
    tags: ['consents'],
    summary: 'Accept the current version of a document',
    ...authed,
    ...writeParams,
    request: {
      body: {
        required: true,
        content: json(GrantConsentRequest.meta({ id: 'GrantConsentRequest' })),
      },
    },
    responses: {
      200: { description: 'Consents', content: json(consentsView) },
      400: errorResponse('VALIDATION_FAILED (stale version)'),
      401: unauthenticated,
      403: csrfOrOrigin,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/v1/me/consents/{kind}',
    tags: ['consents'],
    summary: 'Withdraw an optional consent (analytics)',
    ...authed,
    ...writeParams,
    request: { params: z.object({ kind: RecordableConsentKind }) },
    responses: {
      200: { description: 'Consents', content: json(consentsView) },
      400: errorResponse('VALIDATION_FAILED (not withdrawable)'),
      401: unauthenticated,
      403: csrfOrOrigin,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/reports',
    tags: ['profile'],
    summary: "Report another player's profile content",
    ...authed,
    ...writeParams,
    request: {
      body: {
        required: true,
        content: json(CreateReportRequest.meta({ id: 'CreateReportRequest' })),
      },
    },
    responses: {
      202: { description: 'Queued for moderation', content: json(CreateReportResponse) },
      400: errorResponse('VALIDATION_FAILED'),
      401: unauthenticated,
      404: errorResponse('NOT_FOUND'),
      429: rateLimited,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/games',
    tags: ['games'],
    summary: 'Game catalogue',
    responses: {
      200: {
        description: 'Active games',
        content: json(GamesResponse.meta({ id: 'GamesResponse' })),
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/challenges/today',
    tags: ['games'],
    summary: "Today's daily challenge (never the answer)",
    description:
      'Session optional: `played` is false when signed out. Cache-Control: private, no-store.',
    request: { query: TodayChallengeQuery },
    responses: {
      200: {
        description: "Today's challenge",
        content: json(TodayChallengeResponse.meta({ id: 'TodayChallengeResponse' })),
      },
      400: errorResponse('VALIDATION_FAILED'),
      404: errorResponse('NOT_FOUND (game or language)'),
      503: errorResponse('MAINTENANCE (no puzzle scheduled)'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/me/entitlements',
    tags: ['subscriptions'],
    summary: "My effective plan features (Explorer merged with a live pass) and today's usage",
    ...authed,
    responses: {
      200: {
        description: 'Entitlements',
        content: json(MyEntitlementsView.meta({ id: 'MyEntitlementsView' })),
      },
      401: unauthenticated,
      503: errorResponse('MAINTENANCE (plans not configured)'),
    },
  });

  const gameSession = GameSessionView.meta({ id: 'GameSessionView' });
  const sessionIdParam = z.object({ id: Uuid });
  const notFound = errorResponse('NOT_FOUND');

  registry.registerPath({
    method: 'post',
    path: '/v1/sessions',
    tags: ['games'],
    summary: 'Start (or resume) a daily or practice session',
    description:
      'Daily: returns the existing session for today (200) or creates it (201). Practice: resumes the open practice puzzle (200) or uses one unit of the daily practice allowance (201). The answer is present only once the session has ended.',
    ...authed,
    parameters: [
      csrfHeader,
      {
        name: IDEMPOTENCY_HEADER,
        in: 'header' as const,
        required: true,
        schema: { type: 'string' as const, format: 'uuid' },
        description: 'Same key + same body replays the first response',
      },
    ],
    request: {
      body: {
        required: true,
        content: json(CreateGameSessionRequest.meta({ id: 'CreateGameSessionRequest' })),
      },
    },
    responses: {
      200: { description: 'Existing session', content: json(gameSession) },
      201: { description: 'Session created', content: json(gameSession) },
      400: errorResponse('VALIDATION_FAILED (incl. missing Idempotency-Key)'),
      401: unauthenticated,
      403: errorResponse(
        'LIMIT_REACHED (practice), ENTITLEMENT_REQUIRED (formats.allowed) or FORBIDDEN (CSRF/origin)',
      ),
      404: errorResponse('NOT_FOUND (game or language)'),
      409: errorResponse('IDEMPOTENCY_CONFLICT'),
      503: errorResponse('MAINTENANCE (no puzzle available)'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/sessions/active',
    tags: ['games'],
    summary: 'Active sessions to resume (never answers)',
    ...authed,
    responses: {
      200: {
        description: 'Active sessions',
        content: json(ActiveGameSessionsResponse.meta({ id: 'ActiveGameSessionsResponse' })),
      },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/sessions/{id}',
    tags: ['games'],
    summary: 'One of my sessions; answer only once it has ended',
    ...authed,
    request: { params: sessionIdParam },
    responses: {
      200: { description: 'Session', content: json(gameSession) },
      401: unauthenticated,
      404: notFound,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/sessions/{id}/guesses',
    tags: ['games'],
    summary: 'Submit a guess',
    ...writeParams,
    description:
      'A repeated clientGuessId returns the original result. NOT_IN_WORD_LIST, INVALID_GUESS_LENGTH and VALIDATION_FAILED do not use an attempt.',
    ...authed,
    request: {
      params: sessionIdParam,
      body: { required: true, content: json(GuessRequest.meta({ id: 'GuessRequest' })) },
    },
    responses: {
      200: {
        description: 'Guess result',
        content: json(GuessResponse.meta({ id: 'GuessResponse' })),
      },
      400: errorResponse('VALIDATION_FAILED'),
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin)'),
      404: notFound,
      409: errorResponse('SESSION_FINISHED'),
      422: errorResponse('NOT_IN_WORD_LIST or INVALID_GUESS_LENGTH'),
      429: rateLimited,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/sessions/recent',
    tags: ['games'],
    summary: 'My finished daily and practice results, newest first (outcome only, no answers)',
    ...authed,
    request: { query: RecentResultsQuery },
    responses: {
      200: {
        description: 'Recent results within the plan history window',
        content: json(RecentResultsResponse.meta({ id: 'RecentResultsResponse' })),
      },
      400: errorResponse('VALIDATION_FAILED'),
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/stats/me',
    tags: ['games'],
    summary: 'My daily statistics for a game',
    ...authed,
    request: { query: StatsQuery },
    responses: {
      200: { description: 'Statistics', content: json(StatsView.meta({ id: 'StatsView' })) },
      400: errorResponse('VALIDATION_FAILED'),
      401: unauthenticated,
      404: notFound,
    },
  });

  // Rooms and matches (Backend PRD §5.4). Live play runs over Socket.IO (§8).
  const roomView = RoomView.meta({ id: 'RoomView' });
  const roomIdParam = z.object({ id: Uuid });
  const roomNotFound = errorResponse('NOT_FOUND (no such room, or you were never in it)');

  registry.registerPath({
    method: 'post',
    path: '/v1/rooms',
    tags: ['rooms'],
    summary: 'Create a private room and become its host',
    description:
      'Uses one unit of rooms.create_daily_limit. A player is in at most one live room: creating while in another answers CONFLICT with details.roomId. Code and invite token are in the response.',
    ...authed,
    parameters: [
      csrfHeader,
      {
        name: IDEMPOTENCY_HEADER,
        in: 'header' as const,
        required: true,
        schema: { type: 'string' as const, format: 'uuid' },
        description: 'Same key + same body replays the first response',
      },
    ],
    request: {
      body: { required: true, content: json(CreateRoomRequest.meta({ id: 'CreateRoomRequest' })) },
    },
    responses: {
      201: { description: 'Room created', content: json(roomView) },
      400: errorResponse(
        'VALIDATION_FAILED (incl. missing Idempotency-Key, game without head-to-head)',
      ),
      401: unauthenticated,
      403: errorResponse(
        'LIMIT_REACHED (rooms.create_daily_limit), ENTITLEMENT_REQUIRED (formats.allowed, rooms.customization) or FORBIDDEN (CSRF/origin)',
      ),
      404: errorResponse('NOT_FOUND (game)'),
      409: errorResponse('CONFLICT (already in a room) or IDEMPOTENCY_CONFLICT'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/rooms/current',
    tags: ['rooms'],
    summary: 'The live room I am in, if any',
    ...authed,
    responses: {
      200: {
        description: 'Current room or null',
        content: json(CurrentRoomResponse.meta({ id: 'CurrentRoomResponse' })),
      },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/rooms/join',
    tags: ['rooms'],
    summary: 'Join a room by short code or invite token',
    description:
      'Joining a room you are in returns it. 10 joins per minute per IP and per player; 20 unknown codes or invites lock joining for 15 minutes (429 with Retry-After).',
    ...authed,
    ...writeParams,
    request: {
      body: { required: true, content: json(JoinRoomRequest.meta({ id: 'JoinRoomRequest' })) },
    },
    responses: {
      200: { description: 'Joined', content: json(roomView) },
      400: errorResponse('VALIDATION_FAILED'),
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin)'),
      404: errorResponse('NOT_FOUND (unknown code or invite)'),
      409: errorResponse('ROOM_FULL, ROOM_CLOSED or CONFLICT (already in another room)'),
      429: rateLimited,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/rooms/{id}',
    tags: ['rooms'],
    summary: 'A room I am in or was in',
    description: 'Code and invite token are present only for current members of a live room.',
    ...authed,
    request: { params: roomIdParam },
    responses: {
      200: { description: 'Room', content: json(roomView) },
      401: unauthenticated,
      404: roomNotFound,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/rooms/{id}/leave',
    tags: ['rooms'],
    summary: 'Leave a room',
    description:
      'The longest-present member becomes host if the host leaves; the last member out closes the room. Leaving again is a no-op.',
    ...authed,
    ...writeParams,
    request: { params: roomIdParam },
    responses: {
      204: { description: 'Left' },
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin)'),
      404: roomNotFound,
      409: errorResponse('CONFLICT (match in progress)'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/rooms/{id}/close',
    tags: ['rooms'],
    summary: 'Close a room (host only)',
    description: 'Every member leaves and the code is freed. Closing again is a no-op.',
    ...authed,
    ...writeParams,
    request: { params: roomIdParam },
    responses: {
      204: { description: 'Closed' },
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (not the host, or CSRF/origin)'),
      404: roomNotFound,
      409: errorResponse('CONFLICT (match in progress)'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/matches/history',
    tags: ['matches'],
    summary: 'My ended head-to-head matches, newest first, within the plan history window',
    description:
      'Window = `history.days` of my plan (Explorer 30, Plus/Champion 365). Keyset-paged by `cursor`; outcome only, no answers. `Cache-Control: private, no-store`.',
    ...authed,
    request: { query: MatchHistoryQuery },
    responses: {
      200: {
        description: 'A page of match history',
        content: json(MatchHistoryResponse.meta({ id: 'MatchHistoryResponse' })),
      },
      400: errorResponse('VALIDATION_FAILED (incl. an invalid cursor)'),
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/matches/{id}',
    tags: ['matches'],
    summary: 'A head-to-head match I played in',
    description:
      'Participants only. Opponents appear as progress (attempt counts and status), never letters. `answer` and `result` are present only once the match has ended.',
    ...authed,
    request: { params: z.object({ id: Uuid }) },
    responses: {
      200: { description: 'Match', content: json(MatchView.meta({ id: 'MatchView' })) },
      401: unauthenticated,
      404: errorResponse('NOT_FOUND (no such match, or you did not play in it)'),
    },
  });

  // Economy, shop, inventory (Backend PRD §5.5) -------------------------------------------
  const inventoryView = InventoryView.meta({ id: 'InventoryView' });
  const itemIdParam = z.object({ itemId: Uuid });

  registry.registerPath({
    method: 'get',
    path: '/v1/economy/balance',
    tags: ['economy'],
    summary: 'My gem balance, per bucket (purchased, earned, promo) and in total',
    description: 'Amounts are decimal strings.',
    ...authed,
    responses: {
      200: { description: 'Balance', content: json(GemBalanceView.meta({ id: 'GemBalanceView' })) },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/shop/cosmetics',
    tags: ['shop'],
    summary: 'Cosmetics on sale now, with my ownership and whether I can buy or use each',
    ...authed,
    responses: {
      200: {
        description: 'Catalogue',
        content: json(ShopCosmeticsResponse.meta({ id: 'ShopCosmeticsResponse' })),
      },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/shop/cosmetics/{itemId}/buy',
    tags: ['shop'],
    summary: 'Buy a cosmetic with gems (spend and grant in one transaction)',
    description:
      'Gems are taken promo → earned → purchased (D-11). Items bought with gems are permanent. Needs the collection of the item (cosmetics.collections).',
    ...authed,
    parameters: [
      csrfHeader,
      {
        name: IDEMPOTENCY_HEADER,
        in: 'header' as const,
        required: true,
        schema: { type: 'string' as const, format: 'uuid' },
        description: 'Same key replays the first response; nothing is charged twice',
      },
    ],
    request: { params: itemIdParam },
    responses: {
      201: {
        description: 'Bought',
        content: json(BuyCosmeticResponse.meta({ id: 'BuyCosmeticResponse' })),
      },
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin) or ENTITLEMENT_REQUIRED (higher pass)'),
      404: errorResponse('NOT_FOUND (not on sale)'),
      409: errorResponse(
        'INSUFFICIENT_GEMS, CONFLICT (already owned or free), IDEMPOTENCY_CONFLICT',
      ),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/inventory',
    tags: ['inventory'],
    summary: 'My cosmetics (free presets included) and what is equipped',
    ...authed,
    responses: {
      200: { description: 'Inventory', content: json(inventoryView) },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/v1/inventory/equipped',
    tags: ['inventory'],
    summary: 'Equip an owned item in its slot, or empty a slot (itemId null)',
    description:
      'Slot = category. Subscription items are usable only while a pass opens their collection. The avatar slot also sets the profile avatar.',
    ...authed,
    ...writeParams,
    request: { body: { required: true, content: json(EquipRequest.meta({ id: 'EquipRequest' })) } },
    responses: {
      200: { description: 'Inventory after the change', content: json(inventoryView) },
      400: errorResponse('VALIDATION_FAILED (item does not fit the slot)'),
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin), ITEM_NOT_OWNED or ENTITLEMENT_REQUIRED'),
    },
  });

  // Achievements and on-chain publishing (General PRD §12, Backend PRD §12) --------------
  registry.registerPath({
    method: 'get',
    path: '/v1/achievements',
    tags: ['achievements'],
    summary: 'The active achievement catalogue',
    responses: {
      200: {
        description: 'Catalogue',
        content: json(AchievementsResponse.meta({ id: 'AchievementsResponse' })),
      },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/me/achievements',
    tags: ['achievements'],
    summary: 'My awards, each with its attestation status, and my on-chain publishing state',
    ...authed,
    responses: {
      200: {
        description: 'My achievements',
        content: json(MyAchievementsResponse.meta({ id: 'MyAchievementsResponse' })),
      },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/v1/me/consents/onchain',
    tags: ['achievements'],
    summary: 'Opt in to (or out of) publishing my achievements on Celo',
    description:
      'Opt-in publishes eligible awards under a keyed pseudonym (and the verified wallet, when there is one). On-chain records are public and permanent: opting out stops new ones only.',
    ...authed,
    ...writeParams,
    request: {
      body: {
        required: true,
        content: json(SetOnchainConsentRequest.meta({ id: 'SetOnchainConsentRequest' })),
      },
    },
    responses: {
      200: { description: 'Publishing state after the change', content: json(OnchainPublishView) },
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin)'),
    },
  });

  // Payments (General PRD §11.1, Backend PRD §5.6) -----------------------------------------
  const orderView = PurchaseOrderView.meta({ id: 'PurchaseOrderView' });
  const orderIdParam = z.object({ orderId: Uuid });

  registry.registerPath({
    method: 'get',
    path: '/v1/payments/options',
    tags: ['payments'],
    summary: 'Accepted stablecoins on the current chain, treasury and Add Cash deeplink',
    description:
      'Tokens come in preference order with config decimals asserted on-chain. An empty list means payments are unavailable right now (chain unreachable, not configured, or the web channel).',
    ...authed,
    request: { query: PaymentOptionsQuery },
    responses: {
      200: {
        description: 'Options',
        content: json(PaymentOptionsResponse.meta({ id: 'PaymentOptionsResponse' })),
      },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/shop/gem-products',
    tags: ['shop'],
    summary: 'Gem packs on sale (price in US cents)',
    ...authed,
    responses: {
      200: {
        description: 'Gem packs',
        content: json(GemProductsResponse.meta({ id: 'GemProductsResponse' })),
      },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/purchases',
    tags: ['payments'],
    summary: 'Quote an order: token, amount in base units, treasury, payer and expiry',
    description:
      'MiniPay only. amountUnits = priceMinor × 10^(decimals − 2). The payer is the player’s linked MiniPay wallet. Gems are credited once the transfer is verified, never here.',
    ...authed,
    parameters: [
      csrfHeader,
      {
        name: IDEMPOTENCY_HEADER,
        in: 'header' as const,
        required: true,
        schema: { type: 'string' as const, format: 'uuid' },
        description: 'Same key replays the first order',
      },
    ],
    request: {
      body: {
        required: true,
        content: json(CreatePurchaseRequest.meta({ id: 'CreatePurchaseRequest' })),
      },
    },
    responses: {
      201: { description: 'Order created', content: json(orderView) },
      400: errorResponse('VALIDATION_FAILED (token not accepted)'),
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin, not MiniPay, or no MiniPay wallet)'),
      404: errorResponse('NOT_FOUND (pack not on sale)'),
      409: errorResponse('IDEMPOTENCY_CONFLICT'),
      429: errorResponse('RATE_LIMITED'),
      503: errorResponse('CHAIN_UNAVAILABLE (payments unavailable; try again later)'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/purchases/{orderId}/submit',
    tags: ['payments'],
    summary: 'Report the transfer hash; queues on-chain verification',
    description:
      'Idempotent for the same hash. A hash after expiry is still taken: late payments go to review, never lost.',
    ...authed,
    ...writeParams,
    request: {
      params: orderIdParam,
      body: {
        required: true,
        content: json(SubmitPurchaseRequest.meta({ id: 'SubmitPurchaseRequest' })),
      },
    },
    responses: {
      200: { description: 'Order', content: json(orderView) },
      400: errorResponse('VALIDATION_FAILED'),
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin)'),
      404: errorResponse('NOT_FOUND'),
      409: errorResponse('CONFLICT (another hash, or order closed), TX_ALREADY_USED'),
      429: errorResponse('RATE_LIMITED'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/purchases/{orderId}',
    tags: ['payments'],
    summary: 'My order, for status polling',
    ...authed,
    request: { params: orderIdParam },
    responses: {
      200: { description: 'Order', content: json(orderView) },
      401: unauthenticated,
      404: errorResponse('NOT_FOUND'),
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/v1/subscriptions/plans',
    tags: ['subscriptions'],
    summary: 'Current version of every plan, with features and price (public)',
    description: 'purchasable is false for Explorer and for versions without a price.',
    responses: {
      200: {
        description: 'Plans by rank',
        content: json(SubscriptionPlansResponse.meta({ id: 'SubscriptionPlansResponse' })),
      },
    },
  });

  const mySubscription = MySubscriptionView.meta({ id: 'MySubscriptionView' });
  registry.registerPath({
    method: 'get',
    path: '/v1/subscriptions/me',
    tags: ['subscriptions'],
    summary: 'My pass: plan in force, dates, queued periods',
    ...authed,
    responses: {
      200: {
        description: 'My pass',
        content: json(mySubscription),
      },
      401: unauthenticated,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/subscriptions/checkout',
    tags: ['subscriptions'],
    summary: 'Quote a pass order and preview what it will do (new, stack, upgrade, downgrade)',
    description:
      'MiniPay only. The order is paid like a gem pack (POST /v1/purchases/{orderId}/submit); the period is applied when the payment is confirmed, with the preview recomputed then.',
    ...authed,
    parameters: [
      csrfHeader,
      {
        name: IDEMPOTENCY_HEADER,
        in: 'header' as const,
        required: true,
        schema: { type: 'string' as const, format: 'uuid' },
        description: 'Same key replays the first order',
      },
    ],
    request: {
      body: {
        required: true,
        content: json(SubscriptionCheckoutRequest.meta({ id: 'SubscriptionCheckoutRequest' })),
      },
    },
    responses: {
      201: {
        description: 'Order and preview',
        content: json(SubscriptionCheckoutResponse.meta({ id: 'SubscriptionCheckoutResponse' })),
      },
      400: errorResponse('VALIDATION_FAILED (token not accepted)'),
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin, not MiniPay, or no MiniPay wallet)'),
      404: errorResponse('NOT_FOUND (pass not on sale)'),
      409: errorResponse('CONFLICT (queue_full), IDEMPOTENCY_CONFLICT'),
      429: errorResponse('RATE_LIMITED'),
      503: errorResponse('CHAIN_UNAVAILABLE (payments unavailable; try again later)'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/subscriptions/me/cancel',
    tags: ['subscriptions'],
    summary: 'Stop renewal reminders',
    description:
      'Passes are prepaid and never auto-renew: this only turns the in-app reminders off on every open pass, which keep running to their end. Repeating it changes nothing.',
    ...authed,
    parameters: [csrfHeader],
    responses: {
      200: { description: 'My pass, reminders off', content: json(mySubscription) },
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin)'),
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/v1/subscriptions/me/refund-request',
    tags: ['subscriptions'],
    summary: 'Ask for a refund of my latest paid pass',
    description:
      'Records a refund request for support and finance to review (Backend PRD §10). It does not end the pass; the pass refund policy is open (D-11).',
    ...authed,
    parameters: [csrfHeader],
    request: {
      body: {
        required: true,
        content: json(SubscriptionRefundRequest.meta({ id: 'SubscriptionRefundRequest' })),
      },
    },
    responses: {
      201: {
        description: 'Request recorded',
        content: json(SubscriptionRefundView.meta({ id: 'SubscriptionRefundView' })),
      },
      400: errorResponse('VALIDATION_FAILED'),
      401: unauthenticated,
      403: errorResponse('FORBIDDEN (CSRF/origin)'),
      404: errorResponse('NOT_FOUND (no paid pass)'),
      409: errorResponse('CONFLICT (a refund is already in progress for that order)'),
      429: errorResponse('RATE_LIMITED'),
    },
  });

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Wordplay API', version: '1.0.0' },
    servers: [{ url: '/' }],
  });
}
