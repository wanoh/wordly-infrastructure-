import type { Address, Hex } from './primitives.js';

/**
 * Token configuration as delivered by `GET /payments/options` (never hardcoded in clients).
 * `decimals` comes from config and is asserted on-chain at backend boot (CLAUDE.md rule 6).
 */
export interface TokenConfig {
  symbol: string;
  address: Address;
  decimals: number;
  /** CIP-64 fee currency to pass with transactions (adapter address for USDC/USD₮). */
  feeCurrency?: Address;
}

export type WalletEnvironment = 'minipay' | 'injected-other' | 'none';
export type Unsubscribe = () => void;
/** Minimal ABI shape so this package stays free of runtime/type deps beyond zod. */
export type Abi = readonly unknown[];

/**
 * Wallet abstraction implemented per channel (MiniPay PRD §3). Deliberately has no
 * message-signing method: MiniPay forbids signing for access/auth (CLAUDE.md rule 2).
 */
export interface WalletAdapter {
  /** UX hint only; never a security signal (General PRD §6.3.7). */
  detect(): WalletEnvironment;
  /** Silent in MiniPay; never triggered by a "Connect wallet" button. */
  connect(): Promise<{ address: Address; chainId: number }>;
  getBalances(tokens: readonly TokenConfig[]): Promise<Record<string, bigint>>;
  sendErc20Transfer(params: { token: TokenConfig; to: Address; amountUnits: bigint }): Promise<Hex>;
  sendContractCall(params: {
    address: Address;
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
  }): Promise<Hex>;
  onAccountChanged(callback: (address: Address | null) => void): Unsubscribe;
  onChainChanged(callback: (chainId: number) => void): Unsubscribe;
}
