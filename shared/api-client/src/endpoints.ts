import {
  AchievementsResponse,
  MyAchievementsResponse,
  OnchainPublishView,
  SetOnchainConsentRequest,
  CreatePurchaseRequest,
  GemProductsResponse,
  PaymentOptionsQuery,
  PaymentOptionsResponse,
  PurchaseOrderView,
  MySubscriptionView,
  SubscriptionCheckoutRequest,
  SubscriptionCheckoutResponse,
  SubscriptionPlansResponse,
  SubscriptionRefundRequest,
  SubscriptionRefundView,
  SubmitPurchaseRequest,
  BuyCosmeticResponse,
  EquipRequest,
  GemBalanceView,
  InventoryView,
  ShopCosmeticsResponse,
  ActiveGameSessionsResponse,
  AuthSessionResponse,
  ConsentsView,
  CreateGameSessionRequest,
  CreateReportRequest,
  CreateRoomRequest,
  CurrentRoomResponse,
  MatchView,
  JoinRoomRequest,
  RoomView,
  CreateReportResponse,
  MyEntitlementsView,
  GameSessionView,
  GamesResponse,
  GrantConsentRequest,
  GuessRequest,
  GuessResponse,
  RecentResultsQuery,
  MatchHistoryQuery,
  MatchHistoryResponse,
  RecentResultsResponse,
  HealthLiveResponse,
  MiniPaySessionRequest,
  ProfileOptions,
  ProfileView,
  ProofChallengeRequest,
  ProofChallengeResponse,
  ProofCompleteRequest,
  ProofCompleteResponse,
  ProofStatusResponse,
  PublicProfileView,
  RecordableConsentKind,
  SessionView,
  StatsQuery,
  StatsView,
  TodayChallengeQuery,
  TodayChallengeResponse,
  UpdateProfileRequest,
  Uuid,
} from '@wordplay/schemas';
import { z } from 'zod';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/**
 * One REST operation, declared from the shared schemas. The backend's OpenAPI contract
 * test checks that this table and the server's routes list the same operations.
 */
export interface Endpoint {
  readonly method: HttpMethod;
  /** OpenAPI-style template, e.g. `/v1/sessions/{id}`. */
  readonly path: `/${string}`;
  readonly params?: z.ZodType<Record<string, string>>;
  readonly query?: z.ZodType<Record<string, string | undefined>>;
  readonly body?: z.ZodType;
  /** `null` = no body (204). */
  readonly response: z.ZodType | null;
  /** Needs a session: unsafe methods then send `X-CSRF-Token`. */
  readonly auth: boolean;
  /** Requires `Idempotency-Key` (Backend PRD §5); the client sends one automatically. */
  readonly idempotent?: true;
  /** Safe to resend after a network failure (GETs, idempotent POSTs, client-keyed POSTs). */
  readonly retrySafe?: true;
  /** Where a fresh CSRF token appears in the response, if any. */
  readonly csrfFrom?: (response: never) => string;
  /** The session ended: forget the CSRF token. */
  readonly endsSession?: true;
}

const endpoint = <const E extends Endpoint>(e: E): E => e;

const HandleParams = z.object({ handle: z.string().min(1).max(64) });
const SessionIdParams = z.object({ id: Uuid });
const RoomIdParams = z.object({ id: Uuid });

export const ENDPOINTS = {
  // Health (ops; no session).
  healthLive: endpoint({
    method: 'GET',
    path: '/health/live',
    response: HealthLiveResponse,
    auth: false,
    retrySafe: true,
  }),

  // Auth (Backend PRD §5.1).
  getAuthSession: endpoint({
    method: 'GET',
    path: '/v1/auth/session',
    response: SessionView,
    auth: true,
    retrySafe: true,
    csrfFrom: (r: SessionView) => r.csrfToken,
  }),
  logout: endpoint({
    method: 'POST',
    path: '/v1/auth/logout',
    response: null,
    auth: true,
    endsSession: true,
  }),
  miniPaySession: endpoint({
    method: 'POST',
    path: '/v1/auth/minipay/session',
    body: MiniPaySessionRequest,
    response: AuthSessionResponse,
    auth: false,
    csrfFrom: (r: AuthSessionResponse) => r.session.csrfToken,
  }),
  proofChallenge: endpoint({
    method: 'POST',
    path: '/v1/auth/minipay/proof/challenge',
    body: ProofChallengeRequest,
    response: ProofChallengeResponse,
    auth: false,
  }),
  proofComplete: endpoint({
    method: 'POST',
    path: '/v1/auth/minipay/proof/complete',
    body: ProofCompleteRequest,
    response: ProofCompleteResponse,
    auth: false,
    retrySafe: true,
  }),
  proofStatus: endpoint({
    method: 'GET',
    path: '/v1/auth/minipay/proof/{challengeId}',
    params: z.object({ challengeId: Uuid }),
    response: ProofStatusResponse,
    auth: false,
    retrySafe: true,
  }),

  // Profile, consents, reports (Backend PRD §5.2).
  getProfileOptions: endpoint({
    method: 'GET',
    path: '/v1/profile/options',
    response: ProfileOptions,
    auth: false,
    retrySafe: true,
  }),
  getProfile: endpoint({
    method: 'GET',
    path: '/v1/profile',
    response: ProfileView,
    auth: true,
    retrySafe: true,
  }),
  updateProfile: endpoint({
    method: 'PATCH',
    path: '/v1/profile',
    body: UpdateProfileRequest,
    response: ProfileView,
    auth: true,
  }),
  getPlayer: endpoint({
    method: 'GET',
    path: '/v1/players/{handle}',
    params: HandleParams,
    response: PublicProfileView,
    auth: false,
    retrySafe: true,
  }),
  getConsents: endpoint({
    method: 'GET',
    path: '/v1/me/consents',
    response: ConsentsView,
    auth: true,
    retrySafe: true,
  }),
  grantConsent: endpoint({
    method: 'POST',
    path: '/v1/me/consents',
    body: GrantConsentRequest,
    response: ConsentsView,
    auth: true,
    retrySafe: true,
  }),
  withdrawConsent: endpoint({
    method: 'DELETE',
    path: '/v1/me/consents/{kind}',
    params: z.object({ kind: RecordableConsentKind }),
    response: ConsentsView,
    auth: true,
    retrySafe: true,
  }),
  createReport: endpoint({
    method: 'POST',
    path: '/v1/reports',
    body: CreateReportRequest,
    response: CreateReportResponse,
    auth: true,
    retrySafe: true,
  }),

  // Games, sessions, stats (Backend PRD §5.3).
  getGames: endpoint({
    method: 'GET',
    path: '/v1/games',
    response: GamesResponse,
    auth: false,
    retrySafe: true,
  }),
  getTodayChallenge: endpoint({
    method: 'GET',
    path: '/v1/challenges/today',
    query: TodayChallengeQuery,
    response: TodayChallengeResponse,
    auth: false,
    retrySafe: true,
  }),
  createSession: endpoint({
    method: 'POST',
    path: '/v1/sessions',
    body: CreateGameSessionRequest,
    response: GameSessionView,
    auth: true,
    idempotent: true,
    retrySafe: true,
  }),
  getActiveSessions: endpoint({
    method: 'GET',
    path: '/v1/sessions/active',
    response: ActiveGameSessionsResponse,
    auth: true,
    retrySafe: true,
  }),
  getRecentResults: endpoint({
    method: 'GET',
    path: '/v1/sessions/recent',
    query: RecentResultsQuery,
    response: RecentResultsResponse,
    auth: true,
    retrySafe: true,
  }),
  getSession: endpoint({
    method: 'GET',
    path: '/v1/sessions/{id}',
    params: SessionIdParams,
    response: GameSessionView,
    auth: true,
    retrySafe: true,
  }),
  submitGuess: endpoint({
    method: 'POST',
    path: '/v1/sessions/{id}/guesses',
    params: SessionIdParams,
    // `clientGuessId` makes a resend return the original result.
    body: GuessRequest,
    response: GuessResponse,
    auth: true,
    retrySafe: true,
  }),
  getMyStats: endpoint({
    method: 'GET',
    path: '/v1/stats/me',
    query: StatsQuery,
    response: StatsView,
    auth: true,
    retrySafe: true,
  }),

  // Rooms (Backend PRD §5.4).
  createRoom: endpoint({
    method: 'POST',
    path: '/v1/rooms',
    body: CreateRoomRequest,
    response: RoomView,
    auth: true,
    idempotent: true,
    retrySafe: true,
  }),
  getMatchHistory: endpoint({
    method: 'GET',
    path: '/v1/matches/history',
    query: MatchHistoryQuery,
    response: MatchHistoryResponse,
    auth: true,
    retrySafe: true,
  }),
  getMatch: endpoint({
    method: 'GET',
    path: '/v1/matches/{id}',
    params: z.object({ id: Uuid }),
    response: MatchView,
    auth: true,
    retrySafe: true,
  }),
  getCurrentRoom: endpoint({
    method: 'GET',
    path: '/v1/rooms/current',
    response: CurrentRoomResponse,
    auth: true,
    retrySafe: true,
  }),
  joinRoom: endpoint({
    method: 'POST',
    path: '/v1/rooms/join',
    body: JoinRoomRequest,
    response: RoomView,
    auth: true,
    // Joining a room you are already in returns it.
    retrySafe: true,
  }),
  getRoom: endpoint({
    method: 'GET',
    path: '/v1/rooms/{id}',
    params: RoomIdParams,
    response: RoomView,
    auth: true,
    retrySafe: true,
  }),
  leaveRoom: endpoint({
    method: 'POST',
    path: '/v1/rooms/{id}/leave',
    params: RoomIdParams,
    response: null,
    auth: true,
    retrySafe: true,
  }),
  closeRoom: endpoint({
    method: 'POST',
    path: '/v1/rooms/{id}/close',
    params: RoomIdParams,
    response: null,
    auth: true,
    retrySafe: true,
  }),

  // Economy, shop, inventory (Backend PRD §5.5).
  getBalance: endpoint({
    method: 'GET',
    path: '/v1/economy/balance',
    response: GemBalanceView,
    auth: true,
    retrySafe: true,
  }),
  listCosmetics: endpoint({
    method: 'GET',
    path: '/v1/shop/cosmetics',
    response: ShopCosmeticsResponse,
    auth: true,
    retrySafe: true,
  }),
  buyCosmetic: endpoint({
    method: 'POST',
    path: '/v1/shop/cosmetics/{itemId}/buy',
    params: z.object({ itemId: Uuid }),
    response: BuyCosmeticResponse,
    auth: true,
    idempotent: true,
    retrySafe: true,
  }),
  getInventory: endpoint({
    method: 'GET',
    path: '/v1/inventory',
    response: InventoryView,
    auth: true,
    retrySafe: true,
  }),
  equip: endpoint({
    method: 'PUT',
    path: '/v1/inventory/equipped',
    body: EquipRequest,
    response: InventoryView,
    auth: true,
    // Setting a slot to the same item again is a no-op.
    retrySafe: true,
  }),

  // Achievements (Backend PRD §12). Awards are server-side; the app only reads them.
  getAchievements: endpoint({
    method: 'GET',
    path: '/v1/achievements',
    response: AchievementsResponse,
    auth: false,
    retrySafe: true,
  }),
  getMyAchievements: endpoint({
    method: 'GET',
    path: '/v1/me/achievements',
    response: MyAchievementsResponse,
    auth: true,
    retrySafe: true,
  }),
  setOnchainConsent: endpoint({
    method: 'PUT',
    path: '/v1/me/consents/onchain',
    body: SetOnchainConsentRequest,
    response: OnchainPublishView,
    auth: true,
    // Setting the same choice again is a no-op.
    retrySafe: true,
  }),

  // Payments (Backend PRD §5.6). The server quotes; the app only sends the transfer.
  getPaymentOptions: endpoint({
    method: 'GET',
    path: '/v1/payments/options',
    query: PaymentOptionsQuery,
    response: PaymentOptionsResponse,
    auth: true,
    retrySafe: true,
  }),
  listGemProducts: endpoint({
    method: 'GET',
    path: '/v1/shop/gem-products',
    response: GemProductsResponse,
    auth: true,
    retrySafe: true,
  }),
  createPurchase: endpoint({
    method: 'POST',
    path: '/v1/purchases',
    body: CreatePurchaseRequest,
    response: PurchaseOrderView,
    auth: true,
    idempotent: true,
    retrySafe: true,
  }),
  submitPurchase: endpoint({
    method: 'POST',
    path: '/v1/purchases/{orderId}/submit',
    params: z.object({ orderId: Uuid }),
    body: SubmitPurchaseRequest,
    response: PurchaseOrderView,
    auth: true,
    // The same hash again answers the current order.
    retrySafe: true,
  }),
  getPurchase: endpoint({
    method: 'GET',
    path: '/v1/purchases/{orderId}',
    params: z.object({ orderId: Uuid }),
    response: PurchaseOrderView,
    auth: true,
    retrySafe: true,
  }),

  // Subscriptions (Backend PRD §5.7, §11).
  listPlans: endpoint({
    method: 'GET',
    path: '/v1/subscriptions/plans',
    response: SubscriptionPlansResponse,
    auth: false,
    retrySafe: true,
  }),
  getMySubscription: endpoint({
    method: 'GET',
    path: '/v1/subscriptions/me',
    response: MySubscriptionView,
    auth: true,
    retrySafe: true,
  }),
  subscriptionCheckout: endpoint({
    method: 'POST',
    path: '/v1/subscriptions/checkout',
    body: SubscriptionCheckoutRequest,
    response: SubscriptionCheckoutResponse,
    auth: true,
    idempotent: true,
    retrySafe: true,
  }),
  stopReminders: endpoint({
    method: 'POST',
    path: '/v1/subscriptions/me/cancel',
    response: MySubscriptionView,
    auth: true,
  }),
  requestPassRefund: endpoint({
    method: 'POST',
    path: '/v1/subscriptions/me/refund-request',
    body: SubscriptionRefundRequest,
    response: SubscriptionRefundView,
    auth: true,
  }),
  getEntitlements: endpoint({
    method: 'GET',
    path: '/v1/me/entitlements',
    response: MyEntitlementsView,
    auth: true,
    retrySafe: true,
  }),
} as const satisfies Record<string, Endpoint>;

export type Endpoints = typeof ENDPOINTS;
export type EndpointName = keyof Endpoints;
