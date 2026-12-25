'use client';

import type { PaymentTokenView } from '@wordplay/schemas';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { paymentWallet } from '../wallet/runtime';
import { queryClient } from './query';

export const shopKeys = {
  balance: ['gem-balance'] as const,
  gemProducts: ['gem-products'] as const,
  paymentOptions: ['payment-options'] as const,
  cosmetics: ['shop-cosmetics'] as const,
  inventory: ['inventory'] as const,
  walletBalances: (address: string, symbols: string) =>
    ['wallet-balances', address, symbols] as const,
  order: (orderId: string) => ['purchase', orderId] as const,
};

export function useGemBalance(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: shopKeys.balance,
    queryFn: () => api().getBalance(),
    enabled: options.enabled ?? true,
  });
}

export function useGemProducts() {
  return useQuery({ queryKey: shopKeys.gemProducts, queryFn: () => api().listGemProducts() });
}

/** Tokens, treasury and Add Cash link: server config, re-read every few minutes. */
export function usePaymentOptions() {
  return useQuery({
    queryKey: shopKeys.paymentOptions,
    queryFn: () => api().getPaymentOptions({ query: { channel: 'minipay' } }),
    staleTime: 5 * 60_000,
  });
}

export function useShopCosmetics() {
  return useQuery({ queryKey: shopKeys.cosmetics, queryFn: () => api().listCosmetics() });
}

/**
 * The player's stablecoin balances, read through MiniPay's own provider (no app RPC). Only
 * for choosing a token: the server checks the actual transfer.
 */
export function useWalletBalances(
  address: string | undefined,
  tokens: readonly PaymentTokenView[],
) {
  const symbols = tokens.map((t) => t.symbol).join(',');
  return useQuery({
    queryKey: shopKeys.walletBalances(address ?? '', symbols),
    queryFn: async () => {
      const wallet = paymentWallet();
      if (!wallet) throw new Error('wallet unavailable');
      return wallet.getBalances(
        tokens.map((t) => ({ symbol: t.symbol, address: t.address, decimals: t.decimals })),
      );
    },
    enabled: address !== undefined && tokens.length > 0,
    staleTime: 15_000,
    retry: 1,
  });
}

/** After gems move (a pack fulfilled, a cosmetic bought): reread what shows them. */
export function refreshAfterPurchase(): void {
  void queryClient.invalidateQueries({ queryKey: shopKeys.balance });
  void queryClient.invalidateQueries({ queryKey: shopKeys.cosmetics });
  void queryClient.invalidateQueries({ queryKey: shopKeys.inventory });
  void queryClient.invalidateQueries({ queryKey: ['wallet-balances'] });
}
