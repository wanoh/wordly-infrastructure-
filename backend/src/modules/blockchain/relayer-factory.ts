import { achievementRegistryAbi } from '@wordplay/contracts';
import type { Logger } from 'pino';
import {
  createPublicClient,
  fallback,
  http,
  type Chain,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type Transport,
} from 'viem';
import { celo, celoSepolia } from 'viem/chains';
import type { Config } from '../../config/env.ts';
import { createKmsClient } from '../../infra/aws/kms.ts';
import type { Database } from '../../infra/db.ts';
import { AttestationSender } from './attestation-sender.ts';
import { envAccount, kmsAccount } from './relayer-account.ts';
import { RelayerService } from './relayer.ts';

const CHAINS = { 42220: celo, 11142220: celoSepolia } as const;

export interface Relayer {
  relayer: RelayerService;
  attestations: AttestationSender;
}

/** The configured signer: KMS (staging, production) or the local-dev env key. */
async function relayerAccount(config: Config): Promise<LocalAccount> {
  if (config.RELAYER_SIGNER === 'env') {
    if (config.RELAYER_PRIVATE_KEY === undefined) throw new Error('RELAYER_PRIVATE_KEY missing');
    return envAccount(config.RELAYER_PRIVATE_KEY as Hex);
  }
  const { RELAYER_KMS_KEY_ID, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = config;
  if (
    RELAYER_KMS_KEY_ID === undefined ||
    AWS_REGION === undefined ||
    AWS_ACCESS_KEY_ID === undefined ||
    AWS_SECRET_ACCESS_KEY === undefined
  ) {
    throw new Error('KMS relayer settings missing');
  }
  const kms = createKmsClient({
    region: AWS_REGION,
    credentials: {
      accessKeyId: AWS_ACCESS_KEY_ID,
      secretAccessKey: AWS_SECRET_ACCESS_KEY,
      sessionToken: config.AWS_SESSION_TOKEN,
    },
  });
  return kmsAccount(kms, RELAYER_KMS_KEY_ID);
}

/**
 * Builds the relayer from config, or `undefined` when none is configured. Checks at boot
 * that the account holds ATTESTER_ROLE on the registry (warns otherwise: sends would
 * revert at estimation and record nothing). Never logs keys or credentials.
 */
export async function createRelayer(
  config: Config,
  db: Database,
  logger: Logger,
): Promise<Relayer | undefined> {
  const registry = config.ACHIEVEMENT_REGISTRY_ADDRESS;
  if (
    config.RELAYER_SIGNER === undefined ||
    registry === undefined ||
    config.CHAIN_RPC_URL === undefined ||
    config.RELAYER_DAILY_BUDGET_WEI === undefined
  ) {
    return undefined;
  }
  const primary = http(config.CHAIN_RPC_URL, { timeout: 10_000, retryCount: 1 });
  // Celo's chain carries its own block/tx formatters, so its client type is not the generic
  // PublicClient. The relayer only uses standard EIP-1559 calls (estimate, nonce, send,
  // receipts, balance); the chain's transaction serializer is still used for signing.
  const client = createPublicClient({
    chain: CHAINS[config.CHAIN_ID],
    transport:
      config.CHAIN_RPC_URL_FALLBACK === undefined
        ? primary
        : fallback([primary, http(config.CHAIN_RPC_URL_FALLBACK, { timeout: 10_000 })]),
  }) as unknown as PublicClient<Transport, Chain>;
  const account = await relayerAccount(config);
  const relayer = new RelayerService({
    db,
    client,
    account,
    chainId: config.CHAIN_ID,
    dailyBudgetWei: config.RELAYER_DAILY_BUDGET_WEI,
    minBalanceWei: config.RELAYER_MIN_BALANCE_WEI ?? config.RELAYER_DAILY_BUDGET_WEI,
    confirmations: config.PAYMENT_CONFIRMATIONS,
    txTimeoutSeconds: config.RELAYER_TX_TIMEOUT_SECONDS,
    feeBumpPercent: config.RELAYER_FEE_BUMP_PERCENT,
    maxAttempts: config.RELAYER_MAX_ATTEMPTS,
    logger,
  });
  try {
    const role = await client.readContract({
      address: registry,
      abi: achievementRegistryAbi,
      functionName: 'ATTESTER_ROLE',
    });
    const holds = await client.readContract({
      address: registry,
      abi: achievementRegistryAbi,
      functionName: 'hasRole',
      args: [role, account.address],
    });
    if (!holds) {
      logger.warn({ relayer: account.address }, 'relayer does not hold ATTESTER_ROLE');
    }
  } catch (err) {
    logger.warn(
      { errName: err instanceof Error ? err.name : 'unknown' },
      'relayer role check failed',
    );
  }
  logger.info({ relayer: account.address, signer: config.RELAYER_SIGNER }, 'relayer ready');
  return { relayer, attestations: new AttestationSender({ client, relayer, registry }) };
}
