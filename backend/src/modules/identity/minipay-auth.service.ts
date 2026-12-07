import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { ChainId, PlayerSummary, ProofPurpose, ProofStatusResponse } from '@wordplay/schemas';
import { and, eq, isNull } from 'drizzle-orm';
import {
  authIdentities,
  devices,
  playerProfiles,
  players,
  walletChallenges,
  wallets,
} from '../../db/schema/index.ts';
import { PG_UNIQUE_VIOLATION, isConstraintViolation } from '../../db/pg-error.ts';
import type { Database } from '../../infra/db.ts';
import { AppError } from '../../http/errors.ts';
import {
  generateDeviceCredential,
  generatePublicHandle,
  hashDeviceCredential,
  isWellFormedDeviceCredential,
} from './credentials.ts';
import type { IssuedSession, SessionService } from './session.service.ts';

export const PROOF_CHALLENGE_ENDPOINT = '/v1/auth/minipay/proof/challenge';

/**
 * Verifies a `WalletProof.prove(challenge)` transaction (Backend PRD §6.2). The real
 * implementation (receipt + `Proved` log decode via viem) lands with M3-0.
 */
export interface ProofVerifier {
  submit(input: { challengeId: string; txHash: string }): Promise<void>;
}

/** Used until `WalletProof` is deployed and the chain module exists (M3-0). */
export const proofVerifierUnavailable: ProofVerifier = {
  submit: () =>
    Promise.reject(new AppError('CHAIN_UNAVAILABLE', 'Wallet proof is not available yet')),
};

export type MiniPaySessionResult =
  | {
      kind: 'session';
      issued: IssuedSession;
      player: PlayerSummary;
      isNewPlayer: boolean;
      /** Set when a new `wp_device` cookie must be sent (new player). */
      newDeviceCredential?: string;
    }
  | { kind: 'proof_required' };

export interface MiniPayAuthOptions {
  db: Database;
  sessions: SessionService;
  chainId: ChainId;
  devicePepper: string;
  walletProofAddress: `0x${string}` | undefined;
  challengeTtlSeconds: number;
  proofVerifier?: ProofVerifier;
  now?: () => Date;
}

const HANDLE_ATTEMPTS = 5;

/**
 * `MiniPayAuthStrategy` (Backend PRD §6.1, D-01 default). The address in the request is a
 * claim, never proof: a known address only gets a session with a device credential issued
 * to that wallet, otherwise `PROOF_REQUIRED`.
 */
export class MiniPayAuthService {
  readonly #db: Database;
  readonly #sessions: SessionService;
  readonly #chainId: ChainId;
  readonly #pepper: string;
  readonly #proofAddress: `0x${string}` | undefined;
  readonly #challengeTtlMs: number;
  readonly #verifier: ProofVerifier;
  readonly #now: () => Date;

  constructor(options: MiniPayAuthOptions) {
    this.#db = options.db;
    this.#sessions = options.sessions;
    this.#chainId = options.chainId;
    this.#pepper = options.devicePepper;
    this.#proofAddress = options.walletProofAddress;
    this.#challengeTtlMs = options.challengeTtlSeconds * 1000;
    this.#verifier = options.proofVerifier ?? proofVerifierUnavailable;
    this.#now = options.now ?? (() => new Date());
  }

  #assertChain(chainId: number): void {
    if (chainId !== this.#chainId) {
      throw new AppError('VALIDATION_FAILED', 'Unsupported chain for this environment', {
        details: { expectedChainId: this.#chainId },
      });
    }
  }

  #hash(credential: string | undefined): Buffer | undefined {
    return credential !== undefined && isWellFormedDeviceCredential(credential)
      ? hashDeviceCredential(this.#pepper, credential)
      : undefined;
  }

  async session(input: {
    address: `0x${string}`;
    chainId: number;
    deviceCredential: string | undefined;
  }): Promise<MiniPaySessionResult> {
    this.#assertChain(input.chainId);
    const address = input.address.toLowerCase() as `0x${string}`;

    const existing = await this.#findWallet(address);
    if (existing === undefined) {
      try {
        return await this.#createPlayer(address);
      } catch (err) {
        // Another request created this wallet first (e.g. a double-fired first load).
        // This request has no credential for it, so it falls through to the known-wallet path.
        if (!isConstraintViolation(err, PG_UNIQUE_VIOLATION, 'wallets_active_address_key')) {
          throw err;
        }
      }
    }
    const wallet = existing ?? (await this.#findWallet(address));
    if (wallet === undefined) throw new Error('wallet vanished after unique violation');

    const hash = this.#hash(input.deviceCredential);
    if (hash === undefined) return { kind: 'proof_required' };
    const [device] = await this.#db
      .select({ id: devices.id, credentialHash: devices.credentialHash })
      .from(devices)
      .where(
        and(
          eq(devices.credentialHash, hash),
          eq(devices.walletId, wallet.walletId),
          isNull(devices.revokedAt),
        ),
      )
      .limit(1);
    // The lookup is by hash; the explicit constant-time compare is belt and braces.
    if (device === undefined || !timingSafeEqual(device.credentialHash, hash)) {
      return { kind: 'proof_required' };
    }
    if (wallet.playerStatus !== 'active') {
      throw new AppError('FORBIDDEN', 'This account is not active');
    }

    await this.#db
      .update(devices)
      .set({ lastSeenAt: this.#now() })
      .where(eq(devices.id, device.id));
    const issued = await this.#sessions.issue({
      playerId: wallet.playerId,
      channel: 'minipay',
      deviceId: device.id,
    });
    return {
      kind: 'session',
      issued,
      player: { handle: wallet.handle, nickname: wallet.nickname },
      isNewPlayer: false,
    };
  }

  async #findWallet(address: string) {
    const [row] = await this.#db
      .select({
        walletId: wallets.id,
        playerId: players.id,
        playerStatus: players.status,
        handle: players.publicHandle,
        nickname: playerProfiles.nickname,
      })
      .from(wallets)
      .innerJoin(players, eq(players.id, wallets.playerId))
      .leftJoin(playerProfiles, eq(playerProfiles.playerId, players.id))
      .where(
        and(
          eq(wallets.chainId, this.#chainId),
          eq(wallets.address, address),
          isNull(wallets.unlinkedAt),
        ),
      )
      .limit(1);
    return row === undefined ? undefined : { ...row, nickname: row.nickname ?? null };
  }

  async #createPlayer(address: `0x${string}`): Promise<MiniPaySessionResult> {
    const credential = generateDeviceCredential();
    const credentialHash = hashDeviceCredential(this.#pepper, credential);

    for (let attempt = 1; ; attempt++) {
      const handle = generatePublicHandle();
      try {
        const { playerId, deviceId } = await this.#db.transaction(async (tx) => {
          const [player] = await tx
            .insert(players)
            .values({ publicHandle: handle })
            .returning({ id: players.id });
          if (!player) throw new Error('player insert returned no row');
          await tx.insert(playerProfiles).values({ playerId: player.id });
          const [wallet] = await tx
            .insert(wallets)
            .values({
              playerId: player.id,
              chainId: this.#chainId,
              address,
              walletType: 'minipay_eoa',
              verification: 'asserted',
            })
            .returning({ id: wallets.id });
          if (!wallet) throw new Error('wallet insert returned no row');
          const [device] = await tx
            .insert(devices)
            .values({
              playerId: player.id,
              walletId: wallet.id,
              credentialHash,
              trust: 'asserted',
            })
            .returning({ id: devices.id });
          if (!device) throw new Error('device insert returned no row');
          await tx.insert(authIdentities).values({
            playerId: player.id,
            provider: 'minipay',
            providerSubject: `${this.#chainId}:${address}`,
          });
          return { playerId: player.id, deviceId: device.id };
        });
        const issued = await this.#sessions.issue({ playerId, channel: 'minipay', deviceId });
        return {
          kind: 'session',
          issued,
          player: { handle, nickname: null },
          isNewPlayer: true,
          newDeviceCredential: credential,
        };
      } catch (err) {
        const handleTaken = isConstraintViolation(
          err,
          PG_UNIQUE_VIOLATION,
          'players_public_handle_unique',
        );
        if (!handleTaken || attempt >= HANDLE_ATTEMPTS) throw err;
      }
    }
  }

  /**
   * Issues a 32-byte challenge for `WalletProof.prove` (Backend PRD §6.2). The returned
   * device credential goes into `wp_device` now; it becomes a registered device only when
   * the proof confirms, and it is what binds polling and the resulting session to this
   * browser.
   */
  async createChallenge(input: { address: `0x${string}`; chainId: number; purpose: ProofPurpose }) {
    this.#assertChain(input.chainId);
    if (input.purpose === 'link_wallet') {
      throw new AppError('VALIDATION_FAILED', 'Wallet linking is not available yet');
    }
    if (this.#proofAddress === undefined) {
      throw new AppError('CHAIN_UNAVAILABLE', 'Wallet proof is not available yet');
    }
    const deviceCredential = generateDeviceCredential();
    const challenge = randomBytes(32);
    const expiresAt = new Date(this.#now().getTime() + this.#challengeTtlMs);
    const [row] = await this.#db
      .insert(walletChallenges)
      .values({
        address: input.address.toLowerCase(),
        chainId: this.#chainId,
        purpose: input.purpose,
        challenge,
        deviceCredentialHash: hashDeviceCredential(this.#pepper, deviceCredential),
        createdAt: this.#now(),
        expiresAt,
      })
      .returning({ id: walletChallenges.id });
    if (!row) throw new Error('challenge insert returned no row');
    return {
      deviceCredential,
      response: {
        challengeId: row.id,
        challenge: `0x${challenge.toString('hex')}`,
        contract: this.#proofAddress,
        chainId: this.#chainId,
        expiresAt: expiresAt.toISOString(),
      },
    };
  }

  /** A challenge visible only to the browser that requested it; others get NOT_FOUND. */
  async #ownChallenge(challengeId: string, deviceCredential: string | undefined) {
    const hash = this.#hash(deviceCredential);
    if (hash === undefined) throw new AppError('NOT_FOUND', 'Challenge not found');
    const [row] = await this.#db
      .select()
      .from(walletChallenges)
      .where(eq(walletChallenges.id, challengeId))
      .limit(1);
    if (row === undefined || !timingSafeEqual(row.deviceCredentialHash, hash)) {
      throw new AppError('NOT_FOUND', 'Challenge not found');
    }
    return row;
  }

  async challengeStatus(
    challengeId: string,
    deviceCredential: string | undefined,
  ): Promise<ProofStatusResponse> {
    const row = await this.#ownChallenge(challengeId, deviceCredential);
    if (row.consumedAt !== null) return { status: 'confirmed' };
    if (row.expiresAt <= this.#now()) return { status: 'failed', reason: 'expired' };
    return { status: 'pending' };
  }

  async completeProof(input: {
    challengeId: string;
    txHash: string;
    deviceCredential: string | undefined;
  }): Promise<void> {
    const row = await this.#ownChallenge(input.challengeId, input.deviceCredential);
    if (row.consumedAt !== null) throw new AppError('CONFLICT', 'Challenge already used');
    if (row.expiresAt <= this.#now()) throw new AppError('CONFLICT', 'Challenge expired');
    await this.#verifier.submit({ challengeId: row.id, txHash: input.txHash.toLowerCase() });
  }
}
