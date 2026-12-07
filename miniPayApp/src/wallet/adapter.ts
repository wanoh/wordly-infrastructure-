import type { Abi, Address, Hex, TokenConfig, Unsubscribe, WalletAdapter } from '@wordplay/schemas';
import { walletProofAbi } from '@wordplay/contracts';
import { custom, erc20Abi, type Abi as ViemAbi, type EIP1193Provider } from 'viem';
import 'viem/window';
import { createConfig } from 'wagmi';
import {
  connect,
  getConnection,
  readContract,
  watchConnection,
  writeContract,
} from 'wagmi/actions';
import { celo, celoSepolia } from 'wagmi/chains';
import { injected } from 'wagmi/connectors/injected';
import type { WalletPort } from '../auth/flow';
import type { Account } from '../auth/state';
import { detectEnvironment } from './detect';
import { toWalletFailure } from './errors';

type Config = ReturnType<typeof makeConfig>;

function makeConfig(provider: EIP1193Provider) {
  // Every call goes through the injected provider (MiniPay's own RPC), so the app contacts
  // no RPC origin itself (CSP/network manifest unchanged). No storage, no EIP-6963
  // discovery: one wallet, nothing persisted on the device.
  const transport = custom(provider);
  return createConfig({
    chains: [celo, celoSepolia],
    connectors: [injected({ shimDisconnect: false })],
    transports: { [celo.id]: transport, [celoSepolia.id]: transport },
    multiInjectedProviderDiscovery: false,
    storage: null,
    ssr: false,
  });
}

function asAccount(address: string | undefined, chainId: number | undefined): Account | null {
  if (address === undefined || chainId === undefined) return null;
  return { address: address.toLowerCase() as `0x${string}`, chainId };
}

/**
 * `MiniPayWalletAdapter` (MiniPay PRD §3) on Wagmi v3 with the injected connector only.
 * There is deliberately no signing method (CLAUDE.md rule 2; ESLint bans the imports).
 */
export class MiniPayWalletAdapter implements WalletAdapter, WalletPort {
  readonly #feeCurrency: Address | undefined;
  #config: Config | undefined;

  constructor(options: { feeCurrency?: Address | undefined } = {}) {
    this.#feeCurrency = options.feeCurrency;
  }

  #requireConfig(): Config {
    if (this.#config) return this.#config;
    const provider = window.ethereum;
    if (provider === undefined) throw toWalletFailure({ name: 'ProviderNotFoundError' });
    this.#config = makeConfig(provider);
    return this.#config;
  }

  detect() {
    return detectEnvironment(window);
  }

  /** Silent inside MiniPay: it grants accounts without a prompt (auto-connect, PRD §1.2). */
  async connect(): Promise<Account> {
    try {
      const config = this.#requireConfig();
      const current = getConnection(config);
      const existing = asAccount(current.address, current.chainId);
      if (current.status === 'connected' && existing) return existing;
      const result = await connect(config, { connector: config.connectors[0] });
      const account = asAccount(result.accounts[0], result.chainId);
      if (!account) throw new Error('wallet returned no account');
      return account;
    } catch (err) {
      throw toWalletFailure(err);
    }
  }

  async prove(input: { contract: `0x${string}`; challenge: `0x${string}`; chainId: number }) {
    try {
      return await writeContract(this.#requireConfig(), {
        address: input.contract,
        abi: walletProofAbi,
        functionName: 'prove',
        args: [input.challenge],
        chainId: input.chainId as typeof celo.id | typeof celoSepolia.id,
        // Optional hint; MiniPay pays the fee in the stablecoin the player holds most of
        // when this is missing or the balance is dust (docs.minipay.xyz, 2026-12-07).
        ...(this.#feeCurrency !== undefined && { feeCurrency: this.#feeCurrency }),
      });
    } catch (err) {
      throw toWalletFailure(err);
    }
  }

  async getBalances(tokens: readonly TokenConfig[]): Promise<Record<string, bigint>> {
    const config = this.#requireConfig();
    const owner = getConnection(config).address;
    if (owner === undefined) throw toWalletFailure({ name: 'ProviderNotFoundError' });
    const values = await Promise.all(
      tokens.map((t) =>
        readContract(config, {
          address: t.address,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [owner],
        }),
      ),
    );
    return Object.fromEntries(tokens.map((t, i) => [t.symbol, values[i] ?? 0n]));
  }

  /** M6 payments. `feeCurrency` comes from the server's token config (PRD §1.7). */
  async sendErc20Transfer(params: {
    token: TokenConfig;
    to: Address;
    amountUnits: bigint;
  }): Promise<Hex> {
    try {
      return await writeContract(this.#requireConfig(), {
        address: params.token.address,
        abi: erc20Abi,
        functionName: 'transfer',
        args: [params.to, params.amountUnits],
        ...(params.token.feeCurrency !== undefined && { feeCurrency: params.token.feeCurrency }),
      });
    } catch (err) {
      throw toWalletFailure(err);
    }
  }

  async sendContractCall(params: {
    address: Address;
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
  }): Promise<Hex> {
    try {
      // A runtime ABI (not `as const`) widens functionName/args to string/unknown[].
      return await writeContract(this.#requireConfig(), {
        address: params.address,
        abi: params.abi as ViemAbi,
        functionName: params.functionName,
        args: params.args,
        ...(this.#feeCurrency !== undefined && { feeCurrency: this.#feeCurrency }),
      });
    } catch (err) {
      throw toWalletFailure(err);
    }
  }

  watch(onChange: (account: Account | null) => void): () => void {
    return watchConnection(this.#requireConfig(), {
      onChange(connection) {
        onChange(asAccount(connection.address, connection.chainId));
      },
    });
  }

  onAccountChanged(callback: (address: Address | null) => void): Unsubscribe {
    return this.watch((account) => {
      callback(account?.address ?? null);
    });
  }

  onChainChanged(callback: (chainId: number) => void): Unsubscribe {
    return this.watch((account) => {
      if (account) callback(account.chainId);
    });
  }
}
