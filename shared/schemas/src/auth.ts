import { z } from 'zod';
import { Address, Bytes32, ChainId, IsoDateTime, TxHash, Uuid } from './primitives.js';

/** Cookie and header names shared by the backend and every client (Backend PRD §5.1). */
export const SESSION_COOKIE = 'wp_session';
export const CSRF_COOKIE = 'wp_csrf';
export const DEVICE_COOKIE = 'wp_device';
export const CSRF_HEADER = 'X-CSRF-Token';

export const SESSION_CHANNELS = ['minipay', 'web', 'admin'] as const;
export const SessionChannel = z.enum(SESSION_CHANNELS);
export type SessionChannel = z.output<typeof SessionChannel>;

/**
 * The caller's current session. `csrfToken` is also in the readable `wp_csrf` cookie, but
 * clients on another site cannot read that cookie, so they keep this value in memory and
 * send it as `X-CSRF-Token` on every state-changing request.
 */
export const SessionView = z.object({
  channel: SessionChannel,
  expiresAt: IsoDateTime,
  csrfToken: z.string().min(1),
});
export type SessionView = z.output<typeof SessionView>;

// ---------------------------------------------------------------------------
// MiniPay strategy (Backend PRD §5.1, §6.1–6.2; D-01 default)
// ---------------------------------------------------------------------------

/** `POST /v1/auth/minipay/session`. The address is only a claim; see Backend PRD §6.1. */
export const MiniPaySessionRequest = z.object({
  address: Address,
  chainId: ChainId,
});
export type MiniPaySessionRequest = z.output<typeof MiniPaySessionRequest>;

/** What a client may know about the signed-in player right after sign-in. */
export const PlayerSummary = z.object({
  handle: z.string().min(1),
  /** Null until onboarding sets it (M2-3). */
  nickname: z.string().nullable(),
});
export type PlayerSummary = z.output<typeof PlayerSummary>;

export const AuthSessionResponse = z.object({
  player: PlayerSummary,
  session: SessionView,
  /** True when this request created the player: clients route to onboarding. */
  isNewPlayer: z.boolean(),
});
export type AuthSessionResponse = z.output<typeof AuthSessionResponse>;

/** `details` of the 409 `PROOF_REQUIRED` error. */
export const ProofRequiredDetails = z.object({
  challengeEndpoint: z.string().min(1),
});
export type ProofRequiredDetails = z.output<typeof ProofRequiredDetails>;

export const PROOF_PURPOSES = ['device_proof', 'link_wallet'] as const;
export const ProofPurpose = z.enum(PROOF_PURPOSES);
export type ProofPurpose = z.output<typeof ProofPurpose>;

/** `POST /v1/auth/minipay/proof/challenge`. `linkCode` is required for `link_wallet`. */
export const ProofChallengeRequest = z
  .object({
    address: Address,
    chainId: ChainId,
    purpose: ProofPurpose,
    linkCode: z.string().min(1).max(64).optional(),
  })
  .refine((v) => v.purpose !== 'link_wallet' || v.linkCode !== undefined, {
    path: ['linkCode'],
    error: 'required when purpose is link_wallet',
  });
export type ProofChallengeRequest = z.output<typeof ProofChallengeRequest>;

/** The client sends `WalletProof.prove(challenge)` to `contract` on `chainId`. */
export const ProofChallengeResponse = z.object({
  challengeId: Uuid,
  challenge: Bytes32,
  contract: Address,
  chainId: ChainId,
  expiresAt: IsoDateTime,
});
export type ProofChallengeResponse = z.output<typeof ProofChallengeResponse>;

/** `POST /v1/auth/minipay/proof/complete`. */
export const ProofCompleteRequest = z.object({
  challengeId: Uuid,
  txHash: TxHash,
});
export type ProofCompleteRequest = z.output<typeof ProofCompleteRequest>;

export const ProofCompleteResponse = z.object({ status: z.literal('confirming') });
export type ProofCompleteResponse = z.output<typeof ProofCompleteResponse>;

export const PROOF_FAILURE_REASONS = ['expired', 'tx_failed', 'proof_mismatch'] as const;

/** `GET /v1/auth/minipay/proof/:challengeId`. */
export const ProofStatusResponse = z.object({
  status: z.enum(['pending', 'confirmed', 'failed']),
  reason: z.enum(PROOF_FAILURE_REASONS).optional(),
});
export type ProofStatusResponse = z.output<typeof ProofStatusResponse>;
