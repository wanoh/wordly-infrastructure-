import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { ChainId, PlayerSummary, ProofPurpose, ProofStatusResponse } from '@wordplay/schemas';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { Hex } from 'viem';
import {
  auditLogs,
  authIdentities,
  devices,
  playerProfiles,
  players,
  sessions as sessionsTable,
  walletChallenges,
  wallets,
} from '../../db/schema/index.ts';
import { PG_UNIQUE_VIOLATION, isConstraintViolation } from '../../db/pg-error.ts';
import type { ReceiptReader } from '../../infra/chain.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import { AppError } from '../../http/errors.ts';
import {
  generateDeviceCredential,
  generatePublicHandle,
  hashDeviceCredential,
  isWellFormedDeviceCredential,
} from './credentials.ts';
import type { IssuedSession, SessionService } from './session.service.ts';
import { checkProof, type ProofCheck } from './wallet-proof.ts';

export const PROOF_CHALLENGE_ENDPOINT = '/v1/auth/minipay/proof/challenge';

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
  /** Chain access for proof receipts; unset → proof endpoints answer CHAIN_UNAVAILABLE. */
  chain?: ReceiptReader | undefined;
  /** Blocks a `prove` tx must be buried under (Backend PRD §6.2 "N"). */
  proofConfirmations?: number;
  /** How long after challenge expiry a submitted proof may still confirm. */
  proofGraceSeconds?: number;
  /** RPC failures are logged and the proof stays pending. */
  onChainError?: (err: unknown) => void;
  now?: () => Date;
}

type ChallengeRow = typeof walletChallenges.$inferSelect;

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
  readonly #chain: ReceiptReader | undefined;
  readonly #confirmations: number;
  readonly #graceMs: number;
  readonly #onChainError: (err: unknown) => void;
  readonly #now: () => Date;

  constructor(options: MiniPayAuthOptions) {
    this.#db = options.db;
    this.#sessions = options.sessions;
    this.#chainId = options.chainId;
    this.#pepper = options.devicePepper;
    this.#proofAddress = options.walletProofAddress;
    this.#challengeTtlMs = options.challengeTtlSeconds * 1000;
    this.#chain = options.chain;
    this.#confirmations = options.proofConfirmations ?? 3;
    this.#graceMs = (options.proofGraceSeconds ?? 300) * 1000;
    this.#onChainError = options.onChainError ?? (() => undefined);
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
    const { contract } = this.#proofChain();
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
        contract,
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

  /** Proof contract + chain reader, or 503 when this environment has none. */
  #proofChain(): { contract: Hex; chain: ReceiptReader } {
    if (this.#proofAddress === undefined || this.#chain === undefined) {
      throw new AppError('CHAIN_UNAVAILABLE', 'Wallet proof is not available yet');
    }
    return { contract: this.#proofAddress, chain: this.#chain };
  }

  /**
   * Polled by the requesting browser. Verification runs here (no worker needed): each poll
   * re-reads the receipt until it is deep enough, fails, or the grace period ends. Once
   * `confirmed`, the browser's `wp_device` is a verified device for the wallet, so the
   * client calls `POST /auth/minipay/session` to get its session.
   */
  async challengeStatus(
    challengeId: string,
    deviceCredential: string | undefined,
  ): Promise<ProofStatusResponse> {
    const row = await this.#ownChallenge(challengeId, deviceCredential);
    if (row.consumedAt !== null) return { status: 'confirmed' };
    const now = this.#now();
    if (row.txHash === null) {
      return row.expiresAt <= now ? { status: 'failed', reason: 'expired' } : { status: 'pending' };
    }
    const check = await this.#tryConfirm(row, row.txHash as Hex);
    if (check.kind === 'confirmed') return { status: 'confirmed' };
    if (check.kind === 'failed') return { status: 'failed', reason: check.reason };
    if (now.getTime() > row.expiresAt.getTime() + this.#graceMs) {
      return { status: 'failed', reason: 'expired' };
    }
    return { status: 'pending' };
  }

  /**
   * Binds the `prove` tx to the challenge (one tx per challenge and one challenge per tx,
   * DB-enforced), then tries to confirm straight away; the status poll finishes the job.
   */
  async completeProof(input: {
    challengeId: string;
    txHash: string;
    deviceCredential: string | undefined;
  }): Promise<void> {
    const row = await this.#ownChallenge(input.challengeId, input.deviceCredential);
    this.#proofChain();
    if (row.consumedAt !== null) throw new AppError('CONFLICT', 'Challenge already used');
    if (row.expiresAt <= this.#now()) throw new AppError('CONFLICT', 'Challenge expired');
    const txHash = input.txHash.toLowerCase() as Hex;
    if (row.txHash === null) {
      try {
        await this.#db
          .update(walletChallenges)
          .set({ txHash })
          .where(and(eq(walletChallenges.id, row.id), isNull(walletChallenges.txHash)));
      } catch (err) {
        if (isConstraintViolation(err, PG_UNIQUE_VIOLATION, 'wallet_challenges_tx_hash_unique')) {
          throw new AppError('TX_ALREADY_USED', 'This transaction was already used');
        }
        throw err;
      }
    }
    const [bound] = await this.#db
      .select()
      .from(walletChallenges)
      .where(eq(walletChallenges.id, row.id))
      .limit(1);
    if (bound?.txHash?.toLowerCase() !== txHash) {
      throw new AppError('CONFLICT', 'A different transaction was already submitted');
    }
    await this.#tryConfirm(bound, txHash);
  }

  async #tryConfirm(row: ChallengeRow, txHash: Hex): Promise<ProofCheck> {
    const { contract, chain } = this.#proofChain();
    let check: ProofCheck;
    try {
      const [receipt, head] = await Promise.all([chain.receipt(txHash), chain.blockNumber()]);
      check = checkProof({
        receipt,
        head,
        contract,
        account: row.address as Hex,
        challenge: `0x${row.challenge.toString('hex')}`,
        confirmations: this.#confirmations,
      });
    } catch (err) {
      this.#onChainError(err);
      return { kind: 'pending' };
    }
    if (check.kind === 'confirmed') await this.#confirm(row, txHash);
    return check;
  }

  /**
   * Proof accepted (Backend PRD §6.2): consume the challenge once, mark the wallet
   * `onchain_verified` (creating the player if the address is new) and register this
   * browser's credential as a verified device. Squatting defence (§6.4): the wallet's other
   * `asserted` devices and their sessions are revoked and audited.
   */
  async #confirm(row: ChallengeRow, txHash: Hex): Promise<void> {
    const now = this.#now();
    const address = row.address.toLowerCase() as Hex;
    for (let attempt = 1; ; attempt++) {
      try {
        await this.#db.transaction(async (tx) => {
          const [consumed] = await tx
            .update(walletChallenges)
            .set({ consumedAt: now })
            .where(and(eq(walletChallenges.id, row.id), isNull(walletChallenges.consumedAt)))
            .returning({ id: walletChallenges.id });
          if (consumed === undefined) return; // A concurrent poll confirmed it.

          const [wallet] = await tx
            .select({ id: wallets.id, playerId: wallets.playerId })
            .from(wallets)
            .where(
              and(
                eq(wallets.chainId, this.#chainId),
                eq(wallets.address, address),
                isNull(wallets.unlinkedAt),
              ),
            )
            .for('update')
            .limit(1);
          const target = wallet ?? (await this.#insertVerifiedPlayer(tx, address, txHash, now));
          if (wallet !== undefined) {
            await tx
              .update(wallets)
              .set({ verification: 'onchain_verified', verifiedAt: now, verifiedRef: txHash })
              .where(eq(wallets.id, wallet.id));
          }
          const [device] = await tx
            .insert(devices)
            .values({
              playerId: target.playerId,
              walletId: target.id,
              credentialHash: row.deviceCredentialHash,
              trust: 'verified',
            })
            .onConflictDoNothing()
            .returning({ id: devices.id });

          const squatters = await tx
            .update(devices)
            .set({ revokedAt: now, revokeReason: 'wallet_proved_elsewhere' })
            .where(
              and(
                eq(devices.walletId, target.id),
                eq(devices.trust, 'asserted'),
                isNull(devices.revokedAt),
                ...(device ? [ne(devices.id, device.id)] : []),
              ),
            )
            .returning({ id: devices.id });
          if (squatters.length > 0) {
            await tx
              .update(sessionsTable)
              .set({ revokedAt: now })
              .where(
                and(
                  inArray(
                    sessionsTable.deviceId,
                    squatters.map((d) => d.id),
                  ),
                  isNull(sessionsTable.revokedAt),
                ),
              );
          }
          await tx.insert(auditLogs).values({
            actorType: 'player',
            actorId: target.playerId,
            action: 'wallet.proof_verified',
            targetType: 'wallet',
            targetId: target.id,
            after: {
              txHash,
              challengeId: row.id,
              deviceId: device?.id ?? null,
              revokedAssertedDevices: squatters.map((d) => d.id),
            },
          });
        });
        return;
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

  /** First sign-in that starts with a proof: the wallet is verified from the outset. */
  async #insertVerifiedPlayer(tx: Transaction, address: Hex, txHash: Hex, now: Date) {
    const [player] = await tx
      .insert(players)
      .values({ publicHandle: generatePublicHandle() })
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
        verification: 'onchain_verified',
        verifiedAt: now,
        verifiedRef: txHash,
      })
      .returning({ id: wallets.id, playerId: wallets.playerId });
    if (!wallet) throw new Error('wallet insert returned no row');
    await tx.insert(authIdentities).values({
      playerId: player.id,
      provider: 'minipay',
      providerSubject: `${this.#chainId}:${address}`,
    });
    return wallet;
  }
}
